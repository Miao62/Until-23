import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exampleBook, intraday, paperName, paperWindow, sessionOpen, stock, validateAccount, valuation, type Tape } from '../src/shared/paperAccount'
import { PaperService, parseTape } from '../electron/services/paperService'
import { readPrice } from '../electron/services/paperStream'

const positions = [{symbol:'AAPL',shares:1.25},{symbol:'NVDA',shares:10}]
const book = {positions}
const now = Date.parse('2026-12-21T15:30:00Z')
const tape: Tape = {
  quotes: {
    AAPL:{symbol:'AAPL',price:120,prev:112,name:'Apple',source:'新浪'},
    NVDA:{symbol:'NVDA',price:85,prev:89,name:'Nvidia',source:'新浪'}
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

test('公司名忽略市场名、同名代码和无效值，优先显示中文名称',()=>{
  assert.equal(paperName('NFLX','NFLX'),'奈飞')
  assert.equal(paperName('BRK.B','BRK-B',' US.BRK.B ','美股','Berkshire Hathaway'), 'Berkshire Hathaway')
  assert.equal(paperName('XYZ','xyz.US','N/A',null,123,'�','—'),'')
  assert.equal(paperName('XYZ','Example Inc.', '  示例公司  '),'示例公司')
})

test('推送已有价格时可批量补齐名称，备用源不覆盖实时价且不会逐秒查询',async t=>{
  const calls:string[]=[]
  const service=new PaperService(dir(t),async url=>{
    calls.push(url)
    if(url.includes('gtimg')) return 'v_usCOST="200~开市客~COST~200~198";'
    return sina('COST',100,99)+'\n'+sina('NFLX',70,69)
  },{watch:()=>{},stop:()=>{},latest:(id,time)=>({id,time,price:123,prev:120})})
  service.save({positions:[{symbol:'COST',shares:1},{symbol:'NFLX',shares:2}]})
  const first=await service.tick(now)
  assert.equal(first.quotes.NFLX.name,'奈飞')
  assert.equal(first.quotes.COST.name,'开市客')
  assert.equal(first.quotes.COST.price,123)
  assert.equal(first.quotes.COST.source,'Yahoo')
  assert.equal(calls.length,2)
  assert.match(calls[1],/q=usCOST$/)
  assert.equal((await service.tick(now+1000)).quotes.COST.name,'开市客')
  assert.equal(calls.length,2)
  service.stop()
})

test('盘前历史元数据可以单独提供公司名，同一股票的代码占位不擦除已有名称',async t=>{
  const service=new PaperService(dir(t),async url=>{
    if(url.includes('yahoo'))return JSON.stringify({chart:{result:[{meta:{symbol:'XYZ',shortName:'XYZ',longName:'Example Inc.'}}]}})
    return sina('XYZ',120,115)
  })
  service.save({positions:[{symbol:'XYZ',shares:1}]})
  await service.history(preAt)
  const first=await service.tick(preAt)
  assert.equal(first.quotes.XYZ.name,'Example Inc.')
  assert.equal((await service.tick(preAt+6000)).quotes.XYZ.name,'Example Inc.')
  service.save(one)
  assert.equal((await service.tick(now)).names?.XYZ,undefined)
  service.stop()
})

test('休市后迟到的公司名可以补齐，价格与成交时间不变',async t=>{
  const at=Date.parse('2026-12-19T15:00Z')
  const service=new PaperService(dir(t),async url=>{
    if(url.includes('yahoo'))return JSON.stringify({chart:{result:[{meta:{symbol:'XYZ',shortName:'Example Corp.'}}]}})
    return sina('XYZ',90,91)
  })
  service.save({positions:[{symbol:'XYZ',shares:5}]})
  const first=await service.tick(at)
  await service.history(at)
  const next=await service.tick(at+1000)
  assert.equal(next.names?.XYZ,'Example Corp.')
  assert.equal(next.quotes.XYZ.time,first.quotes.XYZ.time)
  assert.equal(next.quotes.XYZ.price,90)
  service.stop()
})

test('代码不匹配的名称不采纳，补名失败不会每秒重试',async t=>{
  let requests=0
  const service=new PaperService(dir(t),async url=>{
    if(url.includes('yahoo'))return JSON.stringify({chart:{result:[{meta:{symbol:'OTHER',shortName:'Wrong name'}}]}})
    requests++
    return ''
  },{watch:()=>{},stop:()=>{},latest:(id,time)=>({id,time,price:25,prev:22})})
  service.save({positions:[{symbol:'XYZ',shares:5}]})
  await service.history(now)
  for(let i=0;i<8;i++){
    const tape=await service.tick(now+i*1000)
    assert.equal(tape.names?.XYZ,undefined)
    assert.equal(tape.quotes.XYZ.price,25)
  }
  assert.equal(requests,2)
  service.stop()
})
