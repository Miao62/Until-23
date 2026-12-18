import { setTimeout as wait } from 'node:timers/promises'
import { parseAgy } from '../../src/shared/parsers'
import type { Reading } from '../../src/shared/studio'

type UsageResult = { out: string; err: string; code: number }
type Query = (args: string[]) => Promise<UsageResult>

// Never display CLI output directly. It may include an account or a sign-in URL.
const signIn = /not (?:logged|signed) in|please (?:log|sign) in|(?:login|auth(?:entication)?)[ _-]required|unauthenticated|invalid_grant|未登录|请先登录/i
const offline = /ENOTFOUND|ECONN(?:RESET|REFUSED)|ETIMEDOUT|EAI_AGAIN|timed? ?out|deadline exceeded|network is unreachable|no such host|proxyconnect|connection (?:reset|refused)|TLS handshake|网络连接失败|超时/i
const unavailable = 'Antigravity 未返回可识别的额度，请稍后刷新'

function decode(result: UsageResult): Reading[] {
  let rows: Reading[] | undefined
  if (result.code === 0) {
    try { rows = parseAgy(result.out) } catch { /* classify the failure below */ }
    if (rows?.some(row => row.five || row.week)) return rows
  }
  const detail = result.err + '\n' + result.out
  if (offline.test(detail)) throw Error('Antigravity 连接失败，请检查网络或代理')
  if (signIn.test(detail)) throw Error('Antigravity CLI 需要登录，请检查客户端授权')
  if (/too many requests|rate limit exceeded|resource_exhausted|\b429\b/i.test(detail)) {
    throw Error('Antigravity 暂时限制了查询频率，请稍后刷新')
  }
  throw Error(unavailable)
}

export async function readAgyQuota(query: Query, signal: AbortSignal): Promise<Reading[]> {
  // Only fall back for clients which explicitly reject the usage subcommand.
  let args = ['usage', '--json']
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    let result = await query(args)
    signal.throwIfAborted()
    if (attempt === 0 && result.code !== 0 &&
        /(?:unknown|unrecognized|invalid) (?:sub)?command[ :]+["']?usage\b|(?:unknown flag|flag provided but not defined):?\s*--?json\b/i.test(result.err + '\n' + result.out)) {
      args = ['-p', '/usage', '--output-format', 'json']
      result = await query(args)
      signal.throwIfAborted()
    }
    if (attempt === 0 && result.code !== 0 && offline.test(result.err + '\n' + result.out)) {
      await wait(1200, undefined, { signal })
      continue
    }
    return decode(result)
  }
}
