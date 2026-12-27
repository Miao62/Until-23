import { quoteLabel } from '../shared/quoteQuality'
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Activity, Archive, ArrowDown, ArrowUp, Bell, BellRing, Code2, Copy, Cpu, ExternalLink, Eye, EyeOff, FileImage,
  FileText, Folder, FolderOpen, HardDrive, MemoryStick, Monitor, Network, Play, RefreshCw,
  Search, Sparkles, Trash2, TrendingDown, TrendingUp, Wifi, X
} from 'lucide-react'
import {
  marketSummary,
  type FilePreview,
  type MarketAlert,
  type MarketQuote,
  type PortInfo,
  type SearchFilter,
  type SearchItem,
  type SearchSort,
  type Studio,
  type TelemetryState
} from '../shared/studio'
import { appName, processTip, resourceHotspots, type Resource } from '../shared/telemetry'
import { RefreshCountdown, usePageVisible } from './useClock'
import type { Dispatch } from './StudioPages'
import { PaperView } from './PaperView'
import { PortfolioView } from './PortfolioView'
import { MinuteCandles } from './MinuteCandles'
import type { MinuteView } from '../shared/minuteBars'
import { DailyCandles } from './DailyCandles'
import type { DailyBar } from '../shared/dailyBars'
import { MacroView } from './MacroView'
import { FedView } from './FedView'
import { MarketIntroOverlay, type IntroPhase } from './MarketIntroOverlay'
import { ProcessPanel } from './ProcessPanel'
import { SystemIntroOverlay } from './SystemIntroOverlay'

const EASE_OUT = [0.22, 1, 0.36, 1] as const

/* ================= Shared SVG Sparkline ================= */

const Sparkline = memo(function Sparkline({
  points,
  color,
  height = 42,
  refValue,
  secondary,
  secondaryColor,
  minBound,
  maxBound
}: {
  points: number[]
  color: string
  height?: number
  refValue?: number
  secondary?: number[]
  secondaryColor?: string
  minBound?: number
  maxBound?: number
}) {
  const uid = useId().replaceAll(':', '')
  const w = 220, h = height, pad = 3
  const all = secondary ? [...points, ...secondary] : points
  if (points.length < 2) {
    return <div className="chart-skeleton" aria-hidden="true">
      <svg viewBox={`0 0 ${w} ${h}`} className="spark-svg" preserveAspectRatio="none">
        <path
          d={`M0,${(h * 0.62).toFixed(1)} C${(w * 0.22).toFixed(1)},${(h * 0.42).toFixed(1)} ${(w * 0.42).toFixed(1)},${(h * 0.72).toFixed(1)} ${(w * 0.65).toFixed(1)},${(h * 0.48).toFixed(1)} S${(w * 0.88).toFixed(1)},${(h * 0.56).toFixed(1)} ${w},${(h * 0.46).toFixed(1)}`}
          fill="none"
          stroke="var(--faint)"
          strokeOpacity=".24"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  }
  const minVal = minBound !== undefined ? minBound : Math.min(...all, ...(refValue !== undefined ? [refValue] : []))
  const maxVal = maxBound !== undefined ? maxBound : Math.max(...all, ...(refValue !== undefined ? [refValue] : []))
  const span = Math.max(1e-6, maxVal - minVal)
  const toY = (v: number) => pad + (h - pad * 2) * (1 - (v - minVal) / span)
  const buildPath = (arr: number[]) =>
    arr.map((v, i) => `${i === 0 ? 'M' : 'L'}${(i / (arr.length - 1)) * w},${toY(v).toFixed(2)}`).join(' ')

  const line = buildPath(points)
  const area = `${line} L${w},${h} L0,${h} Z`
  const lastY = toY(points[points.length - 1])
  const refY = refValue !== undefined ? toY(refValue) : undefined
  const secLine = secondary && secondary.length >= 2 ? buildPath(secondary) : ''

  return <svg viewBox={`0 0 ${w} ${h}`} className="spark-svg" preserveAspectRatio="none" aria-hidden="true">
    <defs>
      <linearGradient id={uid + 'fill'} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor={color} stopOpacity=".24" />
        <stop offset="100%" stopColor={color} stopOpacity="0" />
      </linearGradient>
    </defs>
    {refY !== undefined && refY >= pad && refY <= h - pad && (
      <line x1="0" y1={refY} x2={w} y2={refY} stroke="var(--faint)" strokeOpacity=".34" strokeWidth="1" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
    )}
    <path d={area} fill={`url(#${uid}fill)`} />
    <path d={line} fill="none" stroke={color} strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    {secLine && (
      <path d={secLine} fill="none" stroke={secondaryColor || 'var(--sys-net-up)'} strokeWidth="1.4" strokeLinejoin="round" strokeDasharray="4 2" vectorEffect="non-scaling-stroke" />
    )}
    <path d={`M${w},${lastY}h0`} stroke={color} strokeWidth="6" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
  </svg>
})

/* ================= Market Formatting Helpers ================= */

function fmtPrice(val: number | undefined, decimals: number) {
  if (val === undefined || !Number.isFinite(val)) return '—'
  return val.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

function fmtSigned(val: number | undefined, decimals: number, suffix = '') {
  if (val === undefined || !Number.isFinite(val)) return '—'
  const sign = val > 0 ? '+' : ''
  return sign + val.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + suffix
}

function trendTone(val: number | undefined, redUp: boolean) {
  if (val === undefined || val === 0) return 'flat'
  const up = val > 0
  return up ? (redUp ? 'tone-red' : 'tone-green') : (redUp ? 'tone-green' : 'tone-red')
}

/* ================= Interactive Market Spotlight Chart ================= */

function MarketSpotlight({
  quote,
  bars,
  minutes,
  alerts,
  redUp,
  send,
  onClose
}: {
  quote: MarketQuote
  bars?: DailyBar[]
  minutes?: MinuteView
  alerts: MarketAlert[]
  redUp: boolean
  send: Dispatch
  onClose: () => void
}) {
  const [minute, setMinute] = useState(true)
  const detail = useRef<HTMLElement>(null)
  const revealChart = useCallback(() => {
    const el = detail.current
    const page = el?.closest('.market-page')
    if (!el || !page) return
    const bounds = page.getBoundingClientRect()
    const chart = el.getBoundingClientRect()
    if (chart.top < bounds.top || chart.bottom > bounds.bottom) {
      page.scrollBy({ top: chart.top - bounds.top - 10, behavior: prefersReducedMotion() ? 'instant' : 'smooth' })
    }
  }, [])
  useEffect(() => {
    if (!minute) return
    const watch = (enabled: boolean) => void send({ type: 'marketMinutes', assetId: quote.id, enabled })
    watch(true)
    const frame = requestAnimationFrame(revealChart)
    return () => { cancelAnimationFrame(frame); watch(false) }
  }, [minute, quote.id, send, revealChart])
  const [alertDir, setAlertDir] = useState<'above' | 'below'>('above')
  const [alertPrice, setAlertPrice] = useState('')
  useEffect(() => {
    setAlertPrice(quote.price !== undefined ? quote.price.toFixed(quote.decimals) : '')
  }, [quote.id])
  const tone = trendTone(quote.changePct, redUp)
  const amp = quote.high && quote.low && quote.prevClose ? ((quote.high - quote.low) / quote.prevClose) * 100 : undefined

  return <motion.section
    ref={detail}
    onAnimationComplete={target => {
      if (typeof target === 'object' && 'height' in target && target.height === 'auto') revealChart()
    }}
    className={'mkt-spotlight ' + tone}
    initial={{ opacity: 0, height: 0, marginBottom: 0 }}
    animate={{ opacity: 1, height: 'auto', marginBottom: 12 }}
    exit={{ opacity: 0, height: 0, marginBottom: 0 }}
    transition={{ duration: 0.22, ease: EASE_OUT }}
  >
    <div className="mkt-spot-head">
      <div>
        <span className="mkt-tag">{quote.tag}</span>
        <strong>{quote.name}</strong>
        <small>{quote.symbol} · {quote.sub}</small>
        <div className="mkt-period" role="group" aria-label="K 线周期">
          <button aria-pressed={minute} onClick={() => setMinute(true)}>1 分钟</button>
          <button aria-pressed={!minute} onClick={() => setMinute(false)}>日 K</button>
        </div>
      </div>
      <div className="mkt-spot-readout">
        <b>{fmtPrice(quote.price, quote.decimals)}</b>
        <span className={'mkt-pill ' + tone}>{fmtSigned(quote.changePct, 2, '%')}</span>
        {quote.price != null && <time title={quote.error || '行情源时间'}>{quoteLabel(quote)} {quote.tickAt && new Date(quote.tickAt).toLocaleTimeString('en-GB')}</time>}
        <button className="icon-btn" aria-label="收起详情" onClick={onClose}><X size={14} /></button>
      </div>
    </div>
    {minute ? <MinuteCandles quote={quote} view={minutes} redUp={redUp} retry={() => void send({ type: 'marketMinutes', assetId: quote.id, enabled: true })} />
      : <DailyCandles bars={bars} redUp={redUp} decimals={quote.decimals} />}
    <div className="mkt-spot-stats">
      <span>昨收 <b>{fmtPrice(quote.prevClose, quote.decimals)}</b></span>
      <span>开盘 <b>{fmtPrice(quote.open, quote.decimals)}</b></span>
      <span>最高 <b>{fmtPrice(quote.high, quote.decimals)}</b></span>
      <span>最低 <b>{fmtPrice(quote.low, quote.decimals)}</b></span>
      <span>涨跌额 <b>{fmtSigned(quote.change, quote.decimals)}</b></span>
      <span>振幅 <b>{amp !== undefined ? amp.toFixed(2) + '%' : '—'}</b></span>
    </div>
    <div className="mkt-alert-bar">
      <span className="mkt-alert-label"><Bell size={12} />价格预警</span>
      <select value={alertDir} onChange={e => setAlertDir(e.target.value as 'above' | 'below')}>
        <option value="above">突破 ≥</option>
        <option value="below">跌破 ≤</option>
      </select>
      <input
        type="number"
        step="any"
        value={alertPrice}
        placeholder="目标价"
        onChange={e => setAlertPrice(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && Number(alertPrice) > 0) {
            void send({ type: 'marketAlertAdd', assetId: quote.id, direction: alertDir, target: Number(alertPrice) })
          }
        }}
      />
      <button
        className="subtle compact-btn"
        disabled={!(Number(alertPrice) > 0)}
        onClick={() => void send({ type: 'marketAlertAdd', assetId: quote.id, direction: alertDir, target: Number(alertPrice) })}
      >
        设预警
      </button>
      <div className="mkt-alert-chips">
        {alerts.map(a => (
          <span key={a.id} className={'mkt-alert-chip' + (a.active ? '' : ' hit')}>
            {a.direction === 'above' ? '≥' : '≤'} {a.target}
            {!a.active && ' · 已触发'}
            <button aria-label="移除预警" onClick={() => void send({ type: 'marketAlertRemove', id: a.id })}><X size={10} /></button>
          </span>
        ))}
      </div>
    </div>
  </motion.section>
}

/* ================= 1. Market Dashboard Page ================= */

const MARKET_VIEWS = [
  { id: 'global', label: '全球指数' },
  { id: 'macro', label: '市场指标' },
  { id: 'fed', label: '美联储/通胀' },
  { id: 'etf', label: '我的 ETF' },
  { id: 'paper', label: '模拟账户' }
] as const
type MarketViewId = typeof MARKET_VIEWS[number]['id']

const MKT_PILL_SPRING = { type: 'spring' as const, stiffness: 520, damping: 36, mass: 0.72 }
const mktViewVariants = {
  enter: (d: number) => ({ opacity: 0, x: d * 16 }),
  center: { opacity: 1, x: 0 },
  exit: (d: number) => ({ opacity: 0, x: d * -12 })
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

function formatLiveSummary(quotes: MarketQuote[]): string {
  const live = quotes.filter(q => q.streaming && !q.error)
  if (!live.length) return ''
  const ids = new Set(live.map(q => q.id))
  const parts: string[] = []
  if (ids.has('btc')) parts.push('BTC')
  const futIds = (['spx', 'ndx', 'gold', 'silver'] as const).filter(id => ids.has(id))
  if (futIds.length === 4) parts.push('外盘期货')
  else parts.push(...futIds.map(id => live.find(q => q.id === id)!.name.replace(' 期货', '')))
  if (ids.has('sse') && ids.has('chinext')) parts.push('A股')
  else {
    if (ids.has('sse')) parts.push('上证')
    if (ids.has('chinext')) parts.push('创业板')
  }
  if (ids.has('hsi')) parts.push('恒生')
  const latest = Math.max(...live.map(q => q.tickAt ?? 0))
  return '按秒同步 · ' + parts.join(' / ') + (latest ? ' · ' + new Date(latest).toLocaleTimeString('en-GB') : '')
}

const MarketCard = memo(function MarketCard({
  q,
  index,
  bars,
  redUp,
  isSel,
  hasAlert,
  onSelect
}: {
  q: MarketQuote
  index: number
  bars?: DailyBar[]
  redUp: boolean
  isSel: boolean
  hasAlert: boolean
  onSelect: (id: string) => void
}) {
  const prevPriceRef = useRef<number | undefined>(q.price)
  const [tickDir, setTickDir] = useState<'up' | 'down' | null>(null)

  useEffect(() => {
    const prev = prevPriceRef.current
    prevPriceRef.current = q.price
    if (!q.streaming || prev === undefined || q.price === undefined || prev === q.price) return
    setTickDir(q.price > prev ? 'up' : 'down')
    const timer = setTimeout(() => setTickDir(null), 460)
    return () => clearTimeout(timer)
  }, [q.price, q.streaming])

  const tone = trendTone(q.changePct, redUp)
  const rangePct = q.high !== undefined && q.low !== undefined && q.price !== undefined && q.high > q.low
    ? Math.max(0, Math.min(100, ((q.price - q.low) / (q.high - q.low)) * 100))
    : 50
  const col = index % 4
  const revealDelayMs = Math.min(col, 3 - col) * 32 + (index >= 4 ? 16 : 0)
  const tickCls = tickDir
    ? (tickDir === 'up' ? (redUp ? ' tick-red' : ' tick-green') : (redUp ? ' tick-green' : ' tick-red'))
    : ''

  return <button
    type="button"
    data-mkt-idx={index}
    className={'mkt-card' + (isSel ? ' selected' : '')}
    style={{ '--reveal-delay': `${revealDelayMs}ms` } as CSSProperties}
    onClick={() => onSelect(q.id)}
  >
    <header>
      <div className="mkt-title">
        <strong>{q.name}</strong>
        <small>{q.symbol} · 日 K 缩略图</small>
      </div>
      <div className="mkt-head-right">
        {hasAlert && <BellRing size={11} className="mkt-bell-on" aria-label="已设价格预警" />}
        <span
          className={'mkt-tag' + (q.streaming ? ' is-live' : '')}
          title={(q.error ? '报价中断，正在重试' : q.streaming ? (q.id === 'btc' ? 'BTC 全天按秒请求' : '交易时段按秒请求') : q.live ? '等待按秒报价' : '休市时段，常规间隔更新') +
            (q.at ? ' · 最近收到 ' + new Date(q.at).toLocaleTimeString('en-GB') : '')}
        >
          {q.streaming && <i className="mkt-live-dot" aria-hidden="true" />}
          {q.tag}
        </span>
      </div>
    </header>
    <div className="mkt-price-row">
      <b className={'mkt-price' + tickCls}>{fmtPrice(q.price, q.decimals)}</b>
      <span className={'mkt-pill ' + tone}>{fmtSigned(q.changePct, 2, '%')}</span>
    </div>
    <div className="mkt-spark">
      <DailyCandles bars={bars} redUp={redUp} decimals={q.decimals} compact />
    </div>
    <footer>
      <span>{fmtSigned(q.change, q.decimals)}</span>
      <div className="mkt-range" title={`日内区间 ${fmtPrice(q.low, q.decimals)} – ${fmtPrice(q.high, q.decimals)}`}>
        <i style={{ left: rangePct + '%' }} />
      </div>
      <span className="mkt-hl">{quoteLabel(q) || q.currency || 'USD'}</span>
    </footer>
  </button>
})

export const MarketPage = memo(function MarketPage({ studio: s, send, notify }: { studio: Pick<Studio, 'market' | 'config' | 'portfolio' | 'fed' | 'macro' | 'navigation'>; send: Dispatch; notify?: (msg: string) => void }) {
  const [view, setView] = useState<MarketViewId>('global')
  const [viewDir, setViewDir] = useState(1)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const openingEnabled = s.config.openingAnimations !== false
  const [introKey, setIntroKey] = useState(0)
  const [introPhase, setIntroPhase] = useState<IntroPhase>(() => (!openingEnabled || prefersReducedMotion() ? 'done' : 'playing'))
  const lastNavRef = useRef(s.navigation)
  const m = s.market
  const redUp = s.config.redUp
  const stats = useMemo(() => marketSummary(m.quotes), [m.quotes])
  const liveSummary = useMemo(() => formatLiveSummary(m.quotes), [m.quotes])
  const handleSelectCard = useCallback((id: string) => {
    setSelectedId(prev => prev === id ? null : id)
  }, [])
  const selected = selectedId ? m.quotes.find(q => q.id === selectedId) : null

  useEffect(() => {
    if (!openingEnabled && introPhase !== 'done') setIntroPhase('done')
  }, [openingEnabled, introPhase])

  useEffect(() => {
    if (lastNavRef.current !== s.navigation) {
      lastNavRef.current = s.navigation
      setView('global')
      setSelectedId(null)
    }
  }, [s.navigation])

  useEffect(() => {
    // An exiting page can still render during its transition. The main
    // process accepts an interest change only for its own navigation.
    void send({ type: 'marketView', view, navigation: s.navigation })
  }, [view, s.navigation, send])

  const triggerGlobalIntro = () => {
    if (!openingEnabled || prefersReducedMotion()) {
      setIntroPhase('done')
      return
    }
    setSelectedId(null)
    setIntroPhase('playing')
    setIntroKey(k => k + 1)
  }

  const switchView = (next: MarketViewId) => {
    if (next === view) return
    const prevIdx = MARKET_VIEWS.findIndex(v => v.id === view)
    const nextIdx = MARKET_VIEWS.findIndex(v => v.id === next)
    setViewDir(nextIdx >= prevIdx ? 1 : -1)
    setView(next)
    setIntroPhase('done')
  }

  const eyebrow = view === 'global' ? 'GLOBAL MARKETS' : view === 'macro' ? 'MACRO INDICATORS' : view === 'fed' ? 'FED & INFLATION DESK' : view === 'paper' ? 'PAPER TRADING' : 'PERSONAL ACTIVE ETF'
  const heading = view === 'global' ? '市场仪表盘' : view === 'macro' ? '市场指标' : view === 'fed' ? '美联储与通胀' : view === 'paper' ? '模拟账户' : '我的主动基金'
  const isBusy = view === 'global' ? m.busy : view === 'macro' ? s.macro.busy : view === 'fed' ? s.fed.busy : s.portfolio.busy
  const refreshCmd = view === 'global' ? 'marketRefresh' : view === 'macro' ? 'macroRefresh' : 'fedRefresh'

  return <div className={'page market-page' + (introPhase === 'playing' ? ' is-mkt-intro-playing' : introPhase === 'revealing' ? ' is-mkt-intro-revealing' : '')}>
    {introPhase !== 'done' && view === 'global' && (
      <MarketIntroOverlay
        key={introKey}
        quotes={m.quotes}
        redUp={redUp}
        onPhaseChange={setIntroPhase}
        onSkip={() => setIntroPhase('done')}
      />
    )}
    <div className="page-head">
      <div className="mkt-head-left">
        <div>
          <p className="eyebrow" onClick={view === 'global' ? triggerGlobalIntro : undefined} title={view === 'global' ? '重播开场动画' : undefined}>{eyebrow}</p>
          <h1>{heading}</h1>
        </div>
        <div className="mkt-mode-switch" role="tablist">
          {MARKET_VIEWS.map(item => {
            const on = view === item.id
            return <button key={item.id} role="tab" aria-selected={on} className={on ? 'on' : ''} onClick={() => switchView(item.id)}>
              {on && <motion.span layoutId="mkt-mode-pill" className="mkt-mode-pill" transition={MKT_PILL_SPRING} />}
              <span className="mkt-mode-inner">
                {item.label}
                {item.id === 'etf' && s.portfolio.holdings.length > 0 && <em>{s.portfolio.holdings.length}</em>}
              </span>
            </button>
          })}
        </div>
      </div>
      <div className="actions">
        {view !== 'fed' && (
          <button
            className="subtle"
            title="切换红涨绿跌 / 绿涨红跌"
            onClick={() => void send({ type: 'config', patch: { redUp: !redUp } })}
          >
            <Sparkles size={13} />{redUp ? '红涨绿跌' : '绿涨红跌'}
          </button>
        )}
        {view !== 'etf' && view !== 'paper' && (
          <motion.button
            whileTap={{ scale: 0.96 }}
            className="subtle"
            disabled={isBusy}
            onClick={() => void send({ type: refreshCmd })}
          >
            <RefreshCw size={14} className={isBusy ? 'spin' : ''} />
            {isBusy ? '同步中' : '立即刷新'}
          </motion.button>
        )}
      </div>
    </div>

    <AnimatePresence mode="wait" initial={false} custom={viewDir}>
      <motion.div
        key={view}
        custom={viewDir}
        variants={mktViewVariants}
        initial="enter"
        animate="center"
        exit="exit"
        transition={{ duration: 0.18, ease: EASE_OUT }}
        className="mkt-stage"
      >
        {view === 'paper' ? (
          <PaperView portfolio={s.portfolio} />
        ) : view === 'etf' ? (
          <PortfolioView portfolio={s.portfolio} redUp={redUp} send={send} notify={notify} />
        ) : view === 'macro' ? (
          <MacroView macro={s.macro} redUp={redUp} />
        ) : view === 'fed' ? (
          <FedView fed={s.fed} />
        ) : <div className="mkt-global-stage">

    <div className="mkt-pulse">
      <div className="mkt-breadth">
        <span className={redUp ? 'tone-red' : 'tone-green'}><TrendingUp size={13} /> {stats.up} 涨</span>
        <i className="mkt-sep" />
        <span className={redUp ? 'tone-green' : 'tone-red'}><TrendingDown size={13} /> {stats.down} 跌</span>
        {stats.top && <>
          <i className="mkt-sep" />
          <span className="mkt-mover">波动最大 · <b>{stats.top.name}</b> <em className={trendTone(stats.top.changePct, redUp)}>{fmtSigned(stats.top.changePct, 2, '%')}</em></span>
        </>}
      </div>
      <span className="mkt-meta">{m.updatedAt ? '更新于 ' + new Date(m.updatedAt).toLocaleTimeString('en-GB') : '正在连接行情源…'}</span>
    </div>

    <AnimatePresence initial={false}>
      {selected && (
        <MarketSpotlight
          key={selected.id}
          quote={selected}
          bars={m.daily?.[selected.id]}
          minutes={m.minutes}
          alerts={(m.alerts ?? []).filter(a => a.assetId === selected.id)}
          redUp={redUp}
          send={send}
          onClose={() => setSelectedId(null)}
        />
      )}
    </AnimatePresence>

    <div className="mkt-grid">
      {m.quotes.map((q, i) => (
        <MarketCard
          key={q.id}
          q={q}
          index={i}
          bars={m.daily?.[q.id]}
          redUp={redUp}
          isSel={selectedId === q.id}
          hasAlert={(m.alerts ?? []).some(a => a.assetId === q.id && a.active)}
          onSelect={handleSelectCard}
        />
      ))}
    </div>

    <div className="page-foot">
      <span>点击卡片查看 1 分钟 K 线，可切换日 K · 数据源 {m.sourceLabel || '双通道实时行情'}</span>
      <span>{liveSummary ? <span className="mkt-live-foot"><i className="mkt-live-dot" aria-hidden="true" />{liveSummary}</span> : m.quotes.some(q => q.live && q.error) ? '按秒报价重连中' : m.busy ? '正在刷新行情…' : <RefreshCountdown next={m.next} seconds={60} />}</span>
    </div>
        </div>}
      </motion.div>
    </AnimatePresence>
  </div>
})

/* ================= 2. System Telemetry Page ================= */

function fmtUptime(sec: number) {
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  const m = Math.floor((sec % 3600) / 60)
  return (d > 0 ? d + ' 天 ' : '') + h + ' 小时 ' + m + ' 分'
}

function fmtSpeed(kb: number) {
  if (kb >= 1024) return (kb / 1024).toFixed(2) + ' MB/s'
  return kb.toFixed(0) + ' KB/s'
}

const hotspotTitles = { cpu: 'CPU', gpu: '显卡 / 显存', memory: '内存' }

function ResourceHotspots({ dim, columns, ready }: {
  dim: Resource
  columns: ReturnType<typeof resourceHotspots>['columns']
  ready: boolean
}) {
  const column = columns.find(item => item.dim === dim)
  if (!column) return null
  const { rows } = column
  return <section className="hog-card" aria-label={hotspotTitles[dim] + '程序排名'}>
    {rows.length ? <ol>{rows.slice(0, 3).map(({ app, level: rowLevel, label, percent }) => (
      <li key={app.name} data-level={rowLevel} title={processTip(app)}>
        <div className="hog-app">
          <span>{appName(app.name)}</span>
          {app.count > 1 && <small>×{app.count}</small>}
          {rowLevel !== 'normal' && <em>{rowLevel === 'high' ? '重度' : '高占'}</em>}
        </div>
        <b>{label}</b>
        <div className="hog-meter" aria-hidden="true"><i style={{ transform: 'scaleX(' + Math.min(1, percent / 100) + ')' }} /></div>
      </li>
    ))}</ol> : <p>{!ready ? '正在采集…' : dim === 'gpu' ? '当前无显著 GPU 占用进程' : '当前无显著占用进程'}</p>}
  </section>
}

export const SystemPage = memo(function SystemPage({ telemetry: tel, openingEnabled, notify }: {
  telemetry: TelemetryState; openingEnabled: boolean; notify?: (msg: string) => void
}) {
  const cur = tel.current
  const hist = tel.history
  const [manager, setManager] = useState<string | null>(null)
  const isList = manager !== null
  const rankings = useMemo(() => isList ? [] : resourceHotspots(cur).columns, [cur, isList])
  useEffect(() => {
    window.until.systemView(isList ? 'processes' : 'overview')
  }, [isList])
  useEffect(() => () => window.until.systemView('off'), [])
  const [rightTab, setRightTab] = useState<'proc' | 'ports'>('proc')
  const [ports, setPorts] = useState<PortInfo[]>([])
  const [portBusy, setPortBusy] = useState(false)
  const [portQuery, setPortQuery] = useState('')
  const [introKey, setIntroKey] = useState(0)
  const [introActive, setIntroActive] = useState(() => openingEnabled && !prefersReducedMotion())
  const finishIntro = useCallback(() => setIntroActive(false), [])
  const pageRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!openingEnabled && introActive) setIntroActive(false)
  }, [openingEnabled, introActive])

  const replayIntro = () => {
    if (!openingEnabled || prefersReducedMotion()) return
    if (pageRef.current) pageRef.current.scrollTop = 0
    setIntroActive(true)
    setIntroKey(k => k + 1)
  }

  const selectView = (query: string | null) => {
    if (pageRef.current) pageRef.current.scrollTop = 0
    setManager(query)
  }

  const refreshPorts = async () => {
    setPortBusy(true)
    try {
      const list = await window.until.listPorts()
      setPorts(list)
    } catch {
      notify?.('端口列表读取失败')
    } finally {
      setPortBusy(false)
    }
  }

  useEffect(() => {
    if (rightTab === 'ports' && manager === null) void refreshPorts()
  }, [rightTab, manager])

  const filteredPorts = useMemo(() => {
    const q = portQuery.trim().toLowerCase()
    if (!q) return ports.slice(0, 40)
    return ports.filter(p => String(p.port).includes(q) || p.process.toLowerCase().includes(q) || String(p.pid).includes(q)).slice(0, 40)
  }, [ports, portQuery])

  const killPort = async (p: PortInfo) => {
    try {
      const ended = await window.until.releasePort(p)
      if (ended) notify?.(`已结束 ${p.process}（PID ${p.pid}）`)
      void refreshPorts()
    } catch (e) {
      notify?.((e as Error).message.replace(/^.*?Error: /, ''))
    }
  }

  const vramPct = cur?.gpu && cur.gpu.vramTotalMb > 0 ? Math.round((cur.gpu.vramUsedMb / cur.gpu.vramTotalMb) * 100) : 0
  const highCls = (v?: number) => v !== undefined && v >= 90 ? 'load-high' : ''

  return <div className={'sys-viewport' + (introActive ? ' is-sys-intro' : '')}>
    <div ref={pageRef} className="page system-page" onFocusCapture={introActive ? finishIntro : undefined}>
    <div className="page-head">
      <div className="mkt-head-left">
        <div><p className="eyebrow" onClick={replayIntro} title="重播芯片核心开场动画">SYSTEM TELEMETRY</p><h1>系统性能</h1></div>
        <div className="mkt-mode-switch pm-views" role="group" aria-label="性能视图">
          <button className={manager === null ? 'on' : ''} aria-pressed={manager === null} onClick={() => selectView(null)}>
            <Activity size={14}/>性能概览
          </button>
          <button className={manager !== null ? 'on' : ''} aria-pressed={manager !== null} onClick={() => selectView('')}>
            <Monitor size={14}/>进程管理
          </button>
        </div>
      </div>
      {manager !== null ? <div className="pm-totals">
        <span>CPU <b>{tel.totals?.cpu != null ? tel.totals.cpu.toFixed(1)+'%' : '—'}</b></span>
        <span>内存 <b>{tel.totals ? tel.totals.memory.toFixed(1)+'%' : '—'}</b></span>
      </div> : <div className="sys-badge">
        <i className={'signal ' + (cur ? 'ok' : 'quiet')} />
        <span>{cur ? `已运行 ${fmtUptime(cur.uptimeSec)} · ${cur.cpu.processes} 进程` : '正在初始化采样…'}</span>
      </div>}
    </div>

    {manager !== null ? <ProcessPanel initialQuery={manager} active={tel.active} notify={notify} /> : <>
    {tel.error && <p className="inline-error">{tel.error}</p>}

    <div className="sys-grid">
      {/* CPU */}
      <section className="sys-card" style={{ '--sys-ink': 'var(--sys-cpu)' } as CSSProperties}>
        <div className="sys-measure">
          <header>
            <span className="sys-icon"><Cpu size={15} /></span>
            <div><b>CPU</b><small title={cur?.cpu.name}>{cur?.cpu.name || '读取处理器信息…'}</small></div>
            <strong className={highCls(cur?.cpu.percent)}>{cur ? cur.cpu.percent.toFixed(1) + '%' : '—'}</strong>
          </header>
          <div className="sys-chart"><Sparkline points={hist.cpu} color="var(--sys-cpu)" height={54} minBound={0} maxBound={100} /></div>
          <footer>
            <span>频率 <b>{cur?.cpu.ghz ? cur.cpu.ghz.toFixed(2) + ' GHz' : '—'}</b></span>
            <span>温度 {cur?.cpu.tempC != null ? <b>{cur.cpu.tempC}°C</b> : cur?.cpu.temperatureAccess ?
              <button className="thermal-read" title="通过 Windows 授权读取联想 CPU 传感器，本次采集结束后自动停止"
                disabled={cur.cpu.temperatureAccess === 'pending'}
                onClick={() => void window.until.command({ type: 'readCpuTemperature' }).catch(() => notify?.('温度读取未启动'))}>
                {cur.cpu.temperatureAccess === 'pending' ? '读取中…' : '授权读取'}</button> : <b>{cur ? '暂无读数' : '—'}</b>}</span>
            <span>线程 <b>{cur?.cpu.threads ?? '—'}</b></span>
          </footer>
        </div>
        <ResourceHotspots dim="cpu" columns={rankings} ready={!!cur} />
      </section>

      {/* GPU */}
      <section className="sys-card" style={{ '--sys-ink': 'var(--sys-gpu)' } as CSSProperties}>
        <div className="sys-measure">
          <header>
            <span className="sys-icon"><Monitor size={15} /></span>
            <div><b>GPU</b><small title={cur?.gpu?.name}>{cur?.gpu?.name || '未检测到独立 GPU 遥测'}</small></div>
            <strong className={highCls(cur?.gpu?.util)}>{cur?.gpu ? cur.gpu.util.toFixed(0) + '%' : '—'}</strong>
          </header>
          <div className="sys-chart"><Sparkline points={hist.gpu} color="var(--sys-gpu)" height={54} minBound={0} maxBound={100} /></div>
          <footer>
            <span>显存 <b>{cur?.gpu ? `${(cur.gpu.vramUsedMb / 1024).toFixed(1)} / ${(cur.gpu.vramTotalMb / 1024).toFixed(1)} GB (${vramPct}%)` : '—'}</b></span>
            <span>温度 <b>{cur?.gpu ? cur.gpu.tempC + '°C' : '—'}</b></span>
          </footer>
        </div>
        <ResourceHotspots dim="gpu" columns={rankings} ready={!!cur} />
      </section>

      {/* Memory */}
      <section className="sys-card" style={{ '--sys-ink': 'var(--sys-mem)' } as CSSProperties}>
        <div className="sys-measure">
          <header>
            <span className="sys-icon"><MemoryStick size={15} /></span>
            <div><b>内存</b><small>{cur ? `${cur.memory.usedGb} / ${cur.memory.totalGb} GB` : '读取内存信息…'}</small></div>
            <strong className={highCls(cur?.memory.percent)}>{cur ? cur.memory.percent.toFixed(1) + '%' : '—'}</strong>
          </header>
          <div className="sys-chart"><Sparkline points={hist.ram} color="var(--sys-mem)" height={54} minBound={0} maxBound={100} /></div>
          <footer>
            <span>已使用 <b>{cur ? cur.memory.usedGb + ' GB' : '—'}</b></span>
            <span>可用 <b>{cur ? Math.max(0, cur.memory.totalGb - cur.memory.usedGb).toFixed(1) + ' GB' : '—'}</b></span>
            {cur?.memory.tempC != null && <span title="有多个内存条传感器时显示最高温度">温度 <b>{cur.memory.tempC}°C</b></span>}
          </footer>
        </div>
        <ResourceHotspots dim="memory" columns={rankings} ready={!!cur} />
      </section>
    </div>
    <div className="sys-lower">
      <section className="sys-io" aria-label="网络与磁盘">
        <section className="sys-card sys-network" style={{ '--sys-ink': 'var(--sys-net)' } as CSSProperties}>
          <header>
            <span className="sys-icon"><Wifi size={15} /></span>
            <div><b>网络</b><small title={cur?.network.name}>{cur ? `${cur.network.name}${cur.network.linkMbps ? ' · ' + cur.network.linkMbps + ' Mbps' : ''}` : '读取中…'}</small></div>
            <span className="net-rates">
              <span title="下载"><ArrowDown size={13} />{cur ? fmtSpeed(cur.network.downKb) : '—'}</span>
              <span title="上传"><ArrowUp size={13} />{cur ? fmtSpeed(cur.network.upKb) : '—'}</span>
            </span>
          </header>
          <div className="sys-chart">
            <Sparkline points={hist.netDown} secondary={hist.netUp} color="var(--sys-net)" secondaryColor="var(--sys-net-up)" height={54} minBound={0} />
          </div>
        </section>

        <section className="sys-panel sys-disks">
          <header><span><HardDrive size={13} /> 本地磁盘容量</span><small>活动时间 {cur ? cur.disk.active.toFixed(0) + '%' : '—'}</small></header>
          <div className="drive-list">
            {(cur?.disk.drives ?? []).map(d => (
              <div key={d.name} className="drive-row">
                <div><b>{d.name}</b><small>{d.label || '本地磁盘'}</small><span>{d.usedGb} / {d.totalGb} GB ({d.percent}%)</span></div>
                <div className="meter"><i style={{ transform: `scaleX(${Math.min(1, d.percent / 100)})`, background: d.percent >= 90 ? 'var(--neg)' : d.percent >= 70 ? 'var(--warn)' : 'var(--pos)' }} /></div>
              </div>
            ))}
            {!cur?.disk.drives?.length && <p className="muted">正在读取磁盘分区…</p>}
          </div>
        </section>
      </section>

      <section className="sys-panel">
        <header>
          <div className="sys-subtabs">
            <button className={rightTab === 'proc' ? 'on' : ''} onClick={() => setRightTab('proc')}><Activity size={12} />活跃进程</button>
            <button className={rightTab === 'ports' ? 'on' : ''} onClick={() => setRightTab('ports')}><Network size={12} />端口速查</button>
          </div>
          {rightTab === 'proc' ? (
            <small>按 CPU + 内存综合排序</small>
          ) : (
            <div className="port-head-ops">
              <input value={portQuery} placeholder="过滤端口/进程" onChange={e => setPortQuery(e.target.value)} />
              <button className="icon-btn" title="刷新监听端口" onClick={() => void refreshPorts()}>
                <RefreshCw size={12} className={portBusy ? 'spin' : ''} />
              </button>
            </div>
          )}
        </header>
        {rightTab === 'proc' ? (
          <div className="proc-list">
            {(cur?.top ?? []).map(p => (
              <button key={p.name} className="proc-row" title={processTip(p) + ' · 查看进程'} onClick={() => selectView(p.name)}>
                <span className="proc-name">{p.name}{p.count > 1 && <em>×{p.count}</em>}</span>
                <span className="proc-cpu">{p.cpu.toFixed(1)}%</span>
                <span className="proc-mem">{p.memMb >= 1024 ? (p.memMb / 1024).toFixed(2) + ' GB' : p.memMb + ' MB'}</span>
              </button>
            ))}
            {!cur?.top?.length && <p className="muted">正在统计活跃进程…</p>}
          </div>
        ) : (
          <div className="port-list">
            {filteredPorts.map(p => (
              <div key={`${p.port}-${p.pid}`} className="port-row">
                <span className="port-num">:{p.port}</span>
                <span className="port-proc" title={`${p.process} (PID ${p.pid})`}>{p.process}<em>#{p.pid}</em></span>
                {p.protected ? (
                  <span className="port-sys">系统</span>
                ) : (
                  <button className="port-kill" title={`结束 ${p.process} (PID ${p.pid})`} onClick={() => void killPort(p)}>
                    <Trash2 size={11} />释放
                  </button>
                )}
              </div>
            ))}
            {!filteredPorts.length && <p className="muted">{portBusy ? '正在扫描本地监听端口…' : '未找到匹配的监听端口'}</p>}
          </div>
        )}
      </section>
    </div>
    </>}
    </div>
    {introActive && <SystemIntroOverlay key={introKey} pageRef={pageRef} onDone={finishIntro} />}
  </div>
}, (previous, next) => {
  // IPC clones each full snapshot, including when only another page changes.
  const last = previous.telemetry, current = next.telemetry
  return previous.openingEnabled === next.openingEnabled && previous.notify === next.notify &&
    last.active === current.active && last.error === current.error && (last === current ||
      (current.revision !== undefined && last.revision === current.revision))
})

/* ================= 3. Everything Instant Search Page ================= */

const FILTERS: { id: SearchFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'folder', label: '文件夹' },
  { id: 'doc', label: '文档' },
  { id: 'code', label: '代码' },
  { id: 'media', label: '图片影音' },
  { id: 'archive', label: '压缩包' }
]

const QUICK_HINTS = ['dm:today', '*.pdf', 'size:>50mb', 'ext:md']

function fmtFileSize(bytes: number) {
  if (bytes < 0) return '文件夹'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB'
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MB'
  return (bytes / 1073741824).toFixed(2) + ' GB'
}

function fmtFileDate(ms: number) {
  if (!ms) return '—'
  const d = new Date(ms)
  const today = new Date()
  if (d.toDateString() === today.toDateString()) {
    return '今天 ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  }
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function fileKind(item: SearchItem) {
  if (item.isFolder) return { Icon: Folder, cls: 'kind-folder' }
  const ext = item.name.includes('.') ? item.name.split('.').pop()!.toLowerCase() : ''
  if (['ts', 'tsx', 'js', 'jsx', 'py', 'cs', 'cpp', 'c', 'h', 'java', 'go', 'rs', 'json', 'css', 'html', 'ps1', 'sh'].includes(ext)) return { Icon: Code2, cls: 'kind-code' }
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'mp4', 'mkv', 'mov', 'mp3', 'wav'].includes(ext)) return { Icon: FileImage, cls: 'kind-media' }
  if (['zip', 'rar', '7z', 'tar', 'gz', 'iso'].includes(ext)) return { Icon: Archive, cls: 'kind-archive' }
  return { Icon: FileText, cls: 'kind-doc' }
}

export const SearchPage = memo(function SearchPage({ studio: s, send, copy, focusTick }: { studio: Pick<Studio, 'search'>; send: Dispatch; copy: (v: string) => void; focusTick: number }) {
  const st = s.search
  const visible = usePageVisible()
  const [text, setText] = useState(st.query)
  const [activeIdx, setActiveIdx] = useState(0)
  const [showPreview, setShowPreview] = useState(true)
  const [preview, setPreview] = useState<FilePreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [focusTick])

  useEffect(() => {
    setActiveIdx(0)
  }, [st.resultRevision])

  // Dispose pending keystrokes on page exit. If only the window was
  // hidden, resume the most recent unsubmitted query once on return.
  const pendingInput = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (visible && pendingInput.current !== undefined) {
      void send({ type: 'searchQuery', query: pendingInput.current })
      pendingInput.current = undefined
    }
    return () => window.clearTimeout(debounceRef.current)
  }, [visible, send])
  const activeItem = st.items[activeIdx]

  useEffect(() => {
    if (!visible || !showPreview || !activeItem) {
      setPreview(null)
      setPreviewLoading(false)
      return
    }
    let alive = true
    const timer = setTimeout(() => {
      setPreviewLoading(true)
      window.until.previewFile(activeItem.path)
        .then(res => { if (alive) setPreview(res) })
        .catch(() => { if (alive) setPreview(null) })
        .finally(() => { if (alive) setPreviewLoading(false) })
    }, 85)
    return () => { alive = false; clearTimeout(timer) }
  }, [activeItem?.path, activeItem?.modified, visible, showPreview])

  const trigger = (
    nextQuery: string,
    opts?: { filter?: SearchFilter; sort?: SearchSort; matchCase?: boolean; regex?: boolean; matchPath?: boolean }
  ) => {
    clearTimeout(debounceRef.current)
    pendingInput.current = undefined
    void send({ type: 'searchQuery', query: nextQuery, ...opts })
  }

  const onInput = (value: string) => {
    setText(value)
    clearTimeout(debounceRef.current)
    pendingInput.current = value
    debounceRef.current = setTimeout(() => {
      if (document.hidden) return
      pendingInput.current = undefined
      void send({ type: 'searchQuery', query: value })
    }, 65)
  }

  const openSelected = (reveal = false) => {
    const item = st.items[activeIdx]
    if (item) void send({ type: 'searchOpen', path: item.path, reveal })
  }

  return <div className="page search-page">
    <div className="page-head">
      <div><p className="eyebrow">LOCAL FILE SEARCH</p><h1>文件快搜</h1></div>
      <div className="sys-badge">
        <i className={'signal ' + (st.engine === 'everything' ? 'ok' : st.loading ? 'amber breathe' : 'ok')} />
        <span>
          {st.engine === 'everything'
            ? `Everything 全盘索引 · ${st.elapsedMs}ms · 共 ${st.total.toLocaleString()} 项`
            : `内置本地快搜${st.elapsedMs ? ' · ' + st.elapsedMs + 'ms' : ''}`}
        </span>
        {st.exePath && st.engine !== 'everything' && !st.loading && (
          <button className="subtle compact-btn" onClick={() => void send({ type: 'searchStartEverything' })}><Play size={11} />启动 Everything</button>
        )}
      </div>
    </div>

    <div className="search-box">
      <Search size={17} className="search-ico" />
      <input
        ref={inputRef}
        value={text}
        placeholder={st.engine === 'everything' ? "输入文件名或 Everything 语法，如 dm:today" : "输入文件名或扩展名，如 *.pdf"}
        onChange={e => onInput(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIdx(i => Math.min(Math.max(0, st.items.length - 1), i + 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIdx(i => Math.max(0, i - 1)) }
          else if (e.key === 'Enter' && st.items.length) { e.preventDefault(); openSelected(e.ctrlKey) }
        }}
      />
      {text && <button className="icon-btn" aria-label="清空搜索" onClick={() => { setText(''); trigger('') }}><X size={14} /></button>}
      <div className="search-flags">
        <button className={st.matchCase ? 'on' : ''} title="区分大小写" onClick={() => trigger(text, { matchCase: !st.matchCase })}>Aa</button>
        <button className={st.matchPath ? 'on' : ''} title="匹配完整路径" onClick={() => trigger(text, { matchPath: !st.matchPath })}>/</button>
        <button className={st.regex ? 'on' : ''} title="正则表达式" onClick={() => trigger(text, { regex: !st.regex })}>.*</button>
      </div>
    </div>

    <div className="search-bar-row">
      <div className="search-filters">
        {FILTERS.map(f => (
          <button key={f.id} className={st.filter === f.id ? 'on' : ''} onClick={() => trigger(text, { filter: f.id })}>{f.label}</button>
        ))}
      </div>
      <div className="search-bar-right">
        <button className={'subtle compact-btn' + (showPreview ? ' on' : '')} onClick={() => setShowPreview(v => !v)} title="切换右侧极速预览">
          {showPreview ? <Eye size={12} /> : <EyeOff size={12} />}预览
        </button>
        <select aria-label="排序方式" className="search-sort" value={st.sort} onChange={e => trigger(text, { sort: e.target.value as SearchSort })}>
          <option value="modified">按修改时间</option>
          <option value="name">按名称</option>
          <option value="size">按文件大小</option>
        </select>
      </div>
    </div>

    {st.error && !st.ready && <p className="inline-error">{st.error}</p>}

    <div className={'search-split' + (showPreview && activeItem ? ' has-preview' : '')}>
      <div className="search-results">
        {!text.trim() && !st.items.length && (
          <div className="search-hints">
            <p>{st.engine === 'everything' ? '按文件名、日期或大小搜索' : '在桌面、文档、下载和图片中按名称或扩展名搜索'}</p>
            <div>{(st.engine === 'everything' ? QUICK_HINTS : ['*.pdf', 'ext:md', '*.txt']).map(h => <button key={h} onClick={() => { setText(h); trigger(h) }}>{h}</button>)}</div>
          </div>
        )}
        {st.items.map((item, idx) => {
          const { Icon, cls } = fileKind(item)
          return <div
            key={item.path}
            className={'search-row' + (idx === activeIdx ? ' active' : '')}
            onClick={() => setActiveIdx(idx)}
            onDoubleClick={() => void send({ type: 'searchOpen', path: item.path, reveal: false })}
          >
            <span className={'file-ico ' + cls}><Icon size={15} /><i className="file-kind-dot" aria-hidden="true" /></span>
            <div className="file-main">
              <b title={item.name}>{item.name}</b>
              <small title={item.dir}>{item.dir}</small>
            </div>
            <span className="file-size">{fmtFileSize(item.size)}</span>
            <span className="file-date">{fmtFileDate(item.modified)}</span>
            <div className="file-ops">
              <button title="打开文件" onClick={e => { e.stopPropagation(); void send({ type: 'searchOpen', path: item.path, reveal: false }) }}><ExternalLink size={13} /></button>
              <button title="在资源管理器中定位" onClick={e => { e.stopPropagation(); void send({ type: 'searchOpen', path: item.path, reveal: true }) }}><FolderOpen size={13} /></button>
              <button title="复制完整路径" onClick={e => { e.stopPropagation(); copy(item.path) }}><Copy size={13} /></button>
            </div>
          </div>
        })}
        {text.trim() && st.ready && !st.busy && !st.items.length && (
          <div className="search-hints"><p>未找到与 “{text}” 匹配的文件或文件夹。</p></div>
        )}
      </div>

      {showPreview && activeItem && (
        <aside className="quick-look">
          <header>
            <b title={activeItem.name}>{activeItem.name}</b>
            <small>{fmtFileSize(activeItem.size)} · {fmtFileDate(activeItem.modified)}</small>
          </header>
          <div className="ql-body">
            {previewLoading ? (
              <p className="muted">读取预览…</p>
            ) : preview?.kind === 'image' && preview.imageDataUrl ? (
              <img className="ql-img" src={preview.imageDataUrl} alt={preview.name} />
            ) : preview?.kind === 'text' ? (
              <pre className="ql-code">{preview.text}{preview.truncated ? '\n\n…（仅展示前 14 KB）' : ''}</pre>
            ) : preview?.kind === 'folder' ? (
              <div className="ql-folder">
                <p className="muted">{preview.truncated ? '超过' : '共'} {preview.size} 项，显示前 {preview.children?.length ?? 0} 项</p>
                <ul>
                  {(preview.children ?? []).map(c => (
                    <li key={c.name}>{c.isFolder ? <Folder size={12} /> : <FileText size={12} />}<span>{c.name}</span></li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="ql-meta">
                <p>{preview?.error || '二进制或暂不支持文本直览的文件'}</p>
                <small>{activeItem.path}</small>
              </div>
            )}
          </div>
          <footer>
            <button className="subtle compact-btn" onClick={() => void send({ type: 'searchOpen', path: activeItem.path, reveal: false })}><ExternalLink size={11} />打开</button>
            <button className="subtle compact-btn" onClick={() => void send({ type: 'searchOpen', path: activeItem.path, reveal: true })}><FolderOpen size={11} />定位</button>
            {preview?.kind === 'text' && preview.text && (
              <button className="subtle compact-btn" onClick={() => copy(preview.text!)}><Copy size={11} />复制内容</button>
            )}
          </footer>
        </aside>
      )}
    </div>

    <div className="page-foot">
      <span>单击预览 · 双击或 Enter 打开 · Ctrl+Enter 定位文件夹 · Alt+Space 全局浮岛</span>
      <span>显示前 {st.items.length} / {st.total.toLocaleString()} 条</span>
    </div>
  </div>
})
