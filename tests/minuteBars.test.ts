import test from 'node:test'
import assert from 'node:assert/strict'
import { MARKET_ASSETS, type MarketQuote } from '../src/shared/studio'
import { MINUTE, MINUTE_LIMIT, applyMinuteTick, missingMinutes, readMinuteBars, reconcileMinutes, sinaTickTime, type MinuteView } from '../src/shared/minuteBars'
import { MinuteFeed } from '../electron/services/minuteFeed'

const start = Date.parse('2025-12-15T01:38:00Z')
const q = (offset: number, price: number): MarketQuote => ({
  ...MARKET_ASSETS[4], price, tickAt: start + offset, at: start + offset, live: true, streaming: true,
  points: [], times: [], source: 'binance'
})
const flush = () => new Promise<void>(resolve => setImmediate(resolve))
const base = {time: start, open: 103, high: 107, low: 98, close: 104}

test('分钟行情使用各市场的报价时刻，缺失时间不按本机当前时刻补造', () => {
  for (const [code, day, clock] of [['hf_ES', 12, 6], ['rt_hkHSI', 17, 18], ['sh000001', 30, 31], ['sz399006', 30, 31]] as const) {
    const fields: string[] = []
    fields[day] = code === 'rt_hkHSI' ? '2025/12/15' : '2025-12-15'
    fields[clock] = '09:38:00'
    assert.equal(sinaTickTime(code, fields), start)
    assert.equal(sinaTickTime(code, []), undefined)
  }
})

test('四种分钟数据的时间单位与开高低收，剔除空行、倒挂和未来值', () => {
  assert.deepEqual(readMinuteBars('binance', [[start,'103','107','98','104'],[start+MINUTE,1,1,1,1],
    [start-1,9,8,7,8],[start-1000,'103',null,98,104]], start), [base])
  assert.deepEqual(readMinuteBars('kraken', { result: { XXBTZUSD: [[start/1000,103,107,98,104]] } }, start), [base])
  assert.deepEqual(readMinuteBars('sina', {result: {data: [{day:'2025-12-15 09:39:00',open:'103',high:'107',low:'98',close:'104'}]}}, start), [base])
  const data = { timestamp: [start/1000, start/1000+48, start/1000+60],
    indicators: { quote: [{open:[103,104,null],high:[107,104,null],low:[98,104,null],close:[101,104,null]}] } }
  assert.deepEqual(readMinuteBars('yahoo', {chart:{result:[data]}}, start+MINUTE), [base])
  for (const source of ['sina','kraken','binance','yahoo','eastmoney'] as const) assert.deepEqual(readMinuteBars(source, null), [])
})

test('盘中只更新最后一根，跨分钟由首个报价开线，休市或缺口不生成平线', () => {
  let bars = applyMinuteTick([base], q(1000, 110))
  bars = applyMinuteTick(bars, q(32000, 97))
  bars = applyMinuteTick(bars, q(59999, 105))
  assert.deepEqual(bars, [{...base, high:110, low:97, close:105, tickAt:start+59999}])
  const next = applyMinuteTick(bars, q(MINUTE, 102))
  assert.deepEqual(next[1], {time:start+MINUTE, open:102, high:102, low:102, close:102, tickAt:start+MINUTE})
  assert.equal(applyMinuteTick(next,q(12*MINUTE,110)).length,3)
  for (const bad of [{live:false},{error:'断流'},{streaming:false},{tickAt:undefined},{price:NaN},{price:0},
    {tickAt:start+MINUTE-1},{tickAt:start+4*MINUTE},{at:start+5*MINUTE}]) {
    assert.equal(applyMinuteTick(next,{...q(MINUTE+30,199),...bad}),next)
  }
  for(let i=1;i<=MINUTE_LIMIT+80;i++) bars=applyMinuteTick(bars,q(i*MINUTE,i))
  assert.equal(bars.length,MINUTE_LIMIT)
  assert.equal(bars.at(-1)?.close,MINUTE_LIMIT+80)
})

test('较晚返回的历史请求不能回滚当根最新价，收线后用完整分钟数据校准', () => {
  const observed = applyMinuteTick([],q(59000,120))
  const current = reconcileMinutes(observed,[base],start+59999)
  assert.deepEqual(current,[{...base,close:120,high:120,tickAt:start+59000}])
  const rolled = applyMinuteTick(current,q(MINUTE,92))
  assert.equal(reconcileMinutes(rolled,[base],start+MINUTE)[0].close,120)
  const verified = reconcileMinutes(rolled,[base,{...base,time:start+MINUTE}],start+MINUTE)
  assert.deepEqual(verified[0],base)
  assert.equal(verified[1].close,92)
})

test('八个资产按需取数，日 K 不请求，切换和隐藏立即取消，旧请求不串图', async () => {
  const requests: {url: string; signal: AbortSignal; done: (v:unknown) => void}[] = []
  let view: MinuteView | undefined
  const feed = new MinuteFeed((url,signal) => new Promise(resolve => requests.push({url,signal,done:resolve})),v=>{view=v})
  const quotes: MarketQuote[] = MARKET_ASSETS.map(a=>({...a,points:[],times:[]}))
  feed.sync(true,quotes)
  assert.equal(requests.length,0)
  assert.throws(()=>feed.watch('fake' as 'btc',true))
  for (const [i,asset] of MARKET_ASSETS.entries()){
    feed.watch(asset.id,true)
    feed.sync(true,quotes)
    feed.sync(true,quotes)
    assert.equal(requests.length,i+1)
    assert.equal(view?.id,asset.id)
    const url = requests[i].url
    const symbol = ['symbol=ES&type=1','symbol=NQ&type=1','symbol=GC&type=1','symbol=SI&type=1',
      'BTCUSDT','secid=1.000001','secid=0.399006','secid=100.HSI'][i]
    assert.ok(decodeURIComponent(url).includes(symbol))
    if(i>0) assert.ok(requests[i-1].signal.aborted)
  }
  requests[4].done([[start,103,107,98,104]])
  await flush()
  assert.equal(view?.id,'hsi')
  assert.deepEqual(view?.bars,[])
  feed.watch('btc',false)
  feed.sync(true,quotes)
  assert.equal(view?.id,'hsi')
  feed.sync(false,quotes)
  assert.ok(requests.at(-1)?.signal.aborted)
  assert.equal(view,undefined)
})

test('切换 BTC 行情源不混报价币种，断网保留已收到的实价，重开复用缓存', async () => {
  let view: MinuteView | undefined, count=0
  const feed=new MinuteFeed(async (url)=>{
    count++
    if(url.includes('kraken')) throw Error('offline')
    return [[start,103,107,98,104]]
  },v=>{view=v})
  const usdt=q(10,105)
  feed.watch('btc',true)
  feed.record([usdt])
  feed.sync(true,[usdt])
  await flush()
  assert.equal(view?.bars.at(-1)?.close,105)
  feed.watch('btc',false)
  feed.sync(true,[usdt])
  feed.watch('btc',true)
  feed.sync(true,[usdt])
  assert.equal(count,1)
  const usd={...q(11,79),source:'kraken' as const}
  feed.record([usd])
  feed.sync(true,[usd])
  await flush()
  assert.equal(view?.failed,true)
  assert.equal(view?.source,'kraken')
  assert.equal(view?.bars[0].high,79)
  feed.sync(true,[usdt])
  assert.equal(view?.bars[0].close,105)
  assert.equal(view?.bars[0].high,107)
})

test('四个海外期货用收线时刻定位，补齐滞后十分钟的历史且不覆盖正在跳动的现价', async () => {
  const now = Date.parse('2025-12-15T14:50:41Z')
  const first = now - 41_000 - 10 * MINUTE
  const rows = Array.from({ length: 11 }, (_, i) => ({
    d: '2025-12-15 22:' + (41 + i) + ':00', o:'110.0', h:'114.5', l:'108.5', c:'111.0'
  }))
  for (const asset of MARKET_ASSETS.slice(0,4)) {
    let view: MinuteView | undefined
    let delayed = true
    const feed = new MinuteFeed(async url => {
      if (url.includes('GlobalService.getMink')) {
        if (delayed) throw Error('offline')
        return rows
      }
      return {chart:{result:[{timestamp:[first/1000], indicators:{quote:[{open:[105],high:[109],low:[101],close:[108]}]}}]}}
    }, v => {view=v})
    const live: MarketQuote = {...asset, price:116, tickAt:now, at:now, live:true, streaming:true, source:'sina', points:[], times:[]}
    feed.watch(asset.id,true)
    feed.record([live])
    feed.sync(true,[live])
    await flush()
    assert.equal(view?.bars.length,2)
    assert.equal(view?.bars[0].time, first)
    assert.equal(view?.bars[1].time, first + 10 * MINUTE)
    delayed = false
    feed.sync(true,[live],true)
    await flush()
    assert.equal(view?.source,'sina')
    assert.deepEqual(view?.bars.map(b => b.time), rows.map((_,i)=>first+i*MINUTE))
    assert.deepEqual(view?.bars.at(-1),{time:first+10*MINUTE,open:110,high:116,low:108.5,close:116,tickAt:now})
  }
})

test('指数的开收高低字段按正确次序解析，午休不判为盘中断流', () => {
  const raw = {data:{klines:['2025-12-15 09:39,103,104,107,98,123','2025-12-15 09:40,103,110,107,98,123']}}
  assert.deepEqual(readMinuteBars('eastmoney',raw,start),[base])
  const t=(time:string)=>Date.parse('2025-12-15T'+time+':00+08:00')
  assert.equal(missingMinutes('sse',t('11:29'),t('13:00')),false)
  assert.equal(missingMinutes('hsi',t('11:59'),t('13:00')),false)
  assert.equal(missingMinutes('sse',t('14:57'),t('14:59')),true)
  assert.equal(missingMinutes('spx',t('22:40'),t('22:50')),true)
  assert.equal(missingMinutes('ndx',t('22:49'),t('22:50')),false)
})

test('指数缺一分钟从备用源取真实 OHLC，保留主源重叠记录，错误代码不混入', async () => {
  for (const code of ['000001','399006']) {
    let view: MinuteView | undefined
    const feed=new MinuteFeed(async url=>{
      if(url.includes('eastmoney')) return {data:{code,market:1,klines:[
        '2025-12-15 09:39,103,104,107,98,123','2025-12-15 09:41,103,104,107,98,123'
      ]}}
      return {result:{data:[39,40,41].map(m=>({day:'2025-12-15 09:'+m+':00',open:99,high:100,low:96,close:97}))}}
    }, v=>{view=v})
    feed.watch('sse',true)
    feed.sync(true,[{...MARKET_ASSETS[5],points:[],times:[]}])
    await flush()
    assert.deepEqual(view?.bars.map(b=>b.close),code==='000001'?[104,97,104]:[97,97,97])
    assert.equal(view?.supplement,code==='000001'?'sina':undefined)
  }
})
