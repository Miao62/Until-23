export interface DailyBar {
  day: string
  open: number
  high: number
  low: number
  close: number
}

const DAY_MS = 86_400_000

// Plot coordinates only. Yields arrive in percentage points (0.01 = one basis point).
export function shortYieldWickLimits(bars: readonly DailyBar[]) {
  const limits = new Map<string, { high: number; low: number }>()
  if (bars.length < 6) return limits
  const ranges = bars.map((bar, i) => {
    const previousClose = bars[i - 1]?.close ?? bar.open
    return Math.max(bar.high, previousClose) - Math.min(bar.low, previousClose)
  })
  for (const [i, bar] of bars.entries()) {
    // Exclude the candidate day so that a spike cannot raise its own threshold.
    const neighbours = ranges.slice(Math.max(0, i - 10), i).concat(ranges.slice(i + 1, i + 11)).sort((a, b) => a - b)
    const mid = Math.floor(neighbours.length / 2)
    const typical = (neighbours[mid] + neighbours[Math.floor((neighbours.length - 1) / 2)]) / 2
    const top = Math.max(bar.open, bar.close), bottom = Math.min(bar.open, bar.close)
    const threshold = Math.max(0.25, typical * 8, (top - bottom) * 4)
    const prevClose = bars[i - 1]?.close ?? bar.open, nextOpen = bars[i + 1]?.open ?? bar.close
    const upper = bar.high - Math.max(top, prevClose, nextOpen) > threshold
    const lower = Math.min(bottom, prevClose, nextOpen) - bar.low > threshold
    if (upper || lower) {
      const stub = Math.max(0.01, typical)
      limits.set(bar.day, { high: upper ? top + stub : bar.high, low: lower ? bottom - stub : bar.low })
    }
  }
  return limits
}

// Window ends on the latest exchange trading date, including when the market is closed.
export function sixMonthsBefore(day: string) {
  const end = new Date(day)
  const target = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 5, 0))
  target.setUTCDate(Math.min(end.getUTCDate(), target.getUTCDate()))
  return target.toISOString().slice(0, 10)
}

export function coversSixMonths(rows: DailyBar[], continuous: boolean) {
  if (!rows.length) return false
  const last = rows[rows.length - 1].day
  const start = Date.parse(sixMonthsBefore(last))
  const days = (Date.parse(last) - start) / DAY_MS
  // Exchanges may be closed at the start of the period, especially over long holidays.
  return rows.length >= (continuous ? days : 100) &&
    Date.parse(rows[0].day) <= start + (continuous ? 1 : 10) * DAY_MS
}

function price(value: unknown) {
  if (typeof value !== 'number' && typeof value !== 'string') return NaN
  return Number(value)
}

function bar(day: unknown, o: unknown, h: unknown, l: unknown, c: unknown): DailyBar | undefined {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return
  const date = Date.parse(day)
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== day) return
  const open = price(o), high = price(h), low = price(l), close = price(c)
  if (![open, high, low, close].every(n => Number.isFinite(n) && n > 0)) return
  if (high < Math.max(open, close) || low > Math.min(open, close)) return
  return { day, open, high, low, close }
}

export function recentDailyBars(rows: Array<DailyBar | undefined>) {
  const days = new Map<string, DailyBar>()
  for (const row of rows) if (row) days.set(row.day, row)
  const ordered = [...days.values()].sort((a, b) => a.day.localeCompare(b.day))
  if (!ordered.length) return ordered
  const start = sixMonthsBefore(ordered[ordered.length - 1].day)
  return ordered.filter(row => row.day >= start)
}

export function yahooDaily(raw: unknown) {
  type Series = { open?: unknown[]; high?: unknown[]; low?: unknown[]; close?: unknown[] }
  const data = (raw as { chart?: { result?: Array<{ meta?: { exchangeTimezoneName?: string; dataGranularity?: string };
    timestamp?: number[]; indicators?: { quote?: Series[] } }> } })?.chart?.result?.[0]
  const series = data?.indicators?.quote?.[0]
  if (data?.meta?.dataGranularity !== '1d' || !series || !Array.isArray(data.timestamp)) return []
  const calendar = new Intl.DateTimeFormat('sv-SE', {
    timeZone: data.meta.exchangeTimezoneName || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit'
  })
  return recentDailyBars(data.timestamp.map((t, i) => {
    if (!Number.isFinite(t) || t <= 0 || t > 8640000000000) return
    return bar(calendar.format(t * 1000), series.open?.[i], series.high?.[i], series.low?.[i], series.close?.[i])
  }))
}

export function cnbcDaily(raw: unknown) {
  const rows = (raw as { barData?: { priceBars?: Array<{ tradeTime?: string; open?: string; high?: string; low?: string; close?: string }> } })?.barData?.priceBars
  if (!Array.isArray(rows)) return []
  return recentDailyBars(rows.map(row => {
    const date = row?.tradeTime?.match(/^(\d{4})(\d{2})(\d{2})\d{6}$/)
    return date ? bar(date[1] + '-' + date[2] + '-' + date[3], row.open, row.high, row.low, row.close) : undefined
  }))
}

export function tencentDaily(raw: unknown, symbol: string) {
  const data = (raw as { data?: Record<string, { day?: unknown[][]; qfqday?: unknown[][] }> })?.data?.[symbol]
  const rows = data?.day ?? data?.qfqday
  return Array.isArray(rows) ? recentDailyBars(rows.map(r => Array.isArray(r) ? bar(r[0], r[1], r[3], r[4], r[2]) : undefined)) : []
}

export function sinaDaily(raw: unknown) {
  return Array.isArray(raw) ? recentDailyBars(raw.map(r => r && bar(r.date, r.open, r.high, r.low, r.close))) : []
}

export function krakenDaily(raw: unknown) {
  const rows = (raw as { result?: { XXBTZUSD?: unknown[][] } })?.result?.XXBTZUSD
  if (!Array.isArray(rows)) return []
  return recentDailyBars(rows.map(r => {
    if (!Array.isArray(r)) return
    const t = price(r[0])
    if (!Number.isFinite(t) || t <= 0 || t > 8640000000000) return
    return bar(new Date(t * 1000).toISOString().slice(0, 10), r[1], r[2], r[3], r[4])
  }))
}
