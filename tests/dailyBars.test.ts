import test from 'node:test'
import assert from 'node:assert/strict'
import { cnbcDaily, coversSixMonths, krakenDaily, shortYieldWickLimits, sinaDaily, tencentDaily, yahooDaily } from '../src/shared/dailyBars'

test('日线按交易所日期去重，缺值和不合理高低价不会生成蜡烛', () => {
  const stamp = (s: string) => Date.parse(s) / 1000
  const data = { meta: { dataGranularity: '1d', exchangeTimezoneName: 'Asia/Tokyo' },
    timestamp: ['2026-12-01T15:00Z','2026-12-02T03:00Z','2026-12-02T15:00Z','2026-12-04T00:00Z'].map(stamp),
    indicators: { quote: [{ open:[10,11,null,10], high:[14,15,12,9], low:[8,9,9,8], close:[13,14,11,10] }] } }
  const raw = { chart: { result: [data] } }
  assert.deepEqual(yahooDaily(raw), [{day:'2026-12-02',open:11,high:15,low:9,close:14}])
  data.meta.dataGranularity='15m'
  assert.deepEqual(yahooDaily(raw), [])
})

test('亚洲指数、期货及 BTC 备用源各自按真实 OHLC 顺序解码', () => {
  const day = '2026-09-01'
  const expected = [{day,open:20,high:24,low:18,close:21}]
  assert.deepEqual(tencentDaily({data:{hkHSI:{day:[[day,'20','21','24','18']]}}}, 'hkHSI'), expected)
  assert.deepEqual(sinaDaily([{date:day,open:'20',low:'18',high:'24',close:'21'}]),expected)
  assert.deepEqual(krakenDaily({result:{XXBTZUSD:[[Date.parse(day)/1000,'20','24','18','21']]}}),expected)
  assert.deepEqual(tencentDaily({}, 'hkHSI'), [])
  assert.deepEqual(sinaDaily([{date:day,high:21,low:18,open:'',close:21}]), [])
})

test('美债日线保留真实收益率及交易日期，丢弃缺价和非交易日数据', () => {
  const row = { tradeTime:'20261201000000', open:'4.21', high:'4.25', low:'4.12', close:'4.18' }
  const bars = cnbcDaily({ barData: { priceBars: [row, { ...row, tradeTime:'20261202000000', low:null },
    { ...row, tradeTime:'20261131000000' }, {...row, tradeTime:'20260101000000'}] } })
  assert.deepEqual(bars,[{day:'2026-12-01',open:4.21,high:4.25,low:4.12,close:4.18}])
})

test('短债异常影线只折叠绘图坐标，保留 OHLC、另一侧影线和视窗边缘的样本', () => {
  const rows = Array.from({length: 40}, (_, i) => ({
    day: new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), open: 4.263, close: 4.258, high: 4.285, low: 4.247
  }))
  rows[0].high = 6.718
  rows[10].low = 2.12
  Object.assign(rows[39], { high: 15.874, low: 4.255 })
  const original = structuredClone(rows)
  const limits = shortYieldWickLimits(rows)
  assert.deepEqual([...limits.keys()], [rows[0].day, rows[10].day, rows[39].day])
  const last = limits.get(rows[39].day)!
  assert.ok(last.high > rows[39].open && last.high < 4.31)
  assert.equal(last.low, 4.255)
  assert.equal(limits.get(rows[10].day)?.high, 4.285)
  assert.ok(limits.get(rows[10].day)!.low < 4.258)
  assert.deepEqual(rows, original)
  assert.equal(shortYieldWickLimits(rows.slice(0, 5)).size, 0)
})

test('常规影线、大实体、紧邻交易日确认的跳空及高波动行情保留原始范围', () => {
  const rows = Array.from({length: 24}, (_, i) => ({ day: String(i), open: 4.26, close: 4.25, high: 4.28, low: 4.24 }))
  rows[3].high = 4.48
  Object.assign(rows[7], { open: 4.30, close: 4.63, high: 5.02 })
  rows[12].high = 5.05
  Object.assign(rows[13], { open: 5.04, close: 5.05, high: 5.08, low: 5.01 })
  assert.equal(shortYieldWickLimits(rows).size, 0)
  const volatile = rows.map(row => ({ ...row, open: 4.6, close: 4.58, high: 4.75, low: 4.45 }))
  volatile[12].high = 5.7
  assert.equal(shortYieldWickLimits(volatile).size, 0)
})

function historyEnding(day: string, weekdaysOnly = false) {
  const end = Date.parse(day)
  return Array.from({length:240}, (_, i) => new Date(end - i * 86_400_000))
    .filter(date => !weekdaysOnly || (date.getUTCDay() > 0 && date.getUTCDay() < 6))
    .map(date => ({date:date.toISOString().slice(0,10),open:20,high:20,low:20,close:20}))
}

test('同一个半年窗口保留所有真实交易日，BTC 包含周末，休市日不补线', () => {
  const btc = sinaDaily(historyEnding('2026-12-02'))
  const index = sinaDaily(historyEnding('2026-12-02', true))
  for (const rows of [btc, index]) {
    assert.equal(rows[0].day, '2026-06-02')
    assert.equal(rows.at(-1)?.day, '2026-12-02')
  }
  assert.equal(btc.length, 184)
  assert.equal(index.length, 132)
  assert.ok(coversSixMonths(btc, true))
  assert.ok(coversSixMonths(index, false))
  assert.equal(coversSixMonths(index.slice(-60), false), false)
})

test('半年起点按月末截断，覆盖闰年二月与跨年', () => {
  for (const [end, start] of [['2024-08-31','2024-02-29'], ['2025-08-31','2025-02-28'], ['2026-03-31','2025-09-30']]) {
    const bars = sinaDaily(historyEnding(end))
    assert.equal(bars[0].day, start)
    assert.equal(bars.at(-1)?.day, end)
  }
})
