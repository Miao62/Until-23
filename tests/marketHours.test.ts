import test from 'node:test'
import assert from 'node:assert/strict'
import { MARKET_ASSETS, parseSinaLines, type MarketQuote } from '../src/shared/studio'
import {
  appendLiveSparkPoint,
  isAssetMarketOpen,
  openLiveAssetIds,
  parseBinanceBtcTicker,
  parseKrakenBtcTicker
} from '../src/shared/marketHours'

const utc = (iso: string) => Date.parse(iso)

test('交易时段采用左闭右开边界，午休和收盘后不继续按秒请求', () => {
  const on = (time: string) => openLiveAssetIds(MARKET_ASSETS, utc('2026-12-14T' + time + 'Z'))
  assert.ok(on('03:29:59').includes('sse'))
  assert.ok(!on('03:30:00').includes('sse'))
  assert.ok(!on('03:30:00').includes('chinext'))
  assert.ok(on('03:30:00').includes('hsi'))
  assert.ok(!on('04:00:00').includes('hsi'))
  assert.ok(on('05:00:00').includes('chinext'))
  assert.ok(!on('07:00:00').includes('sse'))
  assert.ok(!on('08:10:00').includes('hsi'))
  assert.ok(!on('21:15:00').includes('ndx'))
  assert.ok(on('21:15:00').includes('gold'))
  assert.ok(on('21:30:00').includes('spx'))
  assert.deepEqual(on('22:00:00'), ['btc'])
})

test('连续 120 秒回报仍每 30 秒生成一个新点，时间与价格数组保持一致', () => {
  const asset = MARKET_ASSETS.find(a => a.id === 'btc')!
  const start = 1_800_000_000_000
  let q = parseBinanceBtcTicker(asset, { lastPrice: '9000' }, undefined, start)
  assert.equal(q.currency, 'USDT')
  const initial = q.points.length
  for (let i = 1; i <= 120; i++) {
    q = parseBinanceBtcTicker(asset, { lastPrice: 9000 + i }, q, start + i * 1_000)
    assert.equal(q.at, start + i * 1_000)
    assert.equal(q.points.length, initial + Math.floor(i / 30))
    assert.equal(q.points.at(-1), 9000 + i)
    assert.equal(q.times.length, q.points.length)
  }
})

test('指数的分桶起点在每秒更新后保持不变', () => {
  const line = 'var hq_str_sh000001="test,100,100,101,102,99";'
  const first = parseSinaLines(line, new Map()).get('sse')!
  first.times[first.times.length - 1] -= 1000
  const start = first.times.at(-1)
  const map = new Map<string, MarketQuote>([['sse', first]])
  const current = parseSinaLines(line.replace('101','101.5'), map).get('sse')!
  assert.equal(current.times.at(-1), start)
  assert.equal(current.points.at(-1), 101.5)
})

test('BTC 全天候 24/7 按秒同步，周末休市时段仅 BTC 保持开盘', () => {
  // Saturday 11:00 EST = Saturday 24:00 / Sunday 00:00 Beijing time (2026-12-12T16:00:00Z)
  const satNight = utc('2026-12-12T16:00:00Z')
  assert.equal(isAssetMarketOpen('btc', satNight), true)
  assert.deepEqual(openLiveAssetIds(MARKET_ASSETS, satNight), ['btc'])
})

test('A股（上证/创业板）与港股（恒生）按各自交易时段准确开闭', () => {
  // Mon 2026-12-14 10:00 CST (+08:00) -> 02:00Z: A-share & HSI & CME futures all open
  const monMorning = utc('2026-12-14T02:00:00Z')
  assert.equal(isAssetMarketOpen('sse', monMorning), true)
  assert.equal(isAssetMarketOpen('chinext', monMorning), true)
  assert.equal(isAssetMarketOpen('hsi', monMorning), true)
  assert.equal(isAssetMarketOpen('spx', monMorning), true)

  // Mon 11:45 CST (03:45Z): A-share lunch break (closed), HSI still open (closes 12:00)
  const aLunch = utc('2026-12-14T03:45:00Z')
  assert.equal(isAssetMarketOpen('sse', aLunch), false)
  assert.equal(isAssetMarketOpen('chinext', aLunch), false)
  assert.equal(isAssetMarketOpen('hsi', aLunch), true)

  // Mon 12:30 CST (04:30Z): Both A-share and HSI lunch break
  const bothLunch = utc('2026-12-14T04:30:00Z')
  assert.equal(isAssetMarketOpen('sse', bothLunch), false)
  assert.equal(isAssetMarketOpen('hsi', bothLunch), false)

  // Mon 15:30 CST (07:30Z): A-share closed, HSI afternoon still open (closes 16:00/16:10)
  const hsiAfternoon = utc('2026-12-14T07:30:00Z')
  assert.equal(isAssetMarketOpen('sse', hsiAfternoon), false)
  assert.equal(isAssetMarketOpen('hsi', hsiAfternoon), true)

  // Mon 16:30 CST (08:30Z): Both A-share and HSI closed
  const asiaClosed = utc('2026-12-14T08:30:00Z')
  assert.equal(isAssetMarketOpen('sse', asiaClosed), false)
  assert.equal(isAssetMarketOpen('hsi', asiaClosed), false)
})

test('CME 外盘期货（SPX/NDX/黄金/白银）准确识别冬令时/夏令时及每日 17:00-18:00 ET 维护休市', () => {
  // Winter EST (UTC-5): Sun 2026-12-13 17:30 EST = 22:30Z (closed) -> 18:05 EST = 23:05Z (open)
  assert.equal(isAssetMarketOpen('spx', utc('2026-12-13T22:30:00Z')), false)
  assert.equal(isAssetMarketOpen('spx', utc('2026-12-13T23:05:00Z')), true)
  assert.equal(isAssetMarketOpen('gold', utc('2026-12-13T23:05:00Z')), true)

  // Mon daily maintenance break 17:30 EST = 22:30Z (closed), resumes 18:00 EST = 23:00Z (open)
  assert.equal(isAssetMarketOpen('ndx', utc('2026-12-14T22:30:00Z')), false)
  assert.equal(isAssetMarketOpen('ndx', utc('2026-12-14T23:00:00Z')), true)

  // Fri close: 16:55 EST = 21:55Z (open) -> 17:10 EST = 22:10Z (closed for weekend)
  assert.equal(isAssetMarketOpen('silver', utc('2026-12-18T21:55:00Z')), true)
  assert.equal(isAssetMarketOpen('silver', utc('2026-12-18T22:10:00Z')), false)

  // Summer EDT (UTC-4): Sun 2026-07-12 17:30 EDT = 21:30Z (closed) -> 18:05 EDT = 22:05Z (open)
  assert.equal(isAssetMarketOpen('spx', utc('2026-07-12T21:30:00Z')), false)
  assert.equal(isAssetMarketOpen('spx', utc('2026-07-12T22:05:00Z')), true)
})

test('Binance 与 Kraken 秒级 BTC 解析与 30 秒分桶曲线保护', () => {
  const btcAsset = MARKET_ASSETS.find(a => a.id === 'btc')!
  const t0 = 1_700_000_000_000
  const q1 = parseBinanceBtcTicker(btcAsset, {
    lastPrice: '48114.88',
    openPrice: '46550.00',
    highPrice: '48200.00',
    lowPrice: '46100.00',
    priceChange: '1564.88',
    priceChangePercent: '3.362'
  }, undefined, t0)
  assert.equal(q1.source, 'binance')
  assert.equal(q1.live, true)
  assert.equal(q1.price, 48114.88)
  const initialLen = q1.points.length

  // Tick 1 second later updates latest point in place without collapsing sparkline length
  const q2 = parseBinanceBtcTicker(btcAsset, {
    lastPrice: '48120.50',
    openPrice: '46550.00',
    highPrice: '48200.00',
    lowPrice: '46100.00'
  }, q1, t0 + 1_000)
  assert.equal(q2.points.length, initialLen)
  assert.equal(q2.points.at(-1), 48120.5)

  // Tick 31 seconds later appends a new bucket point
  const s3 = appendLiveSparkPoint(q2, 48130, [48130], t0 + 32_000)
  assert.equal(s3.points.length, initialLen + 1)

  const kraken = parseKrakenBtcTicker(btcAsset, {
    result: { XXBTZUSD: { c: ['48093.30', '0.01'], o: '47000.00', h: ['48200.00', '48200.00'], l: ['46800.00', '46800.00'] } }
  }, q2, t0 + 2_000)
  assert.equal(kraken.source, 'kraken')
  assert.equal(kraken.price, 48093.3)
  assert.equal(kraken.live, true)
})
