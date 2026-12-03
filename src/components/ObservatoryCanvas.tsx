import { memo, useEffect, useRef } from 'react'
import type { Atmosphere } from './Dial'
import { dial, dialPoint, radians, ticks } from './dialGeometry'

type MotionState = 'hidden' | 'still' | 'live'

// Visibility and motion preference can both change while the view is mounted.
export function watchMotion(change: (state: MotionState) => void) {
  const media = window.matchMedia('(prefers-reduced-motion: reduce)')
  const sync = () => change(document.hidden ? 'hidden' : media.matches ? 'still' : 'live')
  document.addEventListener('visibilitychange', sync)
  media.addEventListener('change', sync)
  sync()
  return () => {
    document.removeEventListener('visibilitychange', sync)
    media.removeEventListener('change', sync)
  }
}

type Surface = { ctx: CanvasRenderingContext2D; w: number; h: number; tip: string; accent: string; arcEnd: string; light: boolean }
type Paint = (dt: number, still: boolean) => void

function mountCanvas(canvas: HTMLCanvasElement, interval: number, prepare: (surface: Surface) => Paint) {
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
      if (interval) timer = window.setTimeout(frame, interval)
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
    paint = prepare({ ctx, w, h, tip: token('--tip'), accent: token('--accent'), arcEnd: token('--arc-end'),
      light: ['morning', 'day', 'paper'].includes(shell.dataset.skin ?? '') })
    frame()
  }
  const ro = new ResizeObserver(([entry]) => {
    w = entry.contentRect.width
    h = entry.contentRect.height
    refresh()
  })
  ro.observe(canvas)
  const theme = new MutationObserver(refresh)
  theme.observe(shell, { attributes: true, attributeFilter: ['data-skin'] })
  const unwatch = watchMotion(next => { state = next; refresh() })
  return () => { unwatch(); ro.disconnect(); theme.disconnect(); cancel() }
}

function makeSky() {
  let seed = 232026
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const stars = Array.from({ length: 24 }, () => ({
    x: 0.04 + random() * 0.92, y: 0.04 + random() * 0.49, r: 0.5 + random() * 0.65,
    phase: random() * Math.PI * 2, speed: 0.22 + random() * 0.45, alpha: 0.26 + random() * 0.4
  }))
  const arcs = Array.from({ length: 7 }, (_, i) => ({
    radius: 0.15 + i * 0.12, angle: random() * Math.PI * 2, length: 0.17 + random() * 0.23
  }))
  return { stars, arcs }
}
const sky = makeSky()
const visibility = { morning: 0.20, day: 0.12, dusk: 0.60, night: 0.87, rest: 0.63 }

export const StarTrailsCanvas = memo(function StarTrailsCanvas({ atmosphere }: { atmosphere: Atmosphere }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!ref.current) return
    let seconds = 0
    return mountCanvas(ref.current, 80, ({ ctx, w, h, accent, tip, light }) => {
      const cx = w * 0.49, cy = -h * 0.19
      const extent = Math.hypot(Math.max(cx, w - cx), h * 0.82)
      const strength = visibility[atmosphere] * (light ? 0.75 : 1)
      // All arcs rotate around one pole. Their gradients share the same local coordinate frame.
      const trails = sky.arcs.map(arc => {
        const r = arc.radius * extent
        const end = arc.angle + arc.length
        const path = new Path2D()
        path.arc(0, 0, r, arc.angle, end)
        const ink = ctx.createLinearGradient(r * Math.cos(arc.angle), r * Math.sin(arc.angle), r * Math.cos(end), r * Math.sin(end))
        ink.addColorStop(0, 'transparent')
        ink.addColorStop(0.75, accent)
        ink.addColorStop(1, tip)
        return { path, ink }
      })
      const count = atmosphere === 'dusk' ? 12 : atmosphere === 'night' || atmosphere === 'rest' ? sky.stars.length : 0
      return (dt, still) => {
        if (!still) seconds += dt
        ctx.save()
        ctx.translate(cx, cy)
        ctx.rotate(seconds * 0.012)
        ctx.lineWidth = 0.65
        ctx.globalAlpha = strength * 0.22
        for (const trail of trails) {
          ctx.strokeStyle = trail.ink
          ctx.stroke(trail.path)
        }
        ctx.restore()
        ctx.fillStyle = tip
        for (let i = 0; i < count; i++) {
          const s = sky.stars[i]
          ctx.globalAlpha = s.alpha * strength * (0.70 + 0.30 * Math.sin(seconds * s.speed + s.phase))
          ctx.beginPath()
          ctx.arc(w * s.x, h * s.y, s.r, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    })
  }, [atmosphere])
  return <canvas ref={ref} className="obs-trails-canvas" aria-hidden="true" />
})

interface Mote { x: number; y: number; vx: number; vy: number; age: number; life: number }
const trailAngle = radians(19)
const tail = new Path2D()
tail.arc(0, 0, dial.orbit, -Math.PI / 2 - trailAngle, -Math.PI / 2)

export const DialKineticCanvas = memo(function DialKineticCanvas(props: { shownElapsed: number; arriving: boolean; over: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const values = useRef(props)
  values.current = props
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const motes: Mote[] = []
    let emission = 0
    return mountCanvas(canvas, 0, ({ ctx, w, h, tip, accent, arcEnd, light }) => {
      // The canvas has symmetric CSS bleed. The parent matches the SVG's meet viewport.
      const parent = getComputedStyle(canvas.parentElement!)
      const scale = Math.min(parseFloat(parent.width) / dial.width, parseFloat(parent.height) / dial.height)
      const trailInk = ctx.createLinearGradient(-dial.orbit * Math.sin(trailAngle), -dial.orbit * Math.cos(trailAngle), 0, -dial.orbit)
      trailInk.addColorStop(0, 'transparent')
      trailInk.addColorStop(0.8, arcEnd)
      trailInk.addColorStop(1, tip)
      const glow = ctx.createRadialGradient(0, -dial.orbit, 0, 0, -dial.orbit, 3.8)
      glow.addColorStop(0, tip)
      glow.addColorStop(0.35, accent)
      glow.addColorStop(1, 'transparent')
      return (dt, still) => {
        if (still) { motes.length = 0; emission = 0; return }
        const { shownElapsed, arriving, over } = values.current
        const angle = (Date.now() % 60000) * 360 / 60000
        ctx.translate((w - dial.width * scale) / 2, (h - dial.height * scale) / 2)
        ctx.scale(scale, scale)
        ctx.save()
        ctx.translate(dial.cx, dial.cy)
        ctx.rotate(radians(angle))
        ctx.globalAlpha = over ? 0.48 : 0.75
        ctx.strokeStyle = trailInk
        ctx.lineWidth = 0.95
        ctx.stroke(tail)
        ctx.fillStyle = glow
        ctx.fillRect(-4, -dial.orbit - 4, 8, 8)
        ctx.fillStyle = tip
        ctx.beginPath()
        ctx.arc(0, -dial.orbit, 1.05, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()

        const degrees = angle > 180 ? angle - 360 : angle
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
        emission += dt * (arriving ? 4.5 : 1.5)
        if (emission >= 1) {
          emission -= 1
          const deg = dial.begin + dial.sweep * shownElapsed
          const p = dialPoint(deg, dial.radius), a = radians(deg)
          const speed = 3 + Math.random() * 3
          motes.push({ ...p, vx: -Math.cos(a) * speed, vy: -Math.sin(a) * speed - 2, age: 0, life: 1 + Math.random() * 0.7 })
        }
        ctx.fillStyle = arcEnd
        for (let i = motes.length - 1; i >= 0; i--) {
          const m = motes[i]
          m.age += dt
          if (m.age >= m.life) { motes.splice(i, 1); continue }
          m.x += m.vx * dt
          m.y += m.vy * dt
          ctx.globalAlpha = Math.sin(Math.PI * m.age / m.life) ** 2 * (light ? 0.36 : 0.46)
          ctx.beginPath()
          ctx.arc(m.x, m.y, 0.65, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    })
  }, [])
  return <canvas ref={ref} className="dial-kinetic-canvas" aria-hidden="true" />
})
