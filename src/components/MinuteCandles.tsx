import { useEffect, useRef, useState } from 'react'
import { MINUTE, minuteStart, missingMinutes, type MinuteBar, type MinuteView } from '../shared/minuteBars'
import type { MarketQuote } from '../shared/studio'
import './minuteCandles.css'

const sourceName = { binance: 'Binance', kraken: 'Kraken', yahoo: 'Yahoo', sina: '新浪', eastmoney: '东方财富' }
const pad = (n: number) => String(n).padStart(2, '0')
function clock(time: number, date = false) {
  const d = new Date(time)
  return (date ? pad(d.getMonth()+1) + '/' + pad(d.getDate()) + ' ' : '') + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

// Use one horizontal slot per reported candle, including across session
// boundaries. The divider and labels still expose actual time jumps.
function layout(bars: MinuteBar[], count: number) {
  const points: {bar: MinuteBar; x: number; gap: number}[] = []
  let slot = count - 3
  for (let i = bars.length - 1; i >= 0 && slot >= 0; i--) {
    const gap = i ? (bars[i].time - bars[i-1].time) / MINUTE - 1 : 0
    points.push({ bar: bars[i], x: (slot + 0.5) / count * 100, gap })
    slot--
  }
  return points.reverse()
}

function MinutePlot({ bars, redUp, decimals, live, id }: {
  id: MarketQuote['id']; bars: MinuteBar[]; redUp: boolean; decimals: number; live: boolean
}) {
  const plot = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(720)
  const [hover, setHover] = useState<number>()
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(1, Math.round(entry.contentRect.width))))
    observer.observe(plot.current!)
    return () => observer.disconnect()
  }, [])
  const slots = Math.min(96, Math.max(32, Math.floor(width / 8)))
  const points = layout(bars, slots)
  const last = points.at(-1)!
  const index = points.findIndex(p => p.bar.time === hover)
  const selected = points[index] || last
  const high = Math.max(...points.map(p => p.bar.high))
  const low = Math.min(...points.map(p => p.bar.low))
  const unit = 10 ** -decimals
  const step = Math.max(2 * unit, Math.ceil((high - low) / (4 * unit)) * unit)
  const mid = Math.round((high + low) / (2 * unit)) * unit
  const y = (v: number) => 50 - (v - mid) / step * 20
  const fmt = (n: number) => n.toLocaleString('en-US', {minimumFractionDigits: decimals, maximumFractionDigits: decimals})
  const color = (b: MinuteBar) => b.close === b.open ? 'var(--muted)' :
    (b.close > b.open) === redUp ? 'var(--mkt-red)' : 'var(--mkt-green)'
  const mark = color(last.bar)
  const cursor = index >= 0
  let lastLabel = points[0].x
  const labels = points.filter((p, i) => {
    if (i === 0 || i === points.length - 1) return true
    const interval = slots > 65 ? 15 : 10
    if (p.bar.time / MINUTE % interval !== 0 || (p.x - lastLabel) * width < 5800 || (last.x - p.x) * width < 6500) return false
    lastLabel = p.x
    return true
  })
  const hasGap = points.some((p, i) => i > 0 && p.gap > 0 && missingMinutes(id, points[i-1].bar.time, p.bar.time))
  return <>
    <div className="daily-legend minute-legend">
      <time>{clock(selected.bar.time, true)}</time>
      {([['开',selected.bar.open],['高',selected.bar.high],['低',selected.bar.low],['收',selected.bar.close]] as const)
        .map(([label, v]) => <span key={label}>{label} <b style={label === '收' ? {color: color(selected.bar)} : undefined}>{fmt(v)}</b></span>)}
      {hasGap && <span className="minute-gap-hint" title="虚线处缺少部分分钟数据，按实际收到的 K 线排列">部分分钟缺报价</span>}
    </div>
    <div className="minute-frame">
      <div className="minute-plot" ref={plot} role="group" aria-label="1 分钟 K 线，左右方向键逐根查看，按 End 返回最新" tabIndex={0}
        onPointerMove={e => {
          const rect = e.currentTarget.getBoundingClientRect()
          const x = (e.clientX - rect.left) / rect.width * 100
          const near = points.reduce((a,b) => Math.abs(a.x - x) < Math.abs(b.x - x) ? a : b)
          setHover(Math.abs(near.x - x) * slots <= 65 ? near.bar.time : undefined)
        }}
        onPointerLeave={() => setHover(undefined)} onBlur={() => setHover(undefined)}
        onKeyDown={e => {
          if (e.key === 'Escape' || e.key === 'End') { e.preventDefault(); setHover(undefined); return }
          if (!['ArrowRight','ArrowLeft'].includes(e.key)) return
          e.preventDefault()
          const i = (cursor ? index : points.length - 1) + (e.key === 'ArrowRight' ? 1 : -1)
          setHover(points[Math.max(0, Math.min(points.length - 1, i))].bar.time)
        }}>
        {[-2,-1,0,1,2].map(n => {
          const v = mid + n * step
          return <div key={n} className="minute-level" style={{top: y(v)+'%'}}>
            {Math.abs(y(v) - y(last.bar.close)) > 11 && <span>{fmt(v)}</span>}
          </div>
        })}
        {labels.map((p,i) => <div className="minute-tick" key={p.bar.time} style={{left: p.x+'%'}}>
          {(i > 0 || (last.x - p.x) * width > 7000) &&
            <time style={{transform: i === 0 ? 'none' : p === last ? 'translateX(-70%)' : undefined}}>{clock(p.bar.time)}</time>}
        </div>)}
        <svg viewBox="0 0 1000 200" preserveAspectRatio="none" role="img" aria-label={points.length + ' 根 1 分钟 K 线'}>
          {points.map(({bar, x, gap},i) => {
            const w = 680 / slots
            const c = color(bar)
            const body = Math.abs(y(bar.open) - y(bar.close)) * 2
            return <g key={bar.time} fill={c} className={bar === last.bar && live ? 'minute-active' : undefined}>
              {i > 0 && gap > 0 && <line x1={(x + points[i-1].x)*5} x2={(x + points[i-1].x)*5} y1="0" y2="200" stroke="var(--faint)" strokeOpacity=".6" strokeDasharray="2 5" vectorEffect="non-scaling-stroke" />}
              <rect x={x*10 - 600/width} y={y(bar.high)*2} width={1200/width} height={Math.max(1,y(bar.low)*2 - y(bar.high)*2)} />
              <rect x={x*10 - w/2} y={Math.min(y(bar.open), y(bar.close))*2 - (body < 1.5 ? .75 : 0)}
                width={w} height={Math.max(1.5, body)} rx=".65" />
            </g>
          })}
        </svg>
        <div className="minute-price" style={{ top: y(last.bar.close)+'%', color: mark }}>
          {live && <i key={last.bar.close} className="minute-trade" style={{left:last.x+'%'}} />}
          <b style={{backgroundColor: mark}}>{fmt(last.bar.close)}</b>
        </div>
        {cursor && <>
          <div className="minute-cross-x" style={{left:selected.x+'%'}} />
          <div className="minute-cross-y" style={{top:y(selected.bar.close)+'%'}} />
          <i className="minute-cross-dot" style={{left:selected.x+'%',top:y(selected.bar.close)+'%'}} />
        </>}
      </div>
    </div>
  </>
}

export function MinuteCandles({ quote, view, redUp, retry }: {
  quote: MarketQuote; view?: MinuteView; redUp: boolean; retry: () => void
}) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!quote.live) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [quote.live])
  const data = view?.id === quote.id ? view : undefined
  const last = data?.bars.at(-1)
  const tick = last?.tickAt
  const live = !!(quote.live && quote.streaming && !quote.error && tick && now - tick < 15_000 && minuteStart(Math.max(now,tick)) === last?.time)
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
