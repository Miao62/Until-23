import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readAgyQuota } from '../electron/services/agyQuota'
import { cliEnv } from '../electron/services/proxyHelper'
import { QuotaService } from '../electron/services/quotaService'
import { studioDefaults } from '../src/shared/studio'

function usage() {
  return { code: 0, err: '', out: JSON.stringify({
    status: 'SUCCESS', command: { data: { groups: ['gemini', '3p'].map((id, i) => ({
      buckets: ['5h', 'weekly'].map((window, j) => ({
        id: id + '-' + window, window, remaining_fraction: [[0.995, 0], [1, 0.25]][i][j]
      }))
    })) } }
  }) }
}
const fail = (err: string) => ({ code: 1, out: '', err })

test('额度查询不依赖 Windows 凭据名称或 OAuth 探测，保持非交互模式', async () => {
  const old = process.env.HTTPS_PROXY
  try {
    process.env.HTTPS_PROXY = 'http://127.0.0.1:1'
    const env = await cliEnv('usage')
    assert.equal(env.CI, '1')
    assert.equal(env.ANTIGRAVITY_REMOTE_OOB_AUTH, '1')
    assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:1/')
    const rows = await readAgyQuota(async args => {
      assert.deepEqual(args, ['usage', '--json'])
      return usage()
    }, new AbortController().signal)
    assert.deepEqual(rows.map(r => [r.five?.percent, r.week?.percent]), [[99.5, 0], [100, 25]])
  } finally {
    if (old === undefined) delete process.env.HTTPS_PROXY
    else process.env.HTTPS_PROXY = old
  }
})

test('明确不支持 usage 的旧客户端回退到 /usage', async () => {
  const calls: string[][] = []
  const rows = await readAgyQuota(async args => {
    calls.push(args)
    return calls.length === 1 ? fail('unknown command "usage"') : usage()
  }, new AbortController().signal)
  assert.equal(rows[1].week?.percent, 25)
  assert.deepEqual(calls, [['usage', '--json'], ['-p', '/usage', '--output-format', 'json']])
})

test('只有明确的登录错误提示授权，限流、异常响应与空数据不误报且不暴露原文', async () => {
  for (const [response, expected] of [
    [fail('login required https://invalid.example/private'), /需要登录/],
    [fail('429 too many requests'), /限制了查询频率/],
    [fail('unexpected exit'), /未返回可识别/],
    [{ code: 0, err: '', out: '{"status":"SUCCESS","command":{"data":{"groups":[]}}}' }, /未返回可识别/],
    [{ code: 0, err: '', out: '<html>' }, /未返回可识别/]
  ] as const) {
    let queries = 0
    await assert.rejects(readAgyQuota(async () => { queries++; return response }, new AbortController().signal), (e: Error) => {
      assert.match(e.message, expected)
      assert.doesNotMatch(e.message, /private|invalid\.example/)
      return true
    })
    assert.equal(queries, 1)
  }
})

test('短暂的连接中断只重试一次，成功后恢复双模型读数', async () => {
  let attempts = 0
  const rows = await readAgyQuota(async () => ++attempts === 1 ? fail('ECONNRESET') : usage(), new AbortController().signal)
  assert.equal(attempts, 2)
  assert.equal(rows[0].week?.percent, 0)
  assert.equal(rows[1].five?.percent, 100)
})

test('退出时取消重试，不再调用 agy', async () => {
  const stop = new AbortController()
  let calls = 0
  const task = readAgyQuota(async () => { calls++; return fail('ENOTFOUND') }, stop.signal)
  await new Promise(resolve => setImmediate(resolve))
  stop.abort()
  await assert.rejects(task, { name: 'AbortError' })
  assert.equal(calls, 1)
})

test('未找到 agy 时仍独立读取 Codex，重复刷新只触发一次', async () => {
  let calls = 0
  const quota = new QuotaService(() => ({...studioDefaults, aiEnabled: true}), async () => ({ agy: '', codex: '' }), () => {}, {
    reading: { week: { percent: 57, disabled: false } },
    refresh: async () => { calls++ }
  })
  try {
    await Promise.all([quota.refresh(), quota.refresh()])
    assert.equal(calls, 1)
    assert.match(quota.state.rows[0].error!, /找不到 agy/)
    assert.equal(quota.state.rows[2].week?.percent, 57)
  } finally {
    quota.stop()
  }
})
