import test from 'node:test'
import assert from 'node:assert/strict'
import {
  accountKeyFromMeta,
  chooseActiveAccountId,
  decodeJwtPayload,
  formatAccountReset,
  formatExpiryDate,
  parseCodexAuthMeta,
  sortCodexProfiles
} from '../src/shared/codexAccounts'

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.signature`
}

test('parseCodexAuthMeta 解析 Codex JWT 元信息且不泄露原始 token', () => {
  const idToken = makeJwt({
    email: 'alice@example.com',
    'https://api.openai.com/auth': {
      chatgpt_account_id: 'acc-1234-5678',
      chatgpt_user_id: 'user-999',
      chatgpt_plan_type: 'plus',
      chatgpt_subscription_active_until: '2027-01-08T10:22:00Z'
    }
  })
  const raw = JSON.stringify({
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: {
      id_token: idToken,
      access_token: 'secret-access-token',
      refresh_token: 'secret-refresh-token',
      account_id: 'acc-1234-5678'
    },
    last_refresh: '2026-12-08T13:00:00Z'
  })

  const meta = parseCodexAuthMeta(raw)
  assert.ok(meta)
  assert.equal(meta.email, 'alice@example.com')
  assert.equal(meta.accountId, 'acc-1234-5678')
  assert.equal(meta.userId, 'user-999')
  assert.equal(meta.plan, 'Plus')
  assert.equal(meta.activeUntil, '2027-01-08T10:22:00Z')
  assert.equal(meta.lastRefresh, '2026-12-08T13:00:00Z')
  assert.equal(meta.authMode, 'chatgpt')

  // Security invariant: raw tokens must never be returned in safe metadata
  const serialized = JSON.stringify(meta)
  assert.equal(serialized.includes('secret-access-token'), false)
  assert.equal(serialized.includes('secret-refresh-token'), false)
  assert.equal(serialized.includes(idToken), false)
})

test('parseCodexAuthMeta 支持从 access_token 回退提取邮箱与非法 JSON 容错', () => {
  const accessToken = makeJwt({
    'https://api.openai.com/profile': { email: 'bob@example.com' },
    'https://api.openai.com/auth': { chatgpt_account_id: 'acc-bob', chatgpt_plan_type: 'pro' }
  })
  const meta = parseCodexAuthMeta(JSON.stringify({ tokens: { access_token: accessToken } }))
  assert.ok(meta)
  assert.equal(meta.email, 'bob@example.com')
  assert.equal(meta.accountId, 'acc-bob')
  assert.equal(meta.plan, 'Pro')

  assert.equal(parseCodexAuthMeta('{invalid json'), null)
  assert.equal(parseCodexAuthMeta('{}'), null)
  assert.equal(decodeJwtPayload('not-a-jwt'), undefined)
})

test('chooseActiveAccountId 与时间格式化行为准确', () => {
  const accounts = [
    { id: 'p1', accountId: 'ACC-ONE', email: 'one@example.com' },
    { id: 'p2', accountId: 'ACC-TWO', email: 'two@example.com' }
  ]

  assert.equal(chooseActiveAccountId(accounts, { accountId: 'acc-two', email: 'other@example.com' }), 'p2')
  assert.equal(chooseActiveAccountId(accounts, { email: 'ONE@EXAMPLE.COM' }), 'p1')
  assert.equal(chooseActiveAccountId(accounts, null), '')
  assert.equal(accountKeyFromMeta({ accountId: 'ACC-ONE', email: 'one@example.com' }), 'acc:acc-one')
  assert.equal(accountKeyFromMeta({ email: 'One@Example.com' }), 'mail:one@example.com')

  assert.equal(formatExpiryDate('2027-01-08T10:22:00Z'), '2027-01-08')
  assert.equal(formatExpiryDate('invalid'), '')

  const now = new Date(2026, 11, 8, 22, 0, 0).getTime()
  const in3h = now + 3 * 3600_000
  const in4d = now + 4 * 86_400_000
  assert.match(formatAccountReset({ percent: 80, disabled: false, reset: in3h }, now), /^\d{2}:\d{2}$/)
  assert.match(formatAccountReset({ percent: 80, disabled: false, reset: in4d }, now), /^\d{1,2}\/\d{1,2}$/)
  assert.equal(formatAccountReset({ percent: 100, disabled: false }, now), '')
  assert.equal(formatAccountReset({ percent: 0, disabled: true }, now), '')

  const sorted = sortCodexProfiles([
    { email: 'second@example.com', addedAt: 20 },
    { email: 'first@example.com', addedAt: 5 },
    { email: 'third@example.com', addedAt: 30 }
  ])
  assert.deepEqual(sorted.map(x => x.email), [
    'first@example.com',
    'second@example.com',
    'third@example.com'
  ])
})
