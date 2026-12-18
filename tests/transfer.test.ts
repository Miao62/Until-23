import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { Transfer } from '../electron/services/transfer'
import { qrPath } from '../src/shared/qr'

test('手机互传：连接、双向传文件、重名保护、拒绝跨站、撤回与停止', async t => {
  const root = await mkdtemp(join(tmpdir(),'until-transfer-'))
  const dir = join(root,'inbox')
  const html = await readFile('electron/phone.html','utf8')
  const app = new Transfer(dir,html,()=>{},()=>['127.0.0.1'])
  t.after(async()=>{app.stop();await rm(root,{recursive:true,force:true})})
  await assert.rejects(app.start('0.0.0.0'))
  await app.start()
  const {address, key, pin} = app.state()
  assert.ok(qrPath(address+'/#'+key).length>2000)
  const call = (url:string, opts?: RequestInit) => fetch(address+url,opts)
  assert.equal(await (await call('/')).text(), html)
  assert.equal((await call('/list')).status,401)
  assert.equal((await call('/pair',{method:'POST',headers:{'x-code':'X'}})).status,403)
  assert.equal(await (await call('/pair',{method:'POST',headers:{'x-code':pin}})).text(),key)
  const headers = {'x-key':key}
  assert.equal((await call('/list',{headers:{...headers,origin:'https://example.invalid'}})).status,403)
  const name = '星空 #2 & 3 🌌.bin'
  const data=randomBytes(1024*1024+33)
  const put=(n:string)=>call('/put',{method:'POST',headers:{...headers,'x-name':encodeURIComponent(n)},body:new Uint8Array(data)})
  const files=await Promise.all([put(name),put(name)])
  assert.deepEqual(new Set(await Promise.all(files.map(r=>r.text()))),new Set([name,name.replace('.bin',' (1).bin')]))
  assert.deepEqual(await readFile(join(dir,name)),data)
  assert.equal(app.state().incoming.length,2)
  assert.deepEqual(await (await call('/list',{headers})).json(),[])
  const safe = await (await put('../escape.lnk')).text()
  assert.ok(!safe.includes('/') && safe.endsWith('.txt'))
  assert.equal((await readdir(root)).length,1)
  const original=join(root,name)
  await writeFile(original,data)
  await app.add([original,original])
  const list=await (await call('/list',{headers})).json() as any[]
  assert.equal(list.length,1)
  assert.equal(decodeURIComponent(list[0].name),name)
  assert.ok(!('path' in list[0]))
  const url='/f/'+list[0].id
  assert.deepEqual(Buffer.from(await (await call(url)).arrayBuffer()),data)
  await writeFile(original,'changed')
  assert.equal((await call(url)).status,409)
  app.remove(list[0].id)
  assert.equal((await call(url)).status,401)
  app.stop()
  await assert.rejects(call('/list',{headers}))
  await app.start()
  assert.notEqual(app.state().key,key)
  assert.equal((await fetch(app.state().address+'/list',{headers})).status,401)
})
