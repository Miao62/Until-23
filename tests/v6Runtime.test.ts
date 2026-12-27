import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { activity, marketViews } from '../src/shared/activity'
import { UpdateEncoder, mergeUpdate, observeState, type Update } from '../src/shared/updates'
import { applyUsagePatch, usagePatch } from '../src/shared/incremental'
import { idleFocus, focusAt, updateFocus, dueFocus } from '../src/shared/focus'
import { emptyData, type Snapshot } from '../src/shared/model'
import type { TokenUsageState } from '../src/shared/tokenUsage'
import { checkedQuote, freshQuote, quoteLabel } from '../src/shared/quoteQuality'
import type { MarketQuote, MarketState } from '../src/shared/studio'
import { appendLiveSparkPoint } from '../src/shared/marketHours'
import { atTime } from '../src/shared/time'
import { stock } from '../src/shared/paperAccount'
import { parseTape } from '../electron/services/paperService'

test('工作负载仅交给当前可见的子页，切到托盘、专注模式和睡眠时释放', () => {
  const base = { tab: 'market', mode: 'studio', visible: true, suspended: false, systemView: 'overview', marketView: 'global' } as const
  for (const marketView of marketViews) {
    const plan = activity({ ...base, marketView })
    assert.deepEqual([plan.live, plan.macro, plan.fed, plan.portfolio], ['global','macro','fed','etf'].map(v => v === marketView))
    assert.equal(plan.summary, false)
    for (const patch of [{ visible: false }, { suspended: true }, { mode: 'focus' }] as const) {
      const { foreground, ...hidden } = activity({ ...base, marketView, ...patch })
      assert.ok(Object.values(hidden).every(v => !v))
    }
  }
  for (const systemView of ['overview', 'processes', 'off'] as const) {
    const plan = activity({ ...base, tab: 'system', systemView })
    assert.deepEqual([plan.overview, plan.processes], [systemView === 'overview', systemView === 'processes'])
  }
  assert.equal(activity({ ...base, tab: 'today' }).summary, true)
})

function snap(revision = 0): Snapshot {
  return { revision, data: emptyData(), studio: {} as Snapshot['studio'], mini: false, version: '6', platform: 'win32' }
}
const at = Date.parse('2026-12-21T15:30Z')
const quote = { id: 'btc', price: 10, at, tickAt: at, live: true, streaming: true, points: [10], times: [at] } as MarketQuote
test('千根 K 线 IPC 往返等价，窗口滑动、盘中回补、换标的及重载均无错位', () => {
  const source = snap(), encoder = new UpdateEncoder()
  const bars = Array.from({length: 1000}, (_, i) => ({ time: at + i * 60000, open: 1, high: 2, low: 1, close: 1.1 }))
  const market = source.studio.market = { quotes: [quote], daily: {btc: [{day: '2026-12-21'}]}, minutes: {id: 'btc', bars} } as MarketState
  let view = snap()
  const roundTrip = () => {
    source.revision++
    const wire = structuredClone(encoder.encode(source, new Set(['market'])))
    view = mergeUpdate(view, wire)
    assert.deepEqual(view.studio.market, source.studio.market)
    return wire
  }
  assert.ok(roundTrip().studio?.market)
  const daily = view.studio.market.daily, first = view.studio.market.minutes!.bars[0]
  market.minutes!.bars = bars.slice(0,-1).concat({...bars[999], close: 1.5})
  const changed = roundTrip()
  assert.deepEqual(changed.marketPatch?.bars,{skip:0,keep:999})
  assert.equal(changed.marketPatch?.value.minutes?.bars.length, 1)
  assert.equal(view.studio.market.daily, daily)
  assert.equal(view.studio.market.minutes!.bars[0], first)
  assert.ok(JSON.stringify(changed).length < 1000)
  market.minutes!.bars = [...market.minutes!.bars.slice(1), {...bars[999], time: at + 60_000_000}]
  assert.deepEqual(roundTrip().marketPatch?.bars, {skip:1,keep:999})
  market.minutes!.bars = market.minutes!.bars.map((b,i) => i === 662 ? {...b, close:1.8} : b)
  assert.equal(roundTrip().marketPatch?.bars?.keep, 662)
  market.minutes!.id = 'spx'
  assert.equal(roundTrip().marketPatch?.bars, undefined)
  market.minutes = undefined
  assert.equal(roundTrip().marketPatch?.value.minutes, undefined)
  encoder.reset()
  assert.ok(roundTrip().studio?.market)
})

test('日志和日记支持新增、删减与只改一日，未改数据保持引用', () => {
  const source = snap(), encoder = new UpdateEncoder()
  const day = {wake: at, goals: []}
  source.data.days = {a:day, b:day, c:day}
  const view = mergeUpdate(snap(), structuredClone(encoder.encode({...source, revision:1}, new Set(['data']))))
  source.data = {...source.data, days:{a:day,b:{...day,wake:at+10},d:day}}
  const diff = structuredClone(encoder.encode({...source, revision:2}, new Set(['data'])))
  const next = mergeUpdate(view, diff)
  assert.deepEqual(diff.dayPatch?.removed, ['c'])
  assert.equal(next.data.days.a, view.data.days.a)
  assert.deepEqual(next.data, source.data)
  const usage = {days:[{day:'a'}, {day:'b'}]} as unknown as TokenUsageState
  const later = {...usage,days:usage.days.slice(0,1)}
  const patch = usagePatch(usage,later)
  assert.deepEqual([patch.keep, patch.days],[1,[]])
  assert.deepEqual(applyUsagePatch(usage,patch),later)
  assert.equal(applyUsagePatch(usage,usagePatch(usage,usage)).days, usage.days)
})

test('读快照时出现缺号或读取失败，重新同步后才应用增量，卸载取消重试', async () => {
  let send!: (d: Update) => void, reads = 0, failed = 0
  const received: number[] = []
  const stop = observeState({
    subscribe: f => { send = f; return () => {} },
    read: async () => { if (++reads === 2) throw Error('channel busy'); return snap(reads === 1 ? 1 : 9) }
  }, s => received.push(s.revision), () => { failed++ })
  send({revision:3,mini:true})
  await wait(10)
  assert.deepEqual(received, [])
  for (let i=0; i<80 && !received.length; i++) await wait(25)
  assert.equal(failed, 1)
  send({revision:10})
  send({revision:9})
  stop()
  send({revision:11})
  assert.deepEqual(received, [9,10])
  assert.equal(reads,3)
})

test('暂停保留毫秒和开始时选定的项目，跨夜睡眠恢复按原截止时刻只结算一次', () => {
  const start = atTime('2026-12-21','03:55')
  let state = updateFocus(idleFocus(),{type:'start',minutes:3,label:'版图'},start,'scope-A')
  state = updateFocus(state,{type:'pause',label:'布线'},start+1111,'scope-B')
  assert.equal(state.pausedMs, 178889)
  assert.equal(dueFocus(state,start+999999),undefined)
  state = updateFocus(state,{type:'toggle',label:state.label},start+2111,'scope-C')
  assert.equal(focusAt(state,start+2112).remainingSec,179)
  assert.equal(dueFocus(state,start+180999), undefined)
  const session = dueFocus(state, start+6*3600000)!
  assert.deepEqual([session.projectId,session.label,session.key,session.end,session.minutes],
    ['scope-A','布线','2026-12-21',start+181000,3])
  state = updateFocus(state,{type:'reset'},start+6*3600000,'')
  assert.equal(dueFocus(state,start+7*3600000),undefined)
  assert.throws(() => updateFocus(state,{type:'start',minutes:NaN,label:''},start,''))
})

test('价格新鲜度以服务端成交为准，缺时间、延迟、网络失败及非法数值不得冒充实时', () => {
  assert.ok(freshQuote(quote,at))
  assert.equal(quoteLabel(quote,at),'')
  for (const patch of [{tickAt:undefined},{tickAt:at-15000},{tickAt:at+5001},{at:at-20000},{live:false},{error:'offline'}]) {
    const got = {...quote,...patch}
    assert.equal(freshQuote(got,at),false)
    assert.ok(quoteLabel(got,at))
  }
  for (const patch of [{tickAt:at-10},{price:-1},{price:Infinity},{high:1,low:3},{low:NaN},{tickAt:at+90000}]) {
    const result = checkedQuote(quote,{...quote, price: 99, ...patch},true,true,at)
    assert.equal(result.price,10)
    assert.equal(result.streaming,false)
    assert.ok(result.error)
  }
  const next = checkedQuote({...quote,error:'offline'}, {...quote, price:11, tickAt:at+200},true,true,at+250)
  assert.equal(next.streaming,true)
  assert.equal(next.price,11)
  assert.deepEqual(appendLiveSparkPoint(undefined,11,[9,10,8,12],at),{points:[11],times:[at]})
})

test('常规时段的模拟盘拒收未来行情', () => {
  const fields = Array<string>(28).fill('')
  fields[1]='20'; fields[26]='19'; fields[3]='2026-12-21 23:30:09'
  const text = 'var hq_str_gb_aapl="' + fields.join(',') + '";'
  assert.equal(parseTape(text,[stock('AAPL')],'新浪',at).quotes.AAPL,undefined)
  assert.equal(parseTape(text,[stock('AAPL')],'新浪',at+9000).quotes.AAPL.price,20)
})
