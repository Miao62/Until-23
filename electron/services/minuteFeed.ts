import { MARKET_ASSETS, type MarketAssetDef, type MarketAssetId, type MarketQuote } from '../../src/shared/studio'
import { MINUTE, MINUTE_LIMIT, applyMinuteTick, minuteStart, missingMinutes, readMinuteBars, reconcileMinutes, type MinuteBar, type MinuteSource, type MinuteView } from '../../src/shared/minuteBars'
import { isAssetMarketOpen } from '../../src/shared/marketHours'

type FetchJson = (url: string, signal: AbortSignal, referer?: string) => Promise<unknown>
type Series = MinuteView & { next: number; open?: boolean }

const indexSymbols = { sse: '1.000001', chinext: '0.399006', hsi: '100.HSI' } as const

function endpoints(asset: MarketAssetDef, venue: MinuteSource): [MinuteSource, string, string?][] {
  if (venue === 'binance') return [['binance', 'https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=1000']]
  const path = '/v8/finance/chart/' + encodeURIComponent(asset.symbol) + '?interval=1m&range=2d'
  const urls: [MinuteSource, string, string?][] = [
    ['yahoo', 'https://query1.finance.yahoo.com' + path],
    ['yahoo', 'https://query2.finance.yahoo.com' + path]
  ]
  if (venue === 'kraken') {
    urls.unshift(['kraken', 'https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1'])
    return urls
  }
  if (asset.id === 'sse' || asset.id === 'chinext') {
    urls.unshift(['sina', 'https://quotes.sina.cn/cn/api/openapi.php/CN_MarketDataService.getKLineData?symbol=' +
      asset.sina + '&scale=1&ma=no&datalen=480', 'https://finance.sina.com.cn/'])
  }
  if (asset.group === 'asia') {
    urls.unshift(['eastmoney', 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=' + indexSymbols[asset.id] +
      '&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=1&fqt=0&end=20500101&lmt=480',
      'https://quote.eastmoney.com/'])
  } else if (asset.group === 'futures' || asset.group === 'commodity') {
    const symbol = asset.sina.slice(3)
    urls.unshift(['sina', 'https://gu.sina.cn/ft/api/json.php/GlobalService.getMink?symbol=' + symbol + '&type=1',
      'https://finance.sina.com.cn/futures/quotes/' + symbol + '.shtml'])
  }
  return urls
}

function venueFor(q: MarketQuote): MinuteSource {
  if (q.id === 'btc') return q.source === 'kraken' || q.source === 'yahoo' ? 'kraken' : 'binance'
  return q.group === 'asia' ? 'eastmoney' : 'sina'
}

function needsEarlier(asset: MarketAssetDef, bars: MinuteBar[]) {
  if (asset.group === 'asia' && bars.length >= (asset.id === 'hsi' ? 330 : 240)) return false
  const floor = bars.at(-1)!.time - (MINUTE_LIMIT - 1) * MINUTE
  // Don't make a second request just because the exchange was closed.
  for (let time = bars[0].time - MINUTE; time >= floor; time -= 10 * MINUTE) {
    if (isAssetMarketOpen(asset.id, time)) return true
  }
  return false
}

// The existing one-second feeds supply samples. Only the selected chart
// requests history. Keep BTC/USD and BTC/USDT in separate in-memory series.
export class MinuteFeed {
  private cache = new Map<string, Series>()
  private selected?: MarketAssetDef
  private current?: Series
  private pending?: AbortController

  constructor(private json: FetchJson, private publish: (view?: MinuteView) => void) {}

  private series(q: MarketQuote) {
    const source = venueFor(q)
    const key = q.id + '/' + source
    let entry = this.cache.get(key)
    if (!entry) {
      entry = { id: q.id, source, bars: [], failed: false, loading: false, next: 0 }
      this.cache.set(key, entry)
    }
    return entry
  }

  record(quotes: MarketQuote[]) {
    for (const q of quotes) {
      const series = this.series(q)
      series.bars = applyMinuteTick(series.bars, q)
    }
  }

  watch(id: MarketAssetId, enabled: boolean) {
    const asset = MARKET_ASSETS.find(a => a.id === id)
    if (!asset || typeof enabled !== 'boolean') throw Error('未知的分钟行情')
    if (!enabled && this.selected !== asset) return
    this.selected = enabled ? asset : undefined
  }

  sync(active: boolean, quotes: MarketQuote[], force = false) {
    const asset = active ? this.selected : undefined
    const q = asset && quotes.find(q => q.id === asset.id)
    const entry = q && this.series(q)
    const changed = this.current !== entry
    if (changed) {
      this.pending?.abort()
      this.pending = undefined
      if (this.current) this.current.loading = false
      this.current = entry
    }
    const now = Date.now()
    if (entry && entry.open !== q?.live) {
      entry.open = q?.live
      entry.next = 0
    }
    if (entry && asset && q && !this.pending && (force || now >= entry.next)) {
      entry.loading = true
      this.pending = new AbortController()
      void this.load(asset, venueFor(q), entry, this.pending)
    }
    if (changed || force) this.publish(entry)
  }

  private async load(asset: MarketAssetDef, venue: MinuteSource, entry: Series, request: AbortController) {
    let primary: MinuteSource | undefined
    const urls = endpoints(asset, venue)
    for (const [source, url, referer] of urls) {
      // Yahoo BTC-USD can extend the shorter Kraken USD history, never USDT.
      if (venue === 'kraken' && source === 'yahoo' && !primary) break
      try {
        const raw = await this.json(url, request.signal, referer)
        if (request.signal.aborted) return
        if (source === 'eastmoney' && asset.group === 'asia') {
          const data = (raw as {data?: {market?: number; code?: string}})?.data
          if (!data || data.market + '.' + data.code !== indexSymbols[asset.id]) continue
        }
        const rows = readMinuteBars(source, raw)
        if (!rows.length) continue
        const now = Date.now()
        // A secondary feed may only fill missing timestamps. In particular a
        // delayed close must never replace a previously synchronized live bar.
        if (!primary) {
          primary = source
          const known = new Set(entry.bars.map(b => b.time))
          const usable = primary === 'yahoo' ? rows.filter(b => !known.has(b.time)) : rows
          entry.bars = reconcileMinutes(entry.bars, usable, now)
          if (entry.source !== source || rows[0].time <= entry.bars[0].time) entry.supplement = undefined
          entry.source = source
          entry.failed = false
        } else {
          const times = new Set(entry.bars.map(b => b.time))
          const end = entry.bars.at(-1)!.time
          const extra = rows.filter(b => b.time <= end && b.time > end - MINUTE_LIMIT * MINUTE && !times.has(b.time))
          if (extra.length) {
            entry.bars = reconcileMinutes(entry.bars, extra, now)
            if (source !== primary) entry.supplement = source
          }
        }
        if (source === 'yahoo' || url.includes('&endTime=')) break
        const bars = entry.bars
        const earlier = needsEarlier(asset, bars)
        const holes = bars.some((b,i) => i > 0 && missingMinutes(asset.id, bars[i-1].time, b.time))
        if (!earlier && !holes) break
        if (source === 'binance') {
          if (rows.length < 1000) break
          const cursor = rows[0].time - 1
          urls.push(['binance', url.replace('limit=1000', 'limit=' + (MINUTE_LIMIT - 1000)) + '&endTime=' + cursor])
        }
        // Make the current chart usable while the older page is in flight.
        this.publish(entry)
      } catch {
        if (request.signal.aborted) return
      }
    }
    if (request.signal.aborted) return
    const now = Date.now()
    if (primary) {
      const open = isAssetMarketOpen(asset.id, now)
      if (!open) entry.next = now + 5 * MINUTE
      else if (primary !== venue) entry.next = now + 15_000
      else entry.next = Math.max(now + 15_000, minuteStart(now) + MINUTE + 3500)
    } else {
      entry.failed = true
      entry.next = now + 15_000
    }
    entry.loading = false
    this.pending = undefined
    this.publish(entry)
  }
}
