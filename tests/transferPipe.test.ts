import { test, type TestContext } from 'node:test'
import { gzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Transfer } from '../electron/services/transfer'
import { Relay, seal, unseal } from '../electron/services/relay'
import { exchange, readTicket, type Ticket } from '../electron/services/transferPipe'

const ticket=()=>randomBytes(24).toString('hex')
async function setup(t:TestContext) {
  const dir=await mkdtemp(join(tmpdir(),'until-pipe-'))
  const session=new Transfer(dir,await readFile('electron/phone.html','utf8'))
  t.after(async()=>{session.stop();await rm(dir,{force:true,recursive:true})})
  t.mock.method(Relay.prototype,'connect',async(port:number)=>'https://127.0.0.1:'+port)
  await session.start('remote')
  const {address,key}=session.state()
  const auth=createHash('sha256').update(key).digest('hex')
  const root=address.replace('https:','http:')
  const headers={'x-key':auth}
  const get=(path:string)=>fetch(root+path,{headers})
  const post=(path:string,body:Buffer,extra={})=>fetch(root+path,{method:'POST',headers:{...headers,...extra},body:new Uint8Array(body)})
  const pipe=(data:Ticket)=>post('/pipe',seal(key,'pipe',JSON.stringify(data)))
  const sync=async(version:number)=>{
    const text=await (await get('/sync/'+version)).text()
    return JSON.parse(unseal(key,'sync',Buffer.from(text,'base64')).toString())
  }
  return {session,dir,key,root,post,pipe,get,sync}
}

test('跨网手机页支持压缩，密钥不会写入网页，列表无变化时只传版本，换地址保留队列',async t=>{
  const {session,dir,key,root,sync}=await setup(t)
  for(const fmt of ['gzip','br','identity']){
    const response=await fetch(root+'/',{headers:{'Accept-Encoding':fmt}})
    const page=await response.text()
    assert.equal(response.headers.get('content-encoding'),fmt==='identity'?null:fmt)
    assert.match(response.headers.get('content-security-policy')||'',/connect-src 'self' https:\/\/ppng\.io;/)
    assert.ok(!page.includes(key))
    assert.ok(page.includes('const remote=true'))
    assert.equal(page.includes('const remote=false'),false)
    assert.doesNotThrow(()=>new Function(page.split('<script>')[1].split('</script>')[0]))
  }
  assert.equal((await fetch(root+'/sync/-1')).status,401)
  const init=await sync(-1)
  assert.deepEqual(init.files,[])
  assert.equal((await sync(init.version)).files,undefined)
  await writeFile(join(dir,'source.txt'),'example')
  await session.add([join(dir,'source.txt')])
  const current=await sync(init.version)
  assert.equal(current.files[0].name,'source.txt')
  assert.equal(current.files[0].path,undefined)
  await session.renew()
  assert.equal(session.state().key,key)
  assert.equal(session.state().outgoing.length,1)
  assert.equal((await sync(current.version)).files,undefined)
  session.remove(current.files[0].id)
  assert.deepEqual((await sync(current.version)).files,[])
})

test('中转只处理认证过的密文，不允许自定义目标，双向可用，丢回执重试不重复写文件',async t=>{
  const {session,dir,key,post,pipe,sync}=await setup(t)
  const id=randomBytes(16).toString('hex')
  const file=randomBytes(131072),data=seal(key,'upload:'+id,file)
  const name=seal(key,'name:'+id,encodeURIComponent('测试文档.bin')).toString('base64')
  const up={ticket:ticket(),path:'/put',id,name,size:data.length}
  const requests:string[]=[]
  session.pipeFetch=async (url,options)=>{
    requests.push(url)
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'error')
    return new Response(new Uint8Array(data))
  }
  assert.equal((await post('/pipe',randomBytes(64))).status,400)
  assert.equal((await pipe({...up,ticket:'https://untrusted.invalid/route'})).status,400)
  assert.equal((await pipe({...up,path:'/pair'})).status,400)
  assert.equal((await pipe({...up,size:21*1024*1024})).status,400)
  assert.equal((await pipe({...up,size:1})).status,400)
  const result=await pipe(up)
  assert.equal(result.status,200)
  const receipt=await result.text()
  const actual=unseal(key,'saved:'+id,Buffer.from(receipt,'base64')).toString()
  assert.equal(actual,'测试文档.bin')
  assert.deepEqual(await readFile(join(dir,actual)),file)
  assert.equal((await pipe(up)).status,409)
  assert.equal(await (await pipe({...up,ticket:ticket()})).text(),receipt)
  assert.equal(await (await post('/put',data,{'X-Id':id,'X-Name':name})).text(),receipt)
  assert.deepEqual(await readdir(dir),[actual])
  assert.deepEqual(requests,['https://ppng.io/'+up.ticket])
  await session.add([join(dir,actual)])
  const f=(await sync(-1)).files[0]
  const down={ticket:ticket(),path:'/f/'+f.id,size:f.size+28}
  let payload=Buffer.alloc(0)
  session.pipeFetch=async (url,options)=>{
    assert.equal(url,'https://ppng.io/'+down.ticket)
    assert.equal(options.method,'POST')
    payload=Buffer.from(options.body as Uint8Array)
    return new Response('OK')
  }
  assert.equal((await pipe(down)).status,200)
  assert.deepEqual(unseal(key,'file:'+f.id,payload),file)
  assert.equal(session.state().outgoing[0].sent,true)
  assert.equal(session.state().via,'pipe')
  assert.equal(session.state().active,0)
  session.remove(f.id)
  assert.equal((await pipe({...down,ticket:ticket()})).status,404)
})

test('中转异常时清理临时状态，沿用相同的上传 ID 可换线路重试',async t=>{
  const {session,dir,key,post,pipe,sync}=await setup(t)
  const id=randomBytes(16).toString('hex')
  const data=seal(key,'upload:'+id,'payload'),name=seal(key,'name:'+id,'safe.txt').toString('base64')
  const info={ticket:ticket(),path:'/put',size:data.length,id,name}
  session.pipeFetch=async()=>new Response(new Uint8Array(data.length))
  assert.equal((await pipe(info)).status,400)
  session.pipeFetch=async()=>new Response(new Uint8Array(data.length+1))
  assert.equal((await pipe({...info,ticket:ticket()})).status,503)
  assert.equal((await sync(-1)).pipe,false)
  assert.equal(session.state().active,0)
  assert.deepEqual(await readdir(dir),[])
  assert.equal((await post('/put',data,{'x-name':name,'x-id':id})).status,200)
  assert.equal(await readFile(join(dir,'safe.txt'),'utf8'),'payload')
})

test('手机取消、桌面停止都会终止等待中的中转，不占用后续传输',async t=>{
  const {session,dir,key,post,pipe}=await setup(t)
  const id=randomBytes(16).toString('hex')
  const name=seal(key,'name:'+id,'file.txt').toString('base64')
  for(const stop of [false,true]){
    let ready!:()=>void
    const started=new Promise<void>(r=>ready=r)
    const transfer={ticket:ticket(),path:'/put',id,name,size:512}
    let aborted=false
    session.pipeFetch=async(_,opts)=>new Promise<Response>((resolve,reject)=>{
      opts.signal?.addEventListener('abort',()=>{aborted=true;reject(Error('cancelled'))},{once:true})
      ready()
    })
    const result=pipe(transfer).catch(()=>null)
    await started
    assert.equal(session.state().active,1)
    await assert.rejects(session.renew(),/正在传输/)
    if(stop)session.stop()
    else await post('/cancel-pipe',Buffer.alloc(0),{'x-ticket':transfer.ticket})
    const response=await result
    assert.ok(!response || response.status!==200)
    assert.ok(aborted)
    assert.equal(session.state().active,0)
    assert.deepEqual(await readdir(dir),[])
  }
})

test('无损压缩的原始字节数经过认证，解压上限与接收配额按原始大小检查',async t=>{
  const {session,dir,key,pipe,post}=await setup(t)
  const data=Buffer.from('UTF-8 测试行\n'.repeat(20000))
  const packed=gzipSync(data)
  const id=randomBytes(16).toString('hex')
  const name=seal(key,'name:'+id,'notes.txt').toString('base64')
  const encode=(length:number)=>seal(key,'upload:'+id+':gzip:'+length,packed)
  // Forged length, truncated output cap and an impossible decompressed size.
  const body=encode(data.length)
  const info={ticket:ticket(),path:'/put',id,name,size:body.length,original:data.length}
  session.pipeFetch=async()=>new Response(new Uint8Array(body))
  assert.equal((await pipe({...info,original:data.length+2})).status,400)
  assert.equal((await pipe({...info,ticket:ticket(),original:21*1024*1024})).status,400)
  const small=encode(4096)
  const result=await post('/put',small,{'x-name':name,'x-id':id,'x-original':'4096'})
  assert.equal(result.status,400)
  assert.deepEqual(await readdir(dir),[])
  assert.equal((await pipe({...info,ticket:ticket()})).status,200)
  assert.equal(session.state().incoming[0].size,data.length)
  assert.deepEqual(await readFile(join(dir,'notes.txt')),data)
})

test('长传输分段查询回执，已完成的请求不会重新取文件',async t=>{
  const {session,dir,key,pipe,post}=await setup(t)
  const id=randomBytes(16).toString('hex'),name=seal(key,'name:'+id,'ok.txt').toString('base64')
  const bytes=seal(key,'upload:'+id,'OK')
  const info={ticket:ticket(),path:'/put',id,name,size:bytes.length}
  let calls=0,finish!:()=>void
  session.pipeFetch=async()=>{calls++;await new Promise<void>(resolve=>{finish=resolve});return new Response(new Uint8Array(bytes))}
  const check=()=>post('/pipe-status',seal(key,'pipe',JSON.stringify(info)))
  assert.equal((await check()).status,410)
  const set=globalThis.setTimeout
  const mock=t.mock.method(globalThis,'setTimeout',(fn:(...args:any[])=>void,ms:number,...args:any[])=>set(fn,ms===10000?50:ms,...args))
  const initial=await pipe(info)
  assert.equal(initial.status,202)
  assert.equal((await check()).status,202)
  assert.equal(session.state().active,1)
  mock.mock.restore()
  finish()
  const saved=await check()
  assert.equal(saved.status,200)
  assert.equal(await saved.text(),await (await check()).text())
  assert.equal(calls,1)
  assert.deepEqual(await readdir(dir),['ok.txt'])
  assert.equal(session.state().active,0)
})

test('中转下载按声明大小限流，拒绝缺失、过多或数据不完整的响应',async()=>{
  const file={ticket:ticket(),path:'/f/'+'a'.repeat(22),size:128}
  const cancel=new AbortController()
  for(const n of [1,129]){
    await assert.rejects(exchange(async()=>new Response(new Uint8Array(n)),file,cancel.signal))
  }
  await assert.rejects(exchange(async()=>new Response(null),file,cancel.signal))
  await assert.rejects(exchange(async()=>new Response('OK'),file,cancel.signal,Buffer.alloc(4)))
  const secret=randomBytes(32).toString('base64url')
  assert.throws(()=>readTicket(secret,seal(secret,'list',JSON.stringify(file))))
  cancel.abort()
  await assert.rejects(exchange(async()=>new Response(''),file,cancel.signal))
})
