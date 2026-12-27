import { normalizeTicker } from './portfolio'
import type { PortfolioCurrency } from './studio'

export interface Position { symbol: string; shares: number }
export interface PaperAccount { positions: Position[] }
export type Rates = { usdCny?: number; hkdCny?: number }
export type PaperSession = 'overnight' | 'pre' | 'regular' | 'post' | 'closed'
export interface Print {
  // Price of the latest completed regular session, for the next trading date.
  close?: number
  period?: Exclude<PaperSession, 'closed'>
  symbol: string
  price: number
  prev: number
  time?: number
  source: 'Yahoo' | '新浪' | '腾讯' | '演示'
}
export interface Tape {
  quotes: Record<string, Print>
  recent?: History
  rates: Rates
  received: number
  session?: PaperSession
  waiting?: string[]
  open: boolean
  missing: string[]
  cachedFx?: boolean
}
export type Point = { time: number; value: number; open?: number; tradeAt?: number; carried?: boolean }
export type History = Record<string, Point[]>
export const PAPER_LIMIT = 80
export const PAPER_FULL_DAY_LIMIT = 12

// This allocation exists only as a starter. It never reads the ETF book.
export const exampleBook: PaperAccount = {
  positions: [
    { symbol: 'NVDA', shares: 100 },
    { symbol: 'AAPL', shares: 40 },
    { symbol: 'TSLA', shares: 25 },
    { symbol: 'MSFT', shares: 15 }
  ]
}

export function stock(raw: string) {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase().replace(/^US\./,'').replace(/\.US$/,'') : ''
  if (!/^[A-Z][A-Z0-9]{0,8}(?:[.-][A-Z])?$/.test(s)) throw Error('请输入美股代码')
  return normalizeTicker('US.' + s.replace('-', '.'))
}

export function validateAccount(book: PaperAccount): PaperAccount {
  if (!book || !Array.isArray(book.positions) || book.positions.length > PAPER_LIMIT)
    throw Error('最多可录入 ' + PAPER_LIMIT + ' 只股票')
  const seen = new Set<string>()
  const positions = book.positions.map((row, i) => {
    const prefix = '第 ' + (i + 1) + ' 行 · '
    let symbol: string
    try { symbol = stock(row?.symbol).symbol }
    catch { throw Error(prefix + '请输入美股代码，如 AAPL 或 BRK.B') }
    if (seen.has(symbol)) throw Error(prefix + symbol + ' 已录入，请合并同一只股票')
    seen.add(symbol)
    if (!Number.isFinite(row.shares) || row.shares < 1e-8 || row.shares > 1e9)
      throw Error(prefix + '股数需在 0.00000001 至 10 亿之间')
    return { symbol, shares: row.shares }
  })
  if (!positions.length) throw Error('请至少录入一只美股')
  return { positions }
}

export function usdRate(base: PortfolioCurrency, fx: Rates) {
  if (base === 'USD') return 1
  if (!fx.usdCny || (base === 'HKD' && !fx.hkdCny)) return
  return base === 'CNY' ? fx.usdCny : fx.usdCny / fx.hkdCny!
}

export function valuation(book: PaperAccount, tape: Tape | undefined, base: PortfolioCurrency) {
  const factor = usdRate(base, tape?.rates ?? {})
  let complete = !!factor, stocks = 0, day = 0
  const rows = book.positions.map(position => {
    const q = tape?.quotes[position.symbol]
    const units = factor == null ? undefined : position.shares * factor
    const value = q && units != null ? q.price * units : undefined
    const change = q && units != null ? (q.price - q.prev) * units : undefined
    if (value == null || change == null) complete = false
    else { stocks += value; day += change }
    return { ...position, q, units, value, change }
  })
  // Never present a partial sum as the market value of an entire account.
  const summary = complete ? { total: stocks, day, dayPct: stocks > day ? 100 * day / (stocks - day) : 0 } : undefined
  return { rows, summary, factor }
}

export type Valuation = ReturnType<typeof valuation>

// A complete historical valuation can arrive before today's first live
// quote. Only combine prices available for every symbol at that instant.
export function intraday(v: Valuation, history: History) {
  if (!v.rows.length || !v.factor || v.rows.some(row => !history[row.symbol]?.length)) return []
  const series = v.rows.map(row => new Map(history[row.symbol].map(p => [p.time, p.value * row.units!])))
  const points: Point[] = []
  for (const time of series[0].keys()) {
    let value = 0
    for (const data of series) {
      const n = data.get(time)
      if (n == null) { value = NaN; break }
      value += n
    }
    if (Number.isFinite(value)) points.push({ time, value })
  }
  return points
}

// A minute bar is labelled by its start. Its close belongs at the end of
// the interval. Never replay the unfinished bar over a newer live sample.
export function priceTrail(bars: Point[], samples: Point[], asOf: number, minutes: 1 | 3 | 5, closed = false) {
  const minute = 60_000
  const end = closed && bars.length ? Math.min(asOf, bars[bars.length - 1].time + minute) : asOf
  const start = end - minutes * minute
  const live = closed ? [] : samples.filter(p => p.time >= start && p.time <= end)
  const points: Point[] = []
  let i = 0
  for (const bar of bars.slice(-minutes - 2)) {
    if (bar.time > end || bar.time + minute < start) continue
    if (!points.length && bar.time >= start && bar.time < (live[0]?.time ?? Infinity) && bar.open != null) {
      points.push({ time: bar.time, value: bar.open })
    }
    const time = bar.time + minute
    if (time > end) break
    while (i < live.length && live[i].time < time) points.push(live[i++])
    // After returning to this page, fill gaps between recorded samples
    // without replacing live observations at the minute boundary.
    if (live[i]?.time === time || (i > 0 && time - live[i-1].time < 2000)) continue
    points.push({ time, value: bar.value })
  }
  return points.concat(live.slice(i))
}

const MINUTE = 60_000
const LOOKBACK = 3 * MINUTE
const MAX_CARRY = 15 * MINUTE

// Build the initial chart from the prices available at each instant, then
// keep the finer local observations. A timestamped last trade may be newer
// than the last completed minute, especially before and after the bell.
export function openingTrail(bars: Point[], samples: Point[], now: number, sessionStart: number) {
  const start = Math.max(now - LOOKBACK, sessionStart)
  const live = samples.filter(p => p.time >= start && p.time <= now)
  let anchor: Point | undefined
  for (const p of samples) {
    if (p.time >= start) break
    if (p.time >= sessionStart) anchor = p
  }
  const points: Point[] = []
  let i = 0
  for (const bar of bars.slice(-6)) {
    if (bar.time < sessionStart || bar.time > now) continue
    const close = bar.tradeAt ?? bar.time + MINUTE
    if (close < start) {
      if (!anchor || close > anchor.time) anchor = {time:close,value:bar.value}
      continue
    }
    // The open is also useful when the feed skips a minute. Never
    // invent an order for the high/low or replay a partial close.
    if (bar.open != null && bar.time < (live[0]?.time ?? Infinity)) {
      if (bar.time < start && (!anchor || bar.time > anchor.time)) anchor = {time:bar.time,value:bar.open}
      if (bar.time >= start && bar.time > (points.at(-1)?.time ?? 0)) {
        points.push({time:bar.time,value:bar.open})
      }
    }
    if (close > now) continue
    while (i < live.length && live[i].time < close) points.push(live[i++])
    if (live[i]?.time === close || (i && close - live[i-1].time < 2000)) continue
    if (close > (points.at(-1)?.time ?? 0)) points.push({time:close,value:bar.value})
  }
  while (i < live.length) points.push(live[i++])
  // Anchor to the last known price, not the first future observation.
  // Mark it as an estimate, and never carry across sessions.
  if (anchor && start - anchor.time <= MAX_CARRY && points.length && points[0].time > start) {
    points.unshift({time:start,value:anchor.value,carried:true})
  }
  return points
}

// Trades need not be simultaneous. Update the portfolio whenever any
// component changes, but only after every holding has a known price.
export function openingValue(v: Valuation, trails: History) {
  const result: Point[] = []
  if (!v.factor || !v.rows.length) return result
  const times = new Set<number>()
  const series = v.rows.map(({symbol,units}) => {
    const data = trails[symbol] ?? []
    for (const p of data) times.add(p.time)
    return {data,units:units!,index:-1}
  })
  if (series.some(s => !s.data.length)) return result
  for (const time of [...times].sort((a,b)=>a-b)) {
    let value = 0, carried = false
    for (const s of series) {
      while (s.index+1 < s.data.length && s.data[s.index+1].time <= time) s.index++
      const p = s.data[s.index]
      if (!p) { value = NaN; break }
      value += p.value * s.units
      carried ||= !!p.carried || p.time !== time
    }
    if (Number.isFinite(value)) result.push({time,value,carried})
  }
  return result
}

// The short view mixes minute closes and second samples. Spacing by
// timestamp keeps a minute of history from shrinking to a single second.
export function closestSample(data: Point[], time: number) {
  let left = 0, right = data.length - 1
  while (left < right) {
    const mid = (left + right) >>> 1
    if (data[mid].time < time) left = mid + 1
    else right = mid
  }
  return left > 0 && time - data[left-1].time < data[left].time - time ? left-1 : left
}

const eastern = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', hourCycle:'h23'
})
// Nasdaq's published calendar. After 21:00 ET, check the NEXT trade date,
// including Sunday night and the night before a market holiday.
const holidays = new Set([
  '2026-01-01','2026-01-19','2026-02-16','2026-04-03','2026-05-25',
  '2026-06-19','2026-07-03','2026-09-07','2026-11-26','2026-12-25',
  '2027-01-01','2027-01-18','2027-02-15','2027-03-26','2027-05-31',
  '2027-06-18','2027-07-05','2027-09-06','2027-11-25','2027-12-24'
])
const earlyClose = new Set(['2026-11-27','2026-12-24','2027-11-26'])

export function paperWindow(now: number): { session: PaperSession; start: number } {
  const parts = Object.fromEntries(eastern.formatToParts(now).map(p=>[p.type,Number(p.value)]))
  const minutes = parts.hour * 60 + parts.minute
  const nextDate = minutes >= 21*60
  const date = new Date(Date.UTC(parts.year,parts.month-1,parts.day + Number(nextDate)))
  const key = date.toISOString().slice(0,10)
  const closed = {session:'closed',start:0} as const
  if (date.getUTCDay() % 6 === 0 || holidays.has(key)) return closed
  const start = (min: number) => (Math.floor(now/60000) - minutes + min)*60000
  if (nextDate || minutes < 235) {
    return {session:'overnight',start:start(nextDate ? 21*60 : -180)}
  }
  if (minutes < 240) return closed // Nasdaq 03:55–04:00 handover
  if (minutes < 570) return {session:'pre',start:start(240)}
  const end = earlyClose.has(key) ? 780 : 960
  if (minutes < end) return {session:'regular',start:start(570)}
  if (minutes < end+240) return {session:'post',start:start(end)}
  return closed
}

export function sessionOpen(now: number) {
  return paperWindow(now).session === 'regular'
}
