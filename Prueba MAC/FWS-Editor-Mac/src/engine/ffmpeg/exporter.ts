import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { InstalledToolPaths } from '../../shared/tools';
import { remapGraphicCuesToSegments } from '../graphics/cue-generator';
import { remapMotionScenesToSegments } from '../motion/storyboard-generator';
import { remapViralCardsToSegments } from '../motion/viral-cards-generator';
import { DEFAULT_SUBTITLE_PRESETS } from '../presets/default-presets';
import { getProjectWorkDir } from '../project-files';
import {
  escapeAssFilterPath,
  generateAssSubtitles
} from '../subtitles/ass-generator';
import { resolveSubtitleAppearance } from '../subtitles/palette-resolver';
import type {
  EngineTaskResult,
  ExportMp4Options,
  MotionSfxType,
  ReactiveGraphicsConfig,
  SfxIntensity,
  SpeechSegment,
  TranscriptDocument
} from '../types';
import {
  assembleProjectClips,
  buildAudioEnhanceFilterChain,
  buildReframeFilterGraph,
  detectSpeechSegments,
  probeVideo,
  remapTranscriptToSegments,
  TARGET_RESOLUTIONS
} from './index';

const SFX_GAIN_BY_INTENSITY: Record<SfxIntensity, number> = {
  low: 0,
  medium: 0.24,
  high: 0.42
};

function safeReplaceFile(tempPath: string, targetPath: string): void {
  try {
    if (fs.existsSync(targetPath)) {
      fs.unlinkSync(targetPath);
    }
    fs.renameSync(tempPath, targetPath);
  } catch {
    fs.copyFileSync(tempPath, targetPath);
    try {
      if (fs.existsSync(tempPath)) {
        fs.unlinkSync(tempPath);
      }
    } catch {
      // ignore temp cleanup failure
    }
  }
}

export async function exportFinalMp4(
  tools: InstalledToolPaths,
  options: ExportMp4Options,
  onProgress: (pct: number, message: string) => void,
  signal?: AbortSignal
): Promise<EngineTaskResult> {
  if (!tools.ffmpeg || !tools.ffprobe) {
    throw new Error('Instala primero el Motor de Video y Audio (FFmpeg) en el Inicio.');
  }

  const workDir = getProjectWorkDir(options.projectId);
  let effectiveInputPath = options.inputPath;

  const enabledClips = (options.clips ?? []).filter(
    (c) => c.enabled && fs.existsSync(c.path)
  );
  if (enabledClips.length >= 2) {
    onProgress(5, `Preparando secuencia de ${enabledClips.length} clips…`);
    const assembled = await assembleProjectClips(
      tools.ffmpeg,
      tools.ffprobe,
      options.projectId,
      enabledClips,
      options.aspectRatio,
      options.reframeMode,
      options.existingSignature ?? null,
      onProgress,
      signal
    );
    effectiveInputPath = assembled.outputPath;
  } else if (enabledClips.length === 1) {
    effectiveInputPath = enabledClips[0].path;
  }

  if (!effectiveInputPath || !fs.existsSync(effectiveInputPath)) {
    throw new Error('No se encontró el archivo de video crudo en tu equipo.');
  }

  const metadata = await probeVideo(tools.ffprobe, effectiveInputPath);

  const silenceCutsEnabled = options.silenceCutsEnabled !== false;
  const subtitlesEnabled = options.subtitlesEnabled !== false;

  onProgress(10, silenceCutsEnabled ? 'Calculando cortes inteligentes…' : 'Preparando secuencia original…');
  let segments: SpeechSegment[] =
    silenceCutsEnabled && options.segments && options.segments.length > 0
      ? options.segments
      : [];

  if (!silenceCutsEnabled) {
    const safeDur = Math.max(0.1, metadata.durationSeconds);
    segments = [{ start: 0, end: safeDur, duration: safeDur }];
  } else if (segments.length === 0) {
    const analysis = await detectSpeechSegments(
      tools.ffmpeg,
      effectiveInputPath,
      metadata.durationSeconds,
      options.cutPacing,
      metadata.hasAudio,
      -32,
      signal
    );
    segments = analysis.segments;
  }

  // Keep filter_complex fast and safe on long videos by capping segment count if extreme
  if (segments.length > 60) {
    segments = [
      {
        start: 0,
        end: metadata.durationSeconds,
        duration: metadata.durationSeconds
      }
    ];
  }

  const totalTargetDuration = Math.max(
    0.5,
    segments.reduce((acc, s) => acc + s.duration, 0)
  );

  const preset =
    DEFAULT_SUBTITLE_PRESETS.find((p) => p.id === options.presetId) ??
    DEFAULT_SUBTITLE_PRESETS[0];

  const remappedTranscript: TranscriptDocument | null =
    subtitlesEnabled && options.transcript && options.transcript.words.length > 0
      ? remapTranscriptToSegments(options.transcript, segments)
      : null;

  const hasMotionOverlay = Boolean(
    options.motionOverlayPath && fs.existsSync(options.motionOverlayPath)
  );
  const hasCardsOverlay = Boolean(
    options.cardsOverlayPath && fs.existsSync(options.cardsOverlayPath)
  );
  const hasSubjectCutout = Boolean(
    options.subjectCutoutPath && fs.existsSync(options.subjectCutoutPath)
  );
  const hasCompanyLogo = Boolean(
    options.companyLogo?.enabled &&
      options.companyLogo.filePath &&
      fs.existsSync(options.companyLogo.filePath)
  );

  const remappedGraphics: ReactiveGraphicsConfig | null = null;
  const remappedMotionScenes = remapMotionScenesToSegments(
    options.motionScenes ?? [],
    segments
  );
  const remappedViralCards = remapViralCardsToSegments(
    options.viralCards ?? [],
    segments
  );

  const hasSubtitles = Boolean(
    remappedTranscript && remappedTranscript.words.length > 0
  );

  let assPath: string | null = null;
  if (hasSubtitles) {
    const resolvedSubStyle = resolveSubtitleAppearance({
      preset,
      aspectRatio: options.aspectRatio,
      brandKit: options.brandKit ?? null,
      viralCards: options.viralCardsPresetStyle
        ? {
            enabled: options.viralCardsEnabled !== false,
            presetStyle: options.viralCardsPresetStyle
          }
        : null,
      appearance: options.subtitleAppearance ?? null
    });
    assPath = path.join(workDir, 'render-subtitles.ass');
    const assContent = generateAssSubtitles(
      remappedTranscript,
      preset,
      options.aspectRatio,
      remappedGraphics,
      resolvedSubStyle
    );
    fs.writeFileSync(assPath, assContent, 'utf-8');
  }

  const filterParts: string[] = [];
  const concatInputs: string[] = [];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const applyZoom = options.dynamicZoom && i % 2 === 1;
    const zoomChain = applyZoom
      ? ',scale=trunc(iw*1.07/2)*2:trunc(ih*1.07/2)*2,crop=iw/1.07:ih/1.07'
      : '';

    filterParts.push(
      `[0:v]trim=start=${seg.start.toFixed(3)}:end=${seg.end.toFixed(
        3
      )},setpts=PTS-STARTPTS${zoomChain}[v${i}]`
    );

    if (metadata.hasAudio) {
      filterParts.push(
        `[0:a]atrim=start=${seg.start.toFixed(3)}:end=${seg.end.toFixed(
          3
        )},asetpts=PTS-STARTPTS[a${i}]`
      );
      concatInputs.push(`[v${i}][a${i}]`);
    } else {
      concatInputs.push(`[v${i}]`);
    }
  }

  const hasAnyVideoLayerAfterReframe = Boolean(
    hasCardsOverlay || hasSubjectCutout || hasCompanyLogo || hasMotionOverlay || assPath
  );
  const needsExactFpsSync = Boolean(hasCardsOverlay || hasSubjectCutout);
  const exactFps = Math.max(
    24,
    Math.min(60, Math.round(options.targetFps ?? metadata.fps ?? 30))
  );

  const reframeInputLabel = '[v_concat]';
  const reframeOutputLabel = needsExactFpsSync
    ? '[v_reframed_raw]'
    : hasAnyVideoLayerAfterReframe
      ? '[v_reframed]'
      : '[v_out]';

  if (metadata.hasAudio) {
    filterParts.push(
      `${concatInputs.join('')}concat=n=${segments.length}:v=1:a=1[v_concat][a_concat]`
    );
  } else {
    filterParts.push(
      `${concatInputs.join('')}concat=n=${segments.length}:v=1:a=0[v_concat]`
    );
  }

  filterParts.push(
    buildReframeFilterGraph(
      options.aspectRatio,
      options.reframeMode,
      reframeInputLabel,
      reframeOutputLabel
    )
  );

  if (needsExactFpsSync) {
    const fpsNextLabel =
      hasCardsOverlay ||
      hasSubjectCutout ||
      hasCompanyLogo ||
      hasMotionOverlay ||
      assPath
        ? '[v_reframed]'
        : '[v_out]';
    filterParts.push(`[v_reframed_raw]fps=${exactFps}${fpsNextLabel}`);
  }

  const extraInputs: string[] = [];
  let nextInputIdx = 1;
  const { width: targetW, height: targetH } =
    TARGET_RESOLUTIONS[options.aspectRatio];

  let currentVideoLabel = hasAnyVideoLayerAfterReframe ? '[v_reframed]' : '[v_out]';

  // CAPA 2: Tarjetas transparentes renderizadas a FPS nativos exactos
  if (hasCardsOverlay && options.cardsOverlayPath) {
    const cardsIdx = nextInputIdx++;
    extraInputs.push('-i', options.cardsOverlayPath);
    const nextLabel =
      hasSubjectCutout || hasCompanyLogo || hasMotionOverlay || assPath
        ? '[v_layer2]'
        : '[v_out]';
    filterParts.push(
      `[${cardsIdx}:v]scale=${targetW}:${targetH}:flags=lanczos[v_cards_ovr]`
    );
    filterParts.push(
      `${currentVideoLabel}[v_cards_ovr]overlay=0:0:eof_action=pass${nextLabel}`
    );
    currentVideoLabel = nextLabel;
  }

  // CAPA 3 (opcional): Recorte auxiliar si existiera
  if (hasSubjectCutout && options.subjectCutoutPath) {
    const subjectIdx = nextInputIdx++;
    extraInputs.push('-i', options.subjectCutoutPath);
    const nextLabel =
      hasCompanyLogo || hasMotionOverlay || assPath ? '[v_layer3]' : '[v_out]';
    filterParts.push(
      `[${subjectIdx}:v]scale=${targetW}:${targetH}:flags=lanczos[v_subject_ovr]`
    );
    filterParts.push(
      `${currentVideoLabel}[v_subject_ovr]overlay=0:0:eof_action=pass${nextLabel}`
    );
    currentVideoLabel = nextLabel;
  }

  // CAPA LOGO NATIVA EN FFMPEG (sin bajar FPS ni pasar por Canvas2D)
  if (hasCompanyLogo && options.companyLogo?.filePath) {
    const logoIdx = nextInputIdx++;
    extraInputs.push(
      '-loop',
      '1',
      '-t',
      totalTargetDuration.toFixed(3),
      '-i',
      options.companyLogo.filePath
    );
    const logoOutLabel = hasMotionOverlay || assPath ? '[v_logo_layer]' : '[v_out]';
    const sizeRatio = Math.max(
      0.08,
      Math.min(0.28, (options.companyLogo.sizePct || 14) / 100)
    );
    const logoW = Math.max(48, Math.round((targetW * sizeRatio) / 2) * 2);
    const opacity = Math.max(
      0.05,
      Math.min(1, (options.companyLogo.opacityPct ?? 92) / 100)
    ).toFixed(2);
    const isVertical = options.aspectRatio === '9:16';
    const marginX = Math.round(targetW * (isVertical ? 0.045 : 0.03));
    const marginTop = Math.round(targetH * (isVertical ? 0.035 : 0.04));
    const marginBottom = Math.round(targetH * (isVertical ? 0.24 : 0.14));
    const corner = options.companyLogo.corner;
    const ox =
      corner === 'top-right' || corner === 'bottom-right'
        ? `W-w-${marginX}`
        : String(marginX);
    const oy =
      corner === 'bottom-left' || corner === 'bottom-right'
        ? `H-h-${marginBottom}`
        : String(marginTop);

    let enableExpr = '';
    if (options.companyLogo.visibility === 'intro-outro') {
      const introEnd = Math.min(3.5, totalTargetDuration * 0.22).toFixed(2);
      const outroStart = Math.max(
        0,
        totalTargetDuration - Math.min(4.0, totalTargetDuration * 0.25)
      ).toFixed(2);
      enableExpr = `:enable='between(t,0,${introEnd})+gte(t,${outroStart})'`;
    } else if (options.companyLogo.visibility === 'outro-only') {
      const outroStart = Math.max(
        0,
        totalTargetDuration - Math.min(4.0, totalTargetDuration * 0.25)
      ).toFixed(2);
      enableExpr = `:enable='gte(t,${outroStart})'`;
    }

    const backdropPad =
      options.companyLogo.backdrop === 'light-pill'
        ? ',pad=iw+24:ih+16:12:8:color=#FFFFFF@0.88'
        : options.companyLogo.backdrop === 'dark-pill'
          ? ',pad=iw+24:ih+16:12:8:color=#0D0B14@0.74'
          : '';

    filterParts.push(
      `[${logoIdx}:v]scale=${logoW}:-1:flags=lanczos,format=rgba${backdropPad},colorchannelmixer=aa=${opacity}[v_logo_rgba]`
    );
    filterParts.push(
      `${currentVideoLabel}[v_logo_rgba]overlay=x=${ox}:y=${oy}:eof_action=pass${enableExpr}${logoOutLabel}`
    );
    currentVideoLabel = logoOutLabel;
  }

  // Capa auxiliar legacy opcional
  if (hasMotionOverlay && options.motionOverlayPath) {
    const overlayIdx = nextInputIdx++;
    extraInputs.push('-i', options.motionOverlayPath);
    const overlayOutLabel = assPath ? '[v_motion]' : '[v_out]';
    filterParts.push(
      `[${overlayIdx}:v]scale=${targetW}:${targetH}:flags=lanczos[v_ovr]`
    );
    filterParts.push(
      `${currentVideoLabel}[v_ovr]overlay=0:0:eof_action=pass${overlayOutLabel}`
    );
    currentVideoLabel = overlayOutLabel;
  }

  // CAPA 4: Subtítulos dinámicos en zona segura
  if (assPath) {
    const escapedAss = escapeAssFilterPath(assPath);
    filterParts.push(`${currentVideoLabel}ass='${escapedAss}'[v_out]`);
  }

  const musicConfig = options.backgroundMusic;
  const musicPath =
    musicConfig?.filePath && fs.existsSync(musicConfig.filePath)
      ? musicConfig.filePath
      : null;
  const musicVolumePct = Math.max(0, Math.min(100, musicConfig?.volumePct ?? 0));
  const hasMusic = Boolean(musicPath && musicVolumePct > 0);

  const sfxGain = SFX_GAIN_BY_INTENSITY[options.sfxIntensity];

  const mixInputs: string[] = [];

  if (metadata.hasAudio) {
    const voiceChain = buildAudioEnhanceFilterChain(
      options.audioEnhance ?? 'clean-voice'
    );
    filterParts.push(`[a_concat]${voiceChain}[a_voice_clean]`);

    if (hasMusic && musicConfig?.autoDucking) {
      filterParts.push('[a_voice_clean]asplit=2[a_voice_mix][a_voice_sc]');
      mixInputs.push('[a_voice_mix]');
    } else {
      mixInputs.push('[a_voice_clean]');
    }
  }

  if (hasMusic && musicPath && musicConfig) {
    const musicIdx = nextInputIdx++;
    let startOffset = Math.max(0, musicConfig.startOffsetSeconds || 0);
    if (startOffset > 0) {
      try {
        const musicMeta = await probeVideo(tools.ffprobe, musicPath);
        if (musicMeta.durationSeconds > 0 && startOffset >= musicMeta.durationSeconds) {
          startOffset = startOffset % musicMeta.durationSeconds;
        }
      } catch {
        // Keep raw offset if music probe fails
      }
    }
    extraInputs.push('-stream_loop', '-1');
    if (startOffset > 0) {
      extraInputs.push('-ss', startOffset.toFixed(2));
    }
    extraInputs.push('-i', musicPath);

    const fadeIn = Math.max(0, Math.min(3, musicConfig.fadeInSeconds ?? 0.8));
    const fadeOut = Math.max(0, Math.min(4, musicConfig.fadeOutSeconds ?? 1.5));
    const fadeOutStart = Math.max(0, totalTargetDuration - fadeOut).toFixed(3);
    const musicGain = Math.max(0.01, Math.min(0.85, musicVolumePct / 100)).toFixed(3);

    filterParts.push(
      `[${musicIdx}:a]atrim=0:${totalTargetDuration.toFixed(
        3
      )},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,afade=t=in:st=0:d=${fadeIn.toFixed(
        2
      )},afade=t=out:st=${fadeOutStart}:d=${fadeOut.toFixed(2)},volume=${musicGain}[a_music_bed]`
    );

    if (metadata.hasAudio && musicConfig.autoDucking) {
      filterParts.push(
        '[a_music_bed][a_voice_sc]sidechaincompress=threshold=0.03:ratio=5:attack=25:release=300[a_music_ready]'
      );
      mixInputs.push('[a_music_ready]');
    } else {
      mixInputs.push('[a_music_bed]');
    }
  }

  // Multi-SFX cues (entradas de tarjetas virales + pop sutil de cortes)
  if (tools.sfxDir && sfxGain > 0 && metadata.hasAudio) {
    const sfxCues: Array<{ type: Exclude<MotionSfxType, 'none'>; delayMs: number }> = [];

    for (const card of remappedViralCards) {
      if (sfxCues.length >= 12) break;
      const type: Exclude<MotionSfxType, 'none'> =
        card.template === 'metric_hero' || card.template === 'step_list'
          ? 'pop'
          : 'whoosh';
      sfxCues.push({
        type,
        delayMs: Math.max(40, Math.round(card.start_sec * 1000))
      });
    }

    for (const scene of remappedMotionScenes) {
      if (scene.sfx && scene.sfx !== 'none' && sfxCues.length < 14) {
        sfxCues.push({
          type: scene.sfx,
          delayMs: Math.max(40, Math.round(scene.start * 1000))
        });
      }
    }

    // Add jump-cut pop SFX where no scene SFX overlaps nearby
    if (segments.length > 1) {
      let accSeconds = 0;
      let cutPopsAdded = 0;
      for (let i = 0; i < segments.length - 1 && cutPopsAdded < 6; i++) {
        accSeconds += segments[i].duration;
        const ms = Math.max(40, Math.round(accSeconds * 1000));
        const hasNearby = sfxCues.some((c) => Math.abs(c.delayMs - ms) < 600);
        if (!hasNearby && sfxCues.length < 16) {
          sfxCues.push({ type: 'pop', delayMs: ms });
          cutPopsAdded++;
        }
      }
    }

    const groupedByType = new Map<Exclude<MotionSfxType, 'none'>, number[]>();
    for (const cue of sfxCues) {
      const wavPath = path.join(tools.sfxDir, `${cue.type}.wav`);
      if (!fs.existsSync(wavPath)) {
        continue;
      }
      const list = groupedByType.get(cue.type) ?? [];
      list.push(cue.delayMs);
      groupedByType.set(cue.type, list);
    }

    let sfxGlobalCounter = 0;
    for (const [sfxType, delays] of groupedByType.entries()) {
      const wavPath = path.join(tools.sfxDir, `${sfxType}.wav`);
      const sfxIdx = nextInputIdx++;
      extraInputs.push('-i', wavPath);

      if (delays.length === 1) {
        const label = `[sfx${sfxGlobalCounter++}]`;
        filterParts.push(
          `[${sfxIdx}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${delays[0]}|${delays[0]},volume=${sfxGain}${label}`
        );
        mixInputs.push(label);
      } else {
        const splitLabels = delays.map(
          (_, branchIdx) => `[sp_${sfxType}_${branchIdx}]`
        );
        filterParts.push(
          `[${sfxIdx}:a]asplit=${delays.length}${splitLabels.join('')}`
        );
        delays.forEach((delayMs, branchIdx) => {
          const outLabel = `[sfx${sfxGlobalCounter++}]`;
          filterParts.push(
            `${splitLabels[branchIdx]}aresample=48000,aformat=channel_layouts=stereo,adelay=${delayMs}|${delayMs},volume=${sfxGain}${outLabel}`
          );
          mixInputs.push(outLabel);
        });
      }
    }
  }

  const hasAnyOutputAudio = mixInputs.length > 0;
  if (mixInputs.length === 1) {
    filterParts.push(`${mixInputs[0]}alimiter=limit=0.95[a_out]`);
  } else if (mixInputs.length > 1) {
    filterParts.push(
      `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:normalize=0,alimiter=limit=0.95[a_out]`
    );
  }

  const isFastQuality = options.exportQuality === 'fast';
  if (isFastQuality) {
    const fastW = options.aspectRatio === '9:16' ? 720 : 1280;
    const fastH = options.aspectRatio === '9:16' ? 1280 : 720;
    // Rename final [v_out] producer to [v_q_in] then scale cleanly to [v_out]
    for (let i = filterParts.length - 1; i >= 0; i--) {
      if (filterParts[i].endsWith('[v_out]')) {
        filterParts[i] = `${filterParts[i].slice(0, -'[v_out]'.length)}[v_q_in]`;
        filterParts.push(`[v_q_in]scale=${fastW}:${fastH}:flags=lanczos[v_out]`);
        break;
      }
    }
  }

  fs.mkdirSync(path.dirname(options.outputPath), { recursive: true });
  const tempOutPath = `${options.outputPath}.tmp.mp4`;
  if (fs.existsSync(tempOutPath)) {
    fs.unlinkSync(tempOutPath);
  }

  onProgress(16, 'Renderizando video MP4 con audio, música y gráficos…');

  const ffmpegArgs = [
    '-y',
    '-hide_banner',
    '-i',
    effectiveInputPath,
    ...extraInputs,
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[v_out]',
    ...(hasAnyOutputAudio ? ['-map', '[a_out]'] : ['-an']),
    '-c:v',
    'libx264',
    '-preset',
    isFastQuality ? 'superfast' : 'veryfast',
    '-crf',
    isFastQuality ? '24' : '19',
    '-pix_fmt',
    'yuv420p',
    ...(hasAnyOutputAudio
      ? ['-c:a', 'aac', '-b:a', isFastQuality ? '128k' : '192k']
      : []),
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    tempOutPath
  ];

  let lastReportedPct = 16;
  let lastReportTimestamp = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('TASK_CANCELLED'));
        return;
      }

      const proc = spawn(tools.ffmpeg!, ffmpegArgs, {
        stdio: ['ignore', 'pipe', 'pipe']
      });

      let stderrTail = '';
      proc.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf-8')).slice(-800);
      });

      proc.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf-8');
        for (const line of text.split(/\r?\n/)) {
          if (line.startsWith('out_time_us=')) {
            const us = Number.parseInt(line.slice('out_time_us='.length), 10);
            if (Number.isFinite(us) && us > 0) {
              const sec = us / 1_000_000;
              const pct = Math.min(
                98,
                Math.max(16, 16 + Math.round((sec / totalTargetDuration) * 82))
              );
              const now = Date.now();
              if (pct > lastReportedPct && now - lastReportTimestamp >= 200) {
                lastReportedPct = pct;
                lastReportTimestamp = now;
                onProgress(pct, `Exportando MP4 (${pct}%)…`);
              }
            }
          }
        }
      });

      const onAbort = () => {
        proc.kill('SIGTERM');
        reject(new Error('TASK_CANCELLED'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      proc.on('error', (err) => {
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });

      proc.on('close', (code) => {
        signal?.removeEventListener('abort', onAbort);
        if (code === 0 && fs.existsSync(tempOutPath)) {
          resolve();
        } else {
          reject(
            new Error(
              `FFmpeg falló al exportar (código ${code}): ${stderrTail.slice(-260)}`
            )
          );
        }
      });
    });

    safeReplaceFile(tempOutPath, options.outputPath);

    const stat = fs.statSync(options.outputPath);
    onProgress(100, '¡Video MP4 exportado con éxito!');

    return {
      outputPath: options.outputPath,
      durationSeconds: Number(totalTargetDuration.toFixed(2)),
      sizeBytes: stat.size
    };
  } catch (err) {
    if (fs.existsSync(tempOutPath)) {
      try {
        fs.unlinkSync(tempOutPath);
      } catch {
        // ignore cleanup error
      }
    }
    throw err;
  } finally {
    for (const tmp of [
      assPath,
      options.motionOverlayPath,
      options.cardsOverlayPath,
      options.subjectCutoutPath
    ]) {
      if (tmp && fs.existsSync(tmp)) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          // ignore cleanup error
        }
      }
    }
  }
}
