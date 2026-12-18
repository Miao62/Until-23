import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pipeClient, proxyOptions } from '../electron/services/pipeClient'
import { pipeOrigin } from '../electron/services/transferPipe'

test('中转遵循系统代理，旧运行时和不支持的代理交回 Chromium 处理',()=>{
  assert.deepEqual(proxyOptions('DIRECT','22.12.0'),{keepAlive:false})
  assert.deepEqual(proxyOptions('PROXY 127.0.0.1:7890; DIRECT','24.5.0'),
    {keepAlive:false,proxyEnv:{HTTPS_PROXY:'http://127.0.0.1:7890'}})
  assert.deepEqual(proxyOptions('HTTPS [::1]:8443','22.21.0'),
    {keepAlive:false,proxyEnv:{HTTPS_PROXY:'https://[::1]:8443'}})
  for(const route of ['SOCKS5 127.0.0.1:7890','PROXY 127.0.0.1:65536','PROXY name@127.0.0.1:7890',''])
    assert.equal(proxyOptions(route,'24.5.0'),undefined)
  assert.equal(proxyOptions('PROXY 127.0.0.1:7890','22.20.0'),undefined)
})

test('仅允许本次中转的 HTTPS 地址，取消后不会发送数据',async()=>{
  const calls:string[]=[]
  const client=pipeClient(async()=>'SOCKS5 127.0.0.1:7890',async(url,init)=>{
    calls.push(url)
    return new Response(init.body||'received')
  })
  const url=pipeOrigin+'/'+'a'.repeat(48)
  const options={method:'POST',signal:new AbortController().signal,body:new Uint8Array([0,1,2])}
  const answer=await client(url,options)
  assert.deepEqual(new Uint8Array(await answer.arrayBuffer()),options.body)
  await client(url,{})
  for(const invalid of [url+'/other',url+'?k=test',url.replace('https:','http:'),url.replace('.io/','.io.invalid/')])
    await assert.rejects(client(invalid,options))
  assert.deepEqual(calls,[url,url])
  const direct=pipeClient(async()=>'DIRECT',async()=>{throw Error('unexpected')})
  await assert.rejects(direct(url,{...options,signal:AbortSignal.abort()}),{name:'AbortError'})
})
