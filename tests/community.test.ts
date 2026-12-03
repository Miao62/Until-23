import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Preferences } from '../electron/services/preferences'
import { members, tabs, tabEnabled, tabShortcut, type Tab } from '../src/shared/studio'

test('社区版首次启动时只展示基础模块，并保留原有快捷键与圆桌模型', () => {
  const visible = (Object.keys(tabs) as Tab[]).filter(tab => tabEnabled(tab, false))
  assert.deepEqual(visible, ['today', 'market', 'system', 'search', 'clip', 'sky'])
  assert.equal(tabShortcut.sky, 9)
  assert.equal(tabShortcut.system, 3)
  assert.equal(tabEnabled('room', true), true)
  assert.equal(members[2].alias, 'Astra')
})

test('四项可选设置默认关闭、分别保存，重新打开时有效', () => {
  const dir = mkdtempSync(join(tmpdir(), 'until23-community-'))
  try {
    const prefs = new Preferences(dir)
    for (const key of ['aiEnabled', 'shareAiContext', 'clipboardHistory', 'everythingEnabled'] as const) {
      assert.equal(prefs.config[key], false)
    }
    prefs.patch({ everythingEnabled: true })
    const loaded = new Preferences(dir).config
    assert.equal(loaded.everythingEnabled, true)
    assert.equal(loaded.aiEnabled || loaded.shareAiContext || loaded.clipboardHistory, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
