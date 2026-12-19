import test from 'node:test'
import assert from 'node:assert/strict'
import { MARKET_ASSETS, type MarketQuote } from '../src/shared/studio'
import { MINUTE, MINUTE_LIMIT, readMinuteBars, reconcileMinutes, applyMinuteTick, type MinuteView } from '../src/shared/minuteBars'
import { minuteRange, atEnd, zoomWindow, type MinuteWindow } from '../src/shared/minuteViewport'
import { MinuteFeed } from '../electron/services/minuteFeed'

const t = Date.parse('2025-12-15T14:50:00Z')
const raw = Array.from({length:1440},(_,i) => [t-(1439-i)*MINUTE,10,11,8,9])
const bars = readMinuteBars('binance',raw,t)
const btc: MarketQuote = {...MARKET_ASSETS[4], source:'binance', price:13, at:t+500, tickAt:t+500, live:true, streaming:true, points:[], times:[]}
const flush = () => new Promise<void>(resolve => setImmediate(resolve))

test('只保留最后一个报价往前 24 小时，跨周末不拼成多日分钟图', () => {
  assert.equal(MINUTE_LIMIT,1440)
  assert.equal(bars.length,1440)
  assert.equal(bars.at(-1)!.time - bars[0].time,1439*MINUTE)
  const previous = {...bars[0], time:t-1440*MINUTE}
  assert.deepEqual(reconcileMinutes([previous],[bars[0],bars[1439]],t),[bars[0],bars[1439]])
  assert.equal(applyMinuteTick([previous],btc).length,1)
  assert.deepEqual(readMinuteBars('binance',[[t-3*86400000,2,2,2,2],raw[1439]],t),[bars[1439]])
})

test('缩放到 15 至 1440 根，在右端跟随新行情，回看时锚定时间，滚轮保留焦点', () => {
  let view: MinuteWindow = {count:90}
  assert.equal(minuteRange(bars,view).start,1350)
  for (let i=0;i<8;i++) view=zoomWindow(bars,view,1)
  assert.deepEqual(view,{count:15})
  for (let i=0;i<10;i++) view=zoomWindow(bars,view,-1)
  assert.deepEqual(view,{count:1440})
  const middle = zoomWindow(bars,view,1,.5)
  assert.deepEqual(minuteRange(bars,middle),{start:360,end:1080,count:720,latest:false})
  const next = [...bars.slice(1),{...bars[1439],time:t+MINUTE}]
  assert.equal(minuteRange(next,middle).start,359)
  assert.equal(minuteRange(next,{count:90}).end,1440)
  const left=atEnd(bars,30,-10)
  assert.equal(minuteRange(bars,left).start,0)
  assert.equal(minuteRange(bars,atEnd(bars,30,1600)).latest,true)
  assert.equal(minuteRange(bars.slice(-240),view).count,240)
  assert.equal(zoomWindow(bars.slice(-240),view,1).count,180)
  assert.equal(zoomWindow(bars.slice(-4),view,1),view)
})

test('BTC 首次分页取回 1000 + 440 根，刷新复用旧页并保留正在跳动的收盘价', async () => {
  const calls: URL[]=[]
  let current: MinuteView | undefined
  const feed = new MinuteFeed(async url => {
    const u = new URL(url)
    calls.push(u)
    return u.searchParams.has('endTime') ? raw.slice(0,440) : raw.slice(440)
  },view => {current=view})
  feed.watch('btc',true)
  feed.record([btc])
  feed.sync(true,[btc])
  await flush()
  assert.equal(current?.bars.length,1440)
  assert.equal(current?.bars.at(-1)?.close,13)
  assert.equal(calls[0].searchParams.get('limit'),'1000')
  assert.equal(calls[1].searchParams.get('limit'),'440')
  assert.equal(Number(calls[1].searchParams.get('endTime')),raw[440][0]-1)
  feed.sync(true,[btc],true)
  await flush()
  assert.equal(calls.length,3)
  assert.equal(current?.bars.length,1440)
})

test('旧页断网时保留首屏，切换资产后忽略迟到的旧页响应', async () => {
  let current: MinuteView | undefined, finish!: (bars:number[][])=>void
  const feed=new MinuteFeed(async url=>{
    if (url.includes('endTime')) return new Promise<number[][]>(resolve=>{finish=resolve})
    return raw.slice(440)
  },view=>{current=view})
  feed.watch('btc',true)
  feed.sync(true,[btc])
  await flush()
  assert.equal(current?.bars.length,1000)
  assert.equal(current?.loading,true)
  feed.watch('btc',false)
  feed.sync(true,[btc])
  finish(raw.slice(0,440))
  await flush()
  assert.equal(current,undefined)

  const failed=new MinuteFeed(async url=>{
    if (url.includes('endTime')) throw Error('offline')
    return raw.slice(440)
  },view=>{current=view})
  failed.watch('btc',true)
  failed.sync(true,[btc])
  await flush()
  const view = current as MinuteView | undefined
  assert.equal(view?.bars.length,1000)
  assert.equal(view?.loading,false)
})

test('期货的短历史补齐早段分钟，备用源不替换主源和已收到的实时报价', async () => {
  const asset=MARKET_ASSETS[0]
  const quote: MarketQuote={...btc,...asset,source:'sina'}
  let current: MinuteView | undefined
  const feed=new MinuteFeed(async url=>{
    if(url.includes('GlobalService')) return [{d:'2025-12-15 22:50:00',o:99,h:111,l:93,c:107}]
    return {chart:{result:[{timestamp:[t/1000-120,t/1000-60,t/1000], indicators:{quote:[{
      open:[10,10,10],high:[11,11,11],low:[7,7,7],close:[8,8,8]
    }]}}]}}
  },view=>{current=view})
  feed.watch(asset.id,true)
  feed.record([quote])
  feed.sync(true,[quote])
  await flush()
  assert.deepEqual(current?.bars.map(b=>b.close),[8,107,13])
  assert.equal(current?.supplement,'yahoo')
})
