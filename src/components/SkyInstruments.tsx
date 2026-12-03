import { useId, type CSSProperties } from 'react'
import { cos, sin, SYNODIC, type moonView, type solarDay } from '../shared/astronomy'

// Deterministic starfield scattered across the lunar hero banner
const STARS: readonly [number, number, number, number, number][] = [
  [6, 14, 1.1, 5.2, 0.2], [14, 72, 0.9, 6.8, 1.4], [21, 28, 1.3, 4.6, 2.1],
  [29, 86, 0.85, 7.4, 0.7], [38, 16, 1.0, 5.9, 3.0], [46, 62, 0.8, 6.4, 1.8],
  [53, 12, 1.25, 4.9, 0.5], [61, 82, 0.9, 7.1, 2.6], [68, 22, 1.05, 5.5, 1.1],
  [75, 44, 0.8, 6.7, 3.4], [81, 15, 1.35, 4.4, 0.9], [86, 74, 1.0, 6.1, 2.3],
  [92, 31, 1.15, 5.3, 1.7], [95, 64, 0.85, 7.6, 0.3], [11, 44, 0.75, 6.2, 2.9],
  [42, 38, 0.75, 5.8, 1.2], [72, 88, 0.95, 6.9, 0.4], [89, 48, 0.8, 5.1, 2.5]
]

export function LunarBackdrop({ fraction }: { fraction: number }) {
  const glow = (0.35 + fraction * 0.65).toFixed(2)
  return <div className="lunar-backdrop" aria-hidden="true" style={{ '--lunar-glow': glow } as CSSProperties}>
    <div className="lunar-nebula" />
    <svg className="lunar-stars" viewBox="0 0 800 300" preserveAspectRatio="xMidYMid slice">
      {STARS.map(([cx, cy, r, dur, delay], i) => (
        <circle
          key={i}
          cx={cx * 8}
          cy={cy * 3}
          r={r}
          className={i % 4 === 0 ? 'sky-star bright' : 'sky-star'}
          style={{ animationDuration: dur + 's', animationDelay: -delay + 's' }}
        />
      ))}
    </svg>
  </div>
}

export function LunarDial({ moon }: { moon: ReturnType<typeof moonView> }) {
  const id = useId().replace(/:/g, '')
  const r = 72
  const fraction = Math.max(0, Math.min(1, moon.fraction))
  const terminator = Math.max(0.001, r * Math.abs(1 - 2 * fraction))
  const lit =
    fraction >= 0.9985
      ? `M 0 ${-r} A ${r} ${r} 0 1 1 0 ${r} A ${r} ${r} 0 1 1 0 ${-r} Z`
      : fraction <= 0.0015
        ? ''
        : `M 0 ${-r} A ${r} ${r} 0 0 1 0 ${r} A ${terminator.toFixed(3)} ${r} 0 0 ${fraction >= 0.5 ? 1 : 0} 0 ${-r} Z`

  // Lunar age orbital progress arc along r=96 starting at 12 o'clock (-90°)
  const ageFrac = Math.max(0, Math.min(0.999, moon.age / SYNODIC))
  const ageAngle = 360 * ageFrac - 90
  const trackR = 96
  const endX = trackR * cos(ageAngle)
  const endY = trackR * sin(ageAngle)
  const ageArc =
    ageFrac > 0.005
      ? `M 0 ${-trackR} A ${trackR} ${trackR} 0 ${ageFrac > 0.5 ? 1 : 0} 1 ${endX.toFixed(2)} ${endY.toFixed(2)}`
      : ''

  const coronaOpacity = (0.18 + fraction * 0.52).toFixed(2)
  const earthshineOp = (0.28 + 0.58 * (1 - fraction)).toFixed(2)

  return (
    <svg
      className="lunar-dial"
      viewBox="-122 -122 244 244"
      role="img"
      aria-label={moon.name[0] + '，照度 ' + (fraction * 100).toFixed(1) + '%'}
    >
      <defs>
        {/* Ambient breathing lunar corona */}
        <radialGradient id={id + '-corona'}>
          <stop offset="56%" stopColor="var(--sky-lunar-light)" stopOpacity="0.42" />
          <stop offset="76%" stopColor="var(--accent)" stopOpacity="0.16" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </radialGradient>

        {/* Sunlit hemisphere gradient */}
        <radialGradient id={id + '-lit'} cx="36%" cy="30%" r="78%">
          <stop offset="0%" stopColor="var(--sky-lunar-light)" />
          <stop offset="68%" stopColor="var(--sky-lunar-mid)" />
          <stop offset="100%" stopColor="var(--sky-lunar-rim)" />
        </radialGradient>

        {/* Dark hemisphere with subtle Earthshine */}
        <radialGradient id={id + '-shade'} cx="62%" cy="62%" r="72%">
          <stop offset="0%" stopColor="var(--sky-earthshine)" stopOpacity={earthshineOp} />
          <stop offset="70%" stopColor="var(--sky-lunar-dark)" stopOpacity="0.96" />
          <stop offset="100%" stopColor="var(--sky-lunar-dark)" stopOpacity="1" />
        </radialGradient>

        {/* 3D spherical limb darkening */}
        <radialGradient id={id + '-sphere'} cx="45%" cy="42%" r="58%">
          <stop offset="62%" stopColor="#000" stopOpacity="0" />
          <stop offset="88%" stopColor="#000" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#000" stopOpacity="0.34" />
        </radialGradient>

        {/* Lunar age orbital arc gradient */}
        <linearGradient id={id + '-arc'} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="var(--arc-start)" stopOpacity="0.35" />
          <stop offset="60%" stopColor="var(--arc-mid)" stopOpacity="0.78" />
          <stop offset="100%" stopColor="var(--arc-end)" stopOpacity="0.98" />
        </linearGradient>

        {/* Soft twilight penumbra blur along the terminator (outer limb stays razor-sharp via clipPath) */}
        <filter id={id + '-penumbra'} x="-18%" y="-18%" width="136%" height="136%">
          <feGaussianBlur stdDeviation="1.9" />
        </filter>

        <clipPath id={id + '-disc'}>
          <circle r={r} />
        </clipPath>
      </defs>

      {/* Breathing lunar corona behind the disc */}
      <circle r="102" fill={`url(#${id}-corona)`} className="sky-corona" style={{ '--corona-op': coronaOpacity } as CSSProperties} />

      {/* Slow meditative outer astrolabe coordinate ring */}
      <g className="sky-astrolabe">
        <circle r="109" className="sky-ring-dash" />
        {[0, 90, 180, 270].map(deg => (
          <path
            key={deg}
            d="M 0 -112 L 2.2 -109 L 0 -106 L -2.2 -109 Z"
            transform={`rotate(${deg})`}
            className="sky-cardinal"
          />
        ))}
      </g>

      {/* Precision 60-tick orbital dial */}
      <circle r={trackR} className="sky-ring" />
      <circle r="85" className="sky-ring faint" />
      {Array.from({ length: 60 }, (_, i) => (
        <line
          key={i}
          x1="0"
          y1={-trackR + 1}
          x2="0"
          y2={i % 5 === 0 ? -trackR + 8 : -trackR + 4}
          transform={`rotate(${i * 6})`}
          className={'sky-tick ' + (i % 5 === 0 ? 'major' : '')}
        />
      ))}

      {/* Luminous lunar-age progress arc */}
      {ageArc && <path d={ageArc} fill="none" stroke={`url(#${id}-arc)`} strokeWidth="1.9" strokeLinecap="round" />}

      {/* Sculpted 3D Moon sphere */}
      <circle r={r + 3.5} className="sky-halo" />
      <g clipPath={`url(#${id}-disc)`}>
        {/* Base dark side + Earthshine */}
        <circle r={r} fill={`url(#${id}-shade)`} />

        {/* Lit hemisphere with soft telescopic terminator penumbra */}
        {lit && (
          <g transform={`rotate(${moon.rotation})`}>
            <path d={lit} fill={`url(#${id}-lit)`} filter={`url(#${id}-penumbra)`} />
            <path d={lit} fill={`url(#${id}-lit)`} opacity="0.55" />
          </g>
        )}

        {/* Lunar maria & craters rotating in lockstep with moon orientation */}
        <g transform={`rotate(${moon.rotation})`} className="sky-maria">
          {/* Mare Imbrium & Oceanus Procellarum */}
          <path d="M-48-26q10-16 23-12t12 12q-1 11 9 14t-3 16q-13 10-21-2t-16-8q-12-4-4-20Z" opacity="0.20" />
          {/* Mare Serenitatis & Tranquillitatis */}
          <path d="M-15-38q8-15 21-12t14 13q-3 13-17 12t-18-13Z" opacity="0.17" />
          <path d="M12-18q18-10 24 2t-6 15q-11 12-16 0t-2-17Z" opacity="0.19" />
          {/* Mare Crisium, Fecunditatis & Nubium */}
          <ellipse cx="44" cy="-12" rx="8.5" ry="6.2" opacity="0.22" />
          <ellipse cx="-26" cy="20" rx="15" ry="7.5" transform="rotate(20 -26 20)" opacity="0.16" />
          <ellipse cx="18" cy="18" rx="11" ry="6.5" transform="rotate(-14 18 18)" opacity="0.14" />
          {/* Tycho & Copernicus crater hints */}
          <circle cx="-8" cy="46" r="4.5" opacity="0.16" />
          <circle cx="-8" cy="46" r="8.5" fill="none" stroke="var(--sky-lunar-light)" strokeWidth="0.6" opacity="0.14" />
          <circle cx="-16" cy="-4" r="3.2" opacity="0.15" />
          <circle cx="26" cy="34" r="3.4" opacity="0.15" />
        </g>

        {/* 3D spherical limb shading */}
        <circle r={r} fill={`url(#${id}-sphere)`} />
      </g>
      <circle r={r} className="sky-limb" />

      {/* Starlight bead marking exact lunar age on orbital track */}
      <g transform={`translate(${endX.toFixed(2)} ${endY.toFixed(2)})`} className="sky-age-bead">
        <circle r="7.5" fill="var(--accent)" opacity="0.22" className="sky-bead-pulse" />
        <circle r="3.1" fill="var(--tip)" stroke="var(--accent)" strokeWidth="1" />
      </g>
    </svg>
  )
}

type Solar = ReturnType<typeof solarDay>
export function SolarArc({
  sun,
  start,
  end,
  instant,
  height,
  cutoff,
  clock
}: {
  sun: Solar
  start: number
  end: number
  instant: number
  height: number
  cutoff: number | undefined
  clock: (t: number) => string
}) {
  const id = useId().replace(/:/g, '')
  const x = (t: number) => 36 + (648 * (t - start)) / (end - start)
  const y = (h: number) => 89 - h * 0.78
  const ticks = [{ t: start, label: '00:00' }]
  for (let t = start + 3600000; t < end; t += 3600000) {
    if (['06:00', '12:00', '18:00'].includes(clock(t))) ticks.push({ t, label: clock(t) })
  }
  ticks.push({ t: end, label: '24:00' })
  const d = sun.curve.map(({ t, h }, i) => (i ? 'L' : 'M') + x(t).toFixed(2) + ' ' + y(h).toFixed(2)).join(' ')
  const area = d ? `${d} L ${x(end).toFixed(2)} ${y(0).toFixed(2)} L ${x(start).toFixed(2)} ${y(0).toFixed(2)} Z` : ''
  const sx = x(instant)
  const sy = y(height)

  return (
    <svg className="solar-arc" viewBox="0 0 720 184" role="img" aria-label="观测地全天太阳高度、暮光和作息截止时刻">
      <defs>
        <linearGradient id={id + '-day'} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.01" />
        </linearGradient>
        <clipPath id={id + '-above'}>
          <rect x="36" y="0" width="648" height={y(0)} />
        </clipPath>
      </defs>
      {[0, -6, -12, -18].map((h, i) => (
        <g key={h}>
          {i < 3 && <rect x="36" width="648" y={y(h)} height={6 * 0.78} fill="var(--info)" opacity={0.08 + i * 0.065} />}
          <path d={'M36 ' + y(h) + 'H684'} stroke={i ? 'var(--line)' : 'var(--muted)'} strokeDasharray={i ? '2 5' : '5 5'} />
        </g>
      ))}
      {[60, 30, 0, -30, -60].map(h => (
        <text key={h} x="29" y={y(h) + 3} textAnchor="end">
          {h}°
        </text>
      ))}
      {ticks.map(({ t, label }) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1="13" y2="158" stroke="var(--line)" strokeDasharray="2 6" />
          <text x={x(t)} y="178" textAnchor="middle">
            {label}
          </text>
        </g>
      ))}
      {area && <path d={area} fill={`url(#${id}-day)`} clipPath={`url(#${id}-above)`} />}
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth="2.3" strokeLinejoin="round" />
      {cutoff !== undefined && (
        <g>
          <line x1={x(cutoff)} x2={x(cutoff)} y1="12" y2="158" stroke="var(--warn)" strokeDasharray="3 4" />
          <text x={x(cutoff) + (x(cutoff) > 575 ? -4 : 4)} y="13" textAnchor={x(cutoff) > 575 ? 'end' : 'start'}>
            截止 {clock(cutoff)}
          </text>
        </g>
      )}
      <g className="solar-beacon">
        <circle cx={sx} cy={sy} r="10" fill="var(--accent)" opacity="0.2" className="sky-bead-pulse" />
        <circle cx={sx} cy={sy} r="3.8" fill="var(--tip)" stroke="var(--accent)" strokeWidth="1.2" />
      </g>
    </svg>
  )
}
