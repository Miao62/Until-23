import test from 'node:test'
import assert from 'node:assert/strict'
import {
  accountKeyFromMeta,
  activeCodexReading,
  emptyCodexAccountsState,
  chooseActiveAccountId,
  decodeJwtPayload,
  formatAccountReset,
  formatExpiryDate,
  parseCodexAuthMeta,
  sortCodexProfiles
} from '../src/shared/codexAccounts'
import { formatCodexPlan, parseCodex, resolveCodexPlan } from '../src/shared/parsers'
import { summary } from '../src/shared/studio'

test('Pro 100 无独立 5h 时按五个窗口计数，Plus 缺读和真实 5h 仍按六个窗口', () => {
  const limit={percent:60,disabled:false}, pair={five:limit,week:limit}
  const pro={plan:'Pro 100',week:limit}
  const count=(row:typeof pro & {five?:typeof limit,error?:string})=>{
    const r=summary([pair,pair,row],Date.now())
    return [r.count,r.expected]
  }
  assert.deepEqual(count(pro),[5,5])
  assert.deepEqual(count({...pro,error:'offline'}),[4,5])
  assert.deepEqual(count({...pro,plan:'Plus'}),[5,6])
  assert.deepEqual(count({...pro,five:limit}),[6,6])
})

test('Pro 100 兼容旧缓存和两种额度字段，保留明确套餐，不从窗口数猜档位', () => {
  for (const plan of ['prolite','Prolite','pro_lite','pro-lite','pro100','Pro 100']) {
    assert.equal(formatCodexPlan(plan), 'Pro 100')
  }
  const week={usedPercent:35,windowDurationMins:10080,resetsAt:1893456000}
  const row=parseCodex({rateLimitsByLimitId:{codex:{primary:week,planType:'prolite'}}})
  assert.equal(row.plan,'Pro 100')
  assert.equal(row.week?.percent,65)
  assert.equal(row.five,undefined)
  assert.equal(parseCodex({rateLimits:{secondary:week,plan_type:'plus'}}).plan,'Plus')
  assert.equal(parseCodex({rateLimits:{primary:week}}).plan,undefined)
  assert.equal(parseCodex({rateLimitsByLimitId:{codex:{primary:week}},rateLimits:{planType:'prolite'}}).plan,'Pro 100')
  assert.equal(resolveCodexPlan('pro','prolite'),'Pro 100')
  assert.equal(resolveCodexPlan('prolite','plus'),'Pro 100')
  assert.equal(resolveCodexPlan('plus','prolite'),'Plus')
  assert.equal(resolveCodexPlan('unknown','Prolite'),'Pro 100')
  assert.equal(formatCodexPlan('pro'),'Pro')
  assert.equal(formatCodexPlan('self_serve_business_prolite'),undefined)
  assert.equal(formatCodexPlan('someone@example.com'),undefined)
})

test('旧登录信息只在同一账号内补充 Pro 100，切换时套餐跟随余量', () => {
  const sample=(id:string)=>makeJwt({'https://api.openai.com/auth':{
    chatgpt_account_id:id,chatgpt_plan_type:'prolite'
  }})
  const readMeta=(id:string)=>parseCodexAuthMeta(JSON.stringify({tokens:{
    id_token:makeJwt({'https://api.openai.com/auth':{chatgpt_account_id:'one'}}),
    access_token:sample(id)
  }}))
  assert.equal(readMeta('one')?.plan,'Pro 100')
  assert.equal(readMeta('two')?.plan,undefined)
  const state=emptyCodexAccountsState()
  state.accounts=['Pro 100','Plus'].map((plan,i)=>({
    id:String(i),plan,active:i===0,email:'',displayName:'',week:{disabled:false,percent:65-i}
  }))
  for(const id of ['0','1']){
    state.activeId=id
    state.accounts.reverse()
    const current=activeCodexReading(state)
    assert.deepEqual([current.plan,current.week?.percent],id==='0'?['Pro 100',65]:['Plus',64])
  }
})

test('当前账号五小时和周额度使用同一份读数，排序变化不影响选择', () => {
  const state = emptyCodexAccountsState()
  const first = {id:'a', active:false, email:'a@example.com', displayName:'A', five:{disabled:false,percent:81},at:100}
  const second = {id:'b', active:true, email:'b@example.com', displayName:'B', five:{disabled:false,percent:0}, week:{disabled:false,percent:42,reset:9000},at:200}
  state.accounts = [first,second]
  state.activeId = 'b'
  const r = activeCodexReading(state)
  assert.equal(r.five,second.five)
  assert.equal(r.week,second.week)
  assert.equal(r.at,200)
  assert.ok(!('email' in r))
  state.accounts.reverse()
  assert.deepEqual(activeCodexReading(state),r)
  state.activeId = 'a'
  assert.equal(activeCodexReading(state).week,undefined)
  assert.equal(activeCodexReading(state).at,100)
})

test('查询失败保留同账号历史时间和错误，未知账号不借用其他额度', () => {
  const state = emptyCodexAccountsState()
  state.accounts = [{id:'one',active:true,email:'one@example.com',displayName:'A',week:{disabled:false, percent:44},at:100,error:'offline'}]
  state.activeId='one'
  const r=activeCodexReading(state)
  assert.equal(r.error,'offline')
  assert.equal(r.week?.percent,44)
  assert.equal(r.at,100)
  state.activeId='missing'
  assert.deepEqual(activeCodexReading(state,{at:20}),{})
  state.activeId=''
  assert.deepEqual(activeCodexReading(state,{at:30}),{at:30})
})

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
