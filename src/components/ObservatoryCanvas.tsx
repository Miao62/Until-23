import { memo, useEffect, useRef } from 'react'
import type { Atmosphere } from './Dial'
import { dial, dialPoint, radians, ticks } from './dialGeometry'

type MotionState = 'hidden' | 'still' | 'live'

// Visibility and motion preference can both change while the view is mounted.
export function watchMotion(change: (state: MotionState) => void, target?: Element | null) {
  const media = window.matchMedia('(prefers-reduced-motion: reduce)')
  let visible = true
  const sync = () => change(document.hidden || !visible ? 'hidden' : media.matches ? 'still' : 'live')
  const observer = target ? new IntersectionObserver(([entry]) => {
    if (visible === entry.isIntersecting) return
    visible = entry.isIntersecting
    sync()
  }) : undefined
  if (target) observer?.observe(target)
  document.addEventListener('visibilitychange', sync)
  media.addEventListener('change', sync)
  sync()
  return () => {
    observer?.disconnect()
    document.removeEventListener('visibilitychange', sync)
    media.removeEventListener('change', sync)
  }
}

type Surface = {
  ctx: CanvasRenderingContext2D
  w: number
  h: number
  tip: string
  accent: string
  arcEnd: string
  info: string
  light: boolean
}
type Paint = (dt: number, still: boolean) => void

function mountCanvas(
  canvas: HTMLCanvasElement,
  getInterval: () => number,
  prepare: (surface: Surface) => Paint,
  pause?: () => void
) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const shell = canvas.closest<HTMLElement>('.shell') ?? document.documentElement
  let w = canvas.clientWidth, h = canvas.clientHeight, dpr = 1
  let state: MotionState = 'hidden'
  let paint: Paint | undefined
  let raf = 0, timer = 0, last = 0

  const cancel = () => {
    cancelAnimationFrame(raf)
    window.clearTimeout(timer)
    pause?.()
    last = 0
  }
  const frame = () => {
    if (!paint || state === 'hidden') return
    const now = performance.now()
    const dt = last ? Math.min((now - last) / 1000, 0.2) : 0
    last = now
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    ctx.save()
    paint(dt, state === 'still')
    ctx.restore()
    if (state === 'live') {
      const iv = getInterval()
      if (iv > 0) timer = window.setTimeout(frame, iv)
      else raf = requestAnimationFrame(frame)
    }
  }
  const refresh = () => {
    cancel()
    if (state === 'hidden' || !w || !h) return
    dpr = Math.min(2, window.devicePixelRatio || 1)
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr)
    if (canvas.width !== bw) canvas.width = bw
    if (canvas.height !== bh) canvas.height = bh
    const style = getComputedStyle(shell)
    const token = (name: string) => style.getPropertyValue(name).trim()
    paint = prepare({
      ctx, w, h,
      tip: token('--tip') || '#ffedd5',
      accent: token('--accent') || '#e8bc8e',
      arcEnd: token('--arc-end') || '#fbd5a7',
      info: token('--info') || '#6f7bf7',
      light: ['morning', 'day', 'paper'].includes(shell.dataset.skin ?? '')
    })
    frame()
  }
  const ro = new ResizeObserver(([entry]) => {
    if (w === entry.contentRect.width && h === entry.contentRect.height && dpr === Math.min(2, window.devicePixelRatio || 1)) return
    w = entry.contentRect.width
    h = entry.contentRect.height
    refresh()
  })
  ro.observe(canvas)
  const theme = new MutationObserver(refresh)
  theme.observe(shell, { attributes: true, attributeFilter: ['data-skin'] })
  const unwatch = watchMotion(next => { state = next; refresh() }, canvas)
  return () => { unwatch(); ro.disconnect(); theme.disconnect(); cancel() }
}

// Curated flanking alpine constellations (left: Cassiopeia W, right: Cygnus/Lyra kite, upper-left: small dipper arc)
// Framed cleanly around the central dial so lines never cross behind the countdown digits.
const CONSTELLATIONS: readonly {
  stars: readonly [number, number, number][] // [xFrac, yFrac, radius]
  edges: readonly [number, number][]
  cx: number
  cy: number
}[] = [
  {
    cx: 0.16, cy: 0.28,
    stars: [
      [0.06, 0.23, 1.1], [0.115, 0.32, 1.3], [0.17, 0.25, 1.0],
      [0.225, 0.35, 1.2], [0.275, 0.22, 1.05]
    ],
    edges: [[0, 1], [1, 2], [2, 3], [3, 4]]
  },
  {
    cx: 0.84, cy: 0.26,
    stars: [
      [0.73, 0.20, 1.35], [0.785, 0.29, 1.05], [0.85, 0.21, 1.15],
      [0.92, 0.29, 1.25], [0.835, 0.39, 1.0]
    ],
    edges: [[0, 1], [1, 2], [2, 3], [1, 4], [4, 3]]
  },
  {
    cx: 0.16, cy: 0.56,
    stars: [
      [0.08, 0.52, 0.95], [0.145, 0.57, 1.1], [0.215, 0.54, 1.0], [0.265, 0.61, 0.9]
    ],
    edges: [[0, 1], [1, 2], [2, 3]]
  }
]

function makeSky() {
  let seed = 232026
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const stars = Array.from({ length: 48 }, (_, i) => ({
    x: 0.025 + random() * 0.95,
    y: 0.04 + random() * 0.58,
    r: i < 6 ? 1.1 + random() * 0.38 : 0.45 + random() * 0.68,
    bright: i < 6,
    cool: i % 4 === 0,
    warm: i % 7 === 0,
    phase: random() * Math.PI * 2,
    speed: 0.24 + random() * 0.52,
    alpha: i < 6 ? 0.64 + random() * 0.24 : 0.25 + random() * 0.44
  }))
  const arcs = Array.from({ length: 7 }, (_, i) => ({
    radius: 0.16 + i * 0.12,
    angle: random() * Math.PI * 2,
    length: 0.17 + random() * 0.22
  }))
  const rain = Array.from({ length: 42 }, () => ({
    x: random(),
    y: random(),
    len: 14 + random() * 18,
    speed: 0.52 + random() * 0.38,
    alpha: 0.25 + random() * 0.45
  }))
  return { stars, arcs, rain }
}
const sky = makeSky()
const visibility = { morning: 0.62, day: 0.66, dusk: 0.84, night: 0.96, rest: 0.78 }

// Pre-bake a crisp diagonal Milky Way star-dust veil offscreen (zero per-frame allocations)
function buildMilkyWayLayer(w: number, h: number, tip: string, accent: string, info: string): HTMLCanvasElement {
  const off = document.createElement('canvas')
  off.width = Math.max(1, Math.round(w))
  off.height = Math.max(1, Math.round(h))
  const c = off.getContext('2d')
  if (!c) return off

  c.save()
  c.translate(w * 0.5, h * 0.31)
  c.rotate(-0.30)

  // Soft deep-space galactic mist band
  const broad = c.createRadialGradient(0, 0, 0, 0, 0, w * 0.56)
  broad.addColorStop(0, info)
  broad.addColorStop(0.45, accent)
  broad.addColorStop(1, 'transparent')
  c.scale(1.55, 0.22)
  c.globalAlpha = 0.13
  c.fillStyle = broad
  c.fillRect(-w, -w, w * 2, w * 2)
  c.restore()

  // Crisp micro star-dust pinpoints scattered along the diagonal galactic plane
  c.save()
  c.translate(w * 0.5, h * 0.31)
  c.rotate(-0.30)
  let seed = 88421
  const rng = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (let i = 0; i < 140; i++) {
    const px = (rng() - 0.5) * w * 1.12
    const spread = (rng() + rng() - 1) * h * 0.26 // Gaussian-like concentration near galactic core
    const pr = 0.35 + rng() * 0.65
    c.globalAlpha = 0.12 + rng() * 0.28
    c.fillStyle = i % 5 === 0 ? '#c8dcff' : i % 3 === 0 ? accent : tip
    c.beginPath()
    c.arc(px, spread, pr, 0, Math.PI * 2)
    c.fill()
  }
  c.restore()
  return off
}

export interface SkyWeather {
  rain: number
  thunder: number
  wind: number
  fire: number
}

export const StarTrailsCanvas = memo(function StarTrailsCanvas({
  atmosphere,
  weather
}: {
  atmosphere: Atmosphere
  weather?: SkyWeather
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const weatherRef = useRef<SkyWeather>({ rain: 0, thunder: 0, wind: 0, fire: 0 })
  weatherRef.current = weather ?? { rain: 0, thunder: 0, wind: 0, fire: 0 }

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const obsEl = canvas.closest<HTMLElement>('.observatory')
    let seconds = 0
    let meteorClock = 12
    let thunderCooldown = 5.5
    let thunderFlash = 0
    let thunderX = 0.72
    const drops = sky.rain.map(d => ({ ...d }))
    // Smooth hover reveal per constellation
    const constReveal = CONSTELLATIONS.map(() => 0)

    return mountCanvas(
      canvas,
      () => {
        if (weatherRef.current.rain > 0.05 || weatherRef.current.thunder > 0.05) return 0
        if (obsEl?.dataset.mx !== undefined) return 24 // silky constellation reveal while hovering sky
        return 75
      },
      ({ ctx, w, h, accent, tip, info, light }) => {
        const cx = w * 0.49, cy = -h * 0.19
        const extent = Math.hypot(Math.max(cx, w - cx), h * 0.82)
        const strength = visibility[atmosphere] * (light ? 0.72 : 1)
        const trails = sky.arcs.map(arc => {
          const r = arc.radius * extent
          const end = arc.angle + arc.length
          const path = new Path2D()
          path.arc(0, 0, r, arc.angle, end)
          const ink = ctx.createLinearGradient(
            r * Math.cos(arc.angle), r * Math.sin(arc.angle),
            r * Math.cos(end), r * Math.sin(end)
          )
          ink.addColorStop(0, 'transparent')
          ink.addColorStop(0.75, accent)
          ink.addColorStop(1, tip)
          return { path, ink }
        })

        const isNight = atmosphere === 'night' || atmosphere === 'rest'
        const milkyWay = !light ? buildMilkyWayLayer(w, h, tip, accent, info) : null
        const count = sky.stars.length
        const ribbonY = h * 0.46
        const waveGrad = ctx.createLinearGradient(0, ribbonY - 40, w, ribbonY + 30)
        waveGrad.addColorStop(0, 'transparent')
        waveGrad.addColorStop(0.28, atmosphere === 'dusk' ? accent : info)
        waveGrad.addColorStop(0.55, accent)
        waveGrad.addColorStop(0.82, atmosphere === 'dusk' ? tip : info)
        waveGrad.addColorStop(1, 'transparent')

        return (dt, still) => {
          if (!still) {
            seconds += dt
            meteorClock += dt
          }
          const wx = weatherRef.current

          // 1) Crisp pre-baked Milky Way star-dust band (visible across all dark-skin skies, strongest at dusk/night)
          if (milkyWay) {
            ctx.save()
            const mwBreath = 0.88 + 0.12 * Math.sin(seconds * 0.18)
            const mwBase = isNight ? 0.96 : atmosphere === 'dusk' ? 0.68 : 0.48
            ctx.globalAlpha = mwBase * mwBreath
            ctx.drawImage(milkyWay, 0, 0, w, h)
            ctx.restore()
          }

          // 2) Subtle atmospheric airglow ribbon undulating gracefully above the alpine ridge
          if (!light) {
            ctx.save()
            ctx.beginPath()
            ctx.moveTo(0, ribbonY)
            for (let i = 0; i <= 16; i++) {
              const x = (i / 16) * w
              const wave =
                Math.sin(i * 0.55 + seconds * 0.28) * 14 +
                Math.cos(i * 0.9 - seconds * 0.19) * 8
              ctx.lineTo(x, ribbonY + wave)
            }
            ctx.lineTo(w, h * 0.74)
            ctx.lineTo(0, h * 0.74)
            ctx.closePath()
            ctx.fillStyle = waveGrad
            ctx.globalAlpha = isNight ? 0.085 : atmosphere === 'dusk' ? 0.095 : 0.055
            ctx.fill()
            ctx.restore()
          }

          // 3) Whisper-slow rotating polar star-trail arcs
          ctx.save()
          ctx.translate(cx, cy)
          ctx.rotate(seconds * 0.012)
          ctx.lineWidth = 0.65
          ctx.globalAlpha = strength * (light ? 0.22 : 0.28)
          for (const trail of trails) {
            ctx.strokeStyle = trail.ink
            ctx.stroke(trail.path)
          }
          ctx.restore()

          // 4) Flanking astronomical constellations (always present as subtle star chart; brighten smoothly on hover)
          {
            const hasPtr = obsEl?.dataset.mx !== undefined
            const mx = hasPtr ? Number(obsEl!.dataset.mx) : -1
            const my = hasPtr ? Number(obsEl!.dataset.my) : -1

            for (let ci = 0; ci < CONSTELLATIONS.length; ci++) {
              const c = CONSTELLATIONS[ci]
              const dist = hasPtr ? Math.hypot(mx - c.cx, (my - c.cy) * 0.85) : 1
              const target = hasPtr ? Math.max(0, 1 - dist / 0.36) : 0
              constReveal[ci] += (target - constReveal[ci]) * Math.min(1, dt * 5.5 || 0.2)
              const baseLine = isNight ? 0.12 : 0.085
              const lineOp = (baseLine + constReveal[ci] * 0.30) * (light ? 0.52 : 1)

              if (lineOp > 0.015) {
                ctx.save()
                ctx.strokeStyle = accent
                ctx.lineWidth = 0.6
                ctx.globalAlpha = lineOp
                ctx.beginPath()
                for (const [a, b] of c.edges) {
                  const sa = c.stars[a], sb = c.stars[b]
                  ctx.moveTo(sa[0] * w, sa[1] * h)
                  ctx.lineTo(sb[0] * w, sb[1] * h)
                }
                ctx.stroke()
                ctx.restore()
              }

              // Constellation anchor stars
              ctx.fillStyle = light ? accent : tip
              for (let si = 0; si < c.stars.length; si++) {
                const [sx, sy, sr] = c.stars[si]
                const pulse = 0.72 + 0.28 * Math.sin(seconds * (0.45 + si * 0.12) + ci * 2 + si)
                ctx.globalAlpha = Math.min(0.95, (0.48 + constReveal[ci] * 0.45) * strength * pulse)
                ctx.beginPath()
                ctx.arc(sx * w, sy * h, sr * (1 + constReveal[ci] * 0.24), 0, Math.PI * 2)
                ctx.fill()
              }
            }
          }

          // 5) Multi-magnitude background starfield with 4-point diffraction spikes on 6 brightest stars
          for (let i = 0; i < count; i++) {
            const s = sky.stars[i]
            const sx = w * s.x, sy = h * s.y
            const pulse = 0.66 + 0.34 * Math.sin(seconds * s.speed + s.phase)
            const a = s.alpha * strength * pulse * (light ? 0.55 : 1)
            ctx.fillStyle = light ? accent : s.cool ? '#cce2ff' : s.warm ? accent : tip
            ctx.globalAlpha = a
            ctx.beginPath()
            ctx.arc(sx, sy, s.r, 0, Math.PI * 2)
            ctx.fill()
            if (s.bright && !light) {
              const arm = 3.5 + 2.6 * pulse
              ctx.strokeStyle = s.cool ? '#d8eaff' : tip
              ctx.globalAlpha = a * 0.48
              ctx.lineWidth = 0.55
              ctx.beginPath()
              ctx.moveTo(sx - arm, sy)
              ctx.lineTo(sx + arm, sy)
              ctx.moveTo(sx, sy - arm)
              ctx.lineTo(sx, sy + arm)
              ctx.stroke()
            }
          }

          // 6) Occasional graceful distant shooting star (every ~24s across dark skies)
          if (!still && !light) {
            const period = 24
            const phase = meteorClock % period
            if (phase < 1.1) {
              const p = phase / 1.1
              const ease = 1 - (1 - p) ** 2.4
              const x0 = w * 0.82, y0 = h * 0.08
              const dx = -w * 0.20, dy = h * 0.27
              const hx = x0 + dx * ease
              const hy = y0 + dy * ease
              const tx = hx - dx * 0.20
              const ty = hy - dy * 0.20
              const fade = Math.sin(Math.PI * p)
              const mGrad = ctx.createLinearGradient(tx, ty, hx, hy)
              mGrad.addColorStop(0, 'transparent')
              mGrad.addColorStop(1, tip)
              ctx.strokeStyle = mGrad
              ctx.lineWidth = 0.95
              ctx.lineCap = 'round'
              ctx.globalAlpha = fade * (isNight ? 0.68 : 0.46)
              ctx.beginPath()
              ctx.moveTo(tx, ty)
              ctx.lineTo(hx, hy)
              ctx.stroke()
            }
          }

          // 7) Live soundscape weather: distant cloud-sheet thunder & whisper-thin twilight rain
          if (!still && wx.thunder > 0.05) {
            thunderCooldown -= dt
            if (thunderCooldown <= 0) {
              thunderCooldown = 14 + Math.random() * 14
              thunderFlash = 0.42
              thunderX = 0.22 + Math.random() * 0.58
            }
            if (thunderFlash > 0) {
              thunderFlash = Math.max(0, thunderFlash - dt)
              const p = thunderFlash / 0.42
              const flicker = p > 0.65 ? Math.sin((p - 0.65) / 0.35 * Math.PI) : p * 0.72
              const g = ctx.createRadialGradient(w * thunderX, h * 0.22, 0, w * thunderX, h * 0.22, w * 0.42)
              g.addColorStop(0, tip)
              g.addColorStop(1, 'transparent')
              ctx.fillStyle = g
              ctx.globalAlpha = flicker * wx.thunder * (light ? 0.07 : 0.14)
              ctx.fillRect(0, 0, w, h)
            }
          } else {
            thunderFlash = 0
          }

          if (!still && wx.rain > 0.05) {
            const activeDrops = Math.max(8, Math.round(drops.length * wx.rain))
            const windTilt = 0.16 + wx.wind * 0.22
            ctx.strokeStyle = tip
            ctx.lineWidth = 0.65
            ctx.lineCap = 'round'
            for (let i = 0; i < activeDrops; i++) {
              const d = drops[i]
              d.y += d.speed * dt * (0.8 + wx.rain * 0.55)
              d.x -= d.speed * windTilt * dt
              if (d.y > 1.08) { d.y = -0.06; d.x = Math.random() * 1.15 }
              if (d.x < -0.08) d.x += 1.16
              const rx = d.x * w, ry = d.y * h
              ctx.globalAlpha = d.alpha * wx.rain * (light ? 0.16 : 0.24)
              ctx.beginPath()
              ctx.moveTo(rx, ry)
              ctx.lineTo(rx - d.len * windTilt, ry + d.len)
              ctx.stroke()
            }
          }
        }
      }
    )
  }, [atmosphere])

  return <canvas ref={ref} className="obs-trails-canvas" aria-hidden="true" />
})

/* ============================================================================
   DialKineticCanvas — Grand Complication Tri-Scale Horological Engine
   (Preserved intact: 60s Spring Drive + 60m inner arc + Focus arc + motes)
   ============================================================================ */

interface Mote { x: number; y: number; vx: number; vy: number; age: number; life: number }
const trailAngle = radians(19)
const tail = new Path2D()
tail.arc(0, 0, dial.orbit, -Math.PI / 2 - trailAngle, -Math.PI / 2)

// Keep the 60-second glide on the compositor. Only the 19-degree tail,
// glow and watch bead rotate, not a full dial-sized texture. The minute
// track, tick reflections and particles retain their original paint code.
function drawSweep(ctx: CanvasRenderingContext2D, trailInk: CanvasGradient, glow: CanvasGradient, tip: string, over: boolean) {
  ctx.save()
  ctx.globalAlpha = over ? 0.48 : 0.78
  ctx.strokeStyle = trailInk
  ctx.lineWidth = 0.95
  ctx.stroke(tail)
  ctx.fillStyle = glow
  ctx.fillRect(-4.5, -dial.orbit - 4.5, 9, 9)
  ctx.fillStyle = tip
  ctx.beginPath()
  ctx.arc(0, -dial.orbit, 1.1, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function sweepSprite(el: HTMLCanvasElement, scale: number, trailInk: CanvasGradient,
  glow: CanvasGradient, tip: string) {
  if (!(scale > 0) || !el.animate) return
  const brush = el.getContext('2d')
  if (!brush) return
  // The painted arc occupies [-39, 4.5] × [-124, -112] in dial coordinates.
  // Keep a little padding for antialiasing, and pivot about the actual dial center.
  const width = 52, height = 17, pivotX = 46, pivotY = 126
  const w = width * scale, h = height * scale
  const ox = pivotX * scale, oy = pivotY * scale
  // Oversample this small rotating surface to keep subpixel strokes sharp.
  const density = Math.min(4, window.devicePixelRatio * 2)
  el.width = Math.ceil(w * density)
  el.height = Math.ceil(h * density)
  Object.assign(el.style, {
    position: 'absolute', pointerEvents: 'none',
    left: 'calc(50% - ' + ox + 'px)',
    top: 'calc(50% - ' + (oy - (dial.cy - dial.height / 2) * scale) + 'px)',
    width: w + 'px', height: h + 'px', transformOrigin: ox + 'px ' + oy + 'px'
  })
  brush.scale(el.width / w, el.height / h)
  brush.translate(ox, oy)
  brush.scale(scale, scale)
  let animation: Animation | undefined, checked = 0, previous: boolean | undefined
  return {
    update(now: number, over: boolean) {
      if (over !== previous) {
        brush.clearRect(-pivotX, -pivotY, width, height)
        drawSweep(brush, trailInk, glow, tip, over)
        previous = over
      }
      if (!animation || animation.playState === 'idle') {
        el.hidden = false
        animation = el.animate([{ transform: 'rotate(0turn)' }, { transform: 'rotate(1turn)' }],
          { duration: 60000, iterations: Infinity })
        animation.currentTime = now % 60000
        checked = now
      } else if (now < checked || now - checked >= 1000) {
        // Resume and manual wall-clock changes can shift the document timeline.
        const time = Number(animation.currentTime ?? 0)
        const offset = (time % 60000 - now % 60000 + 90000) % 60000 - 30000
        if (Math.abs(offset) > 40) animation.currentTime = now % 60000
        checked = now
      }
    },
    stop() {
      el.hidden = true
      animation?.cancel()
      animation = undefined
    }
  }
}

export const DialKineticCanvas = memo(function DialKineticCanvas(props: {
  shownElapsed: number
  arriving: boolean
  over: boolean
  focusProgress?: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const sweep = useRef<HTMLCanvasElement>(null)
  const values = useRef(props)
  values.current = props

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const motes: Mote[] = []
    let emission = 0

    let sprite: ReturnType<typeof sweepSprite>
    // The minute/focus rings, tick reflections and motes share one ~60 Hz surface.
    // The second hand and opening sweep always run at native refresh rate.
    const interval = () => (!sprite || values.current.arriving ? 0 : 16)
    return mountCanvas(canvas, interval, ({ ctx, w, h, tip, accent, arcEnd, light }) => {
      const parent = getComputedStyle(canvas.parentElement!)
      const scale = Math.min(parseFloat(parent.width) / dial.width, parseFloat(parent.height) / dial.height)
      const trailInk = ctx.createLinearGradient(
        -dial.orbit * Math.sin(trailAngle), -dial.orbit * Math.cos(trailAngle),
        0, -dial.orbit
      )
      trailInk.addColorStop(0, 'transparent')
      trailInk.addColorStop(0.8, arcEnd)
      trailInk.addColorStop(1, tip)
      const glow = ctx.createRadialGradient(0, -dial.orbit, 0, 0, -dial.orbit, 4.2)
      glow.addColorStop(0, tip)
      glow.addColorStop(0.35, accent)
      glow.addColorStop(1, 'transparent')
      sprite = sweep.current ? sweepSprite(sweep.current, scale, trailInk, glow, tip) : undefined

      return (dt, still) => {
        const { shownElapsed, arriving, over, focusProgress } = values.current
        const nowMs = Date.now()
        const secAngle = (nowMs % 60_000) * 360 / 60_000
        const minFrac = (nowMs % 3_600_000) / 3_600_000

        ctx.translate((w - dial.width * scale) / 2, (h - dial.height * scale) / 2)
        ctx.scale(scale, scale)

        if (minFrac > 0.002) {
          const minEnd = -Math.PI / 2 + minFrac * Math.PI * 2
          ctx.save()
          ctx.strokeStyle = accent
          ctx.lineWidth = 1.05
          ctx.lineCap = 'round'
          ctx.globalAlpha = light ? 0.34 : 0.38
          ctx.beginPath()
          ctx.arc(dial.cx, dial.cy, dial.minuteR, -Math.PI / 2, minEnd)
          ctx.stroke()

          const mx = dial.cx + Math.cos(minEnd) * dial.minuteR
          const my = dial.cy + Math.sin(minEnd) * dial.minuteR
          ctx.fillStyle = tip
          ctx.globalAlpha = light ? 0.56 : 0.72
          ctx.beginPath()
          ctx.arc(mx, my, 1.35, 0, Math.PI * 2)
          ctx.fill()
          ctx.restore()
        }

        if (focusProgress !== undefined && focusProgress > 0.002) {
          const clamped = Math.max(0.004, Math.min(1, focusProgress))
          const fEnd = -Math.PI / 2 + clamped * Math.PI * 2
          ctx.save()
          ctx.strokeStyle = arcEnd
          ctx.lineWidth = 1.35
          ctx.lineCap = 'round'
          ctx.globalAlpha = light ? 0.45 : 0.58
          ctx.beginPath()
          ctx.arc(dial.cx, dial.cy, dial.focusR, -Math.PI / 2, fEnd)
          ctx.stroke()
          const fx = dial.cx + Math.cos(fEnd) * dial.focusR
          const fy = dial.cy + Math.sin(fEnd) * dial.focusR
          ctx.fillStyle = tip
          ctx.globalAlpha = 0.82
          ctx.beginPath()
          ctx.arc(fx, fy, 1.6, 0, Math.PI * 2)
          ctx.fill()
          ctx.restore()
        }

        if (still) { motes.length = 0; emission = 0; return }

        if (sprite) {
          try { sprite.update(nowMs, over) }
          catch { sprite.stop(); sprite = undefined }
        }
        if (!sprite) {
          ctx.save()
          ctx.translate(dial.cx, dial.cy)
          ctx.rotate(radians(secAngle))
          drawSweep(ctx, trailInk, glow, tip, over)
          ctx.restore()
        }

        const degrees = secAngle > 180 ? secAngle - 360 : secAngle
        const step = dial.sweep / (ticks.length - 1)
        const head = Math.floor((degrees - dial.begin) / step)
        ctx.strokeStyle = tip
        for (let i = Math.max(0, head - 1); i <= Math.min(head, ticks.length - 1); i++) {
          const tick = ticks[i]
          const distance = (degrees - tick.angle) / step
          ctx.globalAlpha = 0.52 * Math.max(0, 1 - distance / 2) ** 2
          ctx.lineWidth = tick.major ? 1.5 : 1
          ctx.beginPath()
          ctx.moveTo(tick.a.x, tick.a.y)
          ctx.lineTo(tick.b.x, tick.b.y)
          ctx.stroke()
        }

        if (over || shownElapsed === 0) { motes.length = 0; emission = 0; return }
        emission += dt * (arriving ? 5.2 : 1.7)
        if (emission >= 1) {
          emission -= 1
          const deg = dial.begin + dial.sweep * shownElapsed
          const p = dialPoint(deg, dial.radius), a = radians(deg)
          const speed = 3 + Math.random() * 3.2
          motes.push({
            ...p,
            vx: -Math.cos(a) * speed,
            vy: -Math.sin(a) * speed - 2,
            age: 0,
            life: 1.05 + Math.random() * 0.75
          })
        }
        ctx.fillStyle = arcEnd
        for (let i = motes.length - 1; i >= 0; i--) {
          const m = motes[i]
          m.age += dt
          if (m.age >= m.life) { motes.splice(i, 1); continue }
          m.x += m.vx * dt
          m.y += m.vy * dt
          ctx.globalAlpha = Math.sin(Math.PI * m.age / m.life) ** 2 * (light ? 0.36 : 0.48)
          ctx.beginPath()
          ctx.arc(m.x, m.y, 0.7, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    }, () => sprite?.stop())
  }, [])

  return <>
    <canvas ref={ref} className="dial-kinetic-canvas" aria-hidden="true" />
    <canvas ref={sweep} className="dial-sweep" hidden aria-hidden="true" />
  </>
})
