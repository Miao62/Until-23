import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exampleBook, intraday, openingTrail, openingValue, closestSample, priceTrail, paperWindow, sessionOpen, stock, validateAccount, valuation, type Tape } from '../src/shared/paperAccount'
import { PaperService, parseTape } from '../electron/services/paperService'
import { readPrice } from '../electron/services/paperStream'

const positions = [{symbol:'AAPL',shares:1.25},{symbol:'NVDA',shares:10}]
const book = {positions}
const now = Date.parse('2026-12-21T15:30:00Z')
const tape: Tape = {
  quotes: {
    AAPL:{symbol:'AAPL',price:120,prev:112,source:'新浪'},
    NVDA:{symbol:'NVDA',price:85,prev:89,source:'新浪'}
  }, rates:{usdCny:7.2,hkdCny:0.9},received:now,open:true,missing:[]
}

function dir(t: TestContext) {
  const tmp = mkdtempSync(join(tmpdir(),'until23-paper-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  return tmp
}
function sina(sym: string, price: number, prev: number, stamp = '2026-12-21 23:30:00') {
  const a = Array(27).fill('')
  a[0]=sym; a[1]=price; a[3]=stamp; a[26]=prev
  return 'var hq_str_gb_'+sym.toLowerCase()+'="'+a.join(',')+'";'
}
const testQuotes = [sina('AAPL',120,112),sina('NVDA',85,89),'var hq_str_fx_susdcny="23:30:00,,,,,,,,7.2";','var hq_str_fx_shkdcny="23:30:00,,,,,,,,0.9";'].join('\n')

test('模拟账户只保留美股代码和股数，支持碎股及美股类别代码',()=>{
  const raw = {positions:[{symbol:'us.aapl',shares:.125,cost:400,name:'the user'},{symbol:'BRK-b',shares:1}],cash:9}
  assert.deepEqual(validateAccount(raw),{positions:[{symbol:'AAPL',shares:.125},{symbol:'BRK.B',shares:1}]})
  assert.equal(stock('BRK.B').yahoo,'BRK-B')
  assert.equal(stock('AAPL.US').symbol,'AAPL')
  for(const symbol of ['00700','600519.SS','HK.00700','AAPL,TSLA','../config','NVDA?other=1','AAPL 500','BTC-USD','AAPL261218C150000','']) {
    assert.throws(()=>stock(symbol))
  }
  for(const shares of [0,-1,NaN,Infinity,1e20,1e-10]) assert.throws(()=>validateAccount({positions:[{symbol:'TSLA',shares}]}))
  assert.throws(()=>validateAccount({positions:[]}))
  assert.throws(()=>validateAccount({positions:Array(81).fill(positions[0])}))
  assert.throws(()=>validateAccount({positions:[...positions,{symbol:'US.AAPL',shares:2}]}),/合并/)
})

test('美元现价不变，持仓市值和当日涨跌按选定币种换算',()=>{
  for(const [base,rate] of [['USD',1],['CNY',7.2],['HKD',8]] as const){
    const v=valuation(book,tape,base)
    assert.equal(v.rows[0].q?.price,120)
    assert.equal(v.rows[0].value,150*rate)
    assert.equal(v.summary?.total,1000*rate)
    assert.equal(v.summary?.day,-30*rate)
    assert.ok(Math.abs(v.summary!.dayPct - 100*(-30)/1030)<1e-9)
  }
  assert.equal(valuation(book,{...tape,rates:{}},'USD').summary?.total,1000)
  assert.equal(valuation(book,{...tape,rates:{usdCny:7}},'HKD').summary,undefined)
  const partial=valuation(book,{...tape,quotes:{NVDA:tape.quotes.NVDA}},'USD')
  assert.equal(partial.summary,undefined)
  assert.equal(partial.rows[1].value,850)
})

test('分时市值只合并同一分钟的价格，不拼接错位或缺报的数字',()=>{
  const v=valuation(book,tape,'USD')
  const h={AAPL:[{time:100,value:100},{time:200,value:120}],NVDA:[{time:110,value:98},{time:200,value:85}]}
  assert.deepEqual(intraday(v,h),[{time:200,value:1000}])
  assert.deepEqual(intraday(v,{AAPL:h.AAPL}),[])
})

test('常规交易时段按纽约夏令时切换，周末及收盘后不算盘中',()=>{
  for(const [time,ok] of [['2026-12-21T14:29Z',false],['2026-12-21T14:30Z',true],['2026-12-21T21:00Z',false],
    ['2026-07-06T13:30Z',true],['2026-07-06T20:00Z',false],['2026-12-20T19:00Z',false]] as const) {
    assert.equal(sessionOpen(Date.parse(time)),ok)
  }
})

test('批量报价只接受请求的美股，遵循两个来源各自的时间格式',()=>{
  const assets=positions.map(r=>stock(r.symbol))
  const a=parseTape(testQuotes+'\n'+sina('MSFT',10,11),assets,'新浪')
  assert.deepEqual(Object.keys(a.quotes),['AAPL','NVDA'])
  assert.equal(a.quotes.AAPL.time,now)
  assert.equal(a.quotes.AAPL.prev,112)
  assert.deepEqual(a.rates,tape.rates)
  const cols=Array(31).fill('')
  cols[1]='Nvidia'; cols[3]='85';cols[4]='89';cols[30]='2026-12-21 10:30:00'
  const tc=()=>parseTape('v_usNVDA="'+cols.join('~')+'";',assets,'腾讯').quotes.NVDA
  assert.equal(tc().time,now)
  cols[30]='2026-07-06 10:30:00'
  assert.equal(tc().time,Date.parse('2026-07-06T14:30:00Z'))
  cols[3]='-1'; assert.equal(tc(),undefined)
  assert.equal(parseTape(sina('NVDA',1,0),assets,'新浪').quotes.NVDA,undefined)
})

test('推送消息校验代码、价格、时间和盘中标记，忽略损坏消息',()=>{
  const bytes=Buffer.from('0a0454534c41157b14c74318b081b193d3682a034e4d5330083801457a2e9d3f48f0ccaa0965808f9a40b001c801d80104f502808f9a40fd027a2e9d3f','hex')
  const at=Date.parse('2026-12-21T15:26:31Z')
  const frame=(buf:Buffer)=>JSON.stringify({type:'pricing',message:buf.toString('base64')})
  const q=readPrice(frame(bytes),at)!
  assert.deepEqual([q.id,q.price,q.time],['TSLA',398.16,at])
  assert.ok(q.prev && Math.abs(q.prev-393.33)<.001)
  assert.equal(readPrice(frame(bytes),at+30000),undefined)
  assert.equal(readPrice(frame(bytes),at-20000),undefined)
  for(const buf of [Buffer.from([255,255]),bytes.subarray(0,bytes.length-1),Buffer.from([10,50,42]),Buffer.alloc(0)]) {
    assert.equal(readPrice(frame(buf),at),undefined)
  }
  const bad=Buffer.from(bytes);bad.writeFloatLE(NaN,7)
  assert.equal(readPrice(frame(bad),at),undefined)
  const pre=Buffer.from(bytes);pre[pre.indexOf(56)+1]=0
  assert.equal(readPrice(frame(pre),at),undefined)
})

test('持仓独立存盘，重复代码不覆盖原账户，行情请求不携带股数或成本',async t=>{
  const path=dir(t), urls:string[]=[]
  const service=new PaperService(path,async url=>{urls.push(url);return testQuotes})
  assert.equal(service.read(),null)
  const sample=JSON.stringify(exampleBook)
  service.save(book)
  assert.throws(()=>service.save({positions:[positions[0],positions[0]]}))
  assert.deepEqual(new PaperService(path,async()=>'').read(),book)
  assert.equal(JSON.stringify(exampleBook),sample)
  assert.equal(JSON.parse(readFileSync(join(path,'paper-account.json'),'utf8')).positions.length,2)
  const first=service.tick(now), second=service.tick(now)
  assert.equal(first,second)
  const prices=await first
  assert.equal(urls.length,1)
  assert.equal(urls[0],'https://hq.sinajs.cn/list=gb_aapl,gb_nvda,fx_susdcny,fx_shkdcny')
  assert.equal(valuation(book,prices,'HKD').summary!.total,8000)
  assert.equal(await service.tick(now+200),prices)
  assert.equal(urls.length,1)
  service.stop()
})

test('推送可用时免逐秒 HTTP 拉取，断网保留最后价格并标记缓存，恢复后清除标记',async t=>{
  let requests=0, enabled=false, stopped=false
  const service=new PaperService(dir(t),async()=>{requests++; return requests===1 || requests>3 ? testQuotes : ''},{
    watch:()=>{},stop:()=>{stopped=true},
    latest:(id,time)=>enabled?{id,time,price:id==='AAPL'?121:86,prev:undefined}:undefined
  })
  service.save(book);stopped=false
  await service.tick(now)
  enabled=true
  const live=await service.tick(now+1000)
  assert.equal(live.quotes.AAPL.source,'Yahoo')
  assert.equal(live.quotes.AAPL.prev,112)
  assert.equal(requests,1)
  enabled=false
  const missing=await service.tick(now+2000)
  assert.equal(missing.quotes.NVDA.price,86)
  assert.deepEqual(missing.missing,['AAPL','NVDA'])
  await service.tick(now+3000)
  assert.equal(requests,3)
  const resumed=await service.tick(now+5000)
  assert.ok(resumed.missing.length===2) // The fallback price predates the streamed tick.
  assert.equal(resumed.quotes.AAPL.price,121)
  enabled=true
  assert.deepEqual((await service.tick(now+6000)).missing,[])
  service.stop()
  assert.ok(stopped)
})

test('切换持仓取消旧请求，迟到的行情无法写回',async t=>{
  let release!:(value:string)=>void
  const old=new Promise<string>(r=>{release=r})
  const service=new PaperService(dir(t),async url=>url.includes('gb_aapl')?old:sina('MSFT',55,56))
  service.save(book)
  const pending=service.tick(now)
  service.save({positions:[{symbol:'MSFT',shares:1}]})
  release(testQuotes)
  await assert.rejects(pending)
  assert.deepEqual(Object.keys((await service.tick(now+1000)).quotes),['MSFT'])
  service.stop()
})

test('持仓文件损坏时保留原文件，避免静默覆盖',t=>{
  const path=dir(t),file=join(path,'paper-account.json')
  writeFileSync(file,'invalid')
  assert.throws(()=>new PaperService(path,async()=>'').read(),/原文件/)
  assert.equal(readFileSync(file,'utf8'),'invalid')
})

test('延时段沿用纽约交易日，跨周末、夏令时、维护间隔与提前收市',()=>{
  const cases = [
    ['2026-12-21T01:59Z','closed'], ['2026-12-21T02:00Z','overnight'],
    ['2026-12-21T08:54Z','overnight'],['2026-12-21T08:55Z','closed'],
    ['2026-12-21T09:00Z','pre'],['2026-12-21T14:29Z','pre'],
    ['2026-12-21T14:30Z','regular'],['2026-12-21T21:00Z','post'],
    ['2026-12-22T00:59Z','post'],['2026-12-22T01:00Z','closed'],
    ['2026-12-22T02:00Z','overnight'],['2026-12-22T06:00Z','overnight'],
    ['2026-12-24T18:00Z','post'],['2026-12-24T22:00Z','closed'],
    ['2026-12-25T02:00Z','closed'],['2026-12-25T15:00Z','closed'],
    ['2026-12-19T02:00Z','closed'],['2026-12-20T09:00Z','closed'],
    ['2027-03-15T01:00Z','overnight'],['2027-03-15T08:00Z','pre'],
    ['2027-03-15T13:30Z','regular'],['2027-03-15T20:00Z','post'],
    ['2027-07-05T01:00Z','closed'],['2027-07-06T01:00Z','overnight']
  ]
  for (const [stamp,want] of cases) assert.equal(paperWindow(Date.parse(stamp)).session,want,stamp)
  assert.equal(paperWindow(Date.parse('2026-12-22T06:12:40Z')).start,Date.parse('2026-12-22T02:00Z'))
})

function extendedLine(price=123, stamp='Dec 22 07:56AM EST', envelope='2026-12-22 20:56:23', closeAt='Dec 21 04:00PM EST'){
  const fields = sina('AAPL',120,112,envelope).split('"')[1].split(',')
  fields[21]=String(price); fields[24]=stamp; fields[25]=closeAt
  return 'var hq_str_gb_aapl="'+fields.join(',')+'";'
}
const preAt = Date.parse('2026-12-22T12:56:30Z')
const one = {positions:[positions[0]]}
test('盘前、夜盘使用上次收盘作为基准，盘后保留全天涨跌，旧报价不冒充新成交',()=>{
  const parse = (line:string,at=preAt)=>parseTape(line,[stock('AAPL')],'新浪',at).quotes.AAPL
  const pre=parse(extendedLine())
  assert.deepEqual([pre.price,pre.prev,pre.time,pre.period],[123,120,preAt-7000,'pre'])
  const post=parse(extendedLine(118,'Dec 21 05:10PM EST'),Date.parse('2026-12-21T22:11Z'))
  assert.deepEqual([post.price,post.prev,post.period,post.time],[118,112,'post',Date.parse('2026-12-21T22:10Z')])
  const night=parse(extendedLine(119,'Dec 21 10:00PM EST'),Date.parse('2026-12-22T03:01Z'))
  assert.deepEqual([night.price,night.prev,night.period],[119,120,'overnight'])
  const summer=parse(extendedLine(98,'Jul 6 07:56AM EDT','2027-07-06 19:56:10','Jul 2 04:00PM EDT'),Date.parse('2027-07-06T11:56:12Z'))
  assert.equal(summer.time,Date.parse('2027-07-06T11:56:10Z'))
  const jan=parse(extendedLine(88,'Jan 4 05:00AM EST','2027-01-04 18:00:02','Dec 31 04:00PM EST'),Date.parse('2027-01-04T10:01Z'))
  assert.equal(jan.price,88)
  for(const line of [extendedLine(NaN),extendedLine(-1),extendedLine(123,'bad'),extendedLine(100,'Dec 21 03:46PM EST'),extendedLine(125,'Dec 22 08:01AM EST')]){
    const fallback=parse(line)
    assert.deepEqual([fallback.price,fallback.prev,fallback.time,fallback.period],[120,120,Date.parse('2026-12-21T21:00Z'),'regular'])
  }
})

function streamMessage(time:number,session:number) {
  const header=Buffer.from([10,4,65,65,80,76,21,0,0,0,0,24])
  header.writeFloatLE(122,7)
  const parts:number[]=[]
  let n=time*2
  while(n>=128){parts.push((n%128)+128);n=Math.floor(n/128)}
  parts.push(n,48,8,56,session,101,0,0,0,64)
  return JSON.stringify({type:'pricing',message:Buffer.concat([header,Buffer.from(parts)]).toString('base64')})
}
test('推送按行情时间和时段双重校验，拒收跨场次、休市和非法标识',()=>{
  for(const [at,code] of [[preAt,0],[Date.parse('2026-12-21T22:10Z'),2],[Date.parse('2026-12-22T03:01Z'),3]] as const){
    const q=readPrice(streamMessage(at,code),at)
    assert.deepEqual([q?.price,q?.prev,q?.time],[122,120,at])
    for(const bad of [1,4,127]) assert.equal(readPrice(streamMessage(at,bad),at),undefined)
  }
  const start=Date.parse('2026-12-21T21:00Z')
  assert.equal(readPrice(streamMessage(start-1000,2),start),undefined)
  const paused=Date.parse('2026-12-22T01:04Z')
  assert.equal(readPrice(streamMessage(paused,3),paused),undefined)
})

test('慢行情持续监听，新成交优先，空白间隔只保留真实价格和时间，切换休市关闭推送',async t=>{
  let polls=0, watching=0, stopped=0
  const svc=new PaperService(dir(t),async()=>{polls++;return extendedLine()},{
    watch:()=>{watching++},stop:()=>{stopped++},
    latest:(id,time)=>time===preAt+1000 ? {id,price:125,prev:120,time}:undefined
  })
  svc.save(one);stopped=0
  assert.equal((await svc.tick(preAt)).quotes.AAPL.price,123)
  for(let i=1;i<=6;i++){
    const q=await svc.tick(preAt+i*1000)
    assert.equal(q.quotes.AAPL.price,125)
    assert.equal(q.quotes.AAPL.time,preAt+1000)
    assert.deepEqual(q.missing,[])
    assert.deepEqual(q.waiting,[])
  }
  assert.equal(watching,7)
  assert.equal(polls,2)
  const pause=await svc.tick(Date.parse('2026-12-23T01:20Z'))
  assert.equal(pause.open,false)
  assert.equal(stopped,1)
  svc.stop()
})

test('夜盘无本场报价时标注等待，收到夜盘成交立刻更新，不用旧分钟线填充',async t=>{
  const at=Date.parse('2026-12-22T03:01Z')
  const svc=new PaperService(dir(t),async()=>extendedLine(122,'Dec 21 05:00PM EST'),{
    watch:()=>{},stop:()=>{},latest:(id,time)=>time===at+2000 ? {id,time,price:124,prev:120}:undefined
  })
  svc.save(one)
  const before=await svc.tick(at)
  assert.equal(before.session,'overnight')
  assert.deepEqual(before.waiting,['AAPL'])
  assert.equal(before.quotes.AAPL.time,Date.parse('2026-12-21T22:00Z'))
  const current=await svc.tick(at+2000)
  assert.deepEqual(current.waiting,[])
  assert.equal(current.quotes.AAPL.price,124)
  assert.equal(valuation(one,current,'USD').summary?.day,5)
  svc.stop()
})

test('盘前分钟数据可补报，旧时段价格及未来数据不能覆盖新成交',async t=>{
  const svc=new PaperService(dir(t),async url=>{
    if(!url.includes('finance.yahoo'))return extendedLine(0)
    assert.match(url,/includePrePost=true/)
    const prices=[121,999]
    return JSON.stringify({chart:{result:[{meta:{symbol:'AAPL',regularMarketPrice:120,previousClose:112},
      timestamp:[preAt/1000-30,preAt/1000+3600],indicators:{quote:[{open:prices,high:prices,low:prices,close:prices}]}}]}})
  })
  svc.save(one)
  const history=await svc.history(preAt)
  assert.equal(history.AAPL.length,1)
  const quote=(await svc.tick(preAt)).quotes.AAPL
  assert.deepEqual([quote.source,quote.price,quote.prev,quote.time],['Yahoo',121,120,preAt-30000])
  svc.stop()
})

test('模拟盘只取行情，推送已有价格时不会为名称再查其他来源',async t=>{
  const requests:string[]=[]
  const service=new PaperService(dir(t),async url=>{requests.push(url);return testQuotes},{
    watch:()=>{},stop:()=>{},latest:(id,time)=>({id,time,price:26,prev:24})
  })
  service.save({positions:[{symbol:'XYZ',shares:2}]})
  const first=await service.tick(now)
  assert.equal(first.quotes.XYZ.price,26)
  assert.ok(!('name' in first.quotes.XYZ) && !('names' in first))
  const price=parseTape(sina('AAPL',125,124),[stock('AAPL')],'新浪').quotes.AAPL
  assert.ok(!('name' in price))
  await service.tick(now+1000)
  assert.deepEqual(requests,['https://hq.sinajs.cn/list=fx_susdcny,fx_shkdcny'])
  service.stop()
})

const bars = Array.from({length:7},(_,i)=>({time:now-(6-i)*60000,open:98+i,value:100+i}))
const live = [{time:now+15000,value:101},{time:now+16000,value:107}]
test('三分钟回填使用已完成分钟收价，最新一根让位给秒级采样，实时点按时间显示',()=>{
  const trail=priceTrail(bars,live,now+16000,3)
  assert.deepEqual(trail.map(p=>p.time-now),[-120000,-60000,0,15000,16000])
  assert.deepEqual(trail.map(p=>p.value),[103,104,105,101,107])
  assert.equal(closestSample(trail,now-50000),1)
  assert.equal(closestSample(trail,now+15990),4)
  assert.deepEqual(priceTrail(bars,live,now+16000,1).map(p=>p.value),[105,101,107])
  assert.deepEqual(priceTrail(bars,live,now+16000,5).map(p=>p.value),[101,102,103,104,105,101,107])
  assert.deepEqual(priceTrail(bars,live,now+400000,3),[])
})

test('只给一只股票历史时仍显示这只的走势，不用其他股票补空缺',()=>{
  const v=valuation(book,tape,'USD')
  const a=priceTrail(bars,live,now+16000,3)
  assert.equal(a.length,5)
  assert.deepEqual(intraday(v,{AAPL:a,NVDA:[]}),[])
  const b=priceTrail([],live,now+16000,3)
  assert.deepEqual(intraday(v,{AAPL:a,NVDA:b}).map(p=>p.time),live.map(p=>p.time))
  const foreign=valuation(book,tape,'HKD')
  assert.equal(intraday(foreign,{AAPL:a,NVDA:a}).at(-1)?.value,107*11.25*8)
})

test('分钟边界不重复，休市回看最后三分钟，断档不生成虚构点',()=>{
  const t=priceTrail(bars,[{time:now,value:120}],now,3)
  assert.deepEqual(t.map(p=>p.value),[102,103,104,120])
  const closing=priceTrail(bars,[],now+86400000,3,true)
  assert.deepEqual(closing.map(p=>p.value),[103,104,105,106])
  const sparse=priceTrail([bars[4]],[],now,3)
  assert.deepEqual(sparse,[{time:now-120000,value:102},{time:now-60000,value:104}])
  assert.deepEqual(priceTrail([bars[6]],live,now-1,3),[])
})

test('切回持仓时用分钟行情补齐离开期间的空缺，秒级采样优先',()=>{
  const previous=[{time:now-121000,value:170},{time:now-120000,value:171}]
  const result=priceTrail(bars,[...previous,...live],now+16000,3)
  assert.deepEqual(result.map(p=>p.value),[170,171,104,105,101,107])
  assert.ok(result.every((p,i)=>!i || p.time>result[i-1].time))
})

test('历史行情先到也能绘制完整组合，缺少币种汇率或个股时不能拼凑总值',()=>{
  const v=valuation(book,undefined,'USD')
  assert.equal(v.summary,undefined)
  const h={AAPL:live,NVDA:live}
  assert.deepEqual(intraday(v,h).map(p=>p.value),[101*11.25,107*11.25])
  assert.deepEqual(intraday(valuation(book,undefined,'CNY'),h),[])
  assert.deepEqual(intraday(v,{AAPL:live}),[])
})

function chartData(symbol:string) {
  const prices=bars.map(b=>b.value)
  return JSON.stringify({chart:{result:[{meta:{symbol,regularMarketPrice:120},timestamp:bars.map(b=>b.time/1000),
    indicators:{quote:[{open:prices,high:prices,low:prices,close:prices}]}}]}})
}

test('分钟回填和实时报价并发，较慢的个股不阻塞已就绪股票，查询复用且校验代码',async t=>{
  let resolve!:(s:string)=>void,requests=0
  const late=new Promise<string>(done=>{resolve=done})
  const svc=new PaperService(dir(t),async url=>{
    if(!url.includes('finance.yahoo'))return testQuotes
    requests++
    return url.includes('AAPL') ? chartData('AAPL') : late
  })
  svc.save(book)
  const pending=svc.history(now)
  assert.equal(svc.history(now+1000),pending)
  await new Promise<void>(done=>setImmediate(done))
  const first=await svc.tick(now)
  assert.equal(first.recent?.AAPL.length,7)
  assert.deepEqual(Object.keys(first.recent!),['AAPL'])
  assert.equal(first.quotes.AAPL.price,120)
  resolve(chartData('MSFT'))
  const data=await pending
  assert.deepEqual(Object.keys(data),['AAPL'])
  assert.equal(requests,2)
  assert.equal((await svc.tick(now+1000)).recent,undefined)
  svc.stop()
})

test('超过十二只持仓也可预载最近行情，并发上限为三，不在后台持续抓整日数据',async t=>{
  let active=0,peak=0,count=0
  const svc=new PaperService(dir(t),async url=>{
    active++;peak=Math.max(peak,active);count++
    const path=new URL(url)
    assert.equal(path.searchParams.get('interval'),'1m')
    assert.ok(Number(path.searchParams.get('period1'))<=now/1000-300)
    assert.equal(Number(path.searchParams.get('period2')),now/1000)
    await new Promise<void>(done=>setImmediate(done))
    active--
    return chartData(path.pathname.split('/').at(-1)!)
  })
  svc.save({positions:Array.from({length:15},(_,i)=>({symbol:'TEST'+String.fromCharCode(65+i),shares:1}))})
  const data=await svc.history(now)
  assert.equal(Object.keys(data).length,15)
  assert.equal(peak,3)
  await svc.history(now+61000)
  assert.equal(count,15)
  svc.stop()
})

test('编辑持仓时中断旧分钟请求，迟到结果不污染新账户',async t=>{
  let resolve!:(s:string)=>void
  const late=new Promise<string>(done=>{resolve=done})
  const svc=new PaperService(dir(t),async url=>url.includes('AAPL')?late:chartData('NVDA'))
  svc.save(one)
  const pending=svc.history(now)
  svc.save({positions:[positions[1]]})
  const fresh=await svc.history(now)
  resolve(chartData('AAPL'))
  assert.deepEqual(await pending,{})
  assert.deepEqual(Object.keys(fresh),['NVDA'])
  assert.equal(await svc.history(now+1000),fresh)
  svc.stop()
})

test('五只股票分钟线错开，第一屏五条个股与组合都能按当时价格回算',()=>{
  const at=now+16000, start=at-180000, session=paperWindow(at).start
  const symbols=['AAPL','MSFT','TSLA','NVDA','NFLX']
  const account={positions:symbols.map(symbol=>({symbol,shares:2}))}
  const trails=Object.fromEntries(symbols.map((symbol,i)=>{
    const history=[{time:now-600000,value:100+i},
      {time:now-180000+i%3*60000, value:110+i}]
    return [symbol,openingTrail(history,[{time:at,value:120+i}],at,session)]
  }))
  for(const data of Object.values(trails)) {
    assert.equal(data[0].time,start)
    assert.equal(data.at(-1)?.time,at)
    assert.ok(data.every((p,i)=>!i || p.time>data[i-1].time))
    assert.equal(new Set(data.map(p=>p.value)).size,3)
  }
  const values=openingValue(valuation(account,tape,'USD'),trails)
  assert.deepEqual(values.map(p=>p.value),[1020,1060,1100,1120,1220])
  assert.deepEqual(values.map(p=>p.carried),[true,true,true,true,false])
  assert.equal(openingValue(valuation(account,tape,'HKD'),trails)[0].value,8160)
  assert.deepEqual(openingValue(valuation(account,tape,'USD'),{...trails,NFLX:[]}),[])
})

test('回算不能偷看未来、跨盘或无限沿用旧价格，只有同价成交时保持原值',()=>{
  const v=valuation(book,tape,'USD')
  const live=[{time:now,value:10}]
  const data=openingTrail([{time:now-1800000,value:1},{time:now+60000,value:999}],live,now,now-3600000)
  assert.deepEqual(data,live)
  assert.deepEqual(openingTrail([{time:now-300000,value:8}],live,now,now-180000),live)
  const flat=openingTrail([{time:now-240000,value:10}],live,now,now-3600000)
  assert.equal(new Set(flat.map(p=>p.value)).size,1)
  const chart=openingValue(v,{AAPL:flat,NVDA:live})
  assert.deepEqual(chart,[{time:now,value:112.5,carried:false}])
  assert.deepEqual(openingValue(valuation(book,undefined,'HKD'),{AAPL:flat,NVDA:flat}),[])
})

test('历史迟到时保留当分钟的准确成交时间，并使用真实秒级报价续接',async t=>{
  const at=now+45000, session=paperWindow(at).start
  const service=new PaperService(dir(t),async url=>{
    if(url.includes('query1.')) throw Error('主接口不可用')
    const raw=JSON.parse(chartData('AAPL'))
    const stamps=raw.chart.result[0].timestamp
    stamps[stamps.length-1]=now/1000+12
    return JSON.stringify(raw)
  })
  service.save(one)
  const history=await service.history(at)
  assert.equal(history.AAPL.at(-1)?.tradeAt,now+12000)
  const data=openingTrail(history.AAPL,[{time:now+12000,value:133},{time:at,value:140}],at,session)
  assert.deepEqual(data.slice(-2),[{time:now+12000,value:133},{time:at,value:140}])
  assert.ok(data.every((p,i)=>!i || p.time>data[i-1].time))
  assert.equal(openingTrail(history.AAPL,[],at,session).at(-1)?.time,now+12000)
  service.stop()
})

test('系统时钟回拨后模拟盘抛弃未来行情，在同一交易时段重新定价',async t=>{
  const path=dir(t)
  let calls=0
  const service=new PaperService(path,async()=>{
    calls++
    return calls===1 ? testQuotes : sina('AAPL',99,101,'2026-12-21 23:20:00')
  })
  service.save({positions:[positions[0]]})
  assert.equal((await service.tick(now)).quotes.AAPL.price,120)
  const next=await service.tick(now-600000)
  assert.equal(calls,2)
  assert.equal(next.quotes.AAPL.price,99)
  assert.equal(next.quotes.AAPL.time,now-600000)
  service.stop()
})

test('直接提交持仓也不能覆盖无法读取的原始模拟盘',t=>{
  const path=dir(t),file=join(path,'paper-account.json')
  writeFileSync(file,'{"positions":[')
  const service=new PaperService(path,async()=>'')
  assert.throws(()=>service.save(book),/原文件/)
  assert.equal(readFileSync(file,'utf8'),'{"positions":[')
})
