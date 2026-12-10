import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import {
  computeQuantileThresholds,
  computeRangeStats,
  formatBookEquivalence,
  formatDurationCompact,
  formatTokens,
  formatTokensInM,
  localDateKey,
  parseDateKeyToLocalNoon,
  quantileLevel,
  shiftDateKey,
  type TokenSourceFilter,
  type TokenUsageState,
  type UsageRangePreset
} from '../shared/tokenUsage'

const EASE_SILK = [0.22, 1, 0.36, 1] as const
const SPRING_BAR = { duration: 0.24, ease: EASE_SILK }

const WEEKDAY_LABELS = [
  { row: 0, label: '一' },
  { row: 2, label: '三' },
  { row: 4, label: '五' }
] as const

interface CalendarCell {
  date: string
  col: number
  row: number // 0 = Mon .. 6 = Sun
  total: number
  agy: number
  codex: number
  turns: number
  unsplit: number
  inFuture: boolean
}

function RollingValue({
  value,
  rollTrigger,
  className
}: {
  value: string
  rollTrigger: number
  className?: string
}) {
  const reduced = useReducedMotion()
  const animate = rollTrigger > 0 && !reduced
  return (
    <span className={'usage-roll-clip ' + (className || '')}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={animate ? `${rollTrigger}:${value}` : 'static'}
          className="usage-roll-inner"
          initial={animate ? { y: '68%', opacity: 0 } : false}
          animate={{ y: '0%', opacity: 1 }}
          exit={animate ? { y: '-68%', opacity: 0 } : undefined}
          transition={{ duration: 0.32, ease: EASE_SILK }}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  )
}

function formatShortDate(dateKey: string): string {
  if (!dateKey || dateKey.length < 10) return '—'
  return `${Number(dateKey.slice(5, 7))}/${Number(dateKey.slice(8, 10))}`
}

function formatDateCn(dateKey: string): string {
  if (!dateKey || dateKey.length < 10) return '—'
  const d = parseDateKeyToLocalNoon(dateKey)
  const wds = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  return `${dateKey} · ${wds[d.getDay()]}`
}

function buildPresetBounds(preset: UsageRangePreset, todayKey: string): { start: string | null; end: string | null } {
  if (preset === '7d') return { start: shiftDateKey(todayKey, -6), end: todayKey }
  if (preset === '30d') return { start: shiftDateKey(todayKey, -29), end: todayKey }
  if (preset === 'year') return { start: `${todayKey.slice(0, 4)}-01-01`, end: todayKey }
  return { start: null, end: null }
}

export const TokenUsageView = memo(function TokenUsageView({
  usage,
  source,
  sourceRollTick
}: {
  usage: TokenUsageState
  source: TokenSourceFilter
  sourceRollTick: number
}) {
  const reduced = useReducedMotion()
  const todayKey = useMemo(() => localDateKey(Date.now()), [usage.updatedAt])

  const [chartMode, setChartMode] = useState<'daily' | 'cumulative'>('daily')
  const [preset, setPreset] = useState<UsageRangePreset | 'custom'>('all')
  const [customRange, setCustomRange] = useState<{ start: string; end: string } | null>(null)
  const [rangeRollTick, setRangeRollTick] = useState(0)

  // Drag brush state
  const [dragAnchor, setDragAnchor] = useState<string | null>(null)
  const [dragHover, setDragHover] = useState<string | null>(null)

  // Hover state
  const [hoverCell, setHoverCell] = useState<CalendarCell | null>(null)
  const [hoverHour, setHoverHour] = useState<number | null>(null)
  const [hoverCumIdx, setHoverCumIdx] = useState<number | null>(null)

  // Integer-pixel heatmap sizing (never SVG viewBox scaling!)
  const plotWrapRef = useRef<HTMLDivElement>(null)
  const [plotWidth, setPlotWidth] = useState(860)

  useEffect(() => {
    const el = plotWrapRef.current
    if (!el) return
    const update = () => {
      const w = Math.floor(el.getBoundingClientRect().width)
      if (w > 120) setPlotWidth(w)
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Effective date range driving B summary + C1 + C2
  const activeBounds = useMemo(() => {
    if (dragAnchor && dragHover) {
      return dragAnchor <= dragHover
        ? { start: dragAnchor, end: dragHover }
        : { start: dragHover, end: dragAnchor }
    }
    if (preset === 'custom' && customRange) return customRange
    if (preset === 'custom') return { start: null, end: null }
    return buildPresetBounds(preset, todayKey)
  }, [dragAnchor, dragHover, preset, customRange, todayKey])

  // End drag cleanly even if mouse released outside heatmap
  useEffect(() => {
    if (!dragAnchor) return
    const onUp = () => {
      if (dragAnchor && dragHover) {
        const start = dragAnchor <= dragHover ? dragAnchor : dragHover
        const end = dragAnchor <= dragHover ? dragHover : dragAnchor
        setCustomRange({ start, end })
        setPreset('custom')
        setRangeRollTick(t => t + 1)
      }
      setDragAnchor(null)
      setDragHover(null)
    }
    window.addEventListener('mouseup', onUp)
    return () => window.removeEventListener('mouseup', onUp)
  }, [dragAnchor, dragHover])

  const selectPreset = useCallback((next: UsageRangePreset) => {
    setPreset(next)
    setCustomRange(null)
    setRangeRollTick(t => t + 1)
  }, [])

  // A-zone lifetime summary (follows Source, invariant to Time Brush)
  const lifetime = usage.lifetime[source]
  const agyShare = lifetime.totalTokens > 0 ? (lifetime.agyTokens / lifetime.totalTokens) * 100 : 0
  const codexShare = lifetime.totalTokens > 0 ? (lifetime.codexTokens / lifetime.totalTokens) * 100 : 0
  const isPartialLifetime = lifetime.totalSessions > 0 && lifetime.cacheCoveredSessions < lifetime.totalSessions

  // Aggregate daily lookup map for selected source
  const dailyMap = useMemo(() => {
    const map = new Map<string, { total: number; agy: number; codex: number; turns: number; unsplit: number }>()
    for (const d of usage.days) {
      if (source !== 'all' && d.source !== source) continue
      const prev = map.get(d.date)
      if (prev) {
        prev.total += d.total
        if (d.source === 'agy') prev.agy += d.total
        else prev.codex += d.total
        prev.turns += d.turns
        prev.unsplit += d.unsplit
      } else {
        map.set(d.date, {
          total: d.total,
          agy: d.source === 'agy' ? d.total : 0,
          codex: d.source === 'codex' ? d.total : 0,
          turns: d.turns,
          unsplit: d.unsplit
        })
      }
    }
    return map
  }, [usage.days, source])

  // Compute integer-pixel calendar layout: 52/53 weeks or graceful 26-week fallback
  const calendarLayout = useMemo(() => {
    const labelW = 24
    const avail = Math.max(240, plotWidth - labelW)
    const test53 = Math.floor(avail / 53) - 2
    const weeksCount = test53 >= 10 ? 53 : 26
    const rawStep = Math.floor(avail / weeksCount)
    const preliminaryCell = Math.min(14, Math.max(10, rawStep - 3))
    const gap = preliminaryCell >= 12 ? 3 : 2
    const cell = Math.min(14, Math.max(10, Math.floor((avail + gap) / weeksCount) - gap))

    // Align end column to current week (Monday = row 0 .. Sunday = row 6)
    const todayDate = parseDateKeyToLocalNoon(todayKey)
    const mondayOffset = (todayDate.getDay() + 6) % 7
    const thisWeekMonday = shiftDateKey(todayKey, -mondayOffset)
    const startMonday = shiftDateKey(thisWeekMonday, -(weeksCount - 1) * 7)

    const cells: CalendarCell[] = []
    const monthLabels: Array<{ col: number; month: number; label: string }> = []
    let lastMonth = -1

    for (let col = 0; col < weeksCount; col++) {
      const colStart = shiftDateKey(startMonday, col * 7)
      const colMonth = Number(colStart.slice(5, 7))
      if (colMonth !== lastMonth) {
        // Avoid squished month label at far-left edge if next month is only 1-2 cols away
        if (col === 0) {
          const twoWeeksLaterMonth = Number(shiftDateKey(colStart, 14).slice(5, 7))
          if (twoWeeksLaterMonth === colMonth) {
            monthLabels.push({ col, month: colMonth, label: `${colMonth}月` })
          }
        } else {
          monthLabels.push({ col, month: colMonth, label: `${colMonth}月` })
        }
        lastMonth = colMonth
      }

      for (let row = 0; row < 7; row++) {
        const date = shiftDateKey(colStart, row)
        const inFuture = date > todayKey
        const rec = dailyMap.get(date)
        cells.push({
          date,
          col,
          row,
          total: inFuture ? 0 : (rec?.total || 0),
          agy: inFuture ? 0 : (rec?.agy || 0),
          codex: inFuture ? 0 : (rec?.codex || 0),
          turns: inFuture ? 0 : (rec?.turns || 0),
          unsplit: inFuture ? 0 : (rec?.unsplit || 0),
          inFuture
        })
      }
    }

    const thresholds = computeQuantileThresholds(cells.filter(c => !c.inFuture).map(c => c.total))
    const gridW = weeksCount * (cell + gap) - gap
    const gridH = 7 * (cell + gap) - gap

    return {
      weeksCount,
      cell,
      gap,
      labelW,
      gridW,
      gridH,
      cells,
      monthLabels,
      thresholds,
      windowStart: startMonday
    }
  }, [plotWidth, todayKey, dailyMap])

  // Cumulative series over active range (or visible calendar window)
  const cumulativeSeries = useMemo(() => {
    const start = activeBounds.start || calendarLayout.windowStart
    const end = activeBounds.end || todayKey
    const points: Array<{ date: string; dayTotal: number; cumTotal: number; agy: number; codex: number }> = []
    let cursor = start
    let running = 0
    let guard = 0
    while (cursor <= end && guard < 420) {
      const rec = dailyMap.get(cursor)
      const dt = rec?.total || 0
      running += dt
      points.push({
        date: cursor,
        dayTotal: dt,
        cumTotal: running,
        agy: rec?.agy || 0,
        codex: rec?.codex || 0
      })
      cursor = shiftDateKey(cursor, 1)
      guard++
    }
    return points
  }, [activeBounds, calendarLayout.windowStart, todayKey, dailyMap])

  // C1 & C2 driven strictly by brushed date range + source filter
  const rangeStats = useMemo(
    () => computeRangeStats(usage.days, source, activeBounds.start, activeBounds.end),
    [usage.days, source, activeBounds.start, activeBounds.end]
  )

  const hasBrush = Boolean(activeBounds.start || activeBounds.end)
  const isCellSelected = useCallback((date: string) => {
    if (!hasBrush) return true
    if (activeBounds.start && date < activeBounds.start) return false
    if (activeBounds.end && date > activeBounds.end) return false
    return true
  }, [hasBrush, activeBounds.start, activeBounds.end])

  const hoveredMonth = hoverCell ? Number(hoverCell.date.slice(5, 7)) : -1

  // Token composition segments (sum = rangeStats.totalTokens)
  const compSegments = useMemo(() => {
    const tot = rangeStats.totalTokens
    if (tot <= 0) return []
    return [
      { id: 'cached', label: '缓存命中', tokens: rangeStats.cached, pct: (rangeStats.cached / tot) * 100 },
      { id: 'fresh', label: '新输入', tokens: rangeStats.freshInput, pct: (rangeStats.freshInput / tot) * 100 },
      { id: 'reasoning', label: '推理思考', tokens: rangeStats.reasoning, pct: (rangeStats.reasoning / tot) * 100 },
      { id: 'output', label: '正文输出', tokens: rangeStats.output, pct: (rangeStats.output / tot) * 100 },
      { id: 'unsplit', label: '未拆分', tokens: rangeStats.unsplit, pct: (rangeStats.unsplit / tot) * 100 }
    ]
  }, [rangeStats])

  const mainPct = rangeStats.totalTokens > 0 ? (rangeStats.mainTokens / rangeStats.totalTokens) * 100 : 0
  const autoPct = rangeStats.totalTokens > 0 ? (rangeStats.autoTokens / rangeStats.totalTokens) * 100 : 0

  // 24h rhythm metrics
  const hourlyMax = useMemo(() => Math.max(...rangeStats.hourly, 1), [rangeStats.hourly])
  const peakHour = useMemo(() => {
    let best = -1
    let val = 0
    rangeStats.hourly.forEach((v, h) => {
      if (v > val) { val = v; best = h }
    })
    return best
  }, [rangeStats.hourly])
  const until23Share = useMemo(() => {
    const tot = rangeStats.hourly.reduce((a, b) => a + b, 0)
    if (tot <= 0) return 0
    const u23 = (rangeStats.hourly[20] || 0) + (rangeStats.hourly[21] || 0) + (rangeStats.hourly[22] || 0)
    return (u23 / tot) * 100
  }, [rangeStats.hourly])

  const rootCls = `usage-view src-${source}`
  const combinedRoll = sourceRollTick + rangeRollTick

  // Cumulative chart geometry
  const cumW = Math.max(320, plotWidth)
  const cumH = calendarLayout.gridH + 22
  const cumGeom = useMemo(() => {
    const n = cumulativeSeries.length
    if (!n) return { line: '', area: '', maxVal: 0, coords: [] as Array<{ x: number; y: number }> }
    const maxVal = Math.max(cumulativeSeries[n - 1].cumTotal, 1)
    const padT = 12
    const padB = 22
    const padX = 6
    const innerW = cumW - padX * 2
    const innerH = Math.max(40, cumH - padT - padB)
    const coords = cumulativeSeries.map((pt, i) => ({
      x: padX + (n === 1 ? innerW : (i / (n - 1)) * innerW),
      y: padT + innerH - (pt.cumTotal / maxVal) * innerH
    }))
    const line = coords.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
    const baseY = (padT + innerH).toFixed(1)
    const area = `${line} L${coords[coords.length - 1].x.toFixed(1)},${baseY} L${coords[0].x.toFixed(1)},${baseY} Z`
    return { line, area, maxVal, coords }
  }, [cumulativeSeries, cumW, cumH])

  // Always render 7 fixed rows in C1 Left (Top 6 models + row 7 summary/pad)
  const leftRows = useMemo(() => {
    const rows = rangeStats.models.slice(0, 6)
    const maxTok = rows[0]?.tokens || 1
    return { rows, maxTok }
  }, [rangeStats.models])

  const isPartialRange = rangeStats.sessions > 0 && rangeStats.coveredSessions < rangeStats.sessions

  return (
    <div className={rootCls}>
      {usage.error && <div className="inline-error usage-err">{usage.error}</div>}

      {/* ================= A 区 · 终身纪录带 (88px, 5 格细线) ================= */}
      <section className="usage-record-strip" aria-label="终身算力纪录">
        <div className="usage-rec-cell is-hero">
          <span className="usage-rec-label">累计 Token</span>
          <div className="usage-hero-val-wrap">
            <strong className="usage-rec-hero">
              <RollingValue value={formatTokensInM(lifetime.totalTokens)} rollTrigger={sourceRollTick} />
            </strong>
            <div
              className={'usage-hairline-split' + (source === 'all' && lifetime.totalTokens > 0 ? ' is-shown' : '')}
              title={`Antigravity ${agyShare.toFixed(1)}% (${formatTokens(lifetime.agyTokens)}) · Codex ${codexShare.toFixed(1)}% (${formatTokens(lifetime.codexTokens)})`}
            >
              <i className="seg-agy" style={{ width: `${agyShare}%` }} />
              <i className="seg-codex" style={{ width: `${codexShare}%` }} />
            </div>
          </div>
          <small className="usage-rec-foot">{formatBookEquivalence(lifetime.totalTokens)}</small>
        </div>

        <div className="usage-rec-cell">
          <span className="usage-rec-label">单日峰值</span>
          <strong className="usage-rec-num">
            <RollingValue value={formatTokens(lifetime.peakDayTokens)} rollTrigger={sourceRollTick} />
          </strong>
          <small className="usage-rec-foot">{lifetime.peakDayDate || '—'}</small>
        </div>

        <div className="usage-rec-cell">
          <span className="usage-rec-label">最长单回合</span>
          <strong className="usage-rec-num">
            <RollingValue value={formatDurationCompact(lifetime.longestTurnMs)} rollTrigger={sourceRollTick} />
            {lifetime.longestTurnSource && (
              <i
                className={'usage-src-dot dot-' + lifetime.longestTurnSource}
                title={lifetime.longestTurnSource === 'agy' ? 'Antigravity' : 'Codex'}
              />
            )}
          </strong>
          <small className="usage-rec-foot">
            {lifetime.longestTurnSource === 'agy'
              ? 'Antigravity'
              : lifetime.longestTurnSource === 'codex'
                ? 'Codex'
                : '—'}
          </small>
        </div>

        <div className="usage-rec-cell">
          <span className="usage-rec-label">连续活跃</span>
          <strong className="usage-rec-num">
            <RollingValue
              value={lifetime.activeDays > 0 ? `${lifetime.currentStreak} / ${lifetime.longestStreak}` : '—'}
              rollTrigger={sourceRollTick}
            />
          </strong>
          <small className="usage-rec-foot">当前 · 最长 (天)</small>
        </div>

        <div className="usage-rec-cell">
          <span className="usage-rec-label">缓存命中率</span>
          <strong className="usage-rec-num">
            <RollingValue
              value={lifetime.cacheHitRate !== null ? `${lifetime.cacheHitRate.toFixed(1)}%` : '—'}
              rollTrigger={sourceRollTick}
            />
          </strong>
          <small className="usage-rec-foot" title="有缓存明细的本地会话覆盖比例">
            {lifetime.totalSessions === 0
              ? '—'
              : isPartialLifetime
                ? `◌ 覆盖 ${lifetime.cacheCoveredSessions}/${lifetime.totalSessions}`
                : `全量 ${lifetime.cacheCoveredSessions}/${lifetime.totalSessions}`}
          </small>
        </div>
      </section>

      {/* ================= B 区 · 观测热力图与刷选器 ================= */}
      <section className="usage-observatory-card" aria-label="Token 活动观测图">
        <header className="usage-obs-head">
          <div className="usage-obs-title-group">
            <h2>Token 活动</h2>
            {calendarLayout.weeksCount === 26 && <span className="usage-narrow-tag">近 26 周</span>}
            <span className="usage-obs-telemetry">
              <b className="usage-telemetry-total">
                <RollingValue value={formatTokens(rangeStats.totalTokens)} rollTrigger={combinedRoll} />
              </b>
              <em>·</em>
              <span>活跃 {rangeStats.activeDays || '—'} 天</span>
              <em>·</em>
              <span>{rangeStats.sessions || '—'} 会话</span>
              <em>·</em>
              <span>{rangeStats.turns ? rangeStats.turns.toLocaleString('en-US') : '—'} 轮</span>
            </span>
          </div>

          <div className="usage-chart-switch" role="tablist" aria-label="图表模式">
            {(['daily', 'cumulative'] as const).map(m => (
              <button
                key={m}
                role="tab"
                aria-selected={chartMode === m}
                className={chartMode === m ? 'on' : ''}
                onClick={() => setChartMode(m)}
              >
                {m === 'daily' ? '每日' : '累计'}
              </button>
            ))}
          </div>
        </header>

        <div
          className="usage-plot-stage"
          ref={plotWrapRef}
          style={{ minHeight: `${calendarLayout.gridH + 26}px` }}
          onMouseLeave={() => { setHoverCell(null); setHoverCumIdx(null) }}
        >
          {chartMode === 'daily' ? (
            <div className="usage-heatmap-wrap" style={{ width: `${calendarLayout.labelW + calendarLayout.gridW}px` }}>
              {/* Month labels row */}
              <div className="usage-month-row" style={{ paddingLeft: `${calendarLayout.labelW}px`, width: `${calendarLayout.labelW + calendarLayout.gridW}px` }}>
                {calendarLayout.monthLabels.map(m => (
                  <span
                    key={`${m.col}-${m.month}`}
                    className={hoveredMonth === m.month ? 'is-lit' : ''}
                    style={{ left: `${calendarLayout.labelW + m.col * (calendarLayout.cell + calendarLayout.gap)}px` }}
                  >
                    {m.label}
                  </span>
                ))}
              </div>

              <div className="usage-heatmap-body">
                {/* Weekday column */}
                <div className="usage-weekday-col" style={{ width: `${calendarLayout.labelW}px`, height: `${calendarLayout.gridH}px` }}>
                  {WEEKDAY_LABELS.map(w => (
                    <span
                      key={w.row}
                      style={{
                        top: `${w.row * (calendarLayout.cell + calendarLayout.gap)}px`,
                        height: `${calendarLayout.cell}px`,
                        lineHeight: `${calendarLayout.cell}px`
                      }}
                    >
                      {w.label}
                    </span>
                  ))}
                </div>

                {/* Integer-pixel cell grid + 6% crosshair */}
                <div
                  className="usage-grid-canvas"
                  style={{ width: `${calendarLayout.gridW}px`, height: `${calendarLayout.gridH}px` }}
                >
                  {hoverCell && (
                    <>
                      <i
                        className="usage-crosshair-row"
                        style={{
                          top: `${hoverCell.row * (calendarLayout.cell + calendarLayout.gap) - 1}px`,
                          height: `${calendarLayout.cell + 2}px`
                        }}
                      />
                      <i
                        className="usage-crosshair-col"
                        style={{
                          left: `${hoverCell.col * (calendarLayout.cell + calendarLayout.gap) - 1}px`,
                          width: `${calendarLayout.cell + 2}px`
                        }}
                      />
                    </>
                  )}

                  {calendarLayout.cells.map(c => {
                    const lvl = c.inFuture ? -1 : quantileLevel(c.total, calendarLayout.thresholds)
                    const selected = isCellSelected(c.date)
                    const x = c.col * (calendarLayout.cell + calendarLayout.gap)
                    const y = c.row * (calendarLayout.cell + calendarLayout.gap)
                    return (
                      <div
                        key={c.date}
                        className={
                          'usage-day-cell' +
                          (c.inFuture ? ' is-future' : ` lvl-${lvl}`) +
                          (!selected ? ' is-dim' : '') +
                          (hoverCell?.date === c.date ? ' is-hover' : '')
                        }
                        style={{
                          left: `${x}px`,
                          top: `${y}px`,
                          width: `${calendarLayout.cell}px`,
                          height: `${calendarLayout.cell}px`
                        }}
                        onMouseEnter={() => {
                          if (c.inFuture) return
                          setHoverCell(c)
                          if (dragAnchor) setDragHover(c.date)
                        }}
                        onMouseDown={e => {
                          if (c.inFuture || e.button !== 0) return
                          e.preventDefault()
                          setDragAnchor(c.date)
                          setDragHover(c.date)
                        }}
                      />
                    )
                  })}
                </div>
              </div>

              {/* Hover Observatory Tooltip */}
              {hoverCell && !dragAnchor && (
                <div
                  className="usage-tooltip"
                  style={{
                    left: `${Math.min(
                      Math.max(12, calendarLayout.labelW + hoverCell.col * (calendarLayout.cell + calendarLayout.gap) - 72),
                      Math.max(12, calendarLayout.labelW + calendarLayout.gridW - 216)
                    )}px`,
                    top: hoverCell.row <= 2
                      ? `${24 + (hoverCell.row + 1) * (calendarLayout.cell + calendarLayout.gap) + 8}px`
                      : undefined,
                    bottom: hoverCell.row > 2
                      ? `${calendarLayout.gridH - hoverCell.row * (calendarLayout.cell + calendarLayout.gap) + 10}px`
                      : undefined
                  }}
                >
                  <div className="usage-tip-top">
                    <span>{formatDateCn(hoverCell.date)}</span>
                    <strong>
                      {formatTokens(hoverCell.total)}
                      {hoverCell.unsplit > 0 && <em className="usage-partial-mark" title="含未拆分历史样本"> ◌</em>}
                    </strong>
                  </div>
                  {source === 'all' && hoverCell.total > 0 && (
                    <div className="usage-tip-split">
                      <div className="usage-tip-bar">
                        <i className="seg-agy" style={{ width: `${(hoverCell.agy / hoverCell.total) * 100}%` }} />
                        <i className="seg-codex" style={{ width: `${(hoverCell.codex / hoverCell.total) * 100}%` }} />
                      </div>
                      <div className="usage-tip-meta">
                        <span><i className="usage-src-dot dot-agy" /> AGY {formatTokens(hoverCell.agy)}</span>
                        <span><i className="usage-src-dot dot-codex" /> Codex {formatTokens(hoverCell.codex)}</span>
                      </div>
                    </div>
                  )}
                  {hoverCell.total > 0 && (
                    <div className="usage-tip-turns">{hoverCell.turns} 轮生成 · 拖拽可框选日期区间</div>
                  )}
                </div>
              )}
            </div>
          ) : (
            /* Cumulative Curve with clipPath scaleX sweep + magnetic second-hand cursor */
            <div
              className="usage-cum-wrap"
              style={{ height: `${cumH}px` }}
              onMouseMove={e => {
                const rect = e.currentTarget.getBoundingClientRect()
                const rx = Math.max(0, Math.min(1, (e.clientX - rect.left - 6) / Math.max(1, rect.width - 12)))
                const idx = Math.round(rx * Math.max(0, cumulativeSeries.length - 1))
                setHoverCumIdx(idx)
              }}
            >
              <svg width={cumW} height={cumH} className="usage-cum-svg" aria-hidden="true">
                <defs>
                  <linearGradient id="usageCumFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--usage-tone)" stopOpacity="0.24" />
                    <stop offset="100%" stopColor="var(--usage-tone)" stopOpacity="0.01" />
                  </linearGradient>
                  <clipPath id="usageCumReveal">
                    <motion.rect
                      key={`${source}-${activeBounds.start || 'all'}-${activeBounds.end || 'now'}`}
                      x="0"
                      y="0"
                      width={cumW}
                      height={cumH}
                      style={{ transformBox: 'fill-box', transformOrigin: 'left center' }}
                      initial={reduced ? false : { scaleX: 0 }}
                      animate={{ scaleX: 1 }}
                      transition={{ duration: 0.6, ease: EASE_SILK }}
                    />
                  </clipPath>
                </defs>

                {/* Subtle horizontal reference gridlines */}
                {[0.25, 0.5, 0.75, 1].map(f => {
                  const y = 12 + (cumH - 34) * (1 - f)
                  return <line key={f} x1="6" x2={cumW - 6} y1={y} y2={y} className="usage-cum-grid" />
                })}

                {cumGeom.line && (
                  <g clipPath="url(#usageCumReveal)">
                    <path d={cumGeom.area} fill="url(#usageCumFill)" />
                    <path d={cumGeom.line} fill="none" stroke="var(--usage-tone)" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" />
                  </g>
                )}

                {/* Magnetic vertical second-hand cursor */}
                {hoverCumIdx !== null && cumGeom.coords[hoverCumIdx] && (
                  <g>
                    <line
                      x1={cumGeom.coords[hoverCumIdx].x}
                      x2={cumGeom.coords[hoverCumIdx].x}
                      y1={8}
                      y2={cumH - 22}
                      className="usage-cum-cursor"
                    />
                    <circle
                      cx={cumGeom.coords[hoverCumIdx].x}
                      cy={cumGeom.coords[hoverCumIdx].y}
                      r="3.5"
                      fill="var(--usage-tone)"
                      stroke="var(--base)"
                      strokeWidth="1.5"
                    />
                  </g>
                )}

                {/* X-axis start / mid / end date ticks */}
                {cumulativeSeries.length > 0 && (
                  <g className="usage-cum-axis">
                    <text x="8" y={cumH - 5}>{formatShortDate(cumulativeSeries[0].date)}</text>
                    <text x={cumW / 2} y={cumH - 5} textAnchor="middle">
                      {formatShortDate(cumulativeSeries[Math.floor(cumulativeSeries.length / 2)].date)}
                    </text>
                    <text x={cumW - 8} y={cumH - 5} textAnchor="end">
                      {formatShortDate(cumulativeSeries[cumulativeSeries.length - 1].date)}
                    </text>
                  </g>
                )}
              </svg>

              {hoverCumIdx !== null && cumulativeSeries[hoverCumIdx] && (
                <div
                  className="usage-tooltip usage-cum-tip"
                  style={{
                    left: `${Math.min(
                      Math.max(12, (cumGeom.coords[hoverCumIdx]?.x || 0) - 82),
                      Math.max(12, cumW - 196)
                    )}px`,
                    top: '8px'
                  }}
                >
                  <div className="usage-tip-top">
                    <span>{cumulativeSeries[hoverCumIdx].date}</span>
                    <strong>{formatTokens(cumulativeSeries[hoverCumIdx].cumTotal)}</strong>
                  </div>
                  <div className="usage-tip-turns">
                    当日 +{formatTokens(cumulativeSeries[hoverCumIdx].dayTotal)}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer brush preset bar */}
        <footer className="usage-obs-foot">
          <div className="usage-preset-bar">
            {([
              { id: '7d', label: '7天' },
              { id: '30d', label: '30天' },
              { id: 'year', label: '今年' },
              { id: 'all', label: '全部' }
            ] as const).map(item => (
              <button
                key={item.id}
                className={preset === item.id ? 'on' : ''}
                onClick={() => selectPreset(item.id)}
              >
                {item.label}
              </button>
            ))}
            {preset === 'custom' && activeBounds.start && activeBounds.end && (
              <span className="usage-custom-pill">
                已框选 {formatShortDate(activeBounds.start)} – {formatShortDate(activeBounds.end)}
                <button onClick={() => selectPreset('all')} title="清除框选">×</button>
              </span>
            )}
          </div>

          {chartMode === 'daily' ? (
            <div className="usage-legend-scale" aria-label="热力分位色阶">
              <span>少</span>
              {[0, 1, 2, 3, 4].map(l => <i key={l} className={`lvl-${l}`} />)}
              <span>多</span>
            </div>
          ) : (
            <div className="usage-legend-scale">
              <span>累计总量曲线 · 悬停吸附日期</span>
            </div>
          )}
        </footer>
      </section>

      {/* ================= C1 区 · 双栏深度分析 (严格 7 行 × 28px 自然对齐) ================= */}
      <section className="usage-c1-grid">
        {/* Left: Top 6 models + row 7 others */}
        <div className="usage-panel">
          <header className="usage-panel-head">
            <h3>模型分布</h3>
            <small>选区 Token 占比</small>
          </header>
          <div className="usage-rows-7">
            {Array.from({ length: 6 }).map((_, idx) => {
              const m = leftRows.rows[idx]
              if (!m) {
                return (
                  <div className="usage-row is-empty" key={`empty-${idx}`}>
                    <span>{idx === 0 && rangeStats.totalTokens === 0 ? '当前选区无记录' : '—'}</span>
                  </div>
                )
              }
              const barPct = Math.max(2, (m.tokens / leftRows.maxTok) * 100)
              return (
                <div className="usage-row usage-model-row" key={`${m.source}:${m.id}`}>
                  <div className="usage-model-name" title={m.label}>
                    <i className={'usage-src-dot dot-' + m.source} />
                    <span>{m.label}</span>
                  </div>
                  <div className="usage-model-track">
                    <motion.i
                      className={'fill-' + m.source}
                      initial={false}
                      animate={{ width: `${barPct}%` }}
                      transition={reduced ? { duration: 0 } : SPRING_BAR}
                    />
                  </div>
                  <div className="usage-model-nums">
                    <b>{formatTokens(m.tokens)}</b>
                    <small>{m.share.toFixed(1)}%</small>
                  </div>
                </div>
              )
            })}

            {/* Row 7: Others summary or subtle totals line */}
            <div className="usage-row usage-model-other">
              {rangeStats.otherModelsCount > 0 ? (
                <>
                  <span>其他 {rangeStats.otherModelsCount} 个模型</span>
                  <div className="usage-model-nums">
                    <b>{formatTokens(rangeStats.otherModelsTokens)}</b>
                    <small>
                      {rangeStats.totalTokens > 0
                        ? `${((rangeStats.otherModelsTokens / rangeStats.totalTokens) * 100).toFixed(1)}%`
                        : '—'}
                    </small>
                  </div>
                </>
              ) : (
                <>
                  <span>共 {rangeStats.models.length || '—'} 个活跃模型</span>
                  <span className="usage-row-muted">按模型 Token 排序</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Right: Token Composition + Workflow Composition (strictly 7 rows × 28px) */}
        <div className="usage-panel">
          <header className="usage-panel-head">
            <h3>算力与工作流构成</h3>
            <small>{rangeStats.cacheHitRate !== null ? `缓存命中 ${rangeStats.cacheHitRate.toFixed(1)}%` : '—'}</small>
          </header>
          <div className="usage-rows-7">
            {/* Row 1: 5-segment stacked bar with 45° SVG diagonal hatch for unsplit */}
            <div className="usage-row">
              <div className="usage-stack-bar" aria-label="Token 构成堆叠条">
                <svg className="usage-hatch-defs" width="0" height="0" aria-hidden="true">
                  <defs>
                    <pattern id="usageUnsplitHatch" width="6" height="6" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
                      <line x1="0" y1="0" x2="0" y2="6" stroke="currentColor" strokeWidth="1.2" strokeOpacity="0.42" />
                    </pattern>
                  </defs>
                </svg>
                {compSegments.map(seg => seg.pct > 0 ? (
                  <motion.div
                    key={seg.id}
                    className={'usage-stack-seg seg-' + seg.id}
                    style={seg.id === 'unsplit' ? ({ '--seg-pct': seg.pct } as CSSProperties) : undefined}
                    initial={false}
                    animate={{ width: `${seg.pct}%` }}
                    transition={reduced ? { duration: 0 } : SPRING_BAR}
                    title={`${seg.label} ${formatTokens(seg.tokens)} (${seg.pct.toFixed(1)}%)`}
                  >
                    {seg.id === 'unsplit' && (
                      <svg className="usage-hatch-fill" width="100%" height="100%" preserveAspectRatio="none">
                        <rect width="100%" height="100%" fill="url(#usageUnsplitHatch)" />
                      </svg>
                    )}
                  </motion.div>
                ) : null)}
              </div>
            </div>

            {/* Row 2: Legend pair 1 (缓存命中 / 新输入) */}
            <div className="usage-row usage-legend-2col">
              <div className="usage-leg-item">
                <i className="sw seg-cached" />
                <span>缓存命中</span>
                <b>{formatTokens(rangeStats.cached)}</b>
                <small>{rangeStats.totalTokens > 0 ? `${((rangeStats.cached / rangeStats.totalTokens) * 100).toFixed(1)}%` : '—'}</small>
              </div>
              <div className="usage-leg-item">
                <i className="sw seg-fresh" />
                <span>新输入</span>
                <b>{formatTokens(rangeStats.freshInput)}</b>
                <small>{rangeStats.totalTokens > 0 ? `${((rangeStats.freshInput / rangeStats.totalTokens) * 100).toFixed(1)}%` : '—'}</small>
              </div>
            </div>

            {/* Row 3: Legend pair 2 (推理+正文 / 未拆分) */}
            <div className="usage-row usage-legend-2col">
              <div className="usage-leg-item" title={`推理思考 ${formatTokens(rangeStats.reasoning)} · 正文输出 ${formatTokens(rangeStats.output)}`}>
                <i className="sw seg-output" />
                <span>推理/输出</span>
                <b>{formatTokens(rangeStats.reasoning + rangeStats.output)}</b>
                <small>
                  {rangeStats.totalTokens > 0
                    ? `${(((rangeStats.reasoning + rangeStats.output) / rangeStats.totalTokens) * 100).toFixed(1)}%`
                    : '—'}
                </small>
              </div>
              <div className="usage-leg-item" title="早期历史线程仅存总量，未保留缓存/输入明细">
                <i className="sw seg-unsplit" />
                <span>未拆分</span>
                <b>{formatTokens(rangeStats.unsplit)}</b>
                <small>{rangeStats.totalTokens > 0 ? `${((rangeStats.unsplit / rangeStats.totalTokens) * 100).toFixed(1)}%` : '—'}</small>
              </div>
            </div>

            {/* Row 4: Workflow section header */}
            <div className="usage-row usage-sub-head">
              <span>工作流构成</span>
              <small>主对话 vs 自动化 (子代理 / 自动审查)</small>
            </div>

            {/* Row 5: Workflow 2-segment stacked bar */}
            <div className="usage-row">
              <div className="usage-stack-bar is-workflow">
                {rangeStats.totalTokens > 0 && (
                  <>
                    <motion.div
                      className="usage-stack-seg seg-main"
                      initial={false}
                      animate={{ width: `${mainPct}%` }}
                      transition={reduced ? { duration: 0 } : SPRING_BAR}
                      title={`主对话 ${formatTokens(rangeStats.mainTokens)} (${mainPct.toFixed(1)}%)`}
                    />
                    <motion.div
                      className="usage-stack-seg seg-auto"
                      initial={false}
                      animate={{ width: `${autoPct}%` }}
                      transition={reduced ? { duration: 0 } : SPRING_BAR}
                      title={`自动化 ${formatTokens(rangeStats.autoTokens)} (${autoPct.toFixed(1)}%)`}
                    />
                  </>
                )}
              </div>
            </div>

            {/* Row 6: Workflow legend */}
            <div className="usage-row usage-legend-2col">
              <div className="usage-leg-item">
                <i className="sw seg-main" />
                <span>主对话</span>
                <b>{formatTokens(rangeStats.mainTokens)}</b>
                <small>{rangeStats.totalTokens > 0 ? `${mainPct.toFixed(1)}%` : '—'}</small>
              </div>
              <div className="usage-leg-item">
                <i className="sw seg-auto" />
                <span>自动化</span>
                <b>{formatTokens(rangeStats.autoTokens)}</b>
                <small>{rangeStats.totalTokens > 0 ? `${autoPct.toFixed(1)}%` : '—'}</small>
              </div>
            </div>

            {/* Row 7: Coverage certificate footnote */}
            <div className="usage-row usage-coverage-foot">
              <span>
                {rangeStats.sessions === 0
                  ? '—'
                  : isPartialRange
                    ? `◌ 部分样本 · 明细覆盖 ${rangeStats.coveredSessions}/${rangeStats.sessions} 会话`
                    : `● 全量明细 · 覆盖 ${rangeStats.coveredSessions}/${rangeStats.sessions} 会话`}
              </span>
              {rangeStats.reasoning > 0 && (
                <small>含推理 {formatTokens(rangeStats.reasoning)}</small>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ================= C2 区 · 24 小时节律通栏 (20:00–23:00 Until 23 高亮) ================= */}
      <section className="usage-panel usage-c2-card" aria-label="24 小时算力节律">
        <header className="usage-panel-head">
          <div className="usage-c2-title">
            <h3>24 小时节律</h3>
            <small>
              {hoverHour !== null
                ? `${String(hoverHour).padStart(2, '0')}:00 – ${String((hoverHour + 1) % 24).padStart(2, '0')}:00 · ${formatTokens(rangeStats.hourly[hoverHour])}`
                : peakHour >= 0
                  ? `峰值时段 ${String(peakHour).padStart(2, '0')}:00 (${formatTokens(rangeStats.hourly[peakHour])})`
                  : '暂无时段分布'}
            </small>
          </div>
          <span className="usage-u23-badge">
            <i />Until 23 时段 (20–23点) · {rangeStats.totalTokens > 0 ? `${until23Share.toFixed(1)}%` : '—'}
          </span>
        </header>

        <div className="usage-hourly-bars" onMouseLeave={() => setHoverHour(null)}>
          {/* Subtle highlight backdrop for hours 20, 21, 22 */}
          <div className="usage-u23-band" aria-hidden="true" />
          {rangeStats.hourly.map((val, h) => {
            const pct = val > 0 ? Math.max(6, (val / hourlyMax) * 100) : 0
            const isU23 = h >= 20 && h <= 22
            return (
              <div
                key={h}
                className={'usage-hour-col' + (isU23 ? ' is-u23' : '') + (hoverHour === h ? ' is-hover' : '')}
                onMouseEnter={() => setHoverHour(h)}
              >
                <div className="usage-hour-track">
                  <motion.i
                    initial={false}
                    animate={{ height: `${pct}%` }}
                    transition={reduced ? { duration: 0 } : SPRING_BAR}
                  />
                </div>
                <span>{h % 3 === 0 || h === 23 ? String(h).padStart(2, '0') : ''}</span>
              </div>
            )
          })}
        </div>
      </section>

      <div className="page-foot usage-foot">
        <span>◌ 部分样本仅对含明细会话计算 · 仅统计本机记录，本地账本持续留存</span>
        <span>Antigravity + Codex 本地只读采集</span>
      </div>
    </div>
  )
})
