import { memo, useEffect, useRef } from 'react'

export const QUOTA_INTRO_TOTAL_MS = 980
export const QUOTA_INTRO_PORTAL_START_MS = 540

// Authentic brand vector paths (24×24 viewBox, matching src/shared/brands.ts)
const CLAUDE_PATH_D = 'm4.714 15.956l4.718-2.648l.079-.23l-.08-.128h-.23l-.79-.048l-2.695-.073l-2.337-.097l-2.265-.122l-.57-.121l-.535-.704l.055-.353l.48-.321l.685.06l1.518.104l2.277.157l1.651.098l2.447.255h.389l.054-.158l-.133-.097l-.103-.098l-2.356-1.596l-2.55-1.688l-1.336-.972l-.722-.491L2 6.223l-.158-1.008l.656-.722l.88.06l.224.061l.893.686l1.906 1.476l2.49 1.833l.364.304l.146-.104l.018-.072l-.164-.274l-1.354-2.446l-1.445-2.49l-.644-1.032l-.17-.619a3 3 0 0 1-.103-.729L6.287.133L6.7 0l.995.134l.42.364l.619 1.415L9.735 4.14l1.555 3.03l.455.898l.243.832l.09.255h.159V9.01l.127-1.706l.237-2.095l.23-2.695l.08-.76l.376-.91l.747-.492l.583.28l.48.685l-.067.444l-.286 1.851l-.558 2.903l-.365 1.942h.213l.243-.242l.983-1.306l1.652-2.064l.728-.82l.85-.904l.547-.431h1.032l.759 1.129l-.34 1.166l-1.063 1.347l-.88 1.142l-1.263 1.7l-.79 1.36l.074.11l.188-.02l2.853-.606l1.542-.28l1.84-.315l.832.388l.09.395l-.327.807l-1.967.486l-2.307.462l-3.436.813l-.043.03l.049.061l1.548.146l.662.036h1.62l3.018.225l.79.522l.473.638l-.08.485l-1.213.62l-1.64-.389l-3.825-.91l-1.31-.329h-.183v.11l1.093 1.068l2.003 1.81l2.508 2.33l.127.578l-.321.455l-.34-.049l-2.204-1.657l-.85-.747l-1.925-1.62h-.127v.17l.443.649l2.343 3.521l.122 1.08l-.17.353l-.607.213l-.668-.122l-1.372-1.924l-1.415-2.168l-1.141-1.943l-.14.08l-.674 7.254l-.316.37l-.728.28l-.607-.461l-.322-.747l.322-1.476l.388-1.924l.316-1.53l.285-1.9l.17-.632l-.012-.042l-.14.018l-1.432 1.967l-2.18 2.945l-1.724 1.845l-.413.164l-.716-.37l.066-.662l.401-.589l2.386-3.036l1.439-1.882l.929-1.086l-.006-.158h-.055L4.138 18.56l-1.13.146l-.485-.456l.06-.746l.231-.243l1.907-1.312Z'
const OPENAI_PATH_D = 'M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z'

export interface QuotaIntroFrame {
  // Flanking companies (Claude left, OpenAI right)
  flankOpacity: number
  flankSpreadPx: number
  claudeFloatY: number
  openaiFloatY: number
  claudeRotDeg: number
  openaiRotDeg: number
  // Center Gemini star & portal aperture
  geminiOpacity: number
  geminiFloatY: number
  haloOpacity: number
  haloHue: number         // 0 = ice blue -> 0.5 = violet -> 1 = rose pink
  portalRadius: number    // radius of the four-point star (px)
  portalOpenFrac: number  // 0 = solid glowing star, >0 = live cutout aperture revealing QuotaPage!
  starRotateDeg: number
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

function easePortalExpand(t: number): number {
  const u = clamp(t, 0, 1)
  return Math.pow(u, 2.75)
}

// Trace the iconic concave Gemini 4-point star centered at (0, 0) with tip radius r
function traceGeminiStar(ctx: CanvasRenderingContext2D, r: number) {
  const c1 = 0.14 * r
  const c2 = 0.42 * r
  ctx.beginPath()
  ctx.moveTo(0, -r)
  ctx.bezierCurveTo(c1, -c2, c2, -c1, r, 0)
  ctx.bezierCurveTo(c2, c1, c1, c2, 0, r)
  ctx.bezierCurveTo(-c1, c2, -c2, c1, -r, 0)
  ctx.bezierCurveTo(-c2, -c1, -c1, -c2, 0, -r)
  ctx.closePath()
}

export function sampleQuotaIntro(elapsedMs: number, stageW: number, stageH: number): QuotaIntroFrame {
  const t = clamp(elapsedMs, 0, QUOTA_INTRO_TOTAL_MS)
  const tSec = t * 0.001
  const halfDiag = Math.hypot(stageW * 0.5, stageH * 0.5)
  // Waist of concave Gemini star is ~0.474 * r -> 2.65 * halfDiag guarantees clearing all 4 corners cleanly
  const maxPortalR = halfDiag * 2.65
  const baseStarR = 23

  // Beat 1 (0 -> 400ms): Three company icons emerge swiftly & gently levitate
  const enterIn = easeOutCubic(clamp(t / 150, 0, 1))
  const claudeFloatY = Math.sin(tSec * 5.2) * 5.0
  const openaiFloatY = Math.sin(tSec * 5.2 + Math.PI * 0.85) * 5.0
  const geminiFloatY = t < 440 ? Math.sin(tSec * 5.2 + Math.PI * 0.4) * 3.0 * (1 - smoothstep(320, 440, t)) : 0

  // Beat 2 (390 -> 520ms): Claude & OpenAI gently drift & dissolve; Gemini halo snaps cleanly inward (Frame #11!)
  const flankExit = smoothstep(385, 515, t)
  const flankOpacity = enterIn * (1 - flankExit)
  const flankSpreadPx = 114 + 22 * easeOutCubic(flankExit)
  const claudeRotDeg = Math.sin(tSec * 3.0) * 4.0 - flankExit * 5
  const openaiRotDeg = -Math.sin(tSec * 2.8 + 0.6) * 4.5 + flankExit * 6

  // Gemini radial halo shifts Ice Blue -> Violet -> Rose Pink, then snaps shut right before launch
  const haloIn = smoothstep(20, 180, t)
  const haloSnap = 1 - smoothstep(420, 505, t)
  const haloOpacity = haloIn * haloSnap
  const haloHue = smoothstep(90, 420, t)

  // Quick anticipation pinch right before portal explodes open (460 -> 540ms)
  const breathe = 1 + 0.07 * smoothstep(110, 420, t)
  const pinch = 1 - 0.10 * Math.sin(Math.PI * clamp((t - 460) / 80, 0, 1))

  // Beat 3 (540 -> 960ms): Crisp, fast rotating Gemini star portal reveals the live Quota page!
  const portalRaw = clamp((t - QUOTA_INTRO_PORTAL_START_MS) / (QUOTA_INTRO_TOTAL_MS - QUOTA_INTRO_PORTAL_START_MS - 20), 0, 1)
  const portalEase = easePortalExpand(portalRaw)
  const portalOpenFrac = smoothstep(0.02, 0.20, portalRaw)

  const preStarR = baseStarR * (0.68 + 0.32 * enterIn) * breathe * pinch
  const portalRadius = portalRaw <= 0 ? preStarR : preStarR + (maxPortalR - preStarR) * portalEase

  const starRotateDeg = portalRaw <= 0 ? 0 : 18 * Math.pow(portalRaw, 1.32)
  const geminiOpacity = enterIn * (1 - portalOpenFrac)

  const rimIn = smoothstep(0.0, 0.12, portalRaw)
  const rimOut = 1 - smoothstep(0.68, 0.97, portalRaw)
  const rimOpacity = rimIn * rimOut

  const scrimOpacity = 1 - smoothstep(0.92, 1.0, portalRaw)

  return {
    flankOpacity,
    flankSpreadPx,
    claudeFloatY,
    openaiFloatY,
    claudeRotDeg,
    openaiRotDeg,
    geminiOpacity,
    geminiFloatY,
    haloOpacity,
    haloHue,
    portalRadius,
    portalOpenFrac,
    starRotateDeg,
    rimOpacity,
    scrimOpacity
  }
}

function lerpChannel(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * clamp(t, 0, 1))
}

function sampleHaloRgb(hueFrac: number): string {
  // 0.0 Ice Blue (96, 165, 250) -> 0.5 Violet (155, 108, 245) -> 1.0 Rose Pink (244, 114, 182)
  if (hueFrac <= 0.5) {
    const u = hueFrac * 2
    return `${lerpChannel(96, 155, u)}, ${lerpChannel(165, 108, u)}, ${lerpChannel(250, 245, u)}`
  }
  const u = (hueFrac - 0.5) * 2
  return `${lerpChannel(155, 244, u)}, ${lerpChannel(108, 114, u)}, ${lerpChannel(245, 182, u)}`
}

export const QuotaIntroOverlay = memo(function QuotaIntroOverlay({
  stageRef,
  onDone,
  onSkip
}: {
  stageRef: React.RefObject<HTMLDivElement | null>
  onDone: () => void
  onSkip: () => void
}) {
  const layerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone

  useEffect(() => {
    const canvas = canvasRef.current
    const host = layerRef.current ?? stageRef.current
    if (!canvas || !host) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const stage = stageRef.current ?? host.parentElement ?? host
    const sr = stage.getBoundingClientRect()
    const w = Math.max(320, Math.round(sr.width))
    const h = Math.max(280, Math.round(sr.height))
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
    canvas.style.width = `${w}px`
    canvas.style.height = `${h}px`

    // Read live skin palette so the curtain blends seamlessly with Until 23's own background (zero jarring black cut!)
    const cs = getComputedStyle(document.documentElement)
    const skin = document.documentElement.getAttribute('data-skin') || ''
    const isLight = skin === 'day' || skin === 'morning' || skin === 'paper'
    const baseColor = cs.getPropertyValue('--base').trim() || (isLight ? '#f4f2ec' : '#161b27')
    const skyColor = cs.getPropertyValue('--sky').trim() || (isLight ? '#e4ecee' : '#1d2636')

    const claudePath = new Path2D(CLAUDE_PATH_D)
    const openaiPath = new Path2D(OPENAI_PATH_D)

    const cx = w * 0.5
    const cy = h * 0.48

    let rafId = 0
    let startTs = 0

    const drawBrandIcon = (
      path: Path2D,
      x: number,
      y: number,
      size: number,
      rotDeg: number,
      fill: string,
      glow: string,
      opacity: number
    ) => {
      if (opacity <= 0.004) return
      ctx.save()
      ctx.globalAlpha = opacity
      ctx.translate(x, y)
      ctx.rotate((rotDeg * Math.PI) / 180)

      const rad = size * 1.3
      const aura = ctx.createRadialGradient(0, 0, 2, 0, 0, rad)
      aura.addColorStop(0, glow)
      aura.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = aura
      ctx.beginPath()
      ctx.arc(0, 0, rad, 0, Math.PI * 2)
      ctx.fill()

      const s = size / 24
      ctx.scale(s, s)
      ctx.translate(-12, -12)
      ctx.fillStyle = fill
      ctx.fill(path)
      ctx.restore()
    }

    const render = (ts: number) => {
      if (!startTs) startTs = ts
      const elapsed = ts - startTs
      const f = sampleQuotaIntro(elapsed, w, h)

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)

      // 1. Seamless skin-matched atmospheric curtain (--sky top glow fading naturally into --base)
      if (f.scrimOpacity > 0.002) {
        ctx.save()
        ctx.globalAlpha = f.scrimOpacity
        ctx.fillStyle = baseColor
        ctx.fillRect(0, 0, w, h)

        // Match Until 23's native .sky-glow top atmospheric wash seamlessly
        const topWash = ctx.createLinearGradient(0, 0, 0, Math.min(220, h * 0.45))
        topWash.addColorStop(0, skyColor)
        topWash.addColorStop(1, baseColor)
        ctx.globalAlpha = f.scrimOpacity * 0.65
        ctx.fillStyle = topWash
        ctx.fillRect(0, 0, w, Math.min(220, h * 0.45))
        ctx.restore()
      }

      // 2. Punch a live concave Gemini 4-point star portal straight through the curtain!
      if (f.portalOpenFrac > 0.005) {
        ctx.save()
        ctx.globalCompositeOperation = 'destination-out'
        ctx.globalAlpha = f.portalOpenFrac
        ctx.translate(cx, cy + f.geminiFloatY)
        ctx.rotate((f.starRotateDeg * Math.PI) / 180)
        traceGeminiStar(ctx, f.portalRadius)
        ctx.fillStyle = '#000'
        ctx.fill()
        ctx.restore()
      }

      // 3. Gemini breathing color-shifting radial halo (Ice Blue -> Violet -> Rose Pink, snaps shut before launch!)
      if (f.haloOpacity > 0.004) {
        const rgb = sampleHaloRgb(f.haloHue)
        const haloR = 112 + 20 * f.haloHue
        const peak = isLight ? 0.28 : 0.40
        const grad = ctx.createRadialGradient(cx, cy + f.geminiFloatY, 4, cx, cy + f.geminiFloatY, haloR)
        grad.addColorStop(0, `rgba(${rgb}, ${(peak * f.haloOpacity).toFixed(3)})`)
        grad.addColorStop(0.42, `rgba(${rgb}, ${(peak * 0.36 * f.haloOpacity).toFixed(3)})`)
        grad.addColorStop(1, `rgba(${rgb}, 0)`)
        ctx.fillStyle = grad
        ctx.beginPath()
        ctx.arc(cx, cy + f.geminiFloatY, haloR, 0, Math.PI * 2)
        ctx.fill()
      }

      // 4. Flanking floating brand emblems (Claude left, OpenAI right)
      if (f.flankOpacity > 0.004) {
        drawBrandIcon(
          claudePath,
          cx - f.flankSpreadPx,
          cy + f.claudeFloatY,
          36,
          f.claudeRotDeg,
          isLight ? '#c4663b' : '#e0855a',
          isLight ? 'rgba(196, 102, 59, 0.16)' : 'rgba(224, 133, 90, 0.22)',
          f.flankOpacity
        )
        drawBrandIcon(
          openaiPath,
          cx + f.flankSpreadPx,
          cy + f.openaiFloatY,
          36,
          f.openaiRotDeg,
          isLight ? '#239464' : '#41c98d',
          isLight ? 'rgba(35, 148, 100, 0.14)' : 'rgba(65, 201, 141, 0.20)',
          f.flankOpacity
        )
      }

      // 5. Center solid Gemini 4-point star (before portal opens into live transparent window)
      if (f.geminiOpacity > 0.004) {
        ctx.save()
        ctx.globalAlpha = f.geminiOpacity
        ctx.translate(cx, cy + f.geminiFloatY)
        ctx.rotate((f.starRotateDeg * Math.PI) / 180)

        const starGrad = ctx.createLinearGradient(-f.portalRadius, -f.portalRadius, f.portalRadius, f.portalRadius)
        if (isLight) {
          starGrad.addColorStop(0, '#5a7cf8')
          starGrad.addColorStop(0.52, '#9a68f2')
          starGrad.addColorStop(1, '#e85b9c')
        } else {
          starGrad.addColorStop(0, '#edf3ff')
          starGrad.addColorStop(0.55, '#f6eeff')
          starGrad.addColorStop(1, '#ffe8f5')
        }
        ctx.shadowColor = `rgba(${sampleHaloRgb(f.haloHue)}, ${isLight ? '0.34' : '0.52'})`
        ctx.shadowBlur = isLight ? 10 : 12
        ctx.fillStyle = starGrad
        traceGeminiStar(ctx, f.portalRadius)
        ctx.fill()
        ctx.restore()
      }

      // 6. Refined jewel-toned Gemini iris rim (vivid color yet thin, tapering gracefully without glare)
      if (f.rimOpacity > 0.004) {
        ctx.save()
        ctx.translate(cx, cy + f.geminiFloatY)
        ctx.rotate((f.starRotateDeg * Math.PI) / 180)

        const r = f.portalRadius
        const expandTaper = 1 - 0.28 * smoothstep(140, 740, r)
        const rimAlpha = f.rimOpacity * (isLight ? 0.78 : 0.88) * (0.78 + 0.22 * expandTaper)

        const rimGrad = ctx.createLinearGradient(-r * 0.72, -r * 0.44, r * 0.72, r * 0.44)
        if (isLight) {
          rimGrad.addColorStop(0, 'rgba(226, 74, 134, 0.84)')
          rimGrad.addColorStop(0.36, 'rgba(148, 86, 232, 0.84)')
          rimGrad.addColorStop(0.70, 'rgba(72, 122, 244, 0.84)')
          rimGrad.addColorStop(1, 'rgba(42, 164, 234, 0.80)')
        } else {
          rimGrad.addColorStop(0, 'rgba(244, 108, 166, 0.90)')
          rimGrad.addColorStop(0.36, 'rgba(166, 114, 248, 0.92)')
          rimGrad.addColorStop(0.70, 'rgba(98, 152, 252, 0.92)')
          rimGrad.addColorStop(1, 'rgba(76, 198, 248, 0.88)')
        }

        const hairlineGrad = ctx.createLinearGradient(-r * 0.72, -r * 0.44, r * 0.72, r * 0.44)
        if (isLight) {
          hairlineGrad.addColorStop(0, 'rgba(250, 194, 220, 0.76)')
          hairlineGrad.addColorStop(0.5, 'rgba(220, 204, 252, 0.76)')
          hairlineGrad.addColorStop(1, 'rgba(186, 224, 252, 0.76)')
        } else {
          hairlineGrad.addColorStop(0, 'rgba(252, 212, 232, 0.82)')
          hairlineGrad.addColorStop(0.5, 'rgba(232, 218, 255, 0.82)')
          hairlineGrad.addColorStop(1, 'rgba(202, 234, 255, 0.80)')
        }

        // Vivid yet restrained chromatic edge (thin silk ribbon, zero thick neon tube)
        ctx.globalAlpha = rimAlpha * 0.84
        ctx.strokeStyle = rimGrad
        ctx.lineWidth = 3.6 * expandTaper
        ctx.shadowColor = isLight ? 'rgba(130, 92, 232, 0.28)' : 'rgba(156, 112, 246, 0.46)'
        ctx.shadowBlur = isLight ? 7 : 11
        traceGeminiStar(ctx, r)
        ctx.stroke()

        // Crisp pearlescent tinted inner hairline (adds jewel clarity without pure white glare)
        ctx.globalAlpha = rimAlpha * 0.88
        ctx.shadowBlur = 0
        ctx.shadowColor = 'transparent'
        ctx.strokeStyle = hairlineGrad
        ctx.lineWidth = 1.25 * expandTaper
        traceGeminiStar(ctx, r)
        ctx.stroke()

        ctx.restore()
      }

      if (elapsed >= QUOTA_INTRO_TOTAL_MS) {
        onDoneRef.current()
        return
      }
      rafId = requestAnimationFrame(render)
    }

    rafId = requestAnimationFrame(render)
    return () => cancelAnimationFrame(rafId)
  }, [stageRef])

  return (
    <div
      ref={layerRef}
      className="quota-intro-layer"
      onPointerDown={onSkip}
      onWheel={onSkip}
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="quota-intro-canvas" />
    </div>
  )
})
