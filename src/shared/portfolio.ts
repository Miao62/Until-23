import type { Holding, HoldingQuote, PortfolioCurrency, PortfolioMarket, PortfolioState } from './studio'
import { sixMonthsBefore } from './dailyBars'

export type FundRange = '5D' | '1M' | '3M' | '6M' | '1Y' | 'YTD'

export const ETF_PALETTE = [
  '#e8bc8e', '#6e8efb', '#38a169', '#a87ce8',
  '#e06c65', '#52b2cf', '#e5a04d', '#7cc98b',
  '#d884b4', '#8ea4c8'
] as const

export interface NormalizedSymbol {
  symbol: string
  yahoo: string
  sina: string
  market: PortfolioMarket
  currency: PortfolioCurrency
}

// Detect moomoo / OCC / HK options, warrants, futures, and derivatives so only pure equities are imported
export function isOptionEntry(rawSymbol: string, name = '', assetType = ''): boolean {
  const sym = rawSymbol.trim().toUpperCase()
  const nm = name.trim()
  const tp = assetType.trim()
  const combined = `${nm} ${tp}`

  // Explicit Chinese/English option & derivative labels from moomoo CSV
  if (/(期权|option|认购|认沽|窝轮|牛熊|warrant|cbbc|future|期货|call\b|put\b)/i.test(combined)) return true

  // OCC standard US option symbol: e.g. NVDA261218C150000, US.TSLA250117P00250000, AAPL260619C220000
  const bare = sym.replace(/^(US|HK|SH|SZ)\./, '')
  if (/^[A-Z]{1,6}\d{6}[CP]\d{4,8}$/.test(bare)) return true
  // Spaced option format: "NVDA 261218 150C", "TSLA 2026-06-19 250 P"
  if (/^[A-Z]{1,6}\s+\d{4,8}.*[CP]\b/.test(bare)) return true
  // HK stock option format: e.g. TCH261230C450000 or 3-letter root + date + C/P
  if (/^[A-Z]{2,5}\d{6}[CP]\d+$/.test(bare)) return true
  // Name ending with Call/Put strike pattern e.g. "NVDA 261218 150.00C"
  if (/\b\d{6}\s+\d+(?:\.\d+)?\s*[CP]\b/i.test(nm)) return true

  return false
}

export function normalizeTicker(raw: string): NormalizedSymbol {
  const s = raw.trim().toUpperCase().replace(/\s+/g, '')
  if (!s) throw Error('请输入股票代码')

  if (s.startsWith('US.')) {
    const code = s.slice(3).replace(/[^A-Z0-9.-]/g, '')
    if (!code) throw Error('美股代码无效')
    const yahoo = code.replace('.', '-')
    return { symbol: code, yahoo, sina: 'gb_' + code.toLowerCase().replace('-', '.'), market: 'US', currency: 'USD' }
  }
  if (s.startsWith('HK.') || s.endsWith('.HK')) {
    const digits = s.replace(/^HK\./, '').replace(/\.HK$/, '').replace(/\D/g, '')
    if (!digits) throw Error('港股代码无效')
    const padded5 = digits.padStart(5, '0')
    const padded4 = digits.replace(/^0+/, '').padStart(4, '0')
    return { symbol: `${padded5}.HK`, yahoo: `${padded4}.HK`, sina: `rt_hk${padded5}`, market: 'HK', currency: 'HKD' }
  }
  if (s.startsWith('SH.') || s.endsWith('.SS') || s.endsWith('.SH')) {
    const digits = s.replace(/^SH\./, '').replace(/\.(SS|SH)$/, '').replace(/\D/g, '')
    if (digits.length !== 6) throw Error('沪市 A 股代码应为 6 位数字')
    return { symbol: `${digits}.SS`, yahoo: `${digits}.SS`, sina: `sh${digits}`, market: 'CN', currency: 'CNY' }
  }
  if (s.startsWith('SZ.') || s.endsWith('.SZ')) {
    const digits = s.replace(/^SZ\./, '').replace(/\.SZ$/, '').replace(/\D/g, '')
    if (digits.length !== 6) throw Error('深市 A 股代码应为 6 位数字')
    return { symbol: `${digits}.SZ`, yahoo: `${digits}.SZ`, sina: `sz${digits}`, market: 'CN', currency: 'CNY' }
  }

  if (['BTC', 'ETH', 'SOL', 'DOGE', 'XRP', 'BNB'].includes(s) || s.endsWith('-USD')) {
    const base = s.replace(/-USD$/, '')
    return { symbol: `${base}-USD`, yahoo: `${base}-USD`, sina: '', market: 'CRYPTO', currency: 'USD' }
  }

  if (/^\d{6}$/.test(s)) {
    const isSh = s.startsWith('6') || s.startsWith('5') || s.startsWith('9')
    return isSh
      ? { symbol: `${s}.SS`, yahoo: `${s}.SS`, sina: `sh${s}`, market: 'CN', currency: 'CNY' }
      : { symbol: `${s}.SZ`, yahoo: `${s}.SZ`, sina: `sz${s}`, market: 'CN', currency: 'CNY' }
  }
  if (/^\d{1,5}$/.test(s)) {
    const padded5 = s.padStart(5, '0')
    const padded4 = s.replace(/^0+/, '').padStart(4, '0')
    return { symbol: `${padded5}.HK`, yahoo: `${padded4}.HK`, sina: `rt_hk${padded5}`, market: 'HK', currency: 'HKD' }
  }

  const clean = s.replace(/[^A-Z0-9.-]/g, '')
  if (!clean) throw Error('股票代码格式无效')
  const yahoo = clean.replace('.', '-')
  return { symbol: clean, yahoo, sina: 'gb_' + clean.toLowerCase().replace('-', '.'), market: 'US', currency: 'USD' }
}

export function convertCurrency(
  amount: number,
  from: PortfolioCurrency,
  to: PortfolioCurrency,
  fx: PortfolioState['fx']
): number {
  if (from === to) return amount
  const cny = from === 'CNY' ? amount : from === 'USD' ? amount * fx.usdCny : amount * fx.hkdCny
  if (to === 'CNY') return cny
  if (to === 'USD') return cny / fx.usdCny
  return cny / fx.hkdCny
}

export function currencySign(c: PortfolioCurrency): string {
  return c === 'USD' ? '$' : c === 'HKD' ? 'HK$' : '¥'
}

export interface HoldingValuation {
  holding: Holding
  quote?: HoldingQuote
  color: string
  price: number
  prevClose: number
  marketValue: number
  costValue: number
  totalPnl: number
  totalPnlPct: number
  dayPnl: number
  dayPnlPct: number
  valueInBase: number
  costInBase: number
  dayPnlInBase: number
  totalPnlInBase: number
  weight: number
}

export interface PortfolioSummary {
  rows: HoldingValuation[]
  totalMarketValue: number
  totalCostValue: number
  totalAssets: number
  cashInBase: number
  totalPnl: number
  totalPnlPct: number
  dayPnl: number
  dayPnlPct: number
  top3Weight: number
  topGainer?: HoldingValuation
  topLoser?: HoldingValuation
}

export function evaluatePortfolio(state: PortfolioState): PortfolioSummary {
  const { holdings, quotes, baseCurrency, fx, cashUsd } = state
  const cashInBase = convertCurrency(Math.max(0, cashUsd || 0), 'USD', baseCurrency, fx)

  const partial = holdings.map(h => {
    const q = quotes[h.symbol]
    const price = q?.price !== undefined && Number.isFinite(q.price) ? q.price : h.cost
    const prevClose = q?.prevClose !== undefined && Number.isFinite(q.prevClose) && q.prevClose > 0 ? q.prevClose : price
    const marketValue = price * h.shares
    const costValue = h.cost * h.shares
    const totalPnl = marketValue - costValue
    const totalPnlPct = costValue > 0 ? (totalPnl / costValue) * 100 : 0
    const dayPnl = (price - prevClose) * h.shares
    const dayPnlPct = prevClose > 0 ? ((price - prevClose) / prevClose) * 100 : 0

    const valueInBase = convertCurrency(marketValue, h.currency, baseCurrency, fx)
    const costInBase = convertCurrency(costValue, h.currency, baseCurrency, fx)
    const dayPnlInBase = convertCurrency(dayPnl, h.currency, baseCurrency, fx)
    const totalPnlInBase = valueInBase - costInBase

    return {
      holding: h,
      quote: q,
      color: ETF_PALETTE[0],
      price,
      prevClose,
      marketValue,
      costValue,
      totalPnl,
      totalPnlPct,
      dayPnl,
      dayPnlPct,
      valueInBase,
      costInBase,
      dayPnlInBase,
      totalPnlInBase,
      weight: 0
    }
  })

  const totalMarketValue = partial.reduce((a, r) => a + r.valueInBase, 0)
  const totalCostValue = partial.reduce((a, r) => a + r.costInBase, 0)
  const dayPnl = partial.reduce((a, r) => a + r.dayPnlInBase, 0)
  const totalPnl = totalMarketValue - totalCostValue
  const totalPnlPct = totalCostValue > 0 ? (totalPnl / totalCostValue) * 100 : 0
  const prevBaseValue = totalMarketValue - dayPnl
  const dayPnlPct = prevBaseValue > 0 ? (dayPnl / prevBaseValue) * 100 : 0

  const rows = partial
    .sort((a, b) => b.valueInBase - a.valueInBase)
    .map((r, idx) => ({
      ...r,
      color: ETF_PALETTE[idx % ETF_PALETTE.length],
      weight: totalMarketValue > 0 ? (r.valueInBase / totalMarketValue) * 100 : 0
    }))

  const top3Weight = rows.slice(0, 3).reduce((acc, r) => acc + r.weight, 0)
  const sortedByDay = [...rows].sort((a, b) => b.dayPnlPct - a.dayPnlPct)

  return {
    rows,
    totalMarketValue,
    totalCostValue,
    totalAssets: totalMarketValue + cashInBase,
    cashInBase,
    totalPnl,
    totalPnlPct,
    dayPnl,
    dayPnlPct,
    top3Weight,
    topGainer: sortedByDay[0],
    topLoser: sortedByDay[sortedByDay.length - 1]
  }
}

export interface FundSeries {
  dates: string[]
  nav: number[]            // Rebased to 1.0000 at start of range
  returnPcts: number[]     // Cumulative % return at each point
  benchPcts: number[]      // Benchmark (SPX) % return aligned to same dates
  totalReturnPct: number
  benchReturnPct?: number
  alphaPct?: number
  maxDrawdownPct: number
  latestNav: number
}

function dayStamp(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function cutoffForRange(range: FundRange, latestMs: number): number {
  const d = new Date(latestMs)
  if (range === 'YTD') return new Date(d.getFullYear(), 0, 1).getTime()
  const days = range === '5D' ? 8 : range === '1M' ? 32 : range === '3M' ? 93 : range === '6M' ? 185 : 370
  return latestMs - days * 86_400_000
}

// Computes weighted historical NAV curve of the user's Active Stock ETF, aligned with S&P 500 benchmark
export function computeFundSeries(state: PortfolioState, range: FundRange): FundSeries {
  const { holdings, quotes, benchmark, baseCurrency, fx } = state
  if (!holdings.length) {
    return { dates: [], nav: [], returnPcts: [], benchPcts: [], totalReturnPct: 0, maxDrawdownPct: 0, latestNav: 1 }
  }

  // Build date -> close map for each holding that has historical closes
  const maps: Array<{ holding: Holding; map: Map<string, number> }> = []
  const allDateSet = new Set<string>()
  let latestMs = 0

  for (const h of holdings) {
    const q = quotes[h.symbol]
    if (!q?.closes?.length || !q.times?.length) continue
    const map = new Map<string, number>()
    const len = Math.min(q.closes.length, q.times.length)
    for (let i = 0; i < len; i++) {
      const c = q.closes[i]
      const ts = q.times[i]
      if (Number.isFinite(c) && c > 0 && Number.isFinite(ts)) {
        const ds = dayStamp(ts)
        map.set(ds, c)
        allDateSet.add(ds)
        if (ts > latestMs) latestMs = ts
      }
    }
    if (map.size >= 2) maps.push({ holding: h, map })
  }

  if (!maps.length || !latestMs) {
    return { dates: [], nav: [], returnPcts: [], benchPcts: [], totalReturnPct: 0, maxDrawdownPct: 0, latestNav: 1 }
  }

  const cutoffStr = range === '6M' ? sixMonthsBefore(dayStamp(latestMs)) : dayStamp(cutoffForRange(range, latestMs))
  const sortedDates = Array.from(allDateSet).sort()
  const lastPrice = new Map<string, number>()

  // Forward-fill missing dates across markets (e.g. US vs HK holidays)
  const rawSeries: Array<{ date: string; value: number }> = []
  for (const ds of sortedDates) {
    let dayTotal = 0
    let covered = 0
    for (const { holding, map } of maps) {
      const hit = map.get(ds)
      if (hit !== undefined) lastPrice.set(holding.symbol, hit)
      const p = lastPrice.get(holding.symbol)
      if (p !== undefined) {
        dayTotal += convertCurrency(p * holding.shares, holding.currency, baseCurrency, fx)
        covered++
      }
    }
    if (covered === maps.length && dayTotal > 0 && ds >= cutoffStr) {
      rawSeries.push({ date: ds, value: dayTotal })
    }
  }

  if (rawSeries.length < 2) {
    return { dates: [], nav: [], returnPcts: [], benchPcts: [], totalReturnPct: 0, maxDrawdownPct: 0, latestNav: 1 }
  }

  const baseVal = rawSeries[0].value
  const dates: string[] = []
  const nav: number[] = []
  const returnPcts: number[] = []

  let peak = 1
  let maxDd = 0
  for (const pt of rawSeries) {
    const n = pt.value / baseVal
    if (n > peak) peak = n
    const dd = ((peak - n) / peak) * 100
    if (dd > maxDd) maxDd = dd
    dates.push(pt.date)
    nav.push(n)
    returnPcts.push((n - 1) * 100)
  }

  // Align S&P 500 benchmark if available
  const benchPcts: number[] = []
  if (benchmark?.closes?.length && benchmark.times?.length) {
    const bMap = new Map<string, number>()
    const bLen = Math.min(benchmark.closes.length, benchmark.times.length)
    for (let i = 0; i < bLen; i++) {
      if (Number.isFinite(benchmark.closes[i]) && benchmark.closes[i] > 0) {
        bMap.set(dayStamp(benchmark.times[i]), benchmark.closes[i])
      }
    }
    let bLast: number | undefined
    let bBase: number | undefined
    for (const ds of sortedDates) {
      const hit = bMap.get(ds)
      if (hit !== undefined) bLast = hit
      if (ds >= dates[0] && bBase === undefined && bLast !== undefined) bBase = bLast
    }
    bLast = undefined
    const bFilled = new Map<string, number>()
    for (const ds of sortedDates) {
      const hit = bMap.get(ds)
      if (hit !== undefined) bLast = hit
      if (bLast !== undefined) bFilled.set(ds, bLast)
    }
    const startBench = bFilled.get(dates[0]) ?? bBase
    if (startBench && startBench > 0) {
      for (const ds of dates) {
        const cur = bFilled.get(ds) ?? startBench
        benchPcts.push(((cur - startBench) / startBench) * 100)
      }
    }
  }

  const totalReturnPct = returnPcts[returnPcts.length - 1] ?? 0
  const benchReturnPct = benchPcts.length === dates.length ? benchPcts[benchPcts.length - 1] : undefined
  const alphaPct = benchReturnPct !== undefined ? totalReturnPct - benchReturnPct : undefined

  return {
    dates,
    nav,
    returnPcts,
    benchPcts,
    totalReturnPct,
    benchReturnPct,
    alphaPct,
    maxDrawdownPct: maxDd,
    latestNav: nav[nav.length - 1] ?? 1
  }
}

function splitCsvLine(line: string, delim: string): string[] {
  const out: string[] = []
  let cur = ''
  let inQuote = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuote && line[i + 1] === '"') { cur += '"'; i++ }
      else inQuote = !inQuote
    } else if (ch === delim && !inQuote) {
      out.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur.trim())
  return out
}

function parseNum(raw: string | undefined): number {
  if (!raw) return NaN
  const cleaned = raw.replace(/[,\s$¥HK￥%]/gi, '').replace(/[^\d.+-]/g, '')
  return Number(cleaned)
}

export interface ParsedHoldingInput {
  symbol: string
  name: string
  shares: number
  cost: number
}

export interface CsvImportResult {
  items: ParsedHoldingInput[]
  skippedOptions: number
}

// Parses moomoo Desktop exported CSV (Chinese or English), automatically filtering out all Options & derivatives!
export function parsePortfolioCsv(rawText: string): CsvImportResult {
  const cleanText = rawText.replace(/^\uFEFF/, '').trim()
  if (!cleanText) return { items: [], skippedOptions: 0 }
  const lines = cleanText.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  if (!lines.length) return { items: [], skippedOptions: 0 }

  // Moomoo CSV sometimes has a title/metadata line before the actual header row; scan first 5 lines for header
  let headerRowIdx = -1
  let delim = ','
  let symIdx = -1, nameIdx = -1, qtyIdx = -1, costIdx = -1, typeIdx = -1

  for (let r = 0; r < Math.min(6, lines.length); r++) {
    const d = lines[r].includes('\t') ? '\t' : ','
    const cols = splitCsvLine(lines[r], d).map(c => c.toLowerCase())
    const find = (patterns: RegExp[]) => cols.findIndex(c => patterns.some(p => p.test(c)))
    const sI = find([/^(代码|股票代码|证券代码|symbol|code|ticker)/, /代码|symbol|ticker/])
    const qI = find([/(持有数量|持仓数量|股数|可卖数量|数量|quantity|qty|shares|position)/])
    const cI = find([/(成本价|平均成本|摊薄成本|持仓成本|成本|avg.?cost|average.?cost|cost.?price|cost)/])
    if (sI >= 0 && qI >= 0 && cI >= 0) {
      headerRowIdx = r
      delim = d
      symIdx = sI
      qtyIdx = qI
      costIdx = cI
      nameIdx = find([/^(名称|股票名称|证券名称|name)/, /名称|name/])
      typeIdx = find([/(类型|品种|资产|asset|type|category|security.?type)/])
      break
    }
  }

  const hasHeader = headerRowIdx >= 0
  if (!hasHeader) delim = lines[0].includes('\t') ? '\t' : ','
  const startRow = hasHeader ? headerRowIdx + 1 : 0

  const merged = new Map<string, ParsedHoldingInput>()
  let skippedOptions = 0

  for (let i = startRow; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i], delim)
    if (cols.length < 3) continue
    const rawSym = (hasHeader ? cols[symIdx] : cols[0]) ?? ''
    const name = (hasHeader ? (nameIdx >= 0 ? cols[nameIdx] : '') : (cols[3] ?? '')) ?? ''
    const assetType = hasHeader && typeIdx >= 0 ? (cols[typeIdx] ?? '') : ''

    if (!rawSym) continue
    if (isOptionEntry(rawSym, name, assetType)) {
      skippedOptions++
      continue
    }

    const shares = parseNum(hasHeader ? cols[qtyIdx] : cols[1])
    const cost = parseNum(hasHeader ? cols[costIdx] : cols[2])
    if (!Number.isFinite(shares) || shares <= 0 || !Number.isFinite(cost) || cost <= 0) continue

    try {
      const norm = normalizeTicker(rawSym)
      const existing = merged.get(norm.symbol)
      if (existing) {
        const totalShares = existing.shares + shares
        existing.cost = (existing.shares * existing.cost + shares * cost) / totalShares
        existing.shares = totalShares
        if (!existing.name && name) existing.name = name.slice(0, 40)
      } else {
        merged.set(norm.symbol, { symbol: norm.symbol, name: name.slice(0, 40), shares, cost })
      }
    } catch { /* skip summary or malformed row */ }
  }

  return { items: Array.from(merged.values()), skippedOptions }
}
