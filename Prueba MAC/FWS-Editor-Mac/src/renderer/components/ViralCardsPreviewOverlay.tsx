import { useEffect, useRef, useState, type CSSProperties, type FC } from 'react';
import type {
  AspectRatio,
  ViralCardItem,
  ViralCardPresetStyle,
  ViralCardsConfig
} from '@engine/types';

interface ViralCardsPreviewOverlayProps {
  viralCards: ViralCardsConfig;
  aspectRatio: AspectRatio;
  currentTime: number;
}

const THEME_STYLES: Record<
  ViralCardPresetStyle,
  {
    cardBg: string;
    cardBorder: string;
    cardShadow: string;
    cardRadius: string;
    cardBlur: string;
    textPrimary: string;
    textSecondary: string;
    accent: string;
    accentPop: string;
    fontDisplay: string;
    vsBoxBg: string;
    vsBoxBorder: string;
    trackBg: string;
  }
> = {
  'cyber-glass': {
    cardBg: 'rgba(15, 11, 30, 0.82)',
    cardBorder: '1px solid rgba(168, 85, 247, 0.48)',
    cardShadow: '0 26px 54px rgba(0, 0, 0, 0.52), 0 0 28px rgba(56, 189, 248, 0.14)',
    cardRadius: '22px',
    cardBlur: 'blur(20px)',
    textPrimary: '#F8FAFC',
    textSecondary: '#C4B5FD',
    accent: '#9333EA',
    accentPop: '#38BDF8',
    fontDisplay: '"Plus Jakarta Sans Variable", "Inter", sans-serif',
    vsBoxBg: 'rgba(255, 255, 255, 0.04)',
    vsBoxBorder: '1px solid rgba(255, 255, 255, 0.1)',
    trackBg: 'rgba(255, 255, 255, 0.12)'
  },
  'editorial-vox': {
    cardBg: 'rgba(18, 13, 29, 0.94)',
    cardBorder: '1.5px solid rgba(168, 85, 247, 0.65)',
    cardShadow: '0 24px 48px rgba(0, 0, 0, 0.56), 6px 6px 0px rgba(126, 34, 206, 0.65)',
    cardRadius: '12px',
    cardBlur: 'blur(8px)',
    textPrimary: '#F8FAFC',
    textSecondary: '#C4B5FD',
    accent: '#A855F7',
    accentPop: '#FACC15',
    fontDisplay: 'Georgia, "Times New Roman", serif',
    vsBoxBg: 'rgba(255, 255, 255, 0.04)',
    vsBoxBorder: '1px solid rgba(255, 255, 255, 0.1)',
    trackBg: 'rgba(255, 255, 255, 0.12)'
  },
  'tactile-paper': {
    cardBg: 'rgba(248, 245, 255, 0.96)',
    cardBorder: '1px solid rgba(91, 33, 182, 0.18)',
    cardShadow: '0 22px 44px rgba(15, 10, 30, 0.32)',
    cardRadius: '12px',
    cardBlur: 'blur(6px)',
    textPrimary: '#1E1035',
    textSecondary: '#5B21B6',
    accent: '#7C3AED',
    accentPop: '#EC4899',
    fontDisplay: 'Consolas, "Space Mono", monospace',
    vsBoxBg: 'rgba(124, 58, 237, 0.06)',
    vsBoxBorder: '1px solid rgba(88, 28, 135, 0.16)',
    trackBg: 'rgba(91, 33, 182, 0.12)'
  },
  'minimal-pro': {
    cardBg: 'rgba(10, 7, 20, 0.68)',
    cardBorder: '1px solid rgba(255, 255, 255, 0.18)',
    cardShadow: '0 20px 44px rgba(0, 0, 0, 0.42)',
    cardRadius: '26px',
    cardBlur: 'blur(18px)',
    textPrimary: '#F8FAFC',
    textSecondary: '#DDD6FE',
    accent: '#C084FC',
    accentPop: '#F472B6',
    fontDisplay: '"Plus Jakarta Sans Variable", "Inter", sans-serif',
    vsBoxBg: 'rgba(255, 255, 255, 0.04)',
    vsBoxBorder: '1px solid rgba(255, 255, 255, 0.1)',
    trackBg: 'rgba(255, 255, 255, 0.12)'
  }
};

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function easeOutExpo(t: number): number {
  const p = clamp01(t);
  return p === 1 ? 1 : 1 - Math.pow(2, -10 * p);
}

function easeOutCubic(t: number): number {
  const p = clamp01(t);
  return 1 - Math.pow(1 - p, 3);
}

function easeInCubic(t: number): number {
  const p = clamp01(t);
  return p * p * p;
}

function easeOutBack(t: number, overshoot = 1.3): number {
  const p = clamp01(t) - 1;
  return p * p * ((overshoot + 1) * p + overshoot) + 1;
}

function interpolatePolylinePoint(
  coords: Array<{ x: number; y: number }>,
  progress: number
): { x: number; y: number } {
  if (coords.length === 0) return { x: 10, y: 120 };
  if (coords.length === 1 || progress <= 0) return coords[0];
  if (progress >= 1) return coords[coords.length - 1];
  let total = 0;
  const segLens: number[] = [];
  for (let i = 1; i < coords.length; i++) {
    const len = Math.hypot(
      coords[i].x - coords[i - 1].x,
      coords[i].y - coords[i - 1].y
    );
    segLens.push(len);
    total += len;
  }
  if (total <= 0) return coords[0];
  let dist = total * progress;
  for (let i = 0; i < segLens.length; i++) {
    if (dist <= segLens[i] || i === segLens.length - 1) {
      const frac = segLens[i] > 0 ? clamp01(dist / segLens[i]) : 1;
      return {
        x: coords[i].x + (coords[i + 1].x - coords[i].x) * frac,
        y: coords[i].y + (coords[i + 1].y - coords[i].y) * frac
      };
    }
    dist -= segLens[i];
  }
  return coords[coords.length - 1];
}

function renderCardContent(
  card: ViralCardItem,
  elapsed: number,
  theme: (typeof THEME_STYLES)[ViralCardPresetStyle]
) {
  if (card.template === 'metric_hero') {
    const val = Math.round((card.data.value || 0) * easeOutExpo(elapsed / 1.0));
    const barP = easeOutExpo((elapsed - 0.08) / 0.85);
    return (
      <>
        <div
          style={{
            fontSize: '16px',
            fontWeight: 800,
            letterSpacing: '0.14em',
            textTransform: 'uppercase',
            color: theme.accentPop,
            marginBottom: '10px'
          }}
        >
          {card.data.eyebrow}
        </div>
        <div
          style={{
            fontFamily: theme.fontDisplay,
            fontSize: '86px',
            fontWeight: 800,
            letterSpacing: '-0.03em',
            fontVariantNumeric: 'tabular-nums',
            lineHeight: 0.98,
            color: theme.textPrimary,
            marginBottom: '12px'
          }}
        >
          {card.data.prefix ?? ''}
          {val}
          {card.data.suffix ?? ''}
        </div>
        <div
          style={{
            width: '100%',
            height: '5px',
            borderRadius: '99px',
            background: theme.trackBg,
            overflow: 'hidden',
            marginBottom: '12px'
          }}
        >
          <div
            style={{
              width: '100%',
              height: '100%',
              borderRadius: '99px',
              background: `linear-gradient(90deg, ${theme.accent}, ${theme.accentPop})`,
              transformOrigin: 'left center',
              transform: `scaleX(${barP})`
            }}
          />
        </div>
        <div style={{ fontSize: '22px', fontWeight: 500, color: theme.textSecondary }}>
          {card.data.caption}
        </div>
      </>
    );
  }

  if (card.template === 'trend_chart') {
    const pts =
      card.data.points.length >= 2 ? card.data.points : [12, 34, 65, 95];
    const max = Math.max(...pts);
    const min = Math.min(...pts);
    const coords = pts.map((p, i) => ({
      x: (i / (pts.length - 1)) * 360 + 10,
      y: 132 - ((p - min) / (max - min || 1)) * 102
    }));
    let totalLen = 0;
    for (let i = 1; i < coords.length; i++) {
      totalLen += Math.hypot(
        coords[i].x - coords[i - 1].x,
        coords[i].y - coords[i - 1].y
      );
    }
    const len = Math.max(1, totalLen);
    const drawProgress =
      elapsed <= 0.16 ? 0 : easeOutCubic((elapsed - 0.16) / 1.15);
    const pointsAttr = coords
      .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
      .join(' ');
    const areaAttr = `10,145 ${pointsAttr} 370,145`;
    const dot = interpolatePolylinePoint(coords, drawProgress);
    const gradId = `trendGrad-${card.id}`;

    return (
      <>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'baseline',
            gap: '12px',
            marginBottom: '16px'
          }}
        >
          <div style={{ fontSize: '23px', fontWeight: 700 }}>{card.data.title}</div>
          <div
            style={{
              fontSize: '28px',
              fontWeight: 800,
              fontVariantNumeric: 'tabular-nums',
              color: theme.accentPop
            }}
          >
            {card.data.highlight_value}
          </div>
        </div>
        <svg
          viewBox="0 0 380 150"
          style={{ width: '100%', height: '150px', overflow: 'visible', display: 'block' }}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={theme.accentPop} stopOpacity={0.34} />
              <stop offset="100%" stopColor={theme.accentPop} stopOpacity={0} />
            </linearGradient>
          </defs>
          <polygon
            fill={`url(#${gradId})`}
            points={areaAttr}
            style={{ opacity: drawProgress * 0.95 }}
          />
          <polyline
            fill="none"
            stroke={theme.accentPop}
            strokeWidth={5.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={len}
            strokeDashoffset={len * (1 - drawProgress)}
            points={pointsAttr}
          />
          {elapsed > 0.16 && (
            <circle
              r={7}
              fill="#FFFFFF"
              stroke={theme.accentPop}
              strokeWidth={3.5}
              cx={dot.x}
              cy={dot.y}
            />
          )}
        </svg>
        {card.data.labels && card.data.labels.length > 0 && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              marginTop: '8px',
              fontSize: '14px',
              fontWeight: 600,
              color: theme.textSecondary,
              opacity: 0.88
            }}
          >
            {card.data.labels.slice(0, 6).map((lbl, idx) => (
              <span key={`${lbl}-${idx}`}>{lbl}</span>
            ))}
          </div>
        )}
      </>
    );
  }

  if (card.template === 'vs_split') {
    const leftWinner = card.data.winner === 'left';
    const rightWinner = card.data.winner === 'right';
    const animBox = (delay: number) => {
      const local = clamp01((elapsed - delay) / 0.34);
      const pB = easeOutBack(local, 1.25);
      return {
        opacity: local,
        transform: `scale(${0.88 + 0.12 * pB})`
      };
    };
    return (
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr auto 1fr',
          alignItems: 'stretch',
          gap: '16px',
          textAlign: 'center'
        }}
      >
        <div
          style={{
            padding: '20px 18px',
            borderRadius: '16px',
            background: leftWinner ? 'rgba(168, 85, 247, 0.16)' : theme.vsBoxBg,
            border: leftWinner ? `1px solid ${theme.accentPop}` : theme.vsBoxBorder,
            ...animBox(0.04)
          }}
        >
          {leftWinner && (
            <div
              style={{
                display: 'inline-block',
                marginBottom: '6px',
                padding: '2px 9px',
                borderRadius: '99px',
                background: theme.accentPop,
                color: '#0D0B14',
                fontSize: '12px',
                fontWeight: 800
              }}
            >
              ✓ Mejor
            </div>
          )}
          <div style={{ fontSize: '24px', fontWeight: 800, marginBottom: '6px' }}>
            {card.data.left_label}
          </div>
          <div style={{ fontSize: '18px', color: theme.textSecondary }}>
            {card.data.left_sub}
          </div>
        </div>
        <div
          style={{
            alignSelf: 'center',
            background: theme.accent,
            color: '#fff',
            fontWeight: 800,
            padding: '10px 15px',
            borderRadius: '99px',
            fontSize: '18px',
            ...animBox(0.14)
          }}
        >
          VS
        </div>
        <div
          style={{
            padding: '20px 18px',
            borderRadius: '16px',
            background: rightWinner ? 'rgba(168, 85, 247, 0.16)' : theme.vsBoxBg,
            border: rightWinner ? `1px solid ${theme.accentPop}` : theme.vsBoxBorder,
            ...animBox(0.22)
          }}
        >
          {rightWinner && (
            <div
              style={{
                display: 'inline-block',
                marginBottom: '6px',
                padding: '2px 9px',
                borderRadius: '99px',
                background: theme.accentPop,
                color: '#0D0B14',
                fontSize: '12px',
                fontWeight: 800
              }}
            >
              ✓ Mejor
            </div>
          )}
          <div style={{ fontSize: '24px', fontWeight: 800, marginBottom: '6px' }}>
            {card.data.right_label}
          </div>
          <div style={{ fontSize: '18px', color: theme.textSecondary }}>
            {card.data.right_sub}
          </div>
        </div>
      </div>
    );
  }

  if (card.template === 'step_list') {
    return (
      <>
        <div style={{ fontSize: '24px', fontWeight: 800, marginBottom: '16px' }}>
          {card.data.title}
        </div>
        {card.data.items.slice(0, 4).map((it, idx) => {
          const delay = typeof it.at_offset === 'number' ? it.at_offset : idx * 0.4;
          const localT = elapsed - delay;
          const pLin = clamp01(localT / 0.4);
          const pBack = localT <= 0 ? 0 : easeOutBack(pLin, 1.3);
          return (
            <div
              key={`${idx}-${it.text}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '14px',
                padding: '13px 16px',
                marginBottom: idx === card.data.items.length - 1 ? 0 : '10px',
                borderRadius: '14px',
                background: 'rgba(168, 85, 247, 0.11)',
                borderLeft: `4px solid ${theme.accentPop}`,
                fontSize: '20px',
                fontWeight: 600,
                opacity: localT <= 0 ? 0 : pLin,
                transform: `translateX(${localT <= 0 ? -16 : -16 * (1 - pBack)}px)`
              }}
            >
              <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 800, color: theme.accentPop }}>
                {`0${idx + 1}`}
              </span>
              <span>{it.text}</span>
            </div>
          );
        })}
      </>
    );
  }

  const barScale = easeOutExpo((elapsed - 0.08) / 0.55);
  return (
    <div style={{ display: 'flex', gap: '18px', alignItems: 'stretch' }}>
      <div
        style={{
          width: '5px',
          flexShrink: 0,
          borderRadius: '99px',
          background: `linear-gradient(180deg, ${theme.accentPop}, ${theme.accent})`,
          transformOrigin: 'top center',
          transform: `scaleY(${barScale})`
        }}
      />
      <div style={{ minWidth: 0, flex: 1 }}>
        <div
          style={{
            fontSize: '16px',
            fontWeight: 800,
            letterSpacing: '0.14em',
            textTransform: 'uppercase',
            color: theme.accentPop,
            marginBottom: '10px'
          }}
        >
          {card.data.tag}
        </div>
        <div
          style={{
            fontFamily: theme.fontDisplay,
            fontSize: '32px',
            fontWeight: 800,
            letterSpacing: '-0.02em',
            lineHeight: 1.18,
            marginBottom: '10px'
          }}
        >
          {card.data.headline}
        </div>
        <div style={{ fontSize: '20px', lineHeight: 1.38, color: theme.textSecondary }}>
          {card.data.body}
        </div>
      </div>
    </div>
  );
}

export const ViralCardsPreviewOverlay: FC<ViralCardsPreviewOverlayProps> = ({
  viralCards,
  aspectRatio,
  currentTime
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.25);

  const logicalW = aspectRatio === '9:16' ? 1080 : 1920;
  const logicalH = aspectRatio === '9:16' ? 1920 : 1080;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const updateScale = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) {
        setScale(rect.width / logicalW);
      }
    };
    updateScale();

    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(updateScale);
      obs.observe(el);
      return () => obs.disconnect();
    }
    return undefined;
  }, [logicalW]);

  if (!viralCards.enabled || viralCards.cards.length === 0) {
    return null;
  }

  const activeCard = viralCards.cards.find(
    (c) => currentTime >= c.start_sec && currentTime <= c.start_sec + c.duration_sec
  );

  if (!activeCard) {
    return <div ref={hostRef} className="pointer-events-none absolute inset-0 z-20" />;
  }

  const theme = THEME_STYLES[viralCards.presetStyle] ?? THEME_STYLES['cyber-glass'];
  const elapsed = Math.max(0, currentTime - activeCard.start_sec);
  const durationSec = Math.max(1.5, activeCard.duration_sec || 3.0);
  const exitStart = Math.max(1.1, durationSec - 0.36);

  let opacity = 1;
  let translateY = 0;
  let cardScale = 1;
  let blurPx = 0;
  if (elapsed < 0.48) {
    const pExp = easeOutExpo(elapsed / 0.48);
    opacity = clamp01(elapsed / 0.24);
    translateY = 26 * (1 - pExp);
    cardScale = 0.94 + 0.06 * pExp;
    blurPx = elapsed < 0.28 ? 6 * (1 - clamp01(elapsed / 0.28)) : 0;
  } else if (elapsed >= exitStart) {
    const pExit = easeInCubic((elapsed - exitStart) / 0.36);
    opacity = Math.max(0, 1 - pExit);
    translateY = -18 * pExit;
    cardScale = 1 - 0.04 * pExit;
    blurPx = 4 * pExit;
  }

  const isVertical = aspectRatio === '9:16';
  const posStyle: CSSProperties =
    activeCard.position === 'left'
      ? {
          left: isVertical ? '56px' : '72px',
          top: isVertical ? '156px' : '76px',
          width: isVertical ? '470px' : '520px'
        }
      : activeCard.position === 'right'
        ? {
            right: isVertical ? '56px' : '72px',
            top: isVertical ? '156px' : '76px',
            width: isVertical ? '470px' : '520px'
          }
        : {
            left: isVertical ? '90px' : '360px',
            top: isVertical ? '136px' : '64px',
            width: isVertical ? '900px' : '1200px'
          };

  const sheenProg = clamp01((elapsed - 0.18) / 0.78);

  return (
    <div
      ref={hostRef}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
    >
      <div
        style={{
          width: `${logicalW}px`,
          height: `${logicalH}px`,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
          position: 'relative',
          color: theme.textPrimary,
          fontFamily: '"Plus Jakarta Sans Variable", "Inter", sans-serif'
        }}
      >
        <div
          style={{
            position: 'absolute',
            ...posStyle,
            background: theme.cardBg,
            border: theme.cardBorder,
            boxShadow: theme.cardShadow,
            borderRadius: theme.cardRadius,
            backdropFilter: theme.cardBlur,
            WebkitBackdropFilter: theme.cardBlur,
            padding: '28px 30px',
            opacity,
            transform: `translateY(${translateY}px) scale(${cardScale})`,
            filter: blurPx > 0.15 ? `blur(${blurPx.toFixed(2)}px)` : 'none',
            wordWrap: 'break-word',
            overflowWrap: 'break-word',
            overflow: 'hidden'
          }}
        >
          {elapsed >= 0.18 && elapsed <= 0.96 && (
            <div
              style={{
                position: 'absolute',
                top: 0,
                bottom: 0,
                width: '42%',
                left: `${-50 + sheenProg * 195}%`,
                background:
                  'linear-gradient(105deg, transparent 0%, rgba(255, 255, 255, 0.14) 50%, transparent 100%)',
                pointerEvents: 'none'
              }}
            />
          )}
          {renderCardContent(activeCard, elapsed, theme)}
        </div>
      </div>
    </div>
  );
};
