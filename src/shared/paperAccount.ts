import { normalizeTicker } from './portfolio'
import type { PortfolioCurrency } from './studio'

export interface Position { symbol: string; shares: number }
export interface PaperAccount { positions: Position[] }
export type Rates = { usdCny?: number; hkdCny?: number }
export interface Print {
  symbol: string
  name: string
  price: number
  prev: number
  time?: number
  source: 'Yahoo' | '新浪' | '腾讯' | '演示'
}
export interface Tape {
  quotes: Record<string, Print>
  rates: Rates
  received: number
  open: boolean
  missing: string[]
  cachedFx?: boolean
}
export type Point = { time: number; value: number }
export type History = Record<string, Point[]>
export const PAPER_LIMIT = 80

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

// Only combine matching minute closes. The bars of different stocks can have gaps.
export function intraday(v: Valuation, history: History) {
  if (!v.rows.length || !v.summary || v.rows.some(row => !history[row.symbol]?.length)) return []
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

const eastern = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function sessionOpen(now: number) {
  const parts = eastern.formatToParts(now)
  if (parts.some(p => p.type === 'weekday' && ['Sun', 'Sat'].includes(p.value))) return false
  const min = Number(parts.find(p => p.type === 'hour')?.value) * 60 + Number(parts.find(p => p.type === 'minute')?.value)
  return min >= 570 && min < 960
}
