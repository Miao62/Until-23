import type { Limit, Reading } from './studio'
import { resolveCodexPlan } from './parsers'

export interface CodexAccountMeta {
  accountId?: string
  userId?: string
  email?: string
  plan?: string
  activeUntil?: string
  lastRefresh?: string
  authMode?: string
}

export interface CodexAccountReading {
  id: string
  accountId?: string
  email: string
  displayName: string
  plan?: string
  activeUntil?: string
  active: boolean
  five?: Limit
  week?: Limit
  at?: number
  error?: string
}

export interface CodexAccountsState {
  accounts: CodexAccountReading[]
  activeId: string
  busy: boolean
  switchingId: string
  adding: boolean
  autoRestart: boolean
  status: string
  error: string
  updatedAt: number
}

export function emptyCodexAccountsState(): CodexAccountsState {
  return {
    accounts: [],
    activeId: '',
    busy: false,
    switchingId: '',
    adding: false,
    autoRestart: true,
    status: '',
    error: '',
    updatedAt: 0
  }
}

// Expose only quota fields to the summary and tray. Never reuse another
// account's previous values when the active account changes or has no data.
export function activeCodexReading(state: CodexAccountsState, unbound: Reading = {}): Reading {
  const account = state.accounts.find(a => a.id === state.activeId)
  if (!account) return state.activeId ? {} : unbound
  const { five, week, at, error, plan } = account
  return { five, week, at, error, plan }
}

function decodeBase64Url(segment: string): string | undefined {
  if (!segment || typeof segment !== 'string') return undefined
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/')
  const pad = normalized.length % 4
  const padded = pad ? normalized + '='.repeat(4 - pad) : normalized
  try {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(padded, 'base64').toString('utf8')
    }
    const bin = atob(padded)
    const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  } catch {
    return undefined
  }
}

export function decodeJwtPayload(token: unknown): Record<string, unknown> | undefined {
  if (typeof token !== 'string') return undefined
  const parts = token.split('.')
  if (parts.length < 2) return undefined
  const decoded = decodeBase64Url(parts[1])
  if (!decoded) return undefined
  try {
    const parsed = JSON.parse(decoded)
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

function pickString(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  return s || undefined
}

export function parseCodexAuthMeta(rawJson: string): CodexAccountMeta | null {
  if (!rawJson || typeof rawJson !== 'string') return null
  let parsed: Record<string, unknown>
  try {
    const obj = JSON.parse(rawJson)
    if (!obj || typeof obj !== 'object') return null
    parsed = obj as Record<string, unknown>
  } catch {
    return null
  }

  const tokens = parsed.tokens && typeof parsed.tokens === 'object'
    ? parsed.tokens as Record<string, unknown>
    : undefined

  const idPayload = decodeJwtPayload(tokens?.id_token)
  const accessPayload = decodeJwtPayload(tokens?.access_token)

  const idAuth = idPayload?.['https://api.openai.com/auth']
  const accessAuth = accessPayload?.['https://api.openai.com/auth']
  const accessProfile = accessPayload?.['https://api.openai.com/profile']

  const authClaim = (idAuth && typeof idAuth === 'object' ? idAuth : accessAuth && typeof accessAuth === 'object' ? accessAuth : undefined) as Record<string, unknown> | undefined
  const profileClaim = (accessProfile && typeof accessProfile === 'object' ? accessProfile : undefined) as Record<string, unknown> | undefined

  const accountId = pickString(tokens?.account_id) ?? pickString(authClaim?.chatgpt_account_id)
  const userId = pickString(authClaim?.chatgpt_user_id)
  const email = pickString(idPayload?.email) ?? pickString(profileClaim?.email)
  const accessClaim = (accessAuth && typeof accessAuth === 'object' ? accessAuth : undefined) as Record<string, unknown> | undefined
  const accessId = pickString(accessClaim?.chatgpt_account_id)
  const plan = resolveCodexPlan(authClaim?.chatgpt_plan_type,
    accountId && accessId === accountId ? accessClaim?.chatgpt_plan_type : undefined)
  const activeUntil = pickString(authClaim?.chatgpt_subscription_active_until)
  const lastRefresh = pickString(parsed.last_refresh)
  const authMode = pickString(parsed.auth_mode)

  if (!accountId && !email && !tokens?.access_token && !tokens?.id_token && !pickString(parsed.OPENAI_API_KEY)) {
    return null
  }

  return {
    ...(accountId ? { accountId } : {}),
    ...(userId ? { userId } : {}),
    ...(email ? { email } : {}),
    ...(plan ? { plan } : {}),
    ...(activeUntil ? { activeUntil } : {}),
    ...(lastRefresh ? { lastRefresh } : {}),
    ...(authMode ? { authMode } : {})
  }
}

export function accountKeyFromMeta(meta: CodexAccountMeta): string | undefined {
  if (meta.accountId) return 'acc:' + meta.accountId.trim().toLowerCase()
  if (meta.email) return 'mail:' + meta.email.trim().toLowerCase()
  return undefined
}

export function formatExpiryDate(iso?: string): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ''
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function formatAccountReset(limit: Limit | undefined, now = Date.now()): string {
  if (!limit || limit.disabled || !limit.reset) return ''
  const delta = limit.reset - now
  if (delta <= 0) return ''
  const d = new Date(limit.reset)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  if (delta < 86_400_000) return `${hh}:${mm}`
  return `${d.getMonth() + 1}/${d.getDate()}`
}

export function sortCodexProfiles<T extends { email?: string; addedAt?: number }>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const dt = (a.addedAt ?? 0) - (b.addedAt ?? 0)
    if (dt !== 0) return dt
    return (a.email || '').localeCompare(b.email || '')
  })
}

export function chooseActiveAccountId(
  accounts: Array<Pick<CodexAccountReading, 'id' | 'accountId' | 'email'>>,
  liveMeta: CodexAccountMeta | null
): string {
  if (!liveMeta) return ''
  const liveAcc = liveMeta.accountId?.trim().toLowerCase()
  if (liveAcc) {
    const match = accounts.find(a => a.accountId?.trim().toLowerCase() === liveAcc)
    if (match) return match.id
  }
  const liveEmail = liveMeta.email?.trim().toLowerCase()
  if (liveEmail) {
    const match = accounts.find(a => a.email.trim().toLowerCase() === liveEmail)
    if (match) return match.id
  }
  return ''
}
