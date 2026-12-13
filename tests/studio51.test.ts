import { test } from 'node:test'
import assert from 'node:assert/strict'
import { serialize } from 'node:v8'
import { defaults, emptyData, type Snapshot } from '../src/shared/model'
import { captureReview, defaultSections } from '../src/shared/review'
import { mergeUpdate, observeState, selectUpdate, type Update } from '../src/shared/updates'

function sample(revision: number): Snapshot {
  const studio = {
    mode: 'studio', tab: 'today', navigation: 0,
    clip: { note: 'x'.repeat(50000) }, telemetry: { current: null }, search: { items: [] }
  } as unknown as Snapshot['studio']
  return { revision, studio, data: emptyData(), platform: 'win32', version: '5.1.0', mini: false }
}

test('高频更新不传剪贴板，不替换快搜结果，旧包无效', () => {
  const start = sample(1)
  const diff = selectUpdate(sample(2), new Set(['telemetry']))
  assert.deepEqual(Object.keys(diff.studio!), ['telemetry'])
  assert.ok(serialize(diff).length < 200)
  const next = mergeUpdate(start, diff)
  assert.equal(next.studio.search, start.studio.search)
  assert.equal(next.studio.clip, start.studio.clip)
  assert.equal(next.data, start.data)
  assert.equal(mergeUpdate(next, { revision: 1, mini: true }), next)
})

test('合并隐藏期间的窗口、目标与行情变化', () => {
  const full = sample(6)
  full.mini = true
  full.studio.navigation++
  full.studio.tab = 'market'
  full.data.settings.pinned = true
  const diff = selectUpdate(full, new Set(['window', 'data', 'market']))
  assert.deepEqual(Object.keys(diff.studio!).sort(), ['market', 'mode', 'navigation', 'tab'])
  const next = mergeUpdate(sample(2), diff)
  assert.equal(next.studio.tab, 'market')
  assert.equal(next.mini, true)
  assert.equal(next.data.settings.pinned, true)
})

test('订阅先于初始化读取，缺失版本时重读，取消订阅后不再更新', async () => {
  let send!: (update: Update) => void
  let resolve!: (s: Snapshot) => void
  let detached = false
  const received: Snapshot[] = []
  const stop = observeState({
    subscribe: fn => { send = fn; return () => { detached = true } },
    read: () => { assert.ok(send); return new Promise(r => { resolve = r }) }
  }, s => received.push(s), e => { throw e })
  send({ revision: 2, mini: true })
  resolve(sample(1))
  await Promise.resolve()
  assert.equal(received[0].mini, true)
  send({ revision: 5, mini: true })
  send({ revision: 6, fullscreen: true })
  resolve(sample(5))
  await Promise.resolve()
  assert.equal(received[1].mini, false)
  assert.equal(received[1].fullscreen, true)
  stop()
  send({ revision: 7, mini: true })
  assert.equal(detached, true)
  assert.deepEqual(received.map(s => s.revision), [2, 6])
})

test('复盘按选择导出，默认不带行情、组合、灵感，长笔记不截断', () => {
  const now = Date.now()
  const day = { wake: now - 60_000, goals: [{ id: 'x', text: '读书', done: true }],
    sessions: [{ id: 's', start: now-60_000, end: now, minutes: 1, label: '测试标签' }] }
  const note = '私密内容'.repeat(700) + '末尾'
  const r = captureReview(now, defaults, day, [], undefined, note)
  const normal = r.render(defaultSections, '')
  assert.deepEqual(defaultSections, ['goals', 'focus'])
  assert.match(normal, /读书/)
  assert.match(normal, /测试标签/)
  assert.doesNotMatch(normal, /私密内容|明日第一件事/)
  const chosen = r.render(['note'], '交稿')
  assert.ok(chosen.includes(note))
  assert.match(chosen, /明日第一件事\n交稿/)
  assert.doesNotMatch(chosen, /读书|测试标签/)
  assert.equal(r.render(defaultSections, ''), normal)
})
