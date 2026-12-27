import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { previewLocalFile } from '../electron/services/filePreview'

function folder(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'until23-preview-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('快搜只预览普通临时文件，不自动读取典型凭据、密钥或联接点', async t => {
  const dir = folder(t)
  for (const name of ['.env','.env.test','id_ed25519','auth.json','credentials.json','client_secret_test.json','a.pem']) {
    const file = join(dir,name)
    writeFileSync(file,'private')
    const preview = await previewLocalFile(file)
    assert.equal(preview.text,undefined)
    assert.match(preview.error!,/凭据/)
  }
  const target = join(dir,'target')
  mkdirSync(target)
  symlinkSync(target,join(dir,'link'),process.platform==='win32'?'junction':'dir')
  assert.match((await previewLocalFile(join(dir,'link'))).error!,/链接/)
  const note = join(dir,'note.md')
  writeFileSync(note,'x'.repeat(18000))
  const result = await previewLocalFile(note)
  assert.equal(result.text?.length,14*1024)
  assert.equal(result.truncated,true)
})

test('预览大文件夹时只列 24 项，明确标记数量上限', async t => {
  const dir = folder(t)
  for(let index=0; index<2050; index++)writeFileSync(join(dir,String(index)), '')
  const result = await previewLocalFile(dir)
  assert.equal(result.size,2048)
  assert.equal(result.children?.length,24)
  assert.equal(result.truncated,true)
})
