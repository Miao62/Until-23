import { isAssetMarketOpen } from './marketHours'
import type { MarketAssetId, MarketQuote } from './studio'

export const MINUTE = 60_000
export const MINUTE_LIMIT = 24 * 60
export type MinuteSource = 'binance' | 'kraken' | 'yahoo' | 'sina' | 'eastmoney'
export interface MinuteBar {
  time: number
  open: number
  high: number
  low: number
  close: number
  // A sampled close must survive a slower history request for the open bar.
  tickAt?: number
}
export interface MinuteView {
  id: MarketAssetId
  source: MinuteSource
  supplement?: MinuteSource
  bars: MinuteBar[]
  loading: boolean
  failed: boolean
}

export const minuteStart = (ms: number) => Math.floor(ms / MINUTE) * MINUTE

// Anchor at the last quote, even at weekends. A lunch break or an overnight
// closure must not stretch a one-day chart into several trading days.
function withinDay(sorted: MinuteBar[]): MinuteBar[] {
  if (!sorted.length) return sorted
  const limit = sorted[sorted.length - 1].time - MINUTE_LIMIT * MINUTE
  let i = Math.max(0, sorted.length - MINUTE_LIMIT)
  while (sorted[i].time <= limit) i++
  return i ? sorted.slice(i) : sorted
}

// Distinguish a skipped trading minute from lunch, maintenance and overnight breaks.
export function missingMinutes(id: MarketAssetId, left: number, right: number) {
  if (right - left <= MINUTE) return false
  if (id === 'btc') return true
  const first = left + MINUTE
  const last = right - MINUTE
  return right - left <= 6 * 60 * MINUTE && isAssetMarketOpen(id, first) &&
    isAssetMarketOpen(id, last) && isAssetMarketOpen(id, (first + last) / 2)
}

function chinaTime(day: string, time: string) {
  if (!/^\d{4}[-/]\d\d[-/]\d\d$/.test(day) || !/^\d\d:\d\d:\d\d$/.test(time)) return
  const t = Date.parse(day.replaceAll('/', '-') + 'T' + time + '+08:00')
  // Date.parse normalizes some impossible dates, e.g. February 30.
  if (!Number.isFinite(t)) return
  const iso = new Date(t + 8 * 3600000).toISOString().slice(0, 19)
  return iso === day.replaceAll('/', '-') + 'T' + time ? t : undefined
}

// Receipt time is not a trade timestamp. In particular, the same closing
// quote may be returned throughout a holiday.
export function sinaTickTime(code: string, fields: string[]) {
  if (code.startsWith('hf_')) return chinaTime(fields[12], fields[6])
  const day = code.startsWith('rt_hk') ? 17 : 30
  return chinaTime(fields[day], fields[day + 1])
}

function price(x: unknown) {
  return typeof x === 'string' || typeof x === 'number' ? Number(x) : NaN
}

export function readMinuteBars(source: MinuteSource, raw: unknown, now = Date.now()): MinuteBar[] {
  const byTime = new Map<number, MinuteBar>()
  function add(ms: number, o: unknown, h: unknown, l: unknown, c: unknown) {
    if (!Number.isSafeInteger(ms) || ms < 1e12 || ms > now + 10_000) return
    const open = price(o), high = price(h), low = price(l), close = price(c)
    if (![open, high, low, close].every(v => v > 0 && Number.isFinite(v)) ||
        high < Math.max(open, close) || low > Math.min(open, close)) return
    const time = minuteStart(ms)
    const prev = byTime.get(time)
    // Yahoo may append a last trade with a seconds timestamp in the same minute.
    byTime.set(time, prev
      ? { time, open: prev.open, high: Math.max(prev.high, high), low: Math.min(prev.low, low), close }
      : { time, open, high, low, close })
  }
  if (source === 'yahoo') {
    type Fields = Partial<Record<'open'|'high'|'low'|'close', unknown[]>>
    type Data = { timestamp?: number[]; indicators?: { quote?: Fields[] } }
    const data = (raw as {chart?: {result?: Data[]}})?.chart?.result?.[0]
    const q = data?.indicators?.quote?.[0]
    if (q && Array.isArray(data?.timestamp)) data.timestamp.forEach((ts, i) => {
      add(price(ts) * 1000, q.open?.[i], q.high?.[i], q.low?.[i], q.close?.[i])
    })
  } else if (source === 'sina') {
    type Row = Partial<Record<'day'|'d'|'open'|'high'|'low'|'close'|'o'|'h'|'l'|'c', string>>
    const rows: Row[] | undefined = Array.isArray(raw) ? raw : (raw as { result?: { data?: Row[] } })?.result?.data
    if (Array.isArray(rows)) for (const row of rows) {
      const stamp = row?.d ?? row?.day
      if (typeof stamp !== 'string') continue
      const [day, time] = stamp.split(' ')
      const end = chinaTime(day, time)
      // Both Sina futures and mainland bars use Beijing time at the END of the minute.
      if (end) add(end - MINUTE, row.o ?? row.open, row.h ?? row.high, row.l ?? row.low, row.c ?? row.close)
    }
  } else if (source === 'eastmoney') {
    const rows = (raw as {data?: {klines?: unknown[]}})?.data?.klines
    if (Array.isArray(rows)) for (const row of rows) {
      if (typeof row !== 'string') continue
      const [stamp, open, close, high, low] = row.split(',')
      const [day, time] = stamp.split(' ')
      const end = chinaTime(day, time + ':00')
      if (end) add(end - MINUTE, open, high, low, close)
    }
  } else {
    const rows = source === 'binance' ? raw : (raw as {result?: {XXBTZUSD?: unknown[]}})?.result?.XXBTZUSD
    if (Array.isArray(rows)) for (const row of rows) {
      if (Array.isArray(row)) add(price(row[0]) * (source === 'binance' ? 1 : 1000), row[1], row[2], row[3], row[4])
    }
  }
  return withinDay([...byTime.values()].sort((a,b) => a.time - b.time))
}

export function applyMinuteTick(bars: MinuteBar[], q: MarketQuote): MinuteBar[] {
  const t = q.tickAt, p = q.price
  if (!q.live || !q.streaming || q.error || !q.at || !t || !Number.isFinite(t) ||
      t > q.at + 10_000 || q.at - t > 90_000 || !p || p <= 0 || !Number.isFinite(p)) return bars
  const time = minuteStart(t)
  const prev = bars.at(-1)
  if (!prev || time > prev.time) {
    return withinDay([...bars, { time, open: p, high: p, low: p, close: p, tickAt: t }])
  }
  if (time < prev.time || (prev.tickAt && (t < prev.tickAt || (t === prev.tickAt && p === prev.close)))) return bars
  return [...bars.slice(0, -1), {
    ...prev, high: Math.max(prev.high, p), low: Math.min(prev.low, p), close: p, tickAt: t
  }]
}

export function reconcileMinutes(bars: MinuteBar[], history: MinuteBar[], now: number) {
  const byTime = new Map(bars.map(b => [b.time, b]))
  const newest = history.at(-1)?.time
  for (const bar of history) {
    const prev = byTime.get(bar.time)
    // A completed interval can be corrected by full OHLC. The provider's
    // last row may still be forming, even when that feed runs behind.
    if (prev?.tickAt && (bar.time === newest || bar.time >= minuteStart(now))) {
      byTime.set(bar.time, { ...prev, open: bar.open, high: Math.max(prev.high, bar.high), low: Math.min(prev.low, bar.low) })
    } else {
      byTime.set(bar.time, bar)
    }
  }
  return withinDay([...byTime.values()].sort((a,b) => a.time - b.time))
}
