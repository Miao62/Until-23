import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exampleBook, intraday, sessionOpen, stock, validateAccount, valuation, type Tape } from '../src/shared/paperAccount'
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

test('美股盘中跟随纽约时区的夏令时，周末和收盘后不保持秒级连接',()=>{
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
