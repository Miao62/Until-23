import { BrowserWindow, session } from 'electron'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { inferClaudePlan, parseClaudeUsage } from '../../src/shared/parsers'
import type { Reading } from '../../src/shared/studio'

const CLAUDE_PARTITION = 'persist:claude-account'
const CLAUDE_ORIGIN = 'https://claude.ai'

interface CachedOrgMeta {
  orgId?: string
  orgName?: string
  plan?: string
}

function cleanBrowserUserAgent(ua: string) {
  return ua
    .replace(/\s*Electron\/[^\s]+/gi, '')
    .replace(/\s*until-23\/[^\s]+/gi, '')
    .replace(/\s*Until 23\/[^\s]+/gi, '')
    .trim()
}

function orgPriority(org: any): number {
  const plan = inferClaudePlan(org)
  if (plan?.startsWith('Max')) return 60
  if (plan === 'Enterprise') return 50
  if (plan === 'Team') return 45
  if (plan === 'Pro') return 40
  const caps = Array.isArray(org?.capabilities) ? org.capabilities.map((c: unknown) => String(c).toLowerCase()) : []
  if (caps.includes('chat')) return 20
  return 10
}

function readLocalStatusLineUsage(): Reading | null {
  try {
    const file = join(homedir(), '.claude', 'until23-usage.json')
    if (!existsSync(file)) return null
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    const parsed = parseClaudeUsage(raw)
    return { ...parsed, source: 'Claude Code CLI', at: Date.now() }
  } catch {
    return null
  }
}

export class ClaudeQuotaService {
  private loginWin?: BrowserWindow
  private metaFile: string
  private meta: CachedOrgMeta = {}

  constructor(dataDir: string, private onAuthChange: () => void) {
    this.metaFile = join(dataDir, 'claude-account.json')
    this.loadMeta()
  }

  private getSession() {
    const ses = session.fromPartition(CLAUDE_PARTITION)
    const clean = cleanBrowserUserAgent(ses.getUserAgent())
    if (clean && clean !== ses.getUserAgent()) ses.setUserAgent(clean)
    return ses
  }

  private loadMeta() {
    try {
      if (!existsSync(this.metaFile)) return
      const parsed = JSON.parse(readFileSync(this.metaFile, 'utf8'))
      if (parsed && typeof parsed === 'object') {
        this.meta = {
          orgId: typeof parsed.orgId === 'string' ? parsed.orgId : undefined,
          orgName: typeof parsed.orgName === 'string' ? parsed.orgName : undefined,
          plan: typeof parsed.plan === 'string' ? parsed.plan : undefined
        }
      }
    } catch {
      this.meta = {}
    }
  }

  private saveMeta(next: CachedOrgMeta) {
    this.meta = next
    try {
      mkdirSync(join(this.metaFile, '..'), { recursive: true })
      writeFileSync(this.metaFile, JSON.stringify(next, null, 2), 'utf8')
    } catch { /* non-fatal */ }
  }

  async hasSession(): Promise<boolean> {
    try {
      const ses = this.getSession()
      const cookies = await ses.cookies.get({ url: CLAUDE_ORIGIN })
      return cookies.some(c => c.name === 'sessionKey' && Boolean(c.value))
    } catch {
      return false
    }
  }

  async openLoginWindow(parent?: BrowserWindow): Promise<void> {
    if (this.loginWin && !this.loginWin.isDestroyed()) {
      this.loginWin.show()
      this.loginWin.focus()
      return
    }
    const ses = this.getSession()
    const ua = ses.getUserAgent()
    const win = new BrowserWindow({
      width: 520,
      height: 740,
      minWidth: 420,
      minHeight: 580,
      parent: parent && !parent.isDestroyed() ? parent : undefined,
      title: '登录 Claude 账号 · Until 23',
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        partition: CLAUDE_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    this.loginWin = win
    win.removeMenu()
    win.webContents.setUserAgent(ua)
    win.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const parsed = new URL(url)
        if (parsed.protocol === 'https:') {
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              width: 500,
              height: 680,
              autoHideMenuBar: true,
              webPreferences: {
                partition: CLAUDE_PARTITION,
                sandbox: true,
                contextIsolation: true,
                nodeIntegration: false
              }
            }
          }
        }
      } catch { /* deny invalid url */ }
      return { action: 'deny' }
    })

    let done = false
    const checkLoggedIn = async () => {
      if (done || win.isDestroyed()) return
      const currentUrl = win.webContents.getURL()
      if (!currentUrl.startsWith(CLAUDE_ORIGIN)) return
      if (/\/(login|oauth|magic-link)/i.test(currentUrl)) return
      const signed = await this.hasSession()
      if (!signed || done || win.isDestroyed()) return
      done = true
      setTimeout(() => {
        if (!win.isDestroyed()) win.close()
      }, 650)
      this.onAuthChange()
    }

    win.webContents.on('did-navigate', () => void checkLoggedIn())
    win.webContents.on('did-navigate-in-page', () => void checkLoggedIn())
    win.webContents.on('did-finish-load', () => void checkLoggedIn())
    win.once('ready-to-show', () => { if (!win.isDestroyed()) win.show() })
    win.on('closed', () => {
      if (this.loginWin === win) this.loginWin = undefined
      if (!done) this.onAuthChange()
    })

    const alreadySigned = await this.hasSession()
    await win.loadURL(alreadySigned ? `${CLAUDE_ORIGIN}/settings/usage` : `${CLAUDE_ORIGIN}/login`)
  }

  async logout(): Promise<void> {
    if (this.loginWin && !this.loginWin.isDestroyed()) this.loginWin.close()
    const ses = this.getSession()
    await ses.clearStorageData()
    this.meta = {}
    try { rmSync(this.metaFile, { force: true }) } catch { /* ignore */ }
    this.onAuthChange()
  }

  async fetchQuota(signal?: AbortSignal): Promise<Reading> {
    const signed = await this.hasSession()
    if (!signed) {
      const local = readLocalStatusLineUsage()
      if (local) return local
      return { unbound: true, source: 'Claude Code' }
    }

    const ses = this.getSession()
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Referer: `${CLAUDE_ORIGIN}/settings/usage`,
      Origin: CLAUDE_ORIGIN,
      'User-Agent': ses.getUserAgent()
    }

    const fetchJson = async (url: string) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 20000)
      const onParentAbort = () => controller.abort()
      signal?.addEventListener('abort', onParentAbort, { once: true })
      try {
        const res = await ses.fetch(url, {
          method: 'GET',
          headers,
          credentials: 'include',
          signal: controller.signal
        })
        if (res.status === 401) {
          throw Object.assign(Error('Claude 登录已过期，请重新登录'), { needAuth: true })
        }
        if (res.status === 403) {
          throw Object.assign(Error('需要验证 Claude 会话，请点击「登录 Claude」'), { needAuth: true })
        }
        if (!res.ok) {
          throw Error(`Claude 接口返回 ${res.status}，请稍后重试`)
        }
        const text = await res.text()
        try {
          return JSON.parse(text)
        } catch {
          throw Object.assign(Error('Claude 返回了验证页，请点击「登录 Claude」重新确认'), { needAuth: true })
        }
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onParentAbort)
      }
    }

    let org: any
    const orgs = await fetchJson(`${CLAUDE_ORIGIN}/api/organizations`)
    if (Array.isArray(orgs) && orgs.length) {
      org = [...orgs]
        .filter(item => item && typeof item.uuid === 'string')
        .sort((a, b) => orgPriority(b) - orgPriority(a))[0]
    }
    const orgId = org?.uuid || this.meta.orgId
    if (!orgId) {
      throw Object.assign(Error('未找到 Claude 账号组织，请重新登录'), { needAuth: true })
    }
    const plan = inferClaudePlan(org) || this.meta.plan
    this.saveMeta({
      orgId,
      orgName: typeof org?.name === 'string' ? org.name : this.meta.orgName,
      plan
    })

    const usage = await fetchJson(`${CLAUDE_ORIGIN}/api/organizations/${encodeURIComponent(orgId)}/usage`)
    const reading = parseClaudeUsage(usage, org ?? { rate_limit_tier: plan })
    return {
      ...reading,
      plan: reading.plan || plan,
      source: 'Claude Code',
      at: Date.now()
    }
  }

  stop() {
    if (this.loginWin && !this.loginWin.isDestroyed()) {
      this.loginWin.close()
    }
  }
}
