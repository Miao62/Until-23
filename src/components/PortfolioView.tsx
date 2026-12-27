import { memo, useId, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Check, Edit3, Eye, EyeOff, FileSpreadsheet, PieChart, Plus,
  RefreshCw, Sparkles, Trash2, Upload, X
} from 'lucide-react'
import {
  computeFundSeries,
  currencySign,
  evaluatePortfolio,
  type FundRange,
  type HoldingValuation
} from '../shared/portfolio'
import type { PortfolioCurrency, PortfolioState } from '../shared/studio'
import { DailyCandles } from './DailyCandles'
import type { Dispatch } from './PowerPages'

const EASE = [0.22, 1, 0.36, 1] as const
const RANGES: FundRange[] = ['5D', '1M', '3M', '6M', 'YTD', '1Y']

function fmtMoney(val: number, currency: PortfolioCurrency, hide: boolean, signed = false) {
  if (hide) return '••••••'
  const sign = signed ? (val > 0 ? '+' : val < 0 ? '-' : '') : (val < 0 ? '-' : '')
  const abs = Math.abs(val)
  const digits = abs >= 10000 ? 0 : 2
  return `${sign}${currencySign(currency)}${abs.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}

function fmtPct(val: number | undefined, signed = true) {
  if (val === undefined || !Number.isFinite(val)) return '—'
  const sign = signed && val > 0 ? '+' : ''
  return `${sign}${val.toFixed(2)}%`
}

function toneCls(val: number | undefined, redUp: boolean) {
  if (val === undefined || Math.abs(val) < 1e-6) return 'flat'
  const up = val > 0
  return up ? (redUp ? 'tone-red' : 'tone-green') : (redUp ? 'tone-green' : 'tone-red')
}

function toneColor(val: number | undefined, redUp: boolean) {
  if (val === undefined || Math.abs(val) < 1e-6) return 'var(--accent)'
  const up = val > 0
  return up ? (redUp ? 'var(--mkt-red)' : 'var(--mkt-green)') : (redUp ? 'var(--mkt-green)' : 'var(--mkt-red)')
}

/* ================= Mini Stock Sparkline ================= */

/* ================= SVG Donut Allocation Chart ================= */

const AllocationDonut = memo(function AllocationDonut({
  rows,
  top3Weight,
  hoverId,
  onHover
}: {
  rows: HoldingValuation[]
  top3Weight: number
  hoverId: string | null
  onHover: (id: string | null) => void
}) {
  const r = 46
  const c = 2 * Math.PI * r
  let offset = 0

  return <div className="etf-donut-wrap">
    <svg viewBox="0 0 120 120" className="etf-donut-svg">
      <circle cx="60" cy="60" r={r} fill="none" stroke="var(--line)" strokeWidth="11" />
      {rows.map(row => {
        const len = Math.max(0.5, (row.weight / 100) * c)
        const dash = `${Math.max(0, len - 1.4).toFixed(2)} ${(c - Math.max(0, len - 1.4)).toFixed(2)}`
        const segOffset = -offset
        offset += len
        const active = hoverId === row.holding.id
        return <circle
          key={row.holding.id}
          cx="60"
          cy="60"
          r={r}
          fill="none"
          stroke={row.color}
          strokeWidth={active ? 14 : 11}
          strokeDasharray={dash}
          strokeDashoffset={segOffset}
          transform="rotate(-90 60 60)"
          style={{ transition: 'stroke-width .15s ease, opacity .15s ease', opacity: hoverId && !active ? 0.42 : 1, cursor: 'pointer' }}
          onMouseEnter={() => onHover(row.holding.id)}
          onMouseLeave={() => onHover(null)}
        />
      })}
    </svg>
    <div className="etf-donut-center">
      <b>{rows.length} 只</b>
      <small>前3占 {top3Weight.toFixed(0)}%</small>
    </div>
  </div>
})

/* ================= Interactive Active ETF NAV Performance Chart ================= */

const FundNavChart = memo(function FundNavChart({
  state,
  range,
  redUp,
  onRange
}: {
  state: PortfolioState
  range: FundRange
  redUp: boolean
  onRange: (r: FundRange) => void
}) {
  const uid = useId().replaceAll(':', '')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const series = useMemo(() => computeFundSeries(state, range), [state, range])

  const w = 540, h = 136, pad = 12
  const hasCurve = series.returnPcts.length >= 2
  const allVals = hasCurve ? [...series.returnPcts, ...series.benchPcts, 0] : [0, 1]
  const minVal = Math.min(...allVals)
  const maxVal = Math.max(...allVals)
  const span = Math.max(0.5, maxVal - minVal)
  const toY = (v: number) => pad + (h - pad * 2) * (1 - (v - minVal) / span)
  const toX = (i: number) => series.dates.length > 1 ? (i / (series.dates.length - 1)) * w : 0

  const mainPath = hasCurve
    ? series.returnPcts.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(v).toFixed(1)}`).join(' ')
    : ''
  const areaPath = mainPath ? `${mainPath} L${w},${h} L0,${h} Z` : ''
  const benchPath = hasCurve && series.benchPcts.length === series.dates.length
    ? series.benchPcts.map((v, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(v).toFixed(1)}`).join(' ')
    : ''

  const activeIdx = hoverIdx !== null && hoverIdx < series.dates.length ? hoverIdx : null
  const displayReturn = activeIdx !== null ? series.returnPcts[activeIdx] : series.totalReturnPct
  const displayNav = activeIdx !== null ? series.nav[activeIdx] : series.latestNav
  const displayBench = activeIdx !== null && series.benchPcts.length ? series.benchPcts[activeIdx] : series.benchReturnPct
  const displayDate = activeIdx !== null ? series.dates[activeIdx] : (series.dates[series.dates.length - 1] ?? '')
  const color = toneColor(displayReturn, redUp)

  return <section className="etf-chart-card">
    <div className="etf-chart-head">
      <div className="etf-nav-readout">
        <span className="etf-nav-tag">模拟净值 NAV</span>
        <strong>{displayNav.toFixed(4)}</strong>
        <em className={'mkt-pill ' + toneCls(displayReturn, redUp)}>{fmtPct(displayReturn)}</em>
        {displayDate && <time>{displayDate}</time>}
      </div>
      <div className="etf-ranges">
        {RANGES.map(r => (
          <button key={r} className={range === r ? 'on' : ''} onClick={() => onRange(r)}>{r}</button>
        ))}
      </div>
    </div>

    <div
      className="etf-chart-canvas"
      onMouseMove={e => {
        if (!hasCurve) return
        const rect = e.currentTarget.getBoundingClientRect()
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
        setHoverIdx(Math.round(ratio * (series.dates.length - 1)))
      }}
      onMouseLeave={() => setHoverIdx(null)}
    >
      {hasCurve ? (
        <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
          <defs>
            <linearGradient id={uid + 'nav'} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity=".24" />
              <stop offset="100%" stopColor={color} stopOpacity="0" />
            </linearGradient>
            <clipPath id={uid + 'reveal'}>
              <motion.rect
                key={range}
                x="-2"
                y="-4"
                height={h + 8}
                initial={{ width: 0 }}
                animate={{ width: w + 6 }}
                transition={{ duration: 0.55, ease: EASE }}
              />
            </clipPath>
          </defs>
          <line x1="0" y1={toY(0)} x2={w} y2={toY(0)} stroke="var(--faint)" strokeOpacity=".34" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
          {benchPath && (
            <path d={benchPath} fill="none" stroke="var(--muted)" strokeOpacity=".52" strokeWidth="1.35" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
          )}
          <g clipPath={`url(#${uid}reveal)`}>
            <path d={areaPath} fill={`url(#${uid}nav)`} />
            <path d={mainPath} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </g>
          {activeIdx !== null && <>
            <line x1={toX(activeIdx)} y1="0" x2={toX(activeIdx)} y2={h} stroke="var(--accent)" strokeOpacity=".45" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
            <circle cx={toX(activeIdx)} cy={toY(series.returnPcts[activeIdx])} r="4" fill={color} stroke="var(--base)" strokeWidth="1.5" />
          </>}
        </svg>
      ) : (
        <div className="etf-chart-empty">
          {state.busy ? '正在拉取成分股 1 年历史收盘价构建 ETF 净值曲线…' : '刷新行情后将自动绘出你的主动基金历史净值曲线'}
        </div>
      )}
    </div>

    <div className="etf-chart-foot">
      <span><i className="dot-main" style={{ background: color }} /> 组合区间收益 <b>{fmtPct(displayReturn)}</b></span>
      <span><i className="dot-bench" /> 标普 500 <b>{fmtPct(displayBench)}</b></span>
      {series.alphaPct !== undefined && (
        <span>超额 Alpha <b className={toneCls(series.alphaPct, redUp)}>{fmtPct(series.alphaPct)}</b></span>
      )}
      <span>最大回撤 <b>-{series.maxDrawdownPct.toFixed(2)}%</b></span>
    </div>
  </section>
})

/* ================= Main Active ETF Portfolio View ================= */

export const PortfolioView = memo(function PortfolioView({
  portfolio,
  redUp,
  send,
  notify
}: {
  portfolio: PortfolioState
  redUp: boolean
  send: Dispatch
  notify?: (msg: string) => void
}) {
  const [range, setRange] = useState<FundRange>('6M')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [drawer, setDrawer] = useState<'none' | 'add' | 'paste'>('none')
  const barRef = useRef<HTMLDivElement>(null)
  const [editId, setEditId] = useState<string | undefined>(undefined)
  const [sym, setSym] = useState('')
  const [name, setName] = useState('')
  const [shares, setShares] = useState('')
  const [cost, setCost] = useState('')
  const [csvText, setCsvText] = useState('')
  const [dragging, setDragging] = useState(false)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(portfolio.fundName)

  const summary = useMemo(() => evaluatePortfolio(portfolio), [portfolio])
  const selected = summary.rows.find(row => row.holding.id === selectedId)
  const unpriced = summary.rows.filter(r => !Number.isFinite(r.quote?.price)).length
  const asOf = Date.now()
  const cachedFx = !portfolio.fxAsOf || portfolio.fxAsOf > asOf + 5000 || asOf - portfolio.fxAsOf > 90000
  const cached = summary.rows.filter(r => r.quote && Number.isFinite(r.quote.price) &&
    (r.quote.error || !r.quote.at || asOf - r.quote.at > 90000 || r.quote.at > asOf + 5000)).length
  const reference = summary.rows.some(r => r.quote && Number.isFinite(r.quote.price) &&
    (!r.quote.tickAt || r.quote.tickAt > asOf + 5000 || asOf - r.quote.tickAt > 90000))
  const hide = portfolio.hideMoney
  const baseCur = portfolio.baseCurrency

  const openDrawer = (type: 'add' | 'paste') => {
    // Row and empty-state actions can be several screens below the inline form.
    barRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    setDrawer(type)
  }

  const openAdd = (row?: HoldingValuation) => {
    if (row) {
      setEditId(row.holding.id)
      setSym(row.holding.symbol)
      setName(row.holding.name === row.holding.symbol ? '' : row.holding.name)
      setShares(String(row.holding.shares))
      setCost(String(row.holding.cost))
    } else {
      setEditId(undefined)
      setSym('')
      setName('')
      setShares('')
      setCost('')
    }
    openDrawer('add')
  }

  const submitHolding = async () => {
    const ok = await send({
      type: 'portfolioUpsert',
      id: editId,
      symbol: sym,
      name,
      shares: Number(shares),
      cost: Number(cost)
    })
    if (ok) {
      notify?.(editId ? '已更新持仓' : '已加入主动基金成分股')
      setDrawer('none')
      setEditId(undefined)
    }
  }

  const submitPaste = async () => {
    const ok = await send({ type: 'portfolioImportText', text: csvText, replace: true })
    if (ok) {
      notify?.('moomoo 正股持仓导入成功')
      setCsvText('')
      setDrawer('none')
    }
  }

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files?.[0]
    if (!file) return
    const text = await file.text()
    const ok = await send({ type: 'portfolioImportText', text, replace: true })
    if (ok) notify?.(`已从 ${file.name} 导入正股持仓`)
  }

  return <div
    className={'etf-root' + (dragging ? ' is-dragging' : '')}
    onDragOver={e => { e.preventDefault(); setDragging(true) }}
    onDragLeave={() => setDragging(false)}
    onDrop={e => void handleDrop(e)}
  >
    {/* Top Control Bar */}
    <div className="etf-bar" ref={barRef}>
      <div className="etf-fund-id">
        <span className="etf-badge"><PieChart size={11} />ACTIVE ETF</span>
        {editingTitle ? (
          <input
            autoFocus
            className="etf-title-input"
            value={titleDraft}
            maxLength={36}
            onChange={e => setTitleDraft(e.target.value)}
            onBlur={() => { setEditingTitle(false); if (titleDraft.trim()) void send({ type: 'portfolioPrefs', fundName: titleDraft.trim() }) }}
            onKeyDown={e => {
              if (e.key === 'Enter') { setEditingTitle(false); if (titleDraft.trim()) void send({ type: 'portfolioPrefs', fundName: titleDraft.trim() }) }
              if (e.key === 'Escape') setEditingTitle(false)
            }}
          />
        ) : (
          <strong title="点击修改你的主动基金名称" onClick={() => { setTitleDraft(portfolio.fundName); setEditingTitle(true) }}>
            {portfolio.fundName}
          </strong>
        )}
        {portfolio.lastImportNote && <small className="etf-import-note">{portfolio.lastImportNote}</small>}
      </div>

      <div className="etf-ops">
        <div className="etf-cur-switch" role="group" aria-label="折算币种">
          {(['USD', 'CNY', 'HKD'] as PortfolioCurrency[]).map(c => (
            <button key={c} className={baseCur === c ? 'on' : ''} onClick={() => void send({ type: 'portfolioPrefs', baseCurrency: c })}>{c}</button>
          ))}
        </div>
        <button
          className={'icon-btn' + (hide ? ' active' : '')}
          title={hide ? '显示具体金额' : '隐藏具体金额（保留比例与净值）'}
          onClick={() => void send({ type: 'portfolioPrefs', hideMoney: !hide })}
        >
          {hide ? <EyeOff size={14} /> : <Eye size={14} />}
        </button>
        <button className="primary compact-btn" onClick={() => void send({ type: 'portfolioImportCsv' })}>
          <Upload size={12} />导入 moomoo CSV
        </button>
        <button className="subtle compact-btn" onClick={() => drawer === 'paste' ? setDrawer('none') : openDrawer('paste')}>
          <FileSpreadsheet size={12} />粘贴 CSV
        </button>
        <button className="subtle compact-btn" onClick={() => drawer === 'add' ? setDrawer('none') : openAdd()}>
          <Plus size={12} />手动录入
        </button>
        {portfolio.holdings.length > 0 && (
          <button className="icon-btn" title="刷新持仓行情与历史净值" disabled={portfolio.busy} onClick={() => void send({ type: 'portfolioRefresh' })}>
            <RefreshCw size={13} className={portfolio.busy ? 'spin' : ''} />
          </button>
        )}
      </div>
    </div>

    {/* Collapsible Add / Paste Drawers */}
    <AnimatePresence initial={false}>
      {drawer === 'add' && (
        <motion.div
          key="etf-add"
          className="etf-drawer"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.18, ease: EASE }}
        >
          <div className="etf-form">
            <input value={sym} placeholder="代码（如 NVDA、00700.HK、600519）" onChange={e => setSym(e.target.value)} />
            <input value={shares} type="number" step="any" placeholder="持股数" onChange={e => setShares(e.target.value)} />
            <input value={cost} type="number" step="any" placeholder="成本均价" onChange={e => setCost(e.target.value)} />
            <input value={name} placeholder="名称（可选，自动识别）" onChange={e => setName(e.target.value)} />
            <button className="primary compact-btn" disabled={!sym.trim() || !(Number(shares) > 0) || !(Number(cost) > 0)} onClick={() => void submitHolding()}>
              <Check size={12} />{editId ? '保存' : '加入'}
            </button>
            <button className="icon-btn" onClick={() => setDrawer('none')}><X size={13} /></button>
          </div>
        </motion.div>
      )}

      {drawer === 'paste' && (
        <motion.div
          key="etf-paste"
          className="etf-drawer"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ duration: 0.18, ease: EASE }}
        >
          <div className="etf-paste-box">
            <textarea
              value={csvText}
              placeholder={'直接粘贴 moomoo 导出的 CSV 内容（自动过滤所有期权/窝轮，仅保留正股）\n或按行输入：NVDA, 20, 128.5\n00700.HK, 100, 380'}
              onChange={e => setCsvText(e.target.value)}
            />
            <div className="etf-paste-actions">
              <span>支持美股 / 港股 / A 股 · 自动跳过期权仓位</span>
              <div>
                <button className="subtle compact-btn" onClick={() => setDrawer('none')}>取消</button>
                <button className="primary compact-btn" disabled={!csvText.trim()} onClick={() => void submitPaste()}>解析并生成我的 ETF</button>
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>

    {/* Empty State Onboarding */}
    {!portfolio.holdings.length ? (
      <motion.div className="etf-empty" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.24, ease: EASE }}>
        <div className="etf-empty-ico"><Sparkles size={22} /></div>
        <h2>把你的股票仓位，变成一支专属主动基金 ETF</h2>
        <p>导入 moomoo 导出的持仓 CSV（或直接把 CSV 文件拖到这里），系统会自动过滤所有期权仓位，只保留你的正股并实时构建历史净值曲线、标普 500 跑赢对比与权重分布。</p>
        <div className="etf-empty-actions">
          <button className="primary" onClick={() => void send({ type: 'portfolioImportCsv' })}><Upload size={14} />选择 moomoo CSV 文件</button>
          <button className="subtle" onClick={() => openDrawer('paste')}><FileSpreadsheet size={14} />直接粘贴表格文本</button>
          <button className="subtle" onClick={() => openAdd()}><Plus size={14} />手动录入几只股票</button>
        </div>
      </motion.div>
    ) : (
      <>
        {/* Active ETF Hero Grid: NAV Performance Chart + Allocation Donut & KPIs */}
        <motion.div className="etf-hero-grid" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.24, ease: EASE }}>
          <FundNavChart state={portfolio} range={range} redUp={redUp} onRange={setRange} />

          <section className="etf-summary-card">
            <div className="etf-kpi-top">
              <div>
                <small>正股总市值 ({baseCur}){unpriced || cached ? ' · 含估算或缓存' : reference ? ' · 参考价' : ''}</small>
                <strong className="etf-total-val">{fmtMoney(summary.totalMarketValue, baseCur, hide)}</strong>
              </div>
              <div className="etf-kpi-pills">
                <div>
                  <span>今日盈亏</span>
                  <b className={toneCls(summary.dayPnl, redUp)}>
                    {hide ? fmtPct(summary.dayPnlPct) : `${fmtMoney(summary.dayPnl, baseCur, false, true)} (${fmtPct(summary.dayPnlPct)})`}
                  </b>
                </div>
                <div>
                  <span>累计浮盈</span>
                  <b className={toneCls(summary.totalPnl, redUp)}>
                    {hide ? fmtPct(summary.totalPnlPct) : `${fmtMoney(summary.totalPnl, baseCur, false, true)} (${fmtPct(summary.totalPnlPct)})`}
                  </b>
                </div>
              </div>
            </div>

            <div className="etf-alloc-body">
              <AllocationDonut rows={summary.rows} top3Weight={summary.top3Weight} hoverId={hoverId} onHover={setHoverId} />
              <div className="etf-legend">
                {summary.rows.slice(0, 6).map(r => (
                  <div
                    key={r.holding.id}
                    className={'etf-legend-row' + (hoverId === r.holding.id ? ' active' : '')}
                    onMouseEnter={() => setHoverId(r.holding.id)}
                    onMouseLeave={() => setHoverId(null)}
                  >
                    <i style={{ background: r.color }} />
                    <span>{r.holding.symbol}</span>
                    <b>{r.weight.toFixed(1)}%</b>
                  </div>
                ))}
                {summary.rows.length > 6 && (
                  <div className="etf-legend-more">其余 {summary.rows.length - 6} 只正股</div>
                )}
              </div>
            </div>
          </section>
        </motion.div>

        {selected && <section className="mkt-spotlight etf-stock-detail" aria-label="成分股日 K">
          <header className="mkt-spot-head">
            <div><strong>{selected.holding.symbol}</strong><small>{selected.quote?.name || selected.holding.name} · {selected.holding.currency}</small></div>
            <button className="icon-btn" aria-label="收起成分股日 K" onClick={() => setSelectedId(null)}><X size={14} /></button>
          </header>
          <DailyCandles bars={selected.quote?.daily ?? (portfolio.busy ? undefined : [])} redUp={redUp} decimals={selected.price < 10 ? 3 : 2} />
        </section>}

        {/* Constituents Table */}
        <motion.section className="etf-table-card" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.26, delay: 0.06, ease: EASE }}>
          <header className="etf-table-head">
            <span>成分股 ({summary.rows.length})</span>
            <span>日 K · 30 日</span>
            <span className="r">现价 / 今日</span>
            <span className="r">占比 / 持仓</span>
            <span className="r">市值 / 浮盈</span>
            <span />
          </header>
          <div className="etf-rows">
            {summary.rows.map(r => {
              const dayTone = toneCls(r.dayPnlPct, redUp)
              const pnlTone = toneCls(r.totalPnl, redUp)
              return <div
                key={r.holding.id}
                className={'etf-row' + (hoverId === r.holding.id ? ' active' : '')}
                onMouseEnter={() => setHoverId(r.holding.id)}
                onMouseLeave={() => setHoverId(null)}
              >
                <div className="etf-col-sym">
                  <i className="etf-swatch" style={{ background: r.color }} />
                  <div>
                    <div className="etf-sym-line">
                      <b>{r.holding.symbol}</b>
                      <span className="etf-mkt-pill">{r.holding.market}</span>
                    </div>
                    <small title={r.holding.name}>{r.quote?.name || r.holding.name}</small>
                  </div>
                </div>

                <button type="button" className="etf-col-spark" aria-expanded={selectedId === r.holding.id}
                  aria-label={r.holding.symbol + ' · 展开或收起半年日 K'}
                  onClick={() => setSelectedId(selectedId === r.holding.id ? null : r.holding.id)}>
                  <DailyCandles bars={r.quote?.daily ?? (portfolio.busy ? undefined : [])} redUp={redUp} decimals={r.price < 10 ? 3 : 2} compact />
                </button>

                <div className="etf-col-price r" title={r.quote?.tickAt ? '行情时间 ' + new Date(r.quote.tickAt).toLocaleString('zh-CN') : '缺少成交时间，仅供参考'}>
                  <b>{Number.isFinite(r.quote?.price) ? currencySign(r.holding.currency) + r.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: r.price < 10 ? 3 : 2 }) : '—'}</b>
                  <small className={dayTone}>{!Number.isFinite(r.quote?.price) ? '按成本估算' : r.quote?.error || fmtPct(r.dayPnlPct)}</small>
                </div>

                <div className="etf-col-weight r">
                  <div className="etf-weight-top">
                    <b>{r.weight.toFixed(1)}%</b>
                    <small>{hide ? '数量与成本已隐藏' : r.holding.shares + ' 股 @ ' + r.holding.cost}</small>
                  </div>
                  <div className="etf-weight-bar"><i style={{ width: Math.min(100, r.weight) + '%', background: r.color }} /></div>
                </div>

                <div className="etf-col-val r">
                  <b>{fmtMoney(r.valueInBase, baseCur, hide)}</b>
                  <small className={pnlTone}>
                    {hide ? fmtPct(r.totalPnlPct) : `${fmtMoney(r.totalPnlInBase, baseCur, false, true)} (${fmtPct(r.totalPnlPct)})`}
                  </small>
                </div>

                <div className="etf-row-ops">
                  <button title="编辑股数或成本" onClick={() => openAdd(r)}><Edit3 size={12} /></button>
                  <button title="移出基金" onClick={() => void send({ type: 'portfolioRemove', id: r.holding.id })}><Trash2 size={12} /></button>
                </div>
              </div>
            })}
          </div>
        </motion.section>

        <div className="page-foot">
          <span>可直接拖拽 moomoo CSV 文件到页面覆盖更新 · {cachedFx ? '参考汇率（缓存或预设）' : '汇率参考'} 1 USD = {portfolio.fx.usdCny} CNY</span>
          <span>{portfolio.busy ? '正在同步成分股与历史曲线…' : unpriced || cached ? '缺价 ' + unpriced + ' 只 · 缓存 ' + cached + ' 只' : portfolio.updatedAt ? (reference ? '参考报价 · 采集于 ' : '采集于 ') + new Date(portfolio.updatedAt).toLocaleTimeString('en-GB') : '等待同步'}</span>
        </div>
      </>
    )}
  </div>
})
