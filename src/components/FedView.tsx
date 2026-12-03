import { memo, useId, useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Calendar, Flame, Landmark, Sparkles, TrendingUp, X } from 'lucide-react'
import type { FedDataPoint, FedIndicator, FedMacroState, FomcMeeting } from '../shared/fed'

const EASE = [0.22, 1, 0.36, 1] as const

function fmtIndVal(ind: FedIndicator, val: number | undefined) {
  if (val === undefined || !Number.isFinite(val)) return '—'
  if (ind.unit === '万人') return `${val > 0 ? '+' : ''}${val.toFixed(1)}万`
  return `${val.toFixed(ind.decimals)}%`
}

function daysUntil(dateStr: string): number {
  const target = new Date(dateStr + 'T23:59:59').getTime()
  return Math.max(0, Math.ceil((target - Date.now()) / 86_400_000))
}

function surpriseMeta(ind: FedIndicator, pt?: FedDataPoint) {
  if (!pt || pt.actual === undefined || pt.forecast === undefined) return null
  const diff = Number((pt.actual - pt.forecast).toFixed(2))
  if (Math.abs(diff) < 0.005) return { label: '符合预期', cls: 'surp-match' }
  const sign = diff > 0 ? '+' : ''
  const suffix = ind.unit === '万人' ? '万' : '%'
  // For inflation (CPI/PCE), higher than expected is hawkish/hot (warm red); for NFP higher is strong
  const hot = ind.id === 'nfp' ? diff < 0 : diff > 0
  return {
    label: `${diff > 0 ? '超预期' : '低于预期'} ${sign}${diff}${suffix}`,
    cls: hot ? 'surp-hot' : 'surp-cool'
  }
}

/* ================= Mini Inflation / Labor Sparkline (with 2% target line) ================= */

const FedMiniSpark = memo(function FedMiniSpark({ ind }: { ind: FedIndicator }) {
  const uid = useId().replaceAll(':', '')
  const pts = ind.history.map(h => h.actual).filter((v): v is number => v !== undefined)
  const w = 180, h = 34, pad = 3
  if (pts.length < 2) {
    return <svg viewBox={`0 0 ${w} ${h}`} className="spark-svg" preserveAspectRatio="none" aria-hidden="true">
      <line x1="0" y1={h / 2} x2={w} y2={h / 2} stroke="var(--line)" strokeDasharray="3 3" />
    </svg>
  }
  const all = ind.target !== undefined ? [...pts, ind.target] : pts
  const min = Math.min(...all), max = Math.max(...all)
  const span = Math.max(0.2, max - min)
  const toY = (v: number) => pad + (h - pad * 2) * (1 - (v - min) / span)
  const line = pts.map((v, i) => `${i === 0 ? 'M' : 'L'}${((i / (pts.length - 1)) * w).toFixed(1)},${toY(v).toFixed(1)}`).join(' ')
  const area = `${line} L${w},${h} L0,${h} Z`
  const color = ind.target !== undefined && pts[pts.length - 1] > ind.target + 0.5 ? 'var(--neg)' : 'var(--accent)'

  return <svg viewBox={`0 0 ${w} ${h}`} className="spark-svg" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id={uid + 'f'} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor={color} stopOpacity=".24" />
        <stop offset="100%" stopColor={color} stopOpacity="0" />
      </linearGradient>
    </defs>
    {ind.target !== undefined && (
      <line x1="0" y1={toY(ind.target)} x2={w} y2={toY(ind.target)} stroke="var(--pos)" strokeOpacity=".5" strokeWidth="1" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
    )}
    <path d={area} fill={`url(#${uid}f)`} />
    <path d={line} fill="none" stroke={color} strokeWidth="1.7" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    <circle cx={w - 1.5} cy={toY(pts[pts.length - 1])} r="2.4" fill={color} />
  </svg>
})

/* ================= Market-Implied Fed Rate Path SVG (CME FedWatch Futures) ================= */

const RatePathChart = memo(function RatePathChart({
  effr,
  meetings,
  selectedId,
  onSelect
}: {
  effr?: number
  meetings: FomcMeeting[]
  selectedId: string | null
  onSelect: (id: string) => void
}) {
  const uid = useId().replaceAll(':', '')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const plotted = meetings.filter(m => m.impliedRate !== undefined).slice(0, 6)
  const w = 420, h = 128, padX = 28, padTop = 20, padBot = 24
  const vals = [...plotted.map(m => m.impliedRate!), ...(effr !== undefined ? [effr] : [])]
  const hasData = plotted.length >= 2
  const minVal = hasData ? Math.min(...vals) - 0.15 : 3.5
  const maxVal = hasData ? Math.max(...vals) + 0.15 : 4.8
  const span = Math.max(0.3, maxVal - minVal)
  const toY = (v: number) => padTop + (h - padTop - padBot) * (1 - (v - minVal) / span)
  const toX = (i: number) => plotted.length > 1 ? padX + (i / (plotted.length - 1)) * (w - padX * 2) : w / 2

  const pts = plotted.map((m, i) => ({ x: toX(i), y: toY(m.impliedRate!), m, i }))
  const path = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
  const area = path && pts.length >= 2 ? `${path} L${pts[pts.length - 1].x.toFixed(1)},${h - padBot} L${pts[0].x.toFixed(1)},${h - padBot} Z` : ''
  const active = hoverIdx !== null ? plotted[hoverIdx] : (plotted.find(m => m.id === selectedId) ?? plotted[plotted.length - 1])
  const lastBps = active?.changeBps

  return <section className="fed-path-card">
    <div className="fed-path-head">
      <div>
        <span className="macro-sec-label"><TrendingUp size={12} />市场隐含利率路径 (Fed Funds Futures)</span>
        <small>
          {active
            ? `${active.label}${active.hasSep ? ' · 含点阵图' : ''} · 隐含 ${active.impliedRate!.toFixed(2)}% (${lastBps !== undefined ? (lastBps > 0 ? '+' : '') + lastBps.toFixed(0) + ' bp' : '—'})`
            : '基于 CME 30天联邦基金期货定价'}
        </small>
      </div>
      {lastBps !== undefined && (
        <span className={'fed-path-badge ' + (lastBps < -10 ? 'is-cut' : lastBps > 10 ? 'is-hike' : 'is-hold')}>
          {lastBps < -10 ? `定价降息 ${Math.abs(lastBps / 25).toFixed(1)} 次` : lastBps > 10 ? `定价加息 ${(lastBps / 25).toFixed(1)} 次` : '预期按兵不动'}
        </span>
      )}
    </div>

    <div className="fed-path-svg-wrap">
      {hasData ? (
        <svg viewBox={`0 0 ${w} ${h}`} className="macro-curve-svg">
          <defs>
            <linearGradient id={uid + 'rp'} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity=".10" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {effr !== undefined && (
            <g>
              <line x1={padX - 10} y1={toY(effr)} x2={w - padX + 10} y2={toY(effr)} stroke="var(--faint)" strokeOpacity=".35" strokeDasharray="4 3" />
              <text x={w - padX + 8} y={toY(effr) - 4} textAnchor="end" className="yc-lbl">当前 {effr.toFixed(2)}%</text>
            </g>
          )}
          {area && <motion.path d={area} fill={`url(#${uid}rp)`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.45, ease: EASE }} />}
          {path && <motion.path d={path} fill="none" stroke="var(--accent)" strokeOpacity=".86" strokeWidth="2" strokeLinejoin="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.55, ease: EASE }} />}
          {pts.map(p => {
            const isSel = hoverIdx === p.i || selectedId === p.m.id
            return <g
              key={p.m.id}
              style={{ cursor: 'pointer' }}
              onMouseEnter={() => setHoverIdx(p.i)}
              onMouseLeave={() => setHoverIdx(null)}
              onClick={() => onSelect(p.m.id)}
            >
              <circle cx={p.x} cy={p.y} r={isSel ? 5.2 : 3.8} fill={p.m.hasSep ? 'var(--warn)' : 'var(--accent)'} stroke="var(--base)" strokeWidth="1.6" />
              <text x={p.x} y={p.y - 9} textAnchor="middle" className="yc-val">{p.m.impliedRate!.toFixed(2)}%</text>
              <text x={p.x} y={h - 6} textAnchor="middle" className="yc-lbl">{String(p.m.year).slice(-2)}/{String(p.m.month).padStart(2, '0')}{p.m.hasSep ? '★' : ''}</text>
            </g>
          })}
        </svg>
      ) : (
        <div className="etf-chart-empty">正在读取 CME 联邦基金期货合约构建市场利率路径…</div>
      )}
    </div>

    <div className="fed-meeting-strip">
      {meetings.slice(0, 6).map(m => (
        <button
          key={m.id}
          type="button"
          className={'fed-meet-pill' + (selectedId === m.id ? ' on' : '')}
          onClick={() => onSelect(m.id)}
          title={`${m.label}${m.hasSep ? '（含经济预测与点阵图 SEP）' : ''}`}
        >
          <span>{m.month}月{m.decisionDate.slice(-2)}日</span>
          {m.hasSep && <em>★</em>}
        </button>
      ))}
    </div>
  </section>
})

/* ================= Interactive Actual vs Forecast History Detail Panel ================= */

const IndicatorDetail = memo(function IndicatorDetail({ ind, onClose }: { ind: FedIndicator; onClose: () => void }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const hist = ind.history.slice(-12)
  const w = 620, h = 118, padX = 24, padTop = 16, padBot = 22
  const vals = hist.flatMap(p => [p.actual, p.forecast]).filter((v): v is number => v !== undefined)
  if (ind.target !== undefined) vals.push(ind.target)
  const minVal = vals.length ? Math.min(...vals) - 0.3 : 0
  const maxVal = vals.length ? Math.max(...vals) + 0.3 : 5
  const span = Math.max(0.5, maxVal - minVal)
  const toY = (v: number) => padTop + (h - padTop - padBot) * (1 - (v - minVal) / span)
  const toX = (i: number) => hist.length > 1 ? padX + (i / (hist.length - 1)) * (w - padX * 2) : w / 2

  const actPts = hist.map((p, i) => p.actual !== undefined ? { x: toX(i), y: toY(p.actual), p, i } : null).filter((x): x is NonNullable<typeof x> => x !== null)
  const linePath = actPts.map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ')
  const active = hoverIdx !== null ? hist[hoverIdx] : hist[hist.length - 1]

  return <motion.section
    className="fed-detail-card"
    initial={{ opacity: 0, height: 0 }}
    animate={{ opacity: 1, height: 'auto' }}
    exit={{ opacity: 0, height: 0 }}
    transition={{ duration: 0.2, ease: EASE }}
  >
    <div className="mkt-spot-head">
      <div>
        <span className="mkt-tag">{ind.tag}</span>
        <strong>{ind.name}</strong>
        <small>{ind.en} · 过去 {hist.length} 期实际 vs 华尔街预期</small>
      </div>
      <div className="mkt-spot-readout">
        {active && <>
          <b>{fmtIndVal(ind, active.actual)}</b>
          <span className="fed-det-meta">预期 {fmtIndVal(ind, active.forecast)} · {active.period}</span>
        </>}
        <button className="icon-btn" aria-label="收起历史对比" onClick={onClose}><X size={14} /></button>
      </div>
    </div>

    <div className="fed-det-chart">
      <svg viewBox={`0 0 ${w} ${h}`} className="macro-curve-svg">
        {ind.target !== undefined && (
          <g>
            <line x1={padX - 10} y1={toY(ind.target)} x2={w - padX + 10} y2={toY(ind.target)} stroke="var(--pos)" strokeOpacity=".5" strokeDasharray="4 3" />
            <text x={w - padX + 8} y={toY(ind.target) - 4} textAnchor="end" className="yc-lbl" style={{ fill: 'var(--pos)' }}>联储目标 2.0%</text>
          </g>
        )}
        {linePath && <path d={linePath} fill="none" stroke="var(--accent)" strokeWidth="2" />}
        {hist.map((p, i) => {
          const x = toX(i)
          const isSel = hoverIdx === i
          return <g key={p.period} onMouseEnter={() => setHoverIdx(i)} onMouseLeave={() => setHoverIdx(null)} style={{ cursor: 'pointer' }}>
            {p.forecast !== undefined && (
              <circle cx={x} cy={toY(p.forecast)} r="4.5" fill="var(--base)" stroke="var(--muted)" strokeWidth="1.5" />
            )}
            {p.actual !== undefined && (
              <circle cx={x} cy={toY(p.actual)} r={isSel ? 5.2 : 3.8} fill="var(--accent)" stroke="var(--base)" strokeWidth="1.4" />
            )}
            <text x={x} y={h - 5} textAnchor="middle" className="yc-lbl">{p.period.slice(2)}</text>
          </g>
        })}
      </svg>
    </div>

    <div className="fed-hist-table">
      <div className="fed-hist-row head">
        <span>统计期</span><span>公布日期</span><span className="r">公布值</span><span className="r">市场预期</span><span className="r">前值</span><span className="r">预期差</span>
      </div>
      {[...hist].reverse().slice(0, 6).map(p => {
        const sm = surpriseMeta(ind, p)
        return <div key={p.period} className="fed-hist-row">
          <b>{p.period}</b>
          <small>{p.date}</small>
          <span className="r"><b>{fmtIndVal(ind, p.actual)}</b></span>
          <span className="r">{fmtIndVal(ind, p.forecast)}</span>
          <span className="r">{fmtIndVal(ind, p.previous)}</span>
          <span className="r">{sm ? <em className={'surp-pill ' + sm.cls}>{sm.label}</em> : '—'}</span>
        </div>
      })}
    </div>
  </motion.section>
})

/* ================= Main Fed & Inflation Decision Desk ================= */

export const FedView = memo(function FedView({ fed }: { fed: FedMacroState }) {
  const [selectedMeetingId, setSelectedMeetingId] = useState<string | null>(null)
  const [selectedIndId, setSelectedIndId] = useState<string | null>(null)

  const focusMeeting = useMemo(() => {
    if (selectedMeetingId) {
      const hit = fed.meetings.find(m => m.id === selectedMeetingId)
      if (hit) return hit
    }
    return fed.meetings[0] ?? null
  }, [fed.meetings, selectedMeetingId])

  const selectedInd = selectedIndId ? fed.indicators.find(i => i.id === selectedIndId) : null
  const countdownDays = focusMeeting ? daysUntil(focusMeeting.decisionDate) : null
  const odds = focusMeeting?.odds ?? { cut: 0, hold: 100, hike: 0 }

  return <div className="fed-root">
    {/* Hero Row: Next FOMC Meeting + CME Market-Implied Rate Path */}
    <motion.div className="fed-hero-grid" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.24, ease: EASE }}>
      <section className="fed-decision-card">
        <div className="fed-dec-top">
          <span className="etf-badge"><Landmark size={11} />FOMC 议息会议</span>
          {focusMeeting?.hasSep && <span className="fed-sep-pill"><Sparkles size={10} />含点阵图 SEP</span>}
          {countdownDays !== null && <span className="fed-cd-pill">D-{countdownDays} 天</span>}
        </div>

        <h2 className="fed-meet-title">{focusMeeting ? focusMeeting.label : '正在同步 FOMC 议息日程…'}</h2>

        <div className="fed-rate-pair">
          <div>
            <small>当前联邦基金目标区间</small>
            <strong>{fed.targetLow !== undefined && fed.targetHigh !== undefined ? `${fed.targetLow.toFixed(2)}% – ${fed.targetHigh.toFixed(2)}%` : '—'}</strong>
            <span>有效利率 EFFR {fed.effr !== undefined ? fed.effr.toFixed(2) + '%' : '—'}</span>
          </div>
          <div>
            <small>本次会议期货隐含利率</small>
            <strong>{focusMeeting?.impliedRate !== undefined ? focusMeeting.impliedRate.toFixed(3) + '%' : '—'}</strong>
            <span>
              {focusMeeting?.changeBps !== undefined
                ? `较当前 ${focusMeeting.changeBps > 0 ? '+' : ''}${focusMeeting.changeBps.toFixed(1)} bp`
                : '等待期货定价'}
            </span>
          </div>
        </div>

        <div className="fed-odds-wrap">
          <div className="fed-odds-bar" aria-label="市场利率预期概率">
            {odds.cut > 0 && <i className="odds-cut" style={{ width: odds.cut + '%' }} />}
            {odds.hold > 0 && <i className="odds-hold" style={{ width: odds.hold + '%' }} />}
            {odds.hike > 0 && <i className="odds-hike" style={{ width: odds.hike + '%' }} />}
          </div>
          <div className="fed-odds-labels">
            <span className="lbl-cut">降息 25bp <b>{odds.cut}%</b></span>
            <span className="lbl-hold">维持不变 <b>{odds.hold}%</b></span>
            <span className="lbl-hike">加息 25bp <b>{odds.hike}%</b></span>
          </div>
        </div>
      </section>

      <RatePathChart
        effr={fed.effr}
        meetings={fed.meetings}
        selectedId={focusMeeting?.id ?? null}
        onSelect={setSelectedMeetingId}
      />
    </motion.div>

    {/* Expanded History vs Forecast Detail */}
    <AnimatePresence initial={false}>
      {selectedInd && <IndicatorDetail key={selectedInd.id} ind={selectedInd} onClose={() => setSelectedIndId(null)} />}
    </AnimatePresence>

    {/* 6 Core Inflation & Labor Cards (CPI, Core CPI, PCE, Core PCE, NFP, Unemployment) */}
    <div className="macro-group-block">
      <div className="macro-group-head"><Flame size={12} /><span>核心通胀与就业矩阵（点击查看历史实际 vs 预期）</span></div>
      <div className="fed-ind-grid">
        {fed.indicators.map((ind, idx) => {
          const sm = surpriseMeta(ind, ind.latest)
          const isSel = selectedIndId === ind.id
          return <motion.button
            key={ind.id}
            type="button"
            className={'fed-ind-card' + (isSel ? ' selected' : '') + (ind.id === 'core_pce' ? ' is-featured' : '')}
            onClick={() => setSelectedIndId(isSel ? null : ind.id)}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, delay: 0.05 + idx * 0.03, ease: EASE }}
          >
            <header>
              <div>
                <strong>{ind.name}</strong>
                <small>{ind.en}{ind.latest ? ` · ${ind.latest.period}` : ''}</small>
              </div>
              <span className="mkt-tag">{ind.tag}</span>
            </header>

            <div className="fed-ind-val-row">
              <b>{fmtIndVal(ind, ind.latest?.actual)}</b>
              {sm && <span className={'surp-pill ' + sm.cls}>{sm.label}</span>}
            </div>

            <div className="fed-ind-spark">
              <FedMiniSpark ind={ind} />
            </div>

            <footer>
              <span>预期 <b>{fmtIndVal(ind, ind.latest?.forecast)}</b></span>
              <span>前值 <b>{fmtIndVal(ind, ind.latest?.previous)}</b></span>
              <span className="fed-next-tag">
                {ind.nextRelease
                  ? `下期 ${ind.nextRelease.date.slice(5)}${ind.nextRelease.forecast !== undefined ? ` (预 ${fmtIndVal(ind, ind.nextRelease.forecast)})` : ''}`
                  : (ind.target ? '目标 2.0%' : '月度发布')}
              </span>
            </footer>
          </motion.button>
        })}
      </div>
    </div>

    {/* Upcoming US Macro & Fed Calendar */}
    {fed.upcoming.length > 0 && (
      <section className="fed-cal-card">
        <header>
          <span className="macro-sec-label"><Calendar size={12} />未来重磅事件雷达（CPI / PCE / 非农 / 美联储）</span>
          <small>北京时间 · 含华尔街一致预期</small>
        </header>
        <div className="fed-cal-list">
          {fed.upcoming.slice(0, 7).map(ev => {
            const dLeft = daysUntil(ev.date)
            return <div key={ev.id} className={'fed-cal-row' + (ev.importance === 'high' ? ' is-high' : '')}>
              <span className="fed-cal-d">{dLeft === 0 ? '今日' : `D-${dLeft}`}</span>
              <span className="fed-cal-time">{ev.date.slice(5)} {ev.time}</span>
              <b className="fed-cal-title" title={ev.title}>{ev.title}</b>
              <span className="fed-cal-meta">
                {ev.forecast ? `预期 ${ev.forecast}` : '事件讲话'}
                {ev.previous ? ` · 前值 ${ev.previous}` : ''}
              </span>
            </div>
          })}
        </div>
      </section>
    )}

    <div className="page-foot">
      <span>★ 表示含经济预测与点阵图（SEP）会议 · 数据源 {fed.sourceLabel}</span>
      <span>{fed.busy ? '正在同步美联储与通胀数据…' : fed.updatedAt ? '更新于 ' + new Date(fed.updatedAt).toLocaleTimeString('en-GB') : '等待同步'}</span>
    </div>
  </div>
})
