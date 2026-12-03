import { memo, useMemo, useState } from 'react'
import { shortYieldWickLimits, type DailyBar } from '../shared/dailyBars'

interface Props {
  bars?: DailyBar[]
  redUp: boolean
  decimals: number
  compact?: boolean
  limitYieldWicks?: boolean
}

export const DailyCandles = memo(function DailyCandles({ bars, redUp, decimals, compact = false, limitYieldWicks = false }: Props) {
  const [selectedDay, setDay] = useState<string>()
  const limits = useMemo(() => limitYieldWicks && bars ? shortYieldWickLimits(bars) : undefined, [limitYieldWicks, bars])
  if (!bars?.length) return <div className="daily-empty">{bars ? '暂无日 K 数据' : '正在读取日 K…'}</div>

  const rows = compact ? bars.slice(-30) : bars
  const last = rows.length - 1
  const index = rows.findIndex(b => b.day === selectedDay)
  const selected = rows[index < 0 ? last : index]
  const selectedLimit = limits?.get(selected.day)
  const folded = rows.some(b => limits?.has(b.day))
  const hi = Math.max(...rows.map(b => limits?.get(b.day)?.high ?? b.high))
  const lo = Math.min(...rows.map(b => limits?.get(b.day)?.low ?? b.low))
  const w = compact ? 156 : 680, h = compact ? 40 : 154, padding = compact ? 3 : 7
  const step = w / rows.length
  const x = (i: number) => (i + 0.5) * step
  const y = (v: number) => hi === lo ? h / 2 : padding + (hi - v) / (hi - lo) * (h - 2 * padding)
  const up = redUp ? 'var(--mkt-red)' : 'var(--mkt-green)'
  const down = redUp ? 'var(--mkt-green)' : 'var(--mkt-red)'
  const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
  const note = folded ? ' · 极端影线已折叠' : ''
  const chart = <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`${rows[0].day} 至 ${rows[last].day} · ${rows.length} 根日 K${note}`}>
    {!compact && [hi, (hi + lo) / 2, lo].map((v, i) =>
      <line key={i} x1={0} x2={w} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeDasharray="3 4" />)}
    {!compact && index >= 0 && <line x1={x(index)} x2={x(index)} y1={0} y2={h} stroke="var(--muted)" strokeDasharray="3 3" />}
    {rows.map((bar, i) => {
      const color = bar.close === bar.open ? 'var(--muted)' : bar.close > bar.open ? up : down
      const bodyWidth = Math.min(compact ? 6 : 12, step * 0.65)
      const wick = limits?.get(bar.day) ?? bar
      const cut = (value: number) => <line x1={x(i) - bodyWidth / 2} x2={x(i) + bodyWidth / 2}
        y1={y(value) + 1} y2={y(value) - 1} stroke={color} vectorEffect="non-scaling-stroke" />
      return <g key={bar.day} fill={color}>
        <line x1={x(i)} x2={x(i)} y1={y(wick.high)} y2={y(wick.low)} stroke={color} vectorEffect="non-scaling-stroke" />
        {wick.high !== bar.high && cut(wick.high)}
        {wick.low !== bar.low && cut(wick.low)}
        <rect x={x(i) - bodyWidth / 2} y={Math.min(y(bar.open), y(bar.close))}
          width={bodyWidth} height={Math.max(compact ? 1 : 1.4, Math.abs(y(bar.close) - y(bar.open)))} />
      </g>
    })}
  </svg>
  if (compact) return <div className="daily-mini" title={`最近 ${rows.length} 个交易日${note}`}>{chart}</div>

  return <div className="daily-detail">
    <div className="daily-legend">
      <strong>日 K</strong><time>{selected.day}</time>
      {([['开', selected.open], [selectedLimit && selectedLimit.high !== selected.high ? '原始高' : '高', selected.high],
        [selectedLimit && selectedLimit.low !== selected.low ? '原始低' : '低', selected.low], ['收', selected.close]] as const)
        .map(([label, val]) => <span key={label}>{label} <b>{fmt(val)}</b></span>)}
    </div>
    <div className="daily-main">
      <div className="daily-plot" tabIndex={0} role="group" aria-label="逐日行情，按左右方向键切换交易日"
        onPointerMove={e => {
          const bounds = e.currentTarget.getBoundingClientRect()
          const i = Math.floor((e.clientX - bounds.left) / bounds.width * rows.length)
          setDay(rows[Math.max(0, Math.min(last, i))].day)
        }}
        onPointerLeave={() => setDay(undefined)} onBlur={() => setDay(undefined)}
        onKeyDown={e => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
          e.preventDefault()
          const i = (index < 0 ? last : index) + (e.key === 'ArrowLeft' ? -1 : 1)
          setDay(rows[Math.max(0, Math.min(last, i))].day)
        }}>{chart}</div>
      <div className="daily-axis" aria-hidden="true"><span>{fmt(hi)}</span>{hi !== lo && <span>{fmt(lo)}</span>}</div>
    </div>
    <div className="daily-dates"><time>{rows[0].day}</time><span>近 6 个月 · {rows.length} 个交易日{note}</span><time>{rows[last].day}</time></div>
  </div>
})
