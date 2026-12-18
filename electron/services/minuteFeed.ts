import { MARKET_ASSETS, type MarketAssetDef, type MarketAssetId, type MarketQuote } from '../../src/shared/studio'
import { MINUTE, applyMinuteTick, minuteStart, missingMinutes, readMinuteBars, reconcileMinutes, type MinuteBar, type MinuteSource, type MinuteView } from '../../src/shared/minuteBars'
import { isAssetMarketOpen } from '../../src/shared/marketHours'

type FetchJson = (url: string, signal: AbortSignal, referer?: string) => Promise<unknown>
type Series = MinuteView & { next: number; open?: boolean }

const indexSymbols = { sse: '1.000001', chinext: '0.399006', hsi: '100.HSI' } as const

function endpoints(asset: MarketAssetDef, venue: MinuteSource): [MinuteSource, string, string?][] {
  if (venue === 'binance') return [['binance', 'https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=120']]
  if (venue === 'kraken') return [['kraken', 'https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1']]
  const path = '/v8/finance/chart/' + encodeURIComponent(asset.symbol) + '?interval=1m&range=1d'
  const urls: [MinuteSource, string, string?][] = [
    ['yahoo', 'https://query1.finance.yahoo.com' + path],
    ['yahoo', 'https://query2.finance.yahoo.com' + path]
  ]
  if (asset.id === 'sse' || asset.id === 'chinext') {
    urls.unshift(['sina', 'https://quotes.sina.cn/cn/api/openapi.php/CN_MarketDataService.getKLineData?symbol=' +
      asset.sina + '&scale=1&ma=no&datalen=120', 'https://finance.sina.com.cn/'])
  }
  if (asset.group === 'asia') {
    urls.unshift(['eastmoney', 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=' + indexSymbols[asset.id] +
      '&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61&klt=1&fqt=0&end=20500101&lmt=120',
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
    let history: MinuteBar[] = []
    let primary: MinuteSource | undefined
    let supplement: MinuteSource | undefined
    for (const [source, url, referer] of endpoints(asset, venue)) {
      try {
        const raw = await this.json(url, request.signal, referer)
        if (request.signal.aborted) return
        if (source === 'eastmoney' && asset.group === 'asia') {
          const data = (raw as {data?: {market?: number; code?: string}})?.data
          if (!data || data.market + '.' + data.code !== indexSymbols[asset.id]) continue
        }
        const rows = readMinuteBars(source, raw)
        if (!rows.length) continue
        // Keep primary OHLC where available. A backup may fill only missing
        // timestamps. Never backfill with invented prices or shift delayed bars.
        if (!primary) {
          primary = source
          history = rows
        } else {
          const times = new Set(history.map(b => b.time))
          const extra = rows.filter(b => b.time > history[0].time && !times.has(b.time))
          if (extra.length) {
            history = reconcileMinutes(history, extra, Date.now())
            supplement = source
          }
        }
        const lastTick = entry.bars.at(-1)
        const behind = lastTick?.tickAt && lastTick.time - history.at(-1)!.time > MINUTE
        const holes = history.some((b,i) => i > 0 && missingMinutes(asset.id, history[i-1].time, b.time))
        if ((!behind && !holes) || source === 'yahoo') break
      } catch {
        if (request.signal.aborted) return
      }
    }
    if (request.signal.aborted) return
    const now = Date.now()
    if (primary) {
      // A delayed fallback must not replace previously synchronized live candles.
      const known = new Set(entry.bars.map(b => b.time))
      const usable = primary === 'yahoo' ? history.filter(b => !known.has(b.time)) : history
      entry.bars = reconcileMinutes(entry.bars, usable, now)
      entry.source = primary
      entry.supplement = supplement
      entry.failed = false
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
