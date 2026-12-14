import { VIRAL_STYLE_PRESET_METADATA } from '../motion/viral-cards-generator';
import type {
  AspectRatio,
  BrandKit,
  ResolvedSubtitleStyle,
  SubtitleAppearanceConfig,
  SubtitlePreset,
  ViralCardsConfig
} from '../types';

export const DEFAULT_SUBTITLE_APPEARANCE: SubtitleAppearanceConfig = {
  useProjectPalette: true,
  paletteSource: 'auto',
  bottomPctVertical: 29,
  bottomPctHorizontal: 16,
  customActiveColor: null,
  customSecondaryColor: null
};

function normalizeHex(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  const clean = raw.trim().toUpperCase();
  return /^#[0-9A-F]{6}$/.test(clean) ? clean : null;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function pickBrightestHex(primary: string, fallback: string): string {
  const lumPrimary = relativeLuminance(primary);
  if (lumPrimary >= 0.28) {
    return primary;
  }
  const lumFallback = relativeLuminance(fallback);
  return lumFallback > lumPrimary ? fallback : primary;
}

function ensureDarkBackdropHex(candidate: string | null | undefined, fallback = '#0D0B14'): string {
  const norm = normalizeHex(candidate);
  if (!norm) {
    return fallback;
  }
  return relativeLuminance(norm) <= 0.32 ? norm : fallback;
}

export function resolveSubtitleAppearance(params: {
  preset: SubtitlePreset;
  aspectRatio: AspectRatio;
  brandKit?: BrandKit | null;
  viralCards?: Pick<ViralCardsConfig, 'enabled' | 'presetStyle'> | null;
  appearance?: Partial<SubtitleAppearanceConfig> | null;
}): ResolvedSubtitleStyle {
  const { preset, aspectRatio, brandKit, viralCards, appearance } = params;

  const merged: SubtitleAppearanceConfig = {
    ...DEFAULT_SUBTITLE_APPEARANCE,
    ...(appearance ?? {})
  };

  const bottomMarginPct =
    aspectRatio === '9:16'
      ? Math.max(12, Math.min(48, Math.round(merged.bottomPctVertical ?? 29)))
      : Math.max(8, Math.min(36, Math.round(merged.bottomPctHorizontal ?? 16)));

  const presetDefault: ResolvedSubtitleStyle = {
    activeWordColor: preset.activeWordColor,
    passedWordColor: preset.glowColor ?? '#A78BFA',
    glowColor: preset.glowColor ?? '#A78BFA',
    textColor: preset.textColor,
    capsuleBgHex: '#0D0B14',
    bottomMarginPct,
    sourceLabel: preset.name
  };

  if (!merged.useProjectPalette || merged.paletteSource === 'preset') {
    return presetDefault;
  }

  const customActive = normalizeHex(merged.customActiveColor);
  if (merged.paletteSource === 'custom' && customActive) {
    const customSec =
      normalizeHex(merged.customSecondaryColor) ??
      normalizeHex(brandKit?.accentColor) ??
      '#A78BFA';
    return {
      activeWordColor: customActive,
      passedWordColor: customSec,
      glowColor: customSec,
      textColor: preset.textColor,
      capsuleBgHex: ensureDarkBackdropHex(brandKit?.stageBgColor),
      bottomMarginPct,
      sourceLabel: 'Color propio'
    };
  }

  const viralMeta = viralCards?.presetStyle
    ? VIRAL_STYLE_PRESET_METADATA.find((m) => m.id === viralCards.presetStyle)
    : undefined;

  const isDefaultBrandKit = !brandKit || brandKit.id === 'editorial-magenta';
  const useViralStyle =
    merged.paletteSource === 'viral-style' ||
    (merged.paletteSource === 'auto' &&
      Boolean(viralCards?.enabled && viralMeta) &&
      isDefaultBrandKit);

  if (useViralStyle && viralMeta) {
    const activePop = normalizeHex(viralMeta.accentPop) ?? preset.activeWordColor;
    const secondary = normalizeHex(viralMeta.accentColor) ?? '#A78BFA';
    const rawBg = viralMeta.cardBg.startsWith('#') ? viralMeta.cardBg : '#110B20';
    return {
      activeWordColor: activePop,
      passedWordColor: secondary,
      glowColor: secondary,
      textColor: preset.textColor,
      capsuleBgHex: ensureDarkBackdropHex(rawBg),
      bottomMarginPct,
      sourceLabel: viralMeta.name
    };
  }

  if (brandKit) {
    const accent = normalizeHex(brandKit.accentColor) ?? preset.activeWordColor;
    const secondary = normalizeHex(brandKit.secondaryColor) ?? preset.activeWordColor;
    const activeColor = pickBrightestHex(accent, secondary);
    const passedColor = activeColor === accent ? secondary : accent;
    return {
      activeWordColor: activeColor,
      passedWordColor: passedColor,
      glowColor: accent,
      textColor: preset.textColor,
      capsuleBgHex: ensureDarkBackdropHex(brandKit.stageBgColor),
      bottomMarginPct,
      sourceLabel: brandKit.name || 'Kit de marca'
    };
  }

  return presetDefault;
}
