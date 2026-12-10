import { memo, useId, useLayoutEffect, useRef, useState } from 'react'
import type { MarketQuote } from '../shared/studio'

export type IntroPhase = 'playing' | 'revealing' | 'done'

export interface KlineMorphology {
  id: string
  name: string
  wickTop: number
  wickBottom: number
  bodyTop: number
  bodyBottom: number
  bodyWidth: number
}

// Hand-curated 8-piece sculptural composition (5 bull / 3 bear -> 5 红 3 绿 under 红涨绿跌):
// Dignified upright candlesticks alternating tall solids, airy crosses, and poised gems in a serene wave.
export interface CuratedCandleSpec {
  shape: KlineMorphology
  xNorm: number         // horizontal position in stage [0..1]
  hoverYNorm: number    // tranquil resting vertical position [0..1]
  sinkDistNorm: number  // poised vertical descent distance relative to stageH
  driftX: number        // short calm outward parting dx (px, strictly short so motion never feels restless)
  driftY: number        // short calm outward parting dy (px)
  scale: number         // subtle depth hierarchy (0.91..1.16)
  sinkDelayMs: number   // gentle unhurried breathing entry
  col: 0 | 1 | 2 | 3
  row: 0 | 1
  defaultPolarity: 'bull' | 'bear'
}

export const CURATED_COMPOSITION: readonly CuratedCandleSpec[] = [
  {
    shape: { id: 'hammer', name: '锤子线', wickTop: 13, wickBottom: 84, bodyTop: 16, bodyBottom: 34, bodyWidth: 12.5 },
    xNorm: 0.185, hoverYNorm: 0.42, sinkDistNorm: 0.19, driftX: -48, driftY: -20, scale: 0.94, sinkDelayMs: 0, col: 0, row: 0, defaultPolarity: 'bull'
  },
  {
    shape: { id: 'long-pillar', name: '实体长柱', wickTop: 7, wickBottom: 81, bodyTop: 15, bodyBottom: 71, bodyWidth: 12.5 },
    xNorm: 0.272, hoverYNorm: 0.53, sinkDistNorm: 0.22, driftX: -36, driftY: 26, scale: 1.12, sinkDelayMs: 24, col: 0, row: 1, defaultPolarity: 'bear'
  },
  {
    shape: { id: 'long-doji', name: '长腿十字', wickTop: 6, wickBottom: 82, bodyTop: 42.3, bodyBottom: 45.7, bodyWidth: 13 },
    xNorm: 0.368, hoverYNorm: 0.38, sinkDistNorm: 0.17, driftX: -22, driftY: -28, scale: 0.92, sinkDelayMs: 12, col: 1, row: 0, defaultPolarity: 'bull'
  },
  {
    shape: { id: 'spinning-top', name: '纺锤线', wickTop: 9, wickBottom: 81, bodyTop: 35, bodyBottom: 53, bodyWidth: 12 },
    xNorm: 0.456, hoverYNorm: 0.50, sinkDistNorm: 0.20, driftX: -12, driftY: 32, scale: 1.06, sinkDelayMs: 36, col: 1, row: 1, defaultPolarity: 'bull'
  },
  {
    shape: { id: 'marubozu', name: '光头大实体', wickTop: 8, wickBottom: 80, bodyTop: 10, bodyBottom: 78, bodyWidth: 13 },
    xNorm: 0.546, hoverYNorm: 0.43, sinkDistNorm: 0.22, driftX: 14, driftY: -28, scale: 1.16, sinkDelayMs: 10, col: 2, row: 0, defaultPolarity: 'bull'
  },
  {
    shape: { id: 'dragonfly', name: 'T字线', wickTop: 14, wickBottom: 84, bodyTop: 15, bodyBottom: 18.4, bodyWidth: 13 },
    xNorm: 0.638, hoverYNorm: 0.55, sinkDistNorm: 0.18, driftX: 24, driftY: 28, scale: 0.91, sinkDelayMs: 42, col: 2, row: 1, defaultPolarity: 'bear'
  },
  {
    shape: { id: 'inv-hammer', name: '倒锤子', wickTop: 6, wickBottom: 79, bodyTop: 52, bodyBottom: 74, bodyWidth: 12.5 },
    xNorm: 0.728, hoverYNorm: 0.40, sinkDistNorm: 0.19, driftX: 38, driftY: -24, scale: 1.08, sinkDelayMs: 20, col: 3, row: 0, defaultPolarity: 'bull'
  },
  {
    shape: { id: 'shooting-star', name: '流星线', wickTop: 5, wickBottom: 78, bodyTop: 56, bodyBottom: 74, bodyWidth: 12.5 },
    xNorm: 0.815, hoverYNorm: 0.51, sinkDistNorm: 0.20, driftX: 48, driftY: 22, scale: 0.96, sinkDelayMs: 32, col: 3, row: 1, defaultPolarity: 'bear'
  }
] as const

export const KLINE_SHAPES: readonly KlineMorphology[] = CURATED_COMPOSITION.map(c => c.shape)

export const INTRO_TOTAL_MS = 1055
export const INTRO_REVEAL_MS = 535
export const DISPERSE_DUR_MS = 345
const FADE_IN_MS = 175

export interface FloatingCandle {
  shape: KlineMorphology
  cardIdx: number
  startX: number
  startY: number
  sinkDist: number
  driftX: number
  driftY: number
  scale: number
  sinkDelayMs: number
  sinkDurMs: number
  disperseStartMs: number
  disperseDurMs: number
  polarity: 'bull' | 'bear'
}

export interface FloatingCandleFrame {
  x: number
  y: number
  sinkProgress: number
  scale: number
  opacity: number
  driftProgress: number
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

// Pure silky ease-out curves — strictly decelerating, zero frantic snaps or mid-flight re-acceleration
function easeOutCubic(t: number): number {
  const k = 1 - clamp(t, 0, 1)
  return 1 - k * k * k
}

export function generateFloatingCandles(
  stageW: number,
  stageH: number,
  _quotes: MarketQuote[]
): FloatingCandle[] {
  const candles: FloatingCandle[] = CURATED_COMPOSITION.map(spec => {
    const cardIdx = spec.row * 4 + spec.col
    const startX = stageW * spec.xNorm
    const hoverY = stageH * spec.hoverYNorm
    const sinkDist = stageH * spec.sinkDistNorm
    const startY = hoverY - sinkDist

    // Always honor curated 5-bull / 3-bear visual harmony regardless of one-sided market days
    const polarity: 'bull' | 'bear' = spec.defaultPolarity

    // Calm outer-first parting just as vertical glide approaches peaceful stillness
    const edgeDist = Math.min(spec.col, 3 - spec.col)
    const disperseStartMs = 445 + edgeDist * 22 + spec.row * 12

    return {
      shape: spec.shape,
      cardIdx,
      startX,
      startY,
      sinkDist,
      driftX: spec.driftX,
      driftY: spec.driftY,
      scale: spec.scale,
      sinkDelayMs: Math.round(spec.sinkDelayMs * 0.85),
      sinkDurMs: 515,
      disperseStartMs,
      disperseDurMs: DISPERSE_DUR_MS,
      polarity
    }
  })

  candles.sort((a, b) => a.scale - b.scale)
  return candles
}

export function sampleFloatingCandle(candle: FloatingCandle, elapsedMs: number): FloatingCandleFrame {
  const { startX, startY, sinkDist, driftX, driftY, sinkDelayMs, sinkDurMs, disperseStartMs, disperseDurMs } = candle

  // Slightly brisker ease-out deceleration settling smoothly as parting begins
  const u = clamp((elapsedMs - sinkDelayMs) / sinkDurMs, 0, 1)
  const sinkProgress = 1 - Math.pow(1 - u, 2.75)
  const baseY = startY + sinkDist * sinkProgress

  const fadeIn = easeOutCubic(clamp((elapsedMs - sinkDelayMs) / FADE_IN_MS, 0, 1))

  // Short, restrained outward parting + brisk dissolve
  const rawV = clamp((elapsedMs - disperseStartMs) / disperseDurMs, 0, 1)
  const partEase = easeOutCubic(rawV * rawV * (2 - rawV))

  const x = startX + driftX * partEase
  const y = baseY + driftY * partEase

  const fadeOut = 1 - smoothstep(0, 0.96, rawV)
  const opacity = fadeIn * fadeOut * fadeOut

  // Gentle poise settle on entry + subtle airy breath-out expansion (1.0 -> 1.06) during dissolve
  const entryScale = 0.95 + 0.05 * easeOutCubic(u)
  const exitScale = 1 + 0.06 * partEase

  return {
    x,
    y,
    sinkProgress,
    scale: candle.scale * entryScale * exitScale,
    opacity,
    driftProgress: partEase
  }
}

// The travel box is as tall as the descent. Percentage translation follows the
// stage during resize, while the short outward drift stays in CSS pixels.
function candleKeyframes(candle: FloatingCandle) {
  const end = candle.disperseStartMs + candle.disperseDurMs
  const stops = new Set([0, candle.sinkDelayMs, candle.sinkDelayMs + FADE_IN_MS,
    candle.sinkDelayMs + candle.sinkDurMs, candle.disperseStartMs, end])
  for (let ms = 32; ms < end; ms += 32) stops.add(ms)
  return [...stops].sort((a, b) => a - b).map(ms => {
    const f = sampleFloatingCandle(candle, ms)
    const dx = (f.x - candle.startX).toFixed(3)
    const dy = (candle.driftY * f.driftProgress).toFixed(3)
    return {
      offset: ms / end,
      opacity: f.opacity,
      transform: `translate3d(${dx}px, calc(${(f.sinkProgress * 100).toFixed(3)}% + ${dy}px), 0) scale(${f.scale})`
    }
  })
}

// Subtle starry dust motes echoing the cinema-HUD atmosphere
const MOTES = [
  [12, 22, 1.1, 0.22], [21, 68, 0.9, 0.16], [29, 17, 1.3, 0.24], [38, 74, 1.0, 0.18],
  [47, 25, 1.4, 0.26], [56, 63, 1.1, 0.20], [65, 20, 1.2, 0.22], [74, 70, 0.9, 0.18],
  [84, 28, 1.3, 0.24], [18, 49, 0.85, 0.16], [51, 80, 1.1, 0.20], [79, 53, 1.0, 0.20],
  [34, 41, 0.9, 0.18], [62, 43, 1.15, 0.22], [88, 64, 0.9, 0.16]
] as const

// Subtle pearlescent reflection sweeping gently across the two central glass faces
const REFLECTION_DELAYS: Readonly<Partial<Record<string, number>>> = {
  'spinning-top': 175,
  marubozu: 240
}

export const MarketIntroOverlay = memo(function MarketIntroOverlay({
  quotes, redUp, onPhaseChange, onSkip
}: {
  quotes: MarketQuote[]
  redUp: boolean
  onPhaseChange: (phase: IntroPhase) => void
  onSkip: () => void
}) {
  const [candles] = useState(() => generateFloatingCandles(1, 1, quotes))
  const groupRef = useRef<HTMLDivElement>(null)
  const prefix = useId()

  useLayoutEffect(() => {
    const group = groupRef.current
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (!group || preference.matches) {
      onPhaseChange('done')
      return
    }
    const animations = candles.map((c, index) => group.children[index].animate(candleKeyframes(c), {
      duration: c.disperseStartMs + c.disperseDurMs, fill: 'both'
    }))
    const reveal = window.setTimeout(() => onPhaseChange('revealing'), INTRO_REVEAL_MS)
    const finish = window.setTimeout(() => onPhaseChange('done'), INTRO_TOTAL_MS)
    const reduce = () => { if (preference.matches) onPhaseChange('done') }
    preference.addEventListener('change', reduce)
    return () => {
      animations.forEach(a => a.cancel())
      window.clearTimeout(reveal)
      window.clearTimeout(finish)
      preference.removeEventListener('change', reduce)
    }
  }, [candles, onPhaseChange])

  return <div className="mkt-intro-layer" onPointerDown={onSkip} onWheel={onSkip} aria-hidden="true">
    <div className="mkt-intro-veil" />
    <div className="mkt-intro-air">
      <svg width="100%" height="100%" className="mkt-intro-dust">
        {MOTES.map(([x, y, r, op], i) => (
          <circle
            key={`${x}-${y}`}
            cx={`${x}%`}
            cy={`${y}%`}
            r={r}
            fill={i % 3 === 0 ? '#ffffff' : i % 3 === 1 ? '#ffc9cf' : '#c6ffea'}
            opacity={op}
          />
        ))}
      </svg>
    </div>
    <div ref={groupRef}>
      {candles.map(c => {
        const s = c.shape
        const gradId = `${prefix}-${s.id}`
        const bodyH = s.bodyBottom - s.bodyTop
        const reflectionDelay = REFLECTION_DELAYS[s.id]
        return <div key={s.id} className="mkt-intro-candle" data-tone={(c.polarity === 'bull') === redUp ? 'red' : 'green'}
          style={{ left: `${c.startX * 100}%`, top: `${c.startY * 100}%`, height: `${c.sinkDist * 100}%` }}>
          <svg viewBox="-26 -14 52 118" width="52" height="118">
            <defs>
              {/* Translucent smoky-glass body gradient with gentle cylindrical curvature */}
              <linearGradient id={`${gradId}-fill`} x1="0%" y1="0%" x2="100%" y2="18%">
                <stop offset="0%" stopColor="var(--glass-deep)" stopOpacity=".56" />
                <stop offset="18%" stopColor="var(--core)" stopOpacity=".52" />
                <stop offset="34%" stopColor="var(--glass-hi)" stopOpacity=".44" />
                <stop offset="58%" stopColor="var(--glass-mid)" stopOpacity=".24" />
                <stop offset="84%" stopColor="var(--glass-deep)" stopOpacity=".48" />
                <stop offset="100%" stopColor="var(--glass-hi)" stopOpacity=".50" />
              </linearGradient>
              {/* Internal luminous optical-fiber spine */}
              <linearGradient id={`${gradId}-spine`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--core)" stopOpacity=".74" />
                <stop offset="50%" stopColor="var(--edge)" stopOpacity=".26" />
                <stop offset="100%" stopColor="var(--core)" stopOpacity=".46" />
              </linearGradient>
            </defs>

            {/* Feathered outer wick halo */}
            <path
              d={`M0 ${s.wickTop}V${s.bodyTop} M0 ${s.bodyBottom}V${s.wickBottom}`}
              stroke="var(--edge)" strokeOpacity=".34" strokeWidth="3.6" strokeLinecap="round"
            />
            {/* Razor-sharp luminous inner filament wick */}
            <path
              d={`M0 ${s.wickTop}V${s.bodyTop} M0 ${s.bodyBottom}V${s.wickBottom}`}
              stroke="var(--core)" strokeOpacity=".92" strokeWidth="1.2" strokeLinecap="round"
            />

            {/* Translucent smoky glass body */}
            <rect
              x={-s.bodyWidth / 2} y={s.bodyTop} width={s.bodyWidth} height={bodyH} rx={1.6}
              fill={`url(#${gradId}-fill)`}
            />

            {/* Subtle internal light spine for glass-prism depth */}
            {bodyH >= 10 && (
              <line
                x1={0} y1={s.bodyTop + 2.5} x2={0} y2={s.bodyBottom - 2.5}
                stroke={`url(#${gradId}-spine)`} strokeWidth="1.4" strokeLinecap="round"
              />
            )}

            {/* Crisp luminous glass-tube outline */}
            <rect
              x={-s.bodyWidth / 2} y={s.bodyTop} width={s.bodyWidth} height={bodyH} rx={1.6}
              fill="none" stroke="var(--edge)" strokeOpacity=".92" strokeWidth="1.25"
            />

            {/* Delicate top specular catchlight */}
            {bodyH >= 6 && (
              <line
                x1={-s.bodyWidth / 2 + 1.4} y1={s.bodyTop + 0.85}
                x2={s.bodyWidth / 2 - 1.4} y2={s.bodyTop + 0.85}
                stroke="var(--core)" strokeOpacity=".78" strokeWidth=".9" strokeLinecap="round"
              />
            )}
          </svg>
          {reflectionDelay !== undefined && (
            <span className="mkt-glass-face" style={{
              left: `calc(50% - ${s.bodyWidth / 2}px)`,
              top: s.bodyTop - 44,
              width: s.bodyWidth,
              height: bodyH
            }}>
              <i style={{ animationDelay: `${reflectionDelay}ms` }} />
            </span>
          )}
        </div>
      })}
    </div>
  </div>
})
