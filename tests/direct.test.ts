import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Transfer } from '../electron/services/transfer'
import { Relay, seal, unseal } from '../electron/services/relay'

test('直连协商只接受已认证邀请，断线重试沿用保存回执，关闭后拒绝旧连接',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'until-direct-'))
  t.mock.method(Relay.prototype,'connect',async (port:number)=>'https://127.0.0.1:'+port)
  const session=new Transfer(dir,'')
  t.after(async()=>{session.stop();await rm(dir,{force:true,recursive:true})})
  await session.start('remote')
  const {address,key}=session.state()
  const auth=createHash('sha256').update(key).digest('hex')
  const offer=seal(key,'offer','m=application test')
  const url=address.replace('https:','http:')+'/direct'
  let peer=''
  session.offer=(id,sdp)=>{
    assert.equal(sdp,'m=application test')
    peer=id
    session.answer(id,'test-answer')
  }
  const post=(secret:string,packet:Buffer)=>fetch(url,{method:'POST',headers:{'x-key':secret},body:new Uint8Array(packet)})
  assert.equal((await post('bad',offer)).status,401)
  assert.equal((await post(auth,randomBytes(100))).status,403)
  assert.equal(peer,'')
  const answer=await post(auth,offer)
  assert.equal(unseal(key,'answer',Buffer.from(await answer.text(),'base64')).toString(),'test-answer')
  const list=()=>session.direct(peer,{path:'/list'},new Uint8Array())
  await assert.rejects(list)
  session.peerState(peer,true)
  assert.equal(session.state().direct,true)
  await assert.rejects(session.direct(peer,{path:'/pair'},new Uint8Array()))
  const id=randomBytes(16).toString('hex')
  const name=seal(key,'name:'+id,'example.bin').toString('base64')
  const file=randomBytes(262145)
  const data=seal(key,'upload:'+id,file)
  const reply=await session.direct(peer,{path:'/put',name,id},data)
  assert.equal(reply.status,200)
  const retry=await fetch(url.replace('/direct','/put'),{method:'POST',headers:{'x-key':auth,'x-name':name,'x-id':id},body:new Uint8Array(data)})
  assert.equal(await retry.text(),reply.data.toString())
  assert.deepEqual((await readdir(dir)).filter(n=>!n.endsWith('.part')),['example.bin'])
  assert.deepEqual(await readFile(join(dir,'example.bin')),file)
  await session.add([join(dir,'example.bin')])
  const ref=JSON.parse(unseal(key,'list',Buffer.from((await list()).data.toString(),'base64')).toString())[0]
  const result=await session.direct(peer,{path:'/f/'+ref.id},new Uint8Array())
  assert.deepEqual(unseal(key,'file:'+ref.id,result.data),file)
  session.stop()
  await assert.rejects(list)
})
