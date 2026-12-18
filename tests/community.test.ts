import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Preferences } from '../electron/services/preferences'
import { CodexAccountService } from '../electron/services/codexAccountService'
import { QuotaService } from '../electron/services/quotaService'
import { members, studioDefaults, tabs, tabEnabled, tabShortcut, type Tab } from '../src/shared/studio'

test('社区版首次启动时只展示基础模块，并保留原有快捷键与圆桌模型', () => {
  const visible = (Object.keys(tabs) as Tab[]).filter(tab => tabEnabled(tab, false))
  assert.deepEqual(visible, ['today', 'market', 'system', 'search', 'clip', 'transfer', 'sky', 'drive'])
  assert.equal(tabShortcut.sky, 9)
  assert.equal(tabShortcut.drive, 8)
  assert.equal(tabShortcut.transfer, 0)
  assert.equal(new Set(Object.values(tabShortcut)).size, Object.keys(tabs).length)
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

test('关闭 AI 时不安排额度采集，也不触发客户端发现和账号刷新', async () => {
  let calls = 0
  const quota = new QuotaService(() => studioDefaults, async () => {
    calls++
    return { agy: '', codex: '' }
  }, () => { calls++ }, { reading: {}, refresh: async () => { calls++ } })
  try {
    quota.schedule()
    await quota.refresh()
    assert.equal(quota.state.next, 0)
    assert.equal(calls, 0)
  } finally {
    quota.stop()
  }
})

test('关闭 AI 时不初始化或导入 Codex 账号目录', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'until23-disabled-'))
  const accounts = new CodexAccountService(dir, async () => ({ agy: '', codex: '' }), () => {}, false)
  try {
    await accounts.refresh(true)
    assert.deepEqual(accounts.state.accounts, [])
    assert.deepEqual(readdirSync(dir), [])
  } finally {
    accounts.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
