import { dialog, net, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeTicker, parsePortfolioCsv } from '../../src/shared/portfolio'
import { coversSixMonths, recentDailyBars, tencentDaily, yahooDaily, type DailyBar } from '../../src/shared/dailyBars'
import type { Holding, HoldingQuote, PortfolioCurrency, PortfolioState } from '../../src/shared/studio'

const REFRESH_ACTIVE_MS = 45_000
const REFRESH_IDLE_MS = 180_000

async function fetchWithTimeout(url: string, headers: Record<string, string>, ms = 7500): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    return await net.fetch(url, { signal: controller.signal, headers })
  } finally {
    clearTimeout(timer)
  }
}

interface YahooChartResp {
  chart?: {
    result?: Array<{
      meta?: {
        regularMarketPrice?: number
        chartPreviousClose?: number
        previousClose?: number
        shortName?: string
        longName?: string
      }
      timestamp?: number[]
      indicators?: { quote?: Array<{ close?: Array<number | null> }> }
    }>
  }
}

async function fetchYahooDaily(yahooSymbol: string): Promise<{
  price?: number
  prevClose?: number
  name?: string
  closes: number[]
  times: number[]
  daily: DailyBar[]
}> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=1d&range=1y`
  const res = await fetchWithTimeout(url, { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }, 7000)
  if (!res.ok) throw Error('HTTP ' + res.status)
  const json = (await res.json()) as YahooChartResp
  const r = json.chart?.result?.[0]
  if (!r?.meta) throw Error('无行情数据')
  const rawTs = Array.isArray(r.timestamp) ? r.timestamp : []
  const rawCl = Array.isArray(r.indicators?.quote?.[0]?.close) ? r.indicators!.quote![0].close! : []
  const closes: number[] = []
  const times: number[] = []
  const len = Math.min(rawTs.length, rawCl.length)
  for (let i = 0; i < len; i++) {
    const c = rawCl[i]
    const ts = rawTs[i]
    if (typeof c === 'number' && Number.isFinite(c) && c > 0 && typeof ts === 'number') {
      closes.push(c)
      times.push(ts * 1000)
    }
  }
  const price = typeof r.meta.regularMarketPrice === 'number' && Number.isFinite(r.meta.regularMarketPrice)
    ? r.meta.regularMarketPrice
    : closes[closes.length - 1]
  // For daily change, prefer second-to-last close when available, else meta.previousClose / chartPreviousClose
  const prevClose = closes.length >= 2
    ? closes[closes.length - 2]
    : (r.meta.previousClose ?? r.meta.chartPreviousClose ?? price)
  return {
    price,
    prevClose,
    name: r.meta.shortName || r.meta.longName,
    daily: yahooDaily(json),
    closes,
    times
  }
}

async function fetchSinaQuotes(holdings: Holding[], prevQuotes: Record<string, HoldingQuote>): Promise<Record<string, HoldingQuote>> {
  const mapCode = new Map<string, Holding>()
  for (const h of holdings) {
    try {
      const n = normalizeTicker(h.symbol)
      if (n.sina) mapCode.set(n.sina, h)
    } catch { /* ignore */ }
  }
  if (!mapCode.size) return {}
  const list = Array.from(mapCode.keys()).join(',')
  const res = await fetchWithTimeout(
    `https://hq.sinajs.cn/list=${list}`,
    { 'User-Agent': 'Mozilla/5.0', Referer: 'https://finance.sina.com.cn/' },
    6500
  )
  if (!res.ok) throw Error('Sina HTTP ' + res.status)
  const buf = Buffer.from(await res.arrayBuffer())
  const text = new TextDecoder('gbk', { fatal: false }).decode(buf)

  const out: Record<string, HoldingQuote> = {}
  const now = Date.now()
  for (const line of text.split(/\r?\n/)) {
    const m = /^var hq_str_([^=]+)="([^"]*)";?/.exec(line.trim())
    if (!m || !m[2]) continue
    const h = mapCode.get(m[1])
    if (!h) continue
    const f = m[2].split(',')
    let name = h.name
    let price = NaN
    let prevClose = NaN

    if (m[1].startsWith('gb_')) {
      // Sina US stock: [0]=name, [1]=price, [2]=changePct, [26]=prevClose
      name = f[0] || h.name
      price = Number(f[1])
      prevClose = Number(f[26]) || (Number(f[1]) - Number(f[4]))
    } else if (m[1].startsWith('rt_hk')) {
      // Sina HK stock: [1]=cnName, [3]=prevClose, [6]=price
      name = f[1] || f[0] || h.name
      prevClose = Number(f[3])
      price = Number(f[6])
    } else {
      // Sina A-share: [0]=name, [2]=prevClose, [3]=price
      name = f[0] || h.name
      prevClose = Number(f[2])
      price = Number(f[3])
    }

    if (Number.isFinite(price) && price > 0) {
      const pc = Number.isFinite(prevClose) && prevClose > 0 ? prevClose : price
      const prev = prevQuotes[h.symbol]
      out[h.symbol] = {
        ...prev,
        symbol: h.symbol,
        name: name || prev?.name,
        price,
        prevClose: pc,
        change: price - pc,
        changePct: pc > 0 ? ((price - pc) / pc) * 100 : 0,
        source: 'sina',
        at: now,
        error: undefined
      }
    }
  }
  return out
}

export class PortfolioService {
  state: PortfolioState = {
    holdings: [],
    quotes: {},
    fundName: 'MY-ETF · 个人主动基金',
    cashUsd: 0,
    baseCurrency: 'USD',
    hideMoney: false,
    fx: { usdCny: 7.25, hkdCny: 0.93, usdHkd: 7.78 },
    busy: false,
    updatedAt: 0
  }
  private file: string
  private timer?: NodeJS.Timeout
  private active = false
  private closed = false

  constructor(dir: string, private changed: () => void) {
    this.file = join(dir, 'portfolio.json')
    this.load()
  }

  private load() {
    if (!existsSync(this.file)) return
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'))
      if (Array.isArray(parsed?.holdings)) this.state.holdings = parsed.holdings.slice(0, 80)
      if (parsed?.quotes && typeof parsed.quotes === 'object') this.state.quotes = parsed.quotes
      if (parsed?.benchmark?.closes?.length) this.state.benchmark = parsed.benchmark
      if (typeof parsed?.fundName === 'string' && parsed.fundName.trim()) this.state.fundName = parsed.fundName.trim().slice(0, 40)
      if (typeof parsed?.cashUsd === 'number' && Number.isFinite(parsed.cashUsd)) this.state.cashUsd = Math.max(0, parsed.cashUsd)
      if (['USD', 'CNY', 'HKD'].includes(parsed?.baseCurrency)) this.state.baseCurrency = parsed.baseCurrency
      if (typeof parsed?.hideMoney === 'boolean') this.state.hideMoney = parsed.hideMoney
      if (parsed?.fx?.usdCny > 0) this.state.fx = { ...this.state.fx, ...parsed.fx }
      if (typeof parsed?.updatedAt === 'number') this.state.updatedAt = parsed.updatedAt
    } catch { /* ignore corrupt file */ }
  }

  private save(state: PortfolioState) {
    const tmp = this.file + '.tmp'
    const { holdings, quotes, benchmark, fundName, cashUsd, baseCurrency, hideMoney, fx, updatedAt } = state
    const payload = { holdings, quotes, benchmark, fundName, cashUsd, baseCurrency, hideMoney, fx, updatedAt }
    writeFileSync(tmp, JSON.stringify(payload), { flush: true })
    renameSync(tmp, this.file)
  }

  private commit(next: PortfolioState) {
    try { this.save(next) }
    catch { throw Error('持仓保存失败，未应用本次改动。请检查可用磁盘空间和目录权限。') }
    this.state = next
    this.changed()
  }

  private commitHoldings(holdings: Holding[], lastImportNote = '') {
    if (holdings.length > 80) throw Error('持仓上限为 80 只，本次未写入，原持仓已保留')
    const symbols = new Set(holdings.map(h => h.symbol))
    const quotes = Object.fromEntries(Object.entries(this.state.quotes).filter(([key]) => symbols.has(key)))
    const updatedAt = holdings.length && holdings.every(h => quotes[h.symbol]?.at) ? this.state.updatedAt : 0
    this.commit({ ...this.state, holdings, quotes, updatedAt, lastImportNote })
  }

  setActive(active: boolean) {
    if (this.active === active) return
    this.active = active
    this.schedule()
    if (active && this.state.holdings.length > 0 && (!this.state.updatedAt || Date.now() - this.state.updatedAt > 30_000)) {
      void this.refresh()
    }
  }

  private schedule() {
    clearTimeout(this.timer)
    if (this.closed || !this.state.holdings.length) return
    const ms = this.active ? REFRESH_ACTIVE_MS : REFRESH_IDLE_MS
    this.timer = setTimeout(() => void this.refresh(), ms)
  }

  upsert(input: { id?: string; symbol: string; name?: string; shares: number; cost: number; note?: string }) {
    const norm = normalizeTicker(input.symbol)
    const shares = Number(input.shares)
    const cost = Number(input.cost)
    if (!Number.isFinite(shares) || shares <= 0) throw Error('持股数量需大于 0')
    if (!Number.isFinite(cost) || cost <= 0) throw Error('成本均价需大于 0')

    const next = this.state.holdings.map(h => ({ ...h }))
    const existing = input.id ? next.find(h => h.id === input.id) : next.find(h => h.symbol === norm.symbol)
    if (input.id && !existing) throw Error('原持仓已不存在，请重新选择')
    if (next.some(h => h !== existing && h.symbol === norm.symbol)) throw Error('该代码已存在，请编辑已有持仓')

    if (existing) {
      if (existing.symbol !== norm.symbol) existing.name = norm.symbol
      existing.symbol = norm.symbol
      existing.market = norm.market
      existing.currency = norm.currency
      existing.shares = shares
      existing.cost = cost
      if (input.name !== undefined && input.name.trim()) existing.name = input.name.trim().slice(0, 40)
      if (input.note !== undefined) existing.note = input.note.trim().slice(0, 80)
      existing.at = Date.now()
    } else {
      const h: Holding = {
        id: randomUUID(),
        symbol: norm.symbol,
        name: (input.name ?? '').trim().slice(0, 40) || norm.symbol,
        market: norm.market,
        currency: norm.currency,
        shares,
        cost,
        note: (input.note ?? '').trim().slice(0, 80) || undefined,
        at: Date.now()
      }
      next.unshift(h)
    }

    this.commitHoldings(next)
    void this.refresh()
  }

  remove(id: string) {
    this.commitHoldings(this.state.holdings.filter(h => h.id !== id))
  }

  clear() {
    this.commitHoldings([])
  }

  patchPrefs(patch: { baseCurrency?: PortfolioCurrency; hideMoney?: boolean; cashUsd?: number; fundName?: string }) {
    const next = { ...this.state }
    if (patch.baseCurrency && ['USD', 'CNY', 'HKD'].includes(patch.baseCurrency)) {
      next.baseCurrency = patch.baseCurrency
    }
    if (typeof patch.hideMoney === 'boolean') next.hideMoney = patch.hideMoney
    if (typeof patch.cashUsd === 'number' && Number.isFinite(patch.cashUsd) && patch.cashUsd >= 0) {
      next.cashUsd = patch.cashUsd
    }
    if (typeof patch.fundName === 'string' && patch.fundName.trim()) {
      next.fundName = patch.fundName.trim().slice(0, 40)
    }
    this.commit(next)
  }

  importFromText(rawText: string, replace = true): { imported: number; skippedOptions: number } {
    const parsed = parsePortfolioCsv(rawText)
    if (!parsed.items.length) {
      throw Error(parsed.skippedOptions > 0
        ? `仅识别到 ${parsed.skippedOptions} 条期权记录，未找到正股持仓`
        : '未识别到有效股票持仓，请确认 CSV 包含 代码 / 数量 / 成本价 列')
    }

    const nextList: Holding[] = replace ? [] : this.state.holdings.map(h => ({ ...h }))
    const now = Date.now()
    for (const item of parsed.items) {
      const norm = normalizeTicker(item.symbol)
      const hit = nextList.find(h => h.symbol === norm.symbol)
      if (hit) {
        hit.shares = item.shares
        hit.cost = item.cost
        if (item.name) hit.name = item.name
        hit.at = now
      } else {
        nextList.push({
          id: randomUUID(),
          symbol: norm.symbol,
          name: item.name || norm.symbol,
          market: norm.market,
          currency: norm.currency,
          shares: item.shares,
          cost: item.cost,
          at: now
        })
      }
    }

    const note = parsed.skippedOptions > 0
      ? `已导入 ${parsed.items.length} 只正股（已自动跳过 ${parsed.skippedOptions} 条期权）`
      : `已导入 ${parsed.items.length} 只正股`
    this.commitHoldings(nextList, note)
    void this.refresh()
    return { imported: parsed.items.length, skippedOptions: parsed.skippedOptions }
  }

  async importCsvDialog(win: BrowserWindow) {
    const res = await dialog.showOpenDialog(win, {
      title: '选择 moomoo 导出的持仓 CSV 文件',
      properties: ['openFile'],
      filters: [
        { name: 'CSV / 文本表格', extensions: ['csv', 'txt', 'tsv'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (res.canceled || !res.filePaths[0]) return null
    const buf = readFileSync(res.filePaths[0])
    let text = new TextDecoder('utf-8', { fatal: false }).decode(buf)
    // Auto-detect GBK Chinese CSV exported by moomoo Windows
    if (text.includes('\uFFFD')) {
      text = new TextDecoder('gbk', { fatal: false }).decode(buf)
    }
    return this.importFromText(text, true)
  }

  async refresh() {
    if (this.state.busy || this.closed || !this.state.holdings.length) return
    this.state.busy = true
    this.changed()

    const requested = this.state.holdings
    try {
      const uniqueHoldings = requested.map(h => ({ ...h }))
      const received = new Set<string>()
      const now = Date.now()
      const nextQuotes: Record<string, HoldingQuote> = { ...this.state.quotes }
      const missed: Holding[] = []

      // 1. Fetch 1Y daily history + current price for each holding AND ^GSPC benchmark + FX in parallel
      const [assetResults, benchRes, fxUsdCny, fxHkdCny] = await Promise.all([
        Promise.all(uniqueHoldings.map(async h => {
          try {
            const norm = normalizeTicker(h.symbol)
            const data = await fetchYahooDaily(norm.yahoo)
            return { ok: true as const, holding: h, data }
          } catch (err) {
            return { ok: false as const, holding: h, err: err instanceof Error ? err.message : '连接超时' }
          }
        })),
        fetchYahooDaily('^GSPC').catch(() => null),
        fetchYahooDaily('CNY=X').catch(() => null),
        fetchYahooDaily('HKDCNY=X').catch(() => null)
      ])

      if (this.closed || requested !== this.state.holdings) return
      for (const r of assetResults) {
        if (r.ok && r.data.price !== undefined && Number.isFinite(r.data.price) && r.data.price > 0) {
          received.add(r.holding.symbol)
          const pc = r.data.prevClose ?? r.data.price
          nextQuotes[r.holding.symbol] = {
            symbol: r.holding.symbol,
            name: r.data.name || r.holding.name,
            price: r.data.price,
            prevClose: pc,
            change: r.data.price - pc,
            changePct: pc > 0 ? ((r.data.price - pc) / pc) * 100 : 0,
            source: 'yahoo',
            at: now,
            daily: r.data.daily,
            closes: r.data.closes,
            times: r.data.times
          }
          // Backfill human-readable stock name if user only typed ticker
          if (r.holding.name === r.holding.symbol && r.data.name) {
            r.holding.name = r.data.name.slice(0, 36)
          }
        } else {
          missed.push(r.holding)
        }
      }

      // 2. Fallback to Sina Finance direct China connection for any missed tickers
      if (missed.length) {
        try {
          const sinaMap = await fetchSinaQuotes(missed, nextQuotes)
          for (const [sym, q] of Object.entries(sinaMap)) {
            nextQuotes[sym] = q
            received.add(sym)
          }
        } catch { /* keep cached quote */ }
      }

      if (this.closed || requested !== this.state.holdings) return
      await Promise.all(uniqueHoldings.map(async h => {
        const quote = nextQuotes[h.symbol]
        if (!quote) return
        const previous = this.state.quotes[h.symbol]?.daily ?? []
        let bars = quote.daily ?? []
        if ((h.market === 'CN' || h.market === 'HK') && !coversSixMonths(bars, false)) {
          const symbol = normalizeTicker(h.symbol).sina.replace(/^rt_/, '')
          try {
            const res = await fetchWithTimeout('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=' + symbol + ',day,,,190,qfq', { 'User-Agent': 'Mozilla/5.0' })
            if (res.ok) {
              const other = tencentDaily(await res.json(), symbol)
              if (other.length > bars.length) bars = other
            }
          } catch { /* preserve prior daily history */ }
        }
        const fresh = bars.length && (!previous.length || bars[bars.length - 1].day >= previous[previous.length - 1].day)
        nextQuotes[h.symbol] = { ...quote, daily: fresh ? recentDailyBars([...previous, ...bars]) : previous }
      }))

      if (!this.closed && requested === this.state.holdings) {
        for (const h of uniqueHoldings) {
          const q = nextQuotes[h.symbol]
          if (q && !received.has(h.symbol)) nextQuotes[h.symbol] = { ...q, error: '上次报价' }
          const current = requested.find(item => item.id === h.id)
          if (current && current.name === current.symbol) current.name = h.name
        }
        this.state.quotes = nextQuotes
        if (benchRes?.closes?.length) {
          this.state.benchmark = { symbol: '^GSPC', name: '标普 500', closes: benchRes.closes, times: benchRes.times }
        }
        if (fxUsdCny?.price && fxUsdCny.price > 5 && fxUsdCny.price < 12) {
          this.state.fx.usdCny = Number(fxUsdCny.price.toFixed(4))
        }
        if (fxHkdCny?.price && fxHkdCny.price > 0.5 && fxHkdCny.price < 2) {
          this.state.fx.hkdCny = Number(fxHkdCny.price.toFixed(4))
        }
        this.state.fx.usdHkd = Number((this.state.fx.usdCny / this.state.fx.hkdCny).toFixed(4))
        if (received.size === uniqueHoldings.length) this.state.updatedAt = now
        // A failed quote-cache write must not discard the last committed holdings.
        try { this.save(this.state) } catch { /* retry on the next refresh */ }
      }
    } finally {
      this.state.busy = false
      if (!this.closed) {
        if (requested !== this.state.holdings && this.state.holdings.length) void this.refresh()
        else this.schedule()
        this.changed()
      }
    }
  }

  stop() {
    this.closed = true
    clearTimeout(this.timer)
  }
}
