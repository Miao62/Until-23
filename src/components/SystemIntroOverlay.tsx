import { memo, useId, useLayoutEffect, useRef } from 'react'

export const SYSTEM_INTRO_TOTAL_MS = 960
export const SYSTEM_INTRO_PORTAL_START_MS = 500

export interface SystemIntroFrame {
  // Beat 1 & 2: Silicon die, 12 micro-pins, 4-channel PCB telemetry traces & inner heartbeat
  dieOpacity: number
  dieScale: number
  pinExtend: number        // 0 -> 1 -> 0 micro-pins & 4-channel PCB bus traces extend then retract cleanly
  pulseProgress: number    // 0 -> 1 telemetry heartbeat gliding inside the silicon die
  haloOpacity: number
  // Beat 3: Precision rounded-square live cutout aperture revealing SystemPage
  portalHalfPercent: number
  portalHalfPx: number
  portalRadius: number
  portalOpenFrac: number   // 0 = solid frosted silicon die, >0 = live destination-out cutout window
  rimOpacity: number
  scrimOpacity: number
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
  return t * t * (3 - 2 * t)
}

function easeOutCubic(t: number): number {
  const k = 1 - clamp(t, 0, 1)
  return 1 - k * k * k
}

function easeApertureExpand(t: number): number {
  const u = clamp(t, 0, 1)
  return Math.pow(u, 2.6)
}

export function sampleSystemIntro(elapsedMs: number): SystemIntroFrame {
  const t = clamp(elapsedMs, 0, SYSTEM_INTRO_TOTAL_MS)
  const baseHalf = 29

  // Beat 1 (0 -> 360ms): Silicon die ignites, 4-channel PCB traces & micro-pins extend, inner pulse sweeps
  const enterIn = easeOutCubic(clamp(t / 145, 0, 1))
  const pinIn = easeOutCubic(clamp((t - 45) / 215, 0, 1))
  const pinOut = 1 - smoothstep(355, 470, t)
  const pinExtend = pinIn * pinOut

  const pulseProgress = clamp((t - 70) / 290, 0, 1)

  const haloIn = smoothstep(15, 175, t)
  const haloSnap = 1 - smoothstep(390, 480, t)
  const haloOpacity = haloIn * haloSnap

  // Beat 2 (420 -> 500ms): Tactile anticipation pinch right before silicon aperture opens
  const breathe = 1 + 0.04 * smoothstep(110, 380, t)
  const pinch = 1 - 0.085 * Math.sin(Math.PI * clamp((t - 420) / 80, 0, 1))
  const dieScale = (0.76 + 0.24 * enterIn) * breathe * pinch

  // Beat 3 (500 -> 960ms): Precision rounded-square aperture sweeps cleanly past all 4 corners!
  const portalRaw = clamp((t - SYSTEM_INTRO_PORTAL_START_MS) / (SYSTEM_INTRO_TOTAL_MS - SYSTEM_INTRO_PORTAL_START_MS - 16), 0, 1)
  const portalEase = easeApertureExpand(portalRaw)
  const portalOpenFrac = smoothstep(0.01, 0.16, portalRaw)

  const preHalf = baseHalf * dieScale
  const portalHalfPercent = 56 * portalEase
  const portalHalfPx = preHalf * (1 - portalEase) + 32 * portalEase
  const portalRadius = 10 + 16 * smoothstep(0.05, 0.75, portalRaw)

  const dieOpacity = enterIn * (1 - portalOpenFrac)

  const rimIn = smoothstep(0.0, 0.12, portalRaw)
  const rimOut = 1 - smoothstep(0.66, 0.96, portalRaw)
  const rimOpacity = rimIn * rimOut

  const scrimOpacity = 1 - smoothstep(0.92, 1.0, portalRaw)

  return {
    dieOpacity,
    dieScale,
    pinExtend,
    pulseProgress,
    haloOpacity,
    portalHalfPercent,
    portalHalfPx,
    portalRadius,
    portalOpenFrac,
    rimOpacity,
    scrimOpacity
  }
}

// Keep the aperture in percentages plus CSS pixels so a resize reuses the
// current animation time and immediately projects it onto the new viewport.
function introKeyframes() {
  const offsets = [0, 45, 70, 145, 260, 355, 380, 420, 460, 470, 500, 944, 960]
  for (let t = 24; t < SYSTEM_INTRO_TOTAL_MS; t += 24) offsets.push(t)
  return [...new Set(offsets)].sort((a, b) => a - b).map(t => {
    const f = sampleSystemIntro(t)
    const inset = (center: number) => `calc(${(center - f.portalHalfPercent).toFixed(3)}% - ${f.portalHalfPx.toFixed(2)}px)`
    const edges = [inset(48), inset(50), inset(52), inset(50)].join(' ')
    const offset = t / SYSTEM_INTRO_TOTAL_MS
    return {
      page: { offset, clipPath: `inset(${edges} round ${f.portalRadius}px)`, opacity: f.portalOpenFrac },
      rim: { offset, inset: edges, borderRadius: `${f.portalRadius}px`, opacity: f.rimOpacity },
      chip: { offset, opacity: f.dieOpacity, transform: `scale(${f.dieScale})` },
      traces: { offset, opacity: f.pinExtend, strokeDashoffset: 1 - f.pinExtend },
      pulse: { offset, strokeDashoffset: 1 - f.pulseProgress },
      halo: { offset, opacity: f.haloOpacity },
      veil: { offset, opacity: f.scrimOpacity }
    }
  })
}

const keyframes = introKeyframes()
const buses = [
  { ink: 'cpu', d: 'M-31 -11h-30l-24 -24h-44' },
  { ink: 'mem', d: 'M31 -11h30l24 -24h44' },
  { ink: 'gpu', d: 'M-31 11h-30l-24 24h-44' },
  { ink: 'net', d: 'M31 11h30l24 24h44' }
]

export const SystemIntroOverlay = memo(function SystemIntroOverlay({ pageRef, onDone }: {
  pageRef: React.RefObject<HTMLDivElement | null>
  onDone: () => void
}) {
  const overlay = useRef<HTMLDivElement>(null)
  const id = useId()
  useLayoutEffect(() => {
    const root = overlay.current
    const page = pageRef.current
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (!root || !page || preference.matches) {
      onDone()
      return
    }
    const play = (el: Element, part: keyof typeof keyframes[number]) => el.animate(
      keyframes.map(frame => frame[part]), { duration: SYSTEM_INTRO_TOTAL_MS, fill: 'both' }
    )
    const reveal = play(page, 'page')
    const animations = [reveal, ...(['rim', 'chip', 'traces', 'pulse', 'halo', 'veil'] as const)
      .map(part => play(root.querySelector(`[data-part="${part}"]`)!, part))]
    reveal.onfinish = onDone
    const reduce = () => { if (preference.matches) onDone() }
    preference.addEventListener('change', reduce)
    return () => {
      reveal.onfinish = null
      animations.forEach(a => a.cancel())
      preference.removeEventListener('change', reduce)
    }
  }, [pageRef, onDone])

  return <div ref={overlay} className="sys-intro-layer" aria-hidden="true">
    <div data-part="veil" className="sys-intro-veil" />
    <div data-part="rim" className="sys-intro-rim" />
    <div className="sys-intro-chip">
      <div data-part="halo" className="sys-intro-halo" />
      <svg viewBox="-140 -70 280 140" width="280" height="140">
        <defs><linearGradient id={id} x2="100%" y2="100%">
          {buses.map(({ ink }, i) => <stop key={ink} offset={i / 3} stopColor={`var(--sys-${ink})`} />)}
        </linearGradient></defs>
        <g data-part="traces" strokeDasharray="1" fill="none" strokeLinecap="round" strokeLinejoin="round">
          {buses.map(({ ink, d }) => <path key={ink} d={d} pathLength="1" stroke={`var(--sys-${ink})`} strokeWidth="1.5" />)}
          {[-13, 0, 13].map(x => <g key={x} stroke="var(--muted)">
            <path d={`M${x} -31v-8`} pathLength="1" /><path d={`M${x} 31v8`} pathLength="1" />
          </g>)}
          <path d="M-31 0h-8" pathLength="1" stroke="var(--muted)" />
          <path d="M31 0h8" pathLength="1" stroke="var(--muted)" />
        </g>
        <g data-part="chip">
          <rect x="-29" y="-29" width="58" height="58" rx="10" fill={`url(#${id})`} fillOpacity=".18" stroke={`url(#${id})`} strokeWidth="1.6" />
          <rect x="-22" y="-22" width="44" height="44" rx="5.5" fill="none" stroke="var(--sys-cpu)" strokeOpacity=".34" />
          <path data-part="pulse" d="M-19 0h9l2 -2 3 6 3 -15 3 17 3 -7 2 1h13" pathLength="1"
            strokeDasharray="1" stroke="var(--sys-cpu)" strokeWidth="1.5" strokeLinejoin="round" fill="none" />
        </g>
      </svg>
    </div>
    <div className="sys-intro-skip" onPointerDown={onDone} onWheel={onDone} />
  </div>
})
