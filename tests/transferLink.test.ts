import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RelayEvents, publicAddress, sshProblem, type RelayEvent } from '../electron/services/relayAddress'
import { TransferLink } from '../electron/services/transferLink'
import { Relay } from '../electron/services/relay'
import { qrPath } from '../src/shared/qr'

test('跨网地址按完整事件解析，兼容分段、粘包、旧横幅和服务端地址轮换',()=>{
  const parser=new RelayEvents(),events:RelayEvent[]=[]
  const send=(part:string)=>parser.feed(part,event=>events.push(event))
  send('{"type":"tunnel.registered","subject":"abc')
  assert.equal(events.length,0)
  send('d.app.lhr.life"}\r\n'+'█'.repeat(40000)+'\n{"type":"tunnel.throttled"}\n')
  send('{"type":"rotated","data":{"address":"https://newabc.lhr.life/"}}\n')
  send('abc tunneled with tls termination, https://\u001b[32m123abc.lhr.life\u001b[0m\n'+'#'.repeat(22000)+'\n')
  send('{"type":"error"}\n')
  assert.deepEqual(events,[{address:'https://abcd.app.lhr.life'},{busy:true},{address:'https://newabc.lhr.life'},
    {address:'https://123abc.lhr.life'},{refused:true}])
  for (const link of ['http://hostname.lhr.life','a.lhr.life.evil.com','https://example.lhr.life/#bad',
                       'https://admin.localhost.run','https://user@abcd.lhr.life','x'.repeat(45)+'.lhr.life','127.0.0.1',''])
    assert.equal(publicAddress(link),undefined)
  assert.ok(qrPath(publicAddress('x'.repeat(44)+'.lhr.life')!+'/#'+'K'.repeat(43)).length>2000)
  assert.match(sshProblem('Could not resolve hostname localhost.run'),/解析/)
  assert.match(sshProblem('Host key verification failed'),/身份验证/)
})

test('临时失败可恢复，掉线可自动续接，关闭后忽略旧隧道回调',async t=>{
  const callbacks:{close:()=>void;update:(e:RelayEvent)=>void}[]=[]
  t.mock.method(Relay.prototype,'connect',async (port:number,close:()=>void,update:(e:RelayEvent)=>void)=>{
    assert.equal(port,23333)
    callbacks.push({close,update})
    if(callbacks.length<3)throw Error('连接暂不可用')
    return 'https://test'+callbacks.length+'.lhr.life'
  })
  const events:string[]=[]
  const link=new TransferLink(23333,{address:url=>events.push(url),failed:msg=>events.push(msg)},()=>new Relay(),1)
  t.after(()=>link.close())
  await link.open()
  assert.equal(link.attempt,3)
  assert.equal(link.state,'ready')
  callbacks[2].update({address:'https://fresh.lhr.life',busy:true})
  assert.equal(link.congested,true)
  callbacks[2].close()
  assert.equal(link.state,'connecting')
  await Promise.resolve()
  assert.equal(link.state,'ready')
  assert.equal(link.congested,false)
  callbacks[2].close()
  link.close()
  callbacks[3].update({address:'https://stale.lhr.life'})
  callbacks[3].close()
  assert.equal(link.state,'offline')
  assert.deepEqual(events,['https://test3.lhr.life','https://fresh.lhr.life','https://test4.lhr.life'])
})
test('正在等待二维码时可取消，旧请求不能改写下一次的状态',async t=>{
  let resolve!:(url:string)=>void,attempts=0
  t.mock.method(Relay.prototype,'connect',async()=>{
    if(++attempts===1)return new Promise<string>(r=>{resolve=r})
    return 'https://second.lhr.life'
  })
  const events:string[]=[]
  const link=new TransferLink(9999,{address:url=>events.push(url),failed:msg=>events.push(msg)},()=>new Relay(),1)
  const pending=link.open()
  link.close()
  await link.open()
  resolve('https://oldqr.lhr.life')
  await pending
  assert.deepEqual(events,['https://second.lhr.life'])
  link.close()
})

test('重试有上限，主机密钥不匹配时立即终止，不降低验证要求',async t=>{
  let fatal=false,attempts=0
  t.mock.method(Relay.prototype,'connect',async()=>{attempts++;throw Error(fatal?'中转站身份验证失败':'失败')})
  const events:string[]=[]
  const link=new TransferLink(9999,{address:url=>events.push(url),failed:msg=>events.push(msg)},()=>new Relay(),1)
  await link.open()
  assert.equal(attempts,3)
  assert.equal(link.state,'offline')
  fatal=true
  await link.open()
  assert.equal(attempts,4)
  assert.deepEqual(events,['失败','中转站身份验证失败'])
  link.close()
})
