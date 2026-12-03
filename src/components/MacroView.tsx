import { memo, useId, useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Activity, DollarSign, Flame, Landmark, X } from 'lucide-react'
import { computeMacroInsights, type MacroQuote, type MacroState } from '../shared/macro'

import { DailyCandles } from './DailyCandles'
import type { DailyBar } from '../shared/dailyBars'

const EASE = [0.22, 1, 0.36, 1] as const

function fmtMacroVal(q: MacroQuote, val = q.price) {
  if (val === undefined || !Number.isFinite(val)) return '—'
  const num = val.toLocaleString('en-US', { minimumFractionDigits: q.decimals, maximumFractionDigits: q.decimals })
  return q.isRate ? num + '%' : num
}

function fmtDelta(q: MacroQuote) {
  if (q.isRate) {
    if (q.changeBps === undefined || !Number.isFinite(q.changeBps)) return '—'
    const sign = q.changeBps > 0 ? '+' : ''
    return `${sign}${q.changeBps.toFixed(1)} bp`
  }
  if (q.changePct === undefined || !Number.isFinite(q.changePct)) return '—'
  const sign = q.changePct > 0 ? '+' : ''
  return `${sign}${q.changePct.toFixed(2)}%`
}

function fmtSignedRaw(val: number | undefined, decimals: number) {
  if (val === undefined || !Number.isFinite(val)) return '—'
  const sign = val > 0 ? '+' : ''
  return sign + val.toFixed(decimals)
}

function macroTone(val: number | undefined, redUp: boolean) {
  if (val === undefined || Math.abs(val) < 1e-6) return 'flat'
  const up = val > 0
  return up ? (redUp ? 'tone-red' : 'tone-green') : (redUp ? 'tone-green' : 'tone-red')
}

/* ================= US Treasury Yield Curve Chart (3M -> 1Y -> 2Y -> 10Y) ================= */

const YieldCurveCard = memo(function YieldCurveCard({
  rates,
  spread2s10s,
  spread3m10y,
  inverted,
  selectedId,
  onSelect
}: {
  rates: MacroQuote[]
  spread2s10s?: number
  spread3m10y?: number
  inverted: boolean
  selectedId: string | null
  onSelect: (id: string) => void
}) {
  const uid = useId().replaceAll(':', '')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const w = 340, h = 132, padX = 28, padTop = 18, padBot = 24
  const validNow = rates.map(r => r.price).filter((v): v is number => v !== undefined)
  const validPrev = rates.map(r => r.prevClose).filter((v): v is number => v !== undefined)
  const all = [...validNow, ...validPrev]
  const hasData = validNow.length >= 2
  const minVal = hasData ? Math.min(...all) - 0.12 : 3.5
  const maxVal = hasData ? Math.max(...all) + 0.12 : 5.2
  const span = Math.max(0.25, maxVal - minVal)

  // Non-uniform spacing reflecting maturity feel: 3M, 1Y, 2Y, 10Y
  const xPos = [0, 0.28, 0.56, 1].map(r => padX + r * (w - padX * 2))
  const toY = (v: number) => padTop + (h - padTop - padBot) * (1 - (v - minVal) / span)

  const curPts = rates.map((r, i) => r.price !== undefined ? { x: xPos[i], y: toY(r.price), q: r, i } : null).filter((x): x is NonNullable<typeof x> => x !== null)
  const prevPts = rates.map((r, i) => r.prevClose !== undefined ? { x: xPos[i], y: toY(r.prevClose) } : null).filter((x): x is NonNullable<typeof x> => x !== null)

  const smoothLine = (pts: { x: number; y: number }[]) => {
    if (pts.length < 2) return ''
    let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`
    for (let i = 1; i < pts.length; i++) {
      const p0 = pts[i - 1], p1 = pts[i]
      const cx = ((p0.x + p1.x) / 2).toFixed(1)
      d += ` C${cx},${p0.y.toFixed(1)} ${cx},${p1.y.toFixed(1)} ${p1.x.toFixed(1)},${p1.y.toFixed(1)}`
    }
    return d
  }

  const curPath = smoothLine(curPts)
  const prevPath = smoothLine(prevPts)
  const areaPath = curPath && curPts.length >= 2
    ? `${curPath} L${curPts[curPts.length - 1].x.toFixed(1)},${h - padBot} L${curPts[0].x.toFixed(1)},${h - padBot} Z`
    : ''
  const curveColor = inverted ? 'var(--neg)' : 'var(--accent)'
  const activeNode = hoverIdx !== null ? rates[hoverIdx] : null

  return <section className="macro-curve-card">
    <div className="macro-curve-head">
      <div>
        <span className="macro-sec-label"><Landmark size={12} />美债收益率曲线</span>
        <small>{activeNode ? `${activeNode.name} · ${fmtMacroVal(activeNode)} (${fmtDelta(activeNode)})` : '3M → 1Y → 2Y → 10Y 期限结构'}</small>
      </div>
      <span className={'macro-spread-pill' + (inverted ? ' is-inv' : '')}>
        2s10s {spread2s10s !== undefined ? `${spread2s10s > 0 ? '+' : ''}${spread2s10s.toFixed(1)} bp` : '—'}
        <em>{inverted ? '倒挂' : '正常'}</em>
      </span>
    </div>

    <div className="macro-curve-svg-wrap">
      {hasData ? (
        <svg viewBox={`0 0 ${w} ${h}`} className="macro-curve-svg">
          <defs>
            <linearGradient id={uid + 'yc'} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={curveColor} stopOpacity=".10" />
              <stop offset="100%" stopColor={curveColor} stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0.2, 0.5, 0.8].map(r => {
            const gy = padTop + r * (h - padTop - padBot)
            return <line key={r} x1={padX - 8} y1={gy} x2={w - padX + 8} y2={gy} stroke="var(--line)" strokeDasharray="2 3" />
          })}
          {prevPath && <path d={prevPath} fill="none" stroke="var(--faint)" strokeOpacity=".55" strokeWidth="1.3" strokeDasharray="4 3" />}
          {areaPath && <motion.path d={areaPath} fill={`url(#${uid}yc)`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.45, ease: EASE }} />}
          {curPath && <motion.path d={curPath} fill="none" stroke={curveColor} strokeWidth="2.2" strokeLinecap="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.55, ease: EASE }} />}
          {curPts.map(pt => {
            const isSel = selectedId === pt.q.id || hoverIdx === pt.i
            return <g
              key={pt.q.id}
              style={{ cursor: 'pointer' }}
              onMouseEnter={() => setHoverIdx(pt.i)}
              onMouseLeave={() => setHoverIdx(null)}
              onClick={() => onSelect(pt.q.id)}
            >
              <circle cx={pt.x} cy={pt.y} r={isSel ? 5.5 : 4} fill={curveColor} stroke="var(--base)" strokeWidth="1.6" />
              <text x={pt.x} y={pt.y - 9} textAnchor="middle" className="yc-val">{pt.q.price!.toFixed(2)}%</text>
              <text x={pt.x} y={h - 6} textAnchor="middle" className="yc-lbl">{pt.q.tag}</text>
            </g>
          })}
        </svg>
      ) : (
        <div className="etf-chart-empty">正在读取美债期限收益率…</div>
      )}
    </div>

    <div className="macro-curve-foot">
      <span><i className="dot-main" style={{ background: curveColor }} /> 今日实时</span>
      <span><i className="dot-bench" /> 昨日收盘</span>
      <span className="macro-3m10y">3m10y 利差 <b>{spread3m10y !== undefined ? `${spread3m10y > 0 ? '+' : ''}${spread3m10y.toFixed(1)} bp` : '—'}</b></span>
    </div>
  </section>
})

/* ================= Interactive Macro Spotlight Detail ================= */

const isShortTreasury = (q: MacroQuote) => q.id === 'us3m' || q.id === 'us1y'

function MacroSpotlight({ quote, bars, redUp, onClose }: { quote: MacroQuote; bars?: DailyBar[]; redUp: boolean; onClose: () => void }) {
  const tone = macroTone(quote.change, redUp)
  return <motion.section
    className={'mkt-spotlight ' + tone}
    initial={{ opacity: 0, height: 0, marginBottom: 0 }}
    animate={{ opacity: 1, height: 'auto', marginBottom: 10 }}
    exit={{ opacity: 0, height: 0, marginBottom: 0 }}
    transition={{ duration: 0.2, ease: EASE }}
  >
    <div className="mkt-spot-head">
      <div>
        <span className="mkt-tag">{quote.tag}</span>
        <strong>{quote.name}</strong>
        <small>{quote.sub}</small>
      </div>
      <div className="mkt-spot-readout">
        <b>{fmtMacroVal(quote)}</b>
        <span className={'mkt-pill ' + tone}>{fmtDelta(quote)}</span>
        <button className="icon-btn" aria-label="收起详情" onClick={onClose}><X size={14} /></button>
      </div>
    </div>
    <DailyCandles bars={bars} redUp={redUp} decimals={quote.decimals} limitYieldWicks={isShortTreasury(quote)} />
    <div className="mkt-spot-stats">
      <span>昨收 <b>{fmtMacroVal(quote, quote.prevClose)}</b></span>
      <span>开盘 <b>{fmtMacroVal(quote, quote.open)}</b></span>
      <span>最高 <b>{fmtMacroVal(quote, quote.high)}</b></span>
      <span>最低 <b>{fmtMacroVal(quote, quote.low)}</b></span>
      <span>变动 <b>{quote.isRate ? fmtDelta(quote) : fmtSignedRaw(quote.change, quote.decimals)}</b></span>
      <span>数据源 <b>{(quote.source || '—').toUpperCase()}</b></span>
    </div>
  </motion.section>
}

/* ================= Main Macro Indicators View ================= */

export const MacroView = memo(function MacroView({
  macro,
  redUp,
  now
}: {
  macro: MacroState
  redUp: boolean
  now: number
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const insights = useMemo(() => computeMacroInsights(macro.quotes), [macro.quotes])
  const rates = useMemo(() => macro.quotes.filter(q => q.group === 'rates'), [macro.quotes])
  const energyVol = useMemo(() => macro.quotes.filter(q => q.group === 'energy_vol'), [macro.quotes])
  const fx = useMemo(() => macro.quotes.filter(q => q.group === 'fx'), [macro.quotes])
  const selected = selectedId ? macro.quotes.find(q => q.id === selectedId) : null
  const secsLeft = Math.max(0, Math.ceil((macro.next - now) / 1000))

  const renderCard = (q: MacroQuote, compact = false, idx = 0) => {
    const tone = macroTone(q.change, redUp)
    const isSel = selectedId === q.id
    return <motion.button
      key={q.id}
      type="button"
      className={'macro-card' + (isSel ? ' selected' : '') + (compact ? ' is-rate' : '')}
      onClick={() => setSelectedId(isSel ? null : q.id)}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, delay: Math.min(0.24, idx * 0.028), ease: EASE }}
    >
      <header>
        <div className="macro-title">
          <strong>{q.name}</strong>
          <small>{q.sub}</small>
        </div>
        <span className="mkt-tag">{q.tag}</span>
      </header>
      <div className="macro-val-row">
        <b>{fmtMacroVal(q)}</b>
        <span className={'mkt-pill ' + tone}>{fmtDelta(q)}</span>
      </div>
      <div className="macro-spark">
        <DailyCandles bars={macro.daily?.[q.id]} redUp={redUp} decimals={q.decimals} compact limitYieldWicks={isShortTreasury(q)} />
      </div>
      <footer>
        <span>昨收 {fmtMacroVal(q, q.prevClose)}</span>
        <span className="mkt-hl">{q.error ? '重试中' : q.unit}</span>
      </footer>
    </motion.button>
  }

  const detail = selected && <MacroSpotlight key={selected.id} quote={selected} bars={macro.daily?.[selected.id]} redUp={redUp} onClose={() => setSelectedId(null)} />
  return <div className="macro-root">
    {/* Top Macro Regime Strip */}
    <div className="mkt-pulse macro-pulse">
      <div className="mkt-breadth">
        <span className="macro-chip">
          <Landmark size={12} /> 2s10s 利差
          <b className={insights.inverted2s10s ? 'tone-red' : 'tone-green'}>
            {insights.spread2s10sBps !== undefined ? `${insights.spread2s10sBps > 0 ? '+' : ''}${insights.spread2s10sBps.toFixed(1)} bp` : '—'}
          </b>
        </span>
        <i className="mkt-sep" />
        <span className="macro-chip">
          <Activity size={12} /> VIX 情绪
          {insights.vixRegime ? (
            <em className={'vix-tag vix-' + insights.vixRegime.tone}>{insights.vixRegime.label}</em>
          ) : <b>—</b>}
        </span>
        <i className="mkt-sep" />
        <span className="macro-chip">
          3m10y <b>{insights.spread3m10yBps !== undefined ? `${insights.spread3m10yBps > 0 ? '+' : ''}${insights.spread3m10yBps.toFixed(1)} bp` : '—'}</b>
        </span>
      </div>
      <span className="mkt-meta">{macro.updatedAt ? '更新于 ' + new Date(macro.updatedAt).toLocaleTimeString('en-GB') : '正在连接宏观源…'}</span>
    </div>

    <AnimatePresence initial={false}>
      {selected?.group === 'rates' && detail}
    </AnimatePresence>

    {/* Zone 1: US Treasury Yield Curve + 4 Rate Cards */}
    <div className="macro-rates-row">
      <YieldCurveCard
        rates={rates}
        spread2s10s={insights.spread2s10sBps}
        spread3m10y={insights.spread3m10yBps}
        inverted={insights.inverted2s10s}
        selectedId={selectedId}
        onSelect={id => setSelectedId(prev => prev === id ? null : id)}
      />
      <div className="macro-rates-grid">
        {rates.map((q, i) => renderCard(q, true, i))}
      </div>
    </div>

    {/* Zone 2: Energy & Volatility (Brent, VIX, VVIX) */}
    <div className="macro-group-block">
      <div className="macro-group-head"><Flame size={12} /><span>能源与波动率</span></div>
      <div className="macro-three-grid">
        {energyVol.map((q, i) => renderCard(q, false, 4 + i))}
      </div>
    </div>

    <AnimatePresence initial={false}>
      {selected && selected.group !== 'rates' && detail}
    </AnimatePresence>

    {/* Zone 3: Dollar & FX (DXY, USD/CNY, USD/HKD) */}
    <div className="macro-group-block">
      <div className="macro-group-head"><DollarSign size={12} /><span>美元与汇率</span></div>
      <div className="macro-three-grid">
        {fx.map((q, i) => renderCard(q, false, 7 + i))}
      </div>
    </div>

    <div className="page-foot">
      <span>点击任意指标或收益率曲线节点查看近 6 个月日 K · 数据源 {macro.sourceLabel}</span>
      <span>{macro.busy ? '正在刷新宏观指标…' : `每 30 秒刷新 · ${secsLeft}s`}</span>
    </div>
  </div>
})
