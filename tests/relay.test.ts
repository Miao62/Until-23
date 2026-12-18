import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, webcrypto } from 'node:crypto'
import { seal, unseal } from '../electron/services/relay'
import { matrix } from '../src/shared/qr'

test('WebCrypto 能解开电脑发出的密文，错误方向、密钥与篡改均被拒绝', async () => {
  const raw=randomBytes(32), key=raw.toString('base64url')
  const aes=await webcrypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt'])
  const file=randomBytes(65537)
  const encrypted=seal(key,'file:test',file)
  const iv=encrypted.subarray(0,12)
  const plain=await webcrypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:Buffer.from('file:test')},aes,encrypted.subarray(12))
  assert.deepEqual(Buffer.from(plain),file)
  const nonce=randomBytes(12)
  const upload=await webcrypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:Buffer.from('upload:test')},aes,file)
  assert.deepEqual(unseal(key,'upload:test',Buffer.concat([nonce,Buffer.from(upload)])),file)
  assert.throws(()=>unseal(key,'list',encrypted))
  assert.throws(()=>unseal(randomBytes(32).toString('base64url'),'file:test',encrypted))
  encrypted[32]^=1
  assert.throws(()=>unseal(key,'file:test',encrypted))
  const qr=matrix('https://example12345.app.lhr.life/#'+key,0)
  assert.equal(qr.length,37)
  assert.ok(qr.every(row=>row.every(v=>v===0||v===1)))
})
