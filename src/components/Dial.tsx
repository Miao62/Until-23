import { memo, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react'
import { MoonStar, Sun, Sunrise, Sunset } from 'lucide-react'
import type { AstroLocation } from '../shared/astroLocation'
import { bearing, equatorial, solar } from '../shared/astronomy'
import { blocks, clock, duration, type Timing } from '../shared/time'
import { DialKineticCanvas, StarTrailsCanvas, watchMotion, type SkyWeather } from './ObservatoryCanvas'
import { dial, dialPoint, elapsedArc, minuteTicks, ticks } from './dialGeometry'

export const phases = {
  morning: { label: '晨雾', Icon: Sunrise }, day: { label: '午后', Icon: Sun },
  dusk: { label: '日暮', Icon: Sunset }, night: { label: '夜幕', Icon: MoonStar },
  rest: { label: '晚安', Icon: MoonStar }
}
export type Atmosphere = keyof typeof phases

const p0 = dialPoint(dial.begin, dial.radius), p1 = dialPoint(dial.begin + dial.sweep, dial.radius)
const path = elapsedArc(1)

// Map observer's real solar azimuth (East ~90° -> left/east, South ~180° -> center, West ~270° -> right/west)
// onto a refined horizontal sky coordinate [20%..80%]
function solarGlowX(nowMs: number, loc?: AstroLocation): string {
  if (!loc) return '52%'
  const minute = Math.floor(nowMs / 60_000) * 60_000
  const eq = equatorial(solar(minute).lon, 0, minute)
  const az = bearing(minute, loc, eq.ra, eq.dec) // 0=N, 90=E, 180=S, 270=W
  // East (90°) -> 24%, South (180°) -> 50%, West (270°) -> 76%
  const ratio = Math.max(-1, Math.min(1, (az - 180) / 100))
  return (50 + ratio * 28).toFixed(1) + '%'
}

export const ObservatorySky = memo(function ObservatorySky({
  atmosphere,
  loc,
  weather
}: {
  atmosphere: Atmosphere
  loc?: AstroLocation
  weather?: SkyWeather
}) {
  const minuteBucket = Math.floor(Date.now() / 60_000)
  const sunX = useMemo(() => solarGlowX(minuteBucket * 60_000, loc), [minuteBucket, loc?.lat, loc?.lon])
  const windy = (weather?.wind ?? 0) > 0.08
  const hearth = (weather?.fire ?? 0) > 0.08

  return (
    <div
      className={'obs-sky is-' + atmosphere + (windy ? ' is-windy' : '')}
      style={{ '--sun-x': sunX, '--hearth-op': ((weather?.fire ?? 0) * 0.45).toFixed(2) } as CSSProperties}
      aria-hidden="true"
    >
      <StarTrailsCanvas atmosphere={atmosphere} weather={weather} />
      <div className="obs-horizon-glow" />
      {atmosphere === 'day' && <>
        <div className="obs-ray r1" />
        <div className="obs-ray r2" />
      </>}
      {atmosphere === 'dusk' && <div className="obs-afterglow" />}
      {hearth && <div className="obs-hearth" />}
    </div>
  )
})

function PreciseDigits({ endMs }: { endMs: number }) {
  const whole = useRef<HTMLSpanElement>(null)
  const fraction = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let raf = 0, previousSecond = NaN, previousFraction = -1
    const draw = () => {
      const ms = Date.now() - endMs
      const second = Math.trunc(ms / 1000)
      if (!Object.is(second, previousSecond) && whole.current) {
        whole.current.textContent = (ms >= 0 ? '+' : '') + duration(Math.abs(ms))
        previousSecond = second
      }
      const fractionValue = Math.floor(Math.abs(ms) % 1000 / 10)
      if (fractionValue !== previousFraction && fraction.current) {
        fraction.current.textContent = '.' + String(fractionValue).padStart(2, '0')
        previousFraction = fractionValue
      }
      raf = requestAnimationFrame(draw)
    }
    const unwatch = watchMotion(state => {
      cancelAnimationFrame(raf)
      if (state === 'live') draw()
    }, whole.current)
    return () => { unwatch(); cancelAnimationFrame(raf) }
  }, [endMs])
  return <span className="digits-precise" aria-hidden="true"><span ref={whole} /><span ref={fraction} className="digits-cs" /></span>
}

function RollingDigits({
  text,
  over,
  live,
  endMs,
  showCs,
  onToggleCs
}: {
  text: string
  over: boolean
  live: boolean
  endMs: number
  showCs: boolean
  onToggleCs?: () => void
}) {
  if (!live) {
    return <strong className={'digits ' + (over ? 'over' : '')}>{text}</strong>
  }
  return (
    <button
      type="button"
      aria-pressed={showCs}
      className={'digits is-clickable ' + (over ? 'over' : '')}
      aria-label={text + '，切换百分秒'}
      title={showCs ? '点击隐藏实时百分秒' : '点击显示实时百分秒'}
      onClick={onToggleCs}
    >
      {showCs ? <><span className="digits-fallback">{text}</span><PreciseDigits endMs={endMs} /></> : text.split('').map((ch, idx) => (
        <span
          key={ch === ':' ? 'sep-' + idx : `${idx}-${ch}`}
          className={ch === ':' ? 'digit-sep' : 'digit-char'}
        >
          {ch}
        </span>
      ))}
    </button>
  )
}

let savedShowCs = false

const Complication = memo(function Complication({ focus }: { focus: boolean }) {
  return (
    <g className="dial-complication">
      <circle cx={dial.cx} cy={dial.cy} r={dial.orbit} className="dial-orbit-outer" />
      {[0, 90, 180, 270].map(deg => {
        const pt = dialPoint(deg, dial.orbit)
        return (
          <path
            key={deg}
            d={`M ${pt.x} ${pt.y - 2.1} L ${pt.x + 2.1} ${pt.y} L ${pt.x} ${pt.y + 2.1} L ${pt.x - 2.1} ${pt.y} Z`}
            className="dial-cardinal"
          />
        )
      })}
      <circle cx={dial.cx} cy={dial.cy} r={dial.minuteR} className="dial-minute-track" />
      {minuteTicks.map(({ a, b, cardinal }, i) => (
        <line
          key={i}
          x1={a.x}
          y1={a.y}
          x2={b.x}
          y2={b.y}
          className={cardinal ? 'dial-min-tick major' : 'dial-min-tick'}
        />
      ))}
      {focus && (
        <circle cx={dial.cx} cy={dial.cy} r={dial.focusR} className="dial-focus-track" />
      )}
    </g>
  )
})

const DialTicks = memo(function DialTicks({ activeTick, lastLit }: { activeTick: number; lastLit: number }) {
  return <>{ticks.map(({ a, b, hi, major }, i) => {
    const isCurrent = i === activeTick
    const lit = i <= lastLit
    return (
      <line
        key={i}
        x1={isCurrent ? hi.x : a.x}
        y1={isCurrent ? hi.y : a.y}
        x2={b.x}
        y2={b.y}
        className={isCurrent ? 'dial-tick-cur' : undefined}
        stroke={isCurrent ? 'var(--accent)' : lit ? 'var(--tick-lit)' : 'var(--tick)'}
        strokeWidth={isCurrent ? 1.85 : major ? 1.5 : 1}
      />
    )
})}</>
})

export const Dial = memo(function Dial({
  t,
  now,
  deadline,
  atmosphere,
  hero = false,
  openingEnabled = true,
  focusProgress
}: {
  t: Timing
  now: number
  deadline: string
  atmosphere: Atmosphere
  hero?: boolean
  openingEnabled?: boolean
  focusProgress?: number
}) {
  const uid = useId().replaceAll(':', '')
  const runSweep = hero && openingEnabled
  const [sweepFrac, setSweepFrac] = useState(() => (runSweep ? 0 : 1))
  const [arrived, setArrived] = useState(() => !runSweep)
  const [showCs, setShowCs] = useState(() => savedShowCs)
  useEffect(() => {
    if (!runSweep) {
      setSweepFrac(1)
      setArrived(true)
      return
    }
    const durationMs = 680
    let elapsedMs = 0, last = 0, raf = 0
    const step = (now: number) => {
      elapsedMs += now - last
      last = now
      const p = Math.min(1, elapsedMs / durationMs)
      setSweepFrac(1 - (1 - p) ** 3)
      if (p < 1) raf = requestAnimationFrame(step)
      else setArrived(true)
    }
    const unwatch = watchMotion(state => {
      cancelAnimationFrame(raf)
      if (elapsedMs >= durationMs || state === 'hidden') return
      if (state === 'still') {
        elapsedMs = durationMs
        setSweepFrac(1)
        setArrived(true)
      } else {
        last = performance.now()
        raf = requestAnimationFrame(step)
      }
    })
    return () => { unwatch(); cancelAnimationFrame(raf) }
  }, [runSweep])

  const shownElapsed = Math.max(0, Math.min(1, t.elapsed * sweepFrac))
  const progress = hero ? elapsedArc(shownElapsed) : path
  const tip = dialPoint(dial.begin + dial.sweep * shownElapsed, dial.radius)
  const activeTick = hero && shownElapsed > 0.005 ? Math.min(82, Math.round(shownElapsed * 82)) : -1
  const { Icon } = phases[atmosphere]
  const urgent = hero && t.remaining <= 20 && !t.over

  const toggleCs = () => {
    setShowCs(v => {
      savedShowCs = !v
      return !v
    })
  }

  return <div className={'dial' + (hero ? ' is-hero' : '') + (hero && !arrived ? ' is-awakening' : '') + (hero && t.over ? ' is-resting' : '') + (urgent ? ' is-urgent' : '')}>
    {/* Domed anti-reflective sapphire watch-crystal optics: curved sheen band + rotating bevel rim */}
    {hero && (
      <div className="dial-crystal" aria-hidden="true">
        <div className="dial-crystal-sheen" />
        <div className="dial-crystal-rim" />
      </div>
    )}

    <svg viewBox="0 0 300 229" className="dial-svg" aria-hidden="true">
      <defs>
        <linearGradient id={uid + 'arc'} gradientUnits="userSpaceOnUse"
          x1={dial.cx - dial.radius} y1={p0.y} x2={dial.cx + dial.radius * .8} y2={dial.cy - dial.radius}>
          <stop stopColor="var(--arc-start)" /><stop offset=".52" stopColor="var(--arc-mid)" /><stop offset="1" stopColor="var(--arc-end)" />
        </linearGradient>
        <radialGradient id={uid + 'glow'}>
          <stop offset="0%" stopColor="var(--arc-end)" stopOpacity=".82" />
          <stop offset="48%" stopColor="var(--arc-end)" stopOpacity=".28" />
          <stop offset="100%" stopColor="var(--arc-end)" stopOpacity="0" />
        </radialGradient>
      </defs>

      {hero && <Complication focus={focusProgress !== undefined && focusProgress > 0} />}
      <DialTicks activeTick={activeTick} lastLit={Math.floor(shownElapsed * 82)} />
      <path d={path} fill="none" stroke="var(--track)" strokeWidth="4.3" />
      <path
        d={progress}
        fill="none"
        stroke={'url(#' + uid + 'arc)'}
        strokeWidth="4.3"
        pathLength="1"
        strokeDasharray={hero ? undefined : shownElapsed + ' 1'}
        strokeLinecap="round"
        className={hero ? undefined : 'dial-progress'}
      />

      {/* The reflection travels on the completed subarc, in its own normalized coordinates. */}
      {hero && arrived && !t.over && shownElapsed >= 0.08 && (
        <path
          d={progress}
          fill="none"
          stroke="var(--tip)"
          strokeWidth="3"
          pathLength="1"
          strokeLinecap="round"
          className="dial-arc-flow"
          style={{ '--glint': Math.min(0.22, 0.036 / shownElapsed) } as CSSProperties}
        />
      )}

      <g className={hero ? 'dial-tip-group' : undefined}>
        <circle
          cx={tip.x}
          cy={tip.y}
          r="12"
          fill={'url(#' + uid + 'glow)'}
          className={hero ? 'dial-tip-halo' : undefined}
        />
        <circle cx={tip.x} cy={tip.y} r="3.6" fill="var(--tip)" />
      </g>
      <text x={p0.x - 3} y={p0.y + 17} className="scale-label">{clock(t.start)}</text>
      <text x={p1.x + 3} y={p1.y + 17} className="scale-label">{deadline}</text>
    </svg>

    {hero && (
      <DialKineticCanvas
        shownElapsed={shownElapsed}
        arriving={!arrived}
        over={t.over}
        focusProgress={focusProgress}
      />
    )}

    <div className="dial-readout">
      <Icon size={19} strokeWidth={1.45} className="dial-icon" />
      <span className="deadline">{t.over ? '已过 ' : '距离 '}{deadline}</span>
      <RollingDigits
        text={t.display}
        over={t.over}
        live={hero && arrived}
        endMs={t.end}
        showCs={showCs}
        onToggleCs={toggleCs}
      />
      <span className="percent"><i />剩余 {t.remaining}%</span>
    </div>
    <span className="clock-caption">当前 {clock(now)}</span>
    {t.over && <span className="rest-caption">夜深了，今天就到这里吧</span>}
  </div>
})

export const Matrix = memo(function Matrix({ t, now, deadline }: { t: Timing; now: number; deadline: string }) {
  const cells = blocks(t.start, t.end)
  return <section className="matrix">
    <div className="flex items-end justify-between">
      <div><span className="deadline">{t.over ? '已过 ' : '距离 '}{deadline}</span>
      <strong className="matrix-time">{t.display}</strong></div>
      <span className="percent"><i />剩余 {t.remaining}%</span>
    </div>
    <div className="matrix-body"><div className="block-grid" aria-label="每格三十分钟" style={{ '--cell': cells.length > 40 ? '14px' : '19px' } as CSSProperties}>{cells.map(({ from, to }) => {
      const label = clock(from) + ' – ' + clock(to)
      const state = now >= to ? 'past' : now >= from ? 'current' : 'future'
      return <span key={from} tabIndex={0} className={'time-block ' + state} title={label} aria-label={label} />
    })}</div>
    {cells.length > 0 && <div className="block-legend">
      <span><i className="time-block past" />已过去</span><span><i className="time-block current" />当前</span><span><i className="time-block future" />剩余</span>
    </div>}</div>
    {cells.length === 0 && <p className="muted">今日首次唤醒时已过截止时间。</p>}
    <div className="matrix-foot"><span>{clock(t.start)} — {deadline}</span><span>{t.over ? '夜深了，今天就到这里吧' : '每格 30 分钟'}</span></div>
  </section>
})
