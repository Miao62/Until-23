import { useSecondClock } from './useClock'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRightToLine, Minus, Plus } from 'lucide-react'
import { MINUTE, MINUTE_LIMIT, minuteStart, missingMinutes, type MinuteBar, type MinuteView } from '../shared/minuteBars'
import { atEnd, minuteRange, zoomWindow, ZOOM_LEVELS, type MinuteWindow } from '../shared/minuteViewport'
import type { MarketQuote } from '../shared/studio'
import './minuteCandles.css'

const sourceName = { binance: 'Binance', kraken: 'Kraken', yahoo: 'Yahoo', sina: '新浪', eastmoney: '东方财富' }
const pad = (n: number) => String(n).padStart(2, '0')
function clock(time: number, date = false) {
  const d = new Date(time)
  return (date ? pad(d.getMonth()+1) + '/' + pad(d.getDate()) + ' ' : '') + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

const colors = ['var(--mkt-green)', 'var(--mkt-red)', 'var(--muted)']
const tone = (b: MinuteBar, redUp: boolean) => b.close === b.open ? 2 : (b.close > b.open) === redUp ? 1 : 0
const rounded = (n: number) => Math.round(n * 100) / 100

// Batch closed candles by colour. Even a full day costs six SVG paths plus
// the forming candle. Pointer movement only updates the crosshair and legend.
function layout(bars: MinuteBar[], id: MarketQuote['id'], redUp: boolean, decimals: number, width: number, prior?: ReturnType<typeof paths>) {
  let high = -Infinity, low = Infinity
  for (const b of bars) {
    high = Math.max(high, b.high)
    low = Math.min(low, b.low)
  }
  const unit = 10 ** -decimals
  const step = Math.max(2 * unit, Math.ceil((high - low) / (4 * unit)) * unit)
  const mid = Math.round((high + low) / (2 * unit)) * unit
  // Only the forming candle changes most seconds. Do not rebuild SVG
  // paths unless geometry or a closed bar (including a backfill) changed.
  if (prior && prior.mid === mid && prior.step === step && prior.bars.length === bars.length &&
      prior.bars.at(-1)?.time === bars.at(-1)?.time &&
      bars.every((b, i) => i === bars.length - 1 || b === prior.bars[i])) return prior
  return paths(bars, id, redUp, width, mid, step)
}

function paths(bars: MinuteBar[], id: MarketQuote['id'], redUp: boolean, width: number, mid: number, step: number) {
  const count = bars.length
  const slots = Math.max(15, count) + 2
  const left = slots - count - 2
  const x = (i: number) => (left + i + .5) / slots * 100
  const y = (v: number) => 50 - (v - mid) / step * 20
  const wicks = ['', '', ''], bodies = ['', '', '']
  const wick = Math.min(1200 / width, 820 / slots)
  const body = Math.max(680 / slots, Math.min(930 / slots, 900 / width))
  const labels: number[] = []
  const interval = count <= 30 ? 5 : count <= 60 ? 10 : count <= 90 ? 15 : count <= 180 ? 30 : count <= 720 ? 60 : 120
  let gaps = '', hasGap = false
  for (let i = 0; i < count; i++) {
    const b = bars[i], cx = rounded(x(i) * 10)
    if (i && b.time - bars[i-1].time > MINUTE) {
      gaps += 'M' + rounded((x(i) + x(i-1)) * 5) + ' 0v200'
      hasGap ||= missingMinutes(id, bars[i-1].time, b.time)
    }
    if (i === count - 1 || (!i && (x(count-1) - x(i)) * width > 7200) ||
        (i && b.time / MINUTE % interval === 0 && (x(i) - x(labels.at(-1) ?? 0)) * width > 6800 &&
          (x(count-1) - x(i)) * width > 7000)) labels.push(i)
    if (i === count - 1) continue
    const c = tone(b, redUp)
    const h = Math.abs(y(b.open) - y(b.close)) * 2
    wicks[c] += 'M' + cx + ' ' + rounded(y(b.high) * 2) + 'V' + rounded(y(b.low) * 2)
    bodies[c] += 'M' + cx + ' ' + rounded(Math.min(y(b.open), y(b.close)) * 2 - (h < 1.5 ? .75 : 0)) + 'v' + rounded(Math.max(1.5, h))
  }
  return { bars, x, y, step, mid, labels, gaps, hasGap, slots, left, wick, body, wicks, bodies }
}

const MinutePlot = memo(function MinutePlot({ bars, redUp, decimals, live, id }: {
  id: MarketQuote['id']; bars: MinuteBar[]; redUp: boolean; decimals: number; live: boolean
}) {
  const plot = useRef<HTMLDivElement>(null)
  const drag = useRef<{x: number; end: number; width: number} | null>(null)
  const [width, setWidth] = useState(720)
  const [view, setView] = useState<MinuteWindow>({count: 90})
  const [hover, setHover] = useState<number>()
  const {start, end, count, latest} = minuteRange(bars, view)
  const visible = useMemo(() => bars.slice(start, end), [bars, start, end])
  const chartFor = useMemo(() => {
    let prior: ReturnType<typeof paths> | undefined
    return (data: MinuteBar[]) => (prior = layout(data, id, redUp, decimals, width, prior))
  }, [id, redUp, decimals, width])
  const chart = useMemo(() => chartFor(visible), [visible, chartFor])
  const {x,y,slots,mid,step} = chart
  const last = visible[count-1]
  const index = hover == null ? -1 : visible.findIndex(b => b.time === hover)
  const selected = visible[index] ?? last
  const mark = colors[tone(last, redUp)]
  const formatter = useMemo(() => new Intl.NumberFormat('en-US', {minimumFractionDigits: decimals, maximumFractionDigits: decimals}), [decimals])
  const fmt = formatter.format
  const zoom = useCallback((direction: 1 | -1, anchor?: number) => {
    setHover(undefined)
    setView(v => zoomWindow(bars, v, direction, anchor))
  }, [bars])
  const follow = () => { setHover(undefined); setView({count: view.count}) }
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(1, Math.round(entry.contentRect.width))))
    observer.observe(plot.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const el = plot.current!
    let previous = -Infinity
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || event.metaKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
      event.preventDefault()
      if (event.timeStamp - previous < 90) return
      previous = event.timeStamp
      const bounds = el.getBoundingClientRect()
      const anchor = ((event.clientX - bounds.left) / bounds.width * slots - chart.left) / count
      zoom(event.deltaY < 0 ? 1 : -1, Math.max(0, Math.min(1, anchor)))
    }
    el.addEventListener('wheel', wheel, {passive: false})
    return () => el.removeEventListener('wheel', wheel)
  }, [zoom, slots, count, chart.left])

  const h = Math.abs(y(last.open) - y(last.close)) * 2
  const cx = x(count-1) * 10
  return <>
    <div className="daily-legend minute-legend">
      <time>{clock(selected.time, true)}</time>
      {([['开',selected.open],['高',selected.high],['低',selected.low],['收',selected.close]] as const)
        .map(([label, v]) => <span key={label}>{label} <b style={label === '收' ? {color: colors[tone(selected, redUp)]} : undefined}>{fmt(v)}</b></span>)}
      {chart.hasGap && <span className="minute-gap-hint" title="虚线处缺少部分分钟数据，按实际收到的 K 线排列">部分分钟缺报价</span>}
    </div>
    <div className="minute-frame">
      <div className="minute-plot" ref={plot} role="group" tabIndex={0}
        aria-label="1 分钟 K 线，滚轮或加减键缩放，拖动或左右方向键回看，按 End 返回最新"
        onPointerDown={e => {
          if (e.button !== 0 || count === bars.length) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = {x:e.clientX, end, width}
        }}
        onPointerMove={e => {
          if (drag.current) {
            const initial = drag.current
            const delta = Math.round((initial.x - e.clientX) / initial.width * slots)
            setView(atEnd(bars, view.count, initial.end + delta))
            setHover(undefined)
            return
          }
          const rect = e.currentTarget.getBoundingClientRect()
          const i = Math.floor((e.clientX - rect.left) / rect.width * slots) - chart.left
          setHover(visible[i]?.time)
        }}
        onLostPointerCapture={() => { drag.current = null }}
        onPointerLeave={() => setHover(undefined)} onBlur={() => setHover(undefined)}
        onKeyDown={e => {
          if (e.ctrlKey || e.metaKey || e.altKey) return
          if (e.key === 'Escape' || e.key === 'End') { e.preventDefault(); follow(); return }
          if (['+', '=', '-'].includes(e.key)) { e.preventDefault(); zoom(e.key === '-' ? -1 : 1); return }
          if (!['ArrowRight','ArrowLeft','Home'].includes(e.key)) return
          e.preventDefault()
          const target = e.key === 'Home' ? 0 : (index >= 0 ? start + index : end - 1) + (e.key === 'ArrowRight' ? 1 : -1)
          const i = Math.max(0, Math.min(bars.length - 1, target))
          if (i < start || i >= end) setView(atEnd(bars, view.count, i < start ? i + count : i + 1))
          setHover(bars[i].time)
        }}>
        {[-2,-1,0,1,2].map(n => {
          const v = mid + n * step
          return <div key={n} className="minute-level" style={{top: y(v)+'%'}}>
            {Math.abs(y(v) - y(last.close)) > 11 && <span>{fmt(v)}</span>}
          </div>
        })}
        {chart.labels.map(i => <div className="minute-tick" key={visible[i].time} style={{left: x(i)+'%'}}>
          <time style={{transform: i === count-1 ? 'translateX(-80%)' : i === 0 ? 'none' : undefined}}>{clock(visible[i].time)}</time>
        </div>)}
        <svg viewBox="0 0 1000 200" preserveAspectRatio="none" role="img" aria-label={count + ' 根 1 分钟 K 线'}>
          {chart.gaps && <path d={chart.gaps} stroke="var(--faint)" strokeOpacity=".6" strokeDasharray="2 5" vectorEffect="non-scaling-stroke" />}
          {colors.map((c,i) => <g key={c} stroke={c} fill="none">
            <path d={chart.wicks[i]} strokeWidth={chart.wick}/>
            <path d={chart.bodies[i]} strokeWidth={chart.body}/>
          </g>)}
          <g fill={mark} className={latest && live ? 'minute-active' : undefined}>
            <rect x={cx - chart.wick/2} y={y(last.high)*2} width={chart.wick} height={Math.max(1,y(last.low)*2 - y(last.high)*2)} />
            <rect x={cx - chart.body/2} y={Math.min(y(last.open), y(last.close))*2 - (h < 1.5 ? .75 : 0)}
              width={chart.body} height={Math.max(1.5, h)} rx=".5" />
          </g>
        </svg>
        <div className="minute-price" style={{ top: y(last.close)+'%', color: mark }}>
          {latest && live && <i key={last.close} className="minute-trade" style={{left:x(count-1)+'%'}} />}
          <b style={{backgroundColor: mark}}>{fmt(last.close)}</b>
        </div>
        {index >= 0 && <>
          <div className="minute-cross-x" style={{left:x(index)+'%'}} />
          <div className="minute-cross-y" style={{top:y(selected.close)+'%'}} />
          <i className="minute-cross-dot" style={{left:x(index)+'%',top:y(selected.close)+'%'}} />
        </>}
      </div>
    </div>
    <div className="minute-tools">
      <div className="minute-zoom" role="group" aria-label="分钟图缩放">
        <button aria-label="缩小" title="缩小，查看更多分钟" disabled={count >= bars.length} onClick={() => zoom(-1)}><Minus size={14}/></button>
        <span>{count} 根</span>
        <button aria-label="放大" title="放大，查看细节" disabled={count <= ZOOM_LEVELS[0]} onClick={() => zoom(1)}><Plus size={14}/></button>
        <button aria-pressed={view.count === MINUTE_LIMIT} title="最新一分钟往前 24 小时，仅显示有报价的分钟"
          onClick={() => { setHover(undefined); setView({count: MINUTE_LIMIT}) }}>1 天</button>
      </div>
      <span className="minute-span">{clock(visible[0].time,true)} – {clock(last.time,new Date(visible[0].time).getDate() !== new Date(last.time).getDate())}</span>
      {!latest ? <button className="minute-follow" onClick={follow}><ArrowRightToLine size={14}/>回到最新</button> :
        <span className="minute-instructions">滚轮缩放 · 拖动回看</span>}
    </div>
  </>
})

export function MinuteCandles({ quote, view, redUp, retry }: {
  quote: MarketQuote; view?: MinuteView; redUp: boolean; retry: () => void
}) {
  const now = useSecondClock(!!quote.live)
  const data = view?.id === quote.id ? view : undefined
  const last = data?.bars.at(-1)
  const tick = last?.tickAt
  const live = !!(quote.live && quote.streaming && !quote.error && tick && tick <= now + 5000 && now - tick < 15_000 && minuteStart(Math.max(now,tick)) === last?.time)
  const countdown = tick ? Math.ceil((minuteStart(tick) + MINUTE - Math.max(now,tick)) / 1000) : 0
  const status = !quote.live ? '休市' : quote.error ? '报价重连中' : live ? '距收线 ' + countdown + ' 秒'
    : tick && now - tick >= 15_000 ? '报价延迟' : '等待新报价'
  return <div className="daily-detail minute-detail">
    {data && last ? <MinutePlot id={quote.id} bars={data.bars} decimals={quote.decimals} live={live} redUp={redUp} /> :
      <div className="daily-empty minute-empty" role="status">
        {data?.failed && !data.loading ? <>暂无分钟数据<button className="subtle compact-btn" onClick={retry}>重试</button></> : '正在读取 1 分钟 K 线…'}
      </div>}
    {data && last && <div className="minute-foot">
      <span>{data.failed ? '历史数据重试中' : data.loading && data.bars.length < 2 ? '正在补充历史…' : sourceName[data.source]}
        {data.supplement && data.supplement !== data.source ? ' + ' + sourceName[data.supplement] : ''}
        {tick && quote.source === 'sina' && data.source !== 'sina' && data.supplement !== 'sina' ? ' + 新浪' : ''} · 本地时间</span>
      <span>{tick ? '报价 ' + new Date(tick).toLocaleTimeString('en-GB') : '最后一根 ' + clock(last.time)}
        <i className={'signal ' + (live ? 'ok' : 'quiet')} />{status}</span>
    </div>}
  </div>
}
