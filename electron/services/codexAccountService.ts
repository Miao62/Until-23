import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  accountKeyFromMeta,
  activeCodexReading,
  chooseActiveAccountId,
  emptyCodexAccountsState,
  parseCodexAuthMeta,
  sortCodexProfiles,
  type CodexAccountMeta,
  type CodexAccountReading,
  type CodexAccountsState
} from '../../src/shared/codexAccounts'
import { formatCodexPlan, parseCodex, resolveCodexPlan } from '../../src/shared/parsers'
import type { Limit, Reading, Studio } from '../../src/shared/studio'
import { diagnostic, run } from './process'
import { cliEnv } from './proxyHelper'

interface StoredProfile {
  id: string
  accountId?: string
  userId?: string
  email: string
  displayName: string
  plan?: string
  activeUntil?: string
  lastRefresh?: string
  five?: Limit
  week?: Limit
  at?: number
  error?: string
  addedAt: number
  updatedAt: number
}

interface StoredIndex {
  version: number
  autoRestart: boolean
  accounts: StoredProfile[]
}

const DEFAULT_CODEX_AUMID = 'OpenAI.Codex_2p2nqsd0c76g0!App'

function parseRefreshMs(iso?: string): number {
  if (!iso) return 0
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : 0
}

function safeMtimeMs(filePath: string): number {
  try {
    return statSync(filePath).mtimeMs
  } catch {
    return 0
  }
}

function atomicWriteFile(destPath: string, content: Buffer | string) {
  mkdirSync(dirname(destPath), { recursive: true })
  const tmpPath = destPath + '.until23.tmp'
  writeFileSync(tmpPath, content)
  try {
    renameSync(tmpPath, destPath)
  } catch {
    // Fallback if Windows antivirus/indexer briefly locks destPath
    copyFileSync(tmpPath, destPath)
    try { unlinkSync(tmpPath) } catch { /* ignore */ }
  }
}

export class CodexAccountService {
  state: CodexAccountsState = emptyCodexAccountsState()
  private stopSignal = new AbortController()
  private storeDir: string
  private profilesDir: string
  private indexPath: string
  private profiles: StoredProfile[] = []
  private autoRestart = true
  private unbound: Reading = {}
  private pending?: { importing: boolean; task: Promise<void> }
  private queries = new Map<string, symbol>()

  get reading(): Reading { return activeCodexReading(this.state, this.unbound) }

  constructor(
    dataDir: string,
    private paths: () => Promise<Studio['cli']>,
    private changed: () => void,
    private enabled = false
  ) {
    this.storeDir = join(dataDir, 'codex-accounts')
    this.profilesDir = join(this.storeDir, 'profiles')
    this.indexPath = join(this.storeDir, 'index.json')
    if (this.enabled) {
      this.loadStore()
      this.syncLocalSources(false)
      this.rebuildState()
    }
  }

  private get liveAuthPath(): string {
    return join(homedir(), '.codex', 'auth.json')
  }

  private profileDir(id: string): string {
    return join(this.profilesDir, id)
  }

  private profileAuthPath(id: string): string {
    return join(this.profilesDir, id, 'auth.json')
  }

  private loadStore() {
    try {
      if (!existsSync(this.indexPath)) return
      const raw = readFileSync(this.indexPath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<StoredIndex>
      if (typeof parsed.autoRestart === 'boolean') this.autoRestart = parsed.autoRestart
      if (Array.isArray(parsed.accounts)) {
        this.profiles = parsed.accounts.filter(p =>
          p && typeof p.id === 'string' && existsSync(this.profileAuthPath(p.id))
        ).map(p => ({ ...p, plan: formatCodexPlan(p.plan) }))
      }
    } catch {
      this.profiles = []
    }
  }

  private saveStore() {
    try {
      const payload: StoredIndex = {
        version: 1,
        autoRestart: this.autoRestart,
        accounts: this.profiles
      }
      atomicWriteFile(this.indexPath, JSON.stringify(payload, null, 2))
    } catch {
      // ignore persistence failures
    }
  }

  private readLiveMeta(): CodexAccountMeta | null {
    try {
      if (!existsSync(this.liveAuthPath)) return null
      return parseCodexAuthMeta(readFileSync(this.liveAuthPath, 'utf8'))
    } catch {
      return null
    }
  }

  private upsertFromAuthFile(srcPath: string, preferNewerOnly = true): StoredProfile | null {
    if (!existsSync(srcPath)) return null
    let raw: string
    try {
      raw = readFileSync(srcPath, 'utf8')
    } catch {
      return null
    }
    const meta = parseCodexAuthMeta(raw)
    if (!meta) return null

    const key = accountKeyFromMeta(meta)
    const now = Date.now()
    const srcRefresh = parseRefreshMs(meta.lastRefresh)
    const srcMtime = safeMtimeMs(srcPath)

    const existing = this.profiles.find(p => {
      if (meta.accountId && p.accountId && p.accountId.toLowerCase() === meta.accountId.toLowerCase()) return true
      if (meta.email && p.email && p.email.toLowerCase() === meta.email.toLowerCase()) return true
      return key !== undefined && accountKeyFromMeta(p) === key
    })

    if (existing) {
      const dstPath = this.profileAuthPath(existing.id)
      const dstExists = existsSync(dstPath)
      const dstRefresh = parseRefreshMs(existing.lastRefresh)
      const dstMtime = dstExists ? safeMtimeMs(dstPath) : 0
      const shouldCopy = !dstExists
        || !preferNewerOnly
        || (srcRefresh > 0 && srcRefresh > dstRefresh)
        || (srcRefresh === dstRefresh && srcMtime > dstMtime + 1000)

      if (shouldCopy) {
        atomicWriteFile(dstPath, raw)
        if (meta.lastRefresh) existing.lastRefresh = meta.lastRefresh
      }
      if (meta.accountId) existing.accountId = meta.accountId
      if (meta.userId) existing.userId = meta.userId
      if (meta.email) {
        existing.email = meta.email
        if (!existing.displayName || existing.displayName.startsWith('Codex 账号')) {
          existing.displayName = meta.email
        }
      }
      // Keep the last live tier during polling. The new reading below can
      // change it when the user upgrades or downgrades the same account.
      existing.plan = existing.at ? resolveCodexPlan(existing.plan, meta.plan) : meta.plan ?? existing.plan
      if (meta.activeUntil) existing.activeUntil = meta.activeUntil
      existing.updatedAt = now
      return existing
    }

    const id = randomUUID()
    const email = meta.email || (meta.accountId ? `codex-${meta.accountId.slice(0, 8)}` : `Codex 账号 ${this.profiles.length + 1}`)
    const created: StoredProfile = {
      id,
      ...(meta.accountId ? { accountId: meta.accountId } : {}),
      ...(meta.userId ? { userId: meta.userId } : {}),
      email,
      displayName: email,
      ...(meta.plan ? { plan: meta.plan } : {}),
      ...(meta.activeUntil ? { activeUntil: meta.activeUntil } : {}),
      ...(meta.lastRefresh ? { lastRefresh: meta.lastRefresh } : {}),
      addedAt: now,
      updatedAt: now
    }
    atomicWriteFile(this.profileAuthPath(id), raw)
    this.profiles.push(created)
    return created
  }

  private externalAuthFiles(): string[] {
    if (process.platform !== 'win32') return []
    const localAppData = process.env.LOCALAPPDATA
    if (!localAppData) return []
    const extRoot = join(localAppData, 'Codex Account Switcher', 'accounts')
    if (!existsSync(extRoot)) return []
    const files: string[] = []
    try {
      for (const entry of readdirSync(extRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const candidate = join(extRoot, entry.name, 'auth.json')
        if (existsSync(candidate)) files.push(candidate)
      }
    } catch {
      // ignore read errors
    }
    return files
  }

  private syncLocalSources(includeExternal: boolean): number {
    const before = this.profiles.length
    this.upsertFromAuthFile(this.liveAuthPath, true)
    if (includeExternal) {
      for (const file of this.externalAuthFiles()) {
        this.upsertFromAuthFile(file, true)
      }
    }
    this.profiles = sortCodexProfiles(this.profiles)
    this.saveStore()
    return Math.max(0, this.profiles.length - before)
  }

  private rebuildState() {
    const liveMeta = this.readLiveMeta()
    const activeId = chooseActiveAccountId(this.profiles, liveMeta)
    if (activeId || this.state.activeId) this.unbound = {}
    const accounts: CodexAccountReading[] = this.profiles.map(p => ({
      id: p.id,
      ...(p.accountId ? { accountId: p.accountId } : {}),
      email: p.email,
      displayName: p.displayName || p.email,
      ...(p.plan ? { plan: p.plan } : {}),
      ...(p.activeUntil ? { activeUntil: p.activeUntil } : {}),
      active: p.id === activeId,
      ...(p.five ? { five: p.five } : {}),
      ...(p.week ? { week: p.week } : {}),
      ...(p.at ? { at: p.at } : {}),
      ...(p.error ? { error: p.error } : {})
    }))
    this.state = {
      ...this.state,
      accounts,
      activeId,
      autoRestart: this.autoRestart
    }
  }

  private async readLimits(codexExe: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<Reading> {
    let result: Reading | undefined
    let ready = false
    await run(codexExe, ['app-server'], {
      env, signal, timeout: 45_000,
      start: { id: 1, method: 'initialize', params: { clientInfo: { name: 'until23', version: '2.0' } } },
      protocol: (line, send, finish) => {
        if (!line.trim()) return
        const m = JSON.parse(line)
        if (m.id !== 1 && m.id !== 2) return
        if (m.error) throw Error('Codex 账号额度查询失败，请检查登录状态')
        if (m.id === 1 && !ready) {
          ready = true
          send({ method: 'initialized' })
          send({ id: 2, method: 'account/rateLimits/read' })
        }
        if (m.id === 2 && ready) {
          result = parseCodex(m.result)
          finish()
        }
      }
    })
    if (!result || (!result.five && !result.week)) throw Error('Codex 进程未返回额度')
    return { ...result, at: Date.now() }
  }

  private async querySingleProfile(
    codexExe: string,
    profile: StoredProfile,
    baseEnv: NodeJS.ProcessEnv,
    signal: AbortSignal
  ) {
    const id = profile.id
    const active = this.state.activeId === id
    const token = Symbol()
    this.queries.set(id, token)
    const current = () => !signal.aborted && this.queries.get(id) === token &&
      this.profiles.includes(profile) && (!active || chooseActiveAccountId(this.profiles, this.readLiveMeta()) === id)
    const pAuth = active ? this.liveAuthPath : this.profileAuthPath(id)
    try {
      if (!existsSync(pAuth)) throw Error('缺少登录凭证文件')
      const result = await this.readLimits(codexExe, { ...baseEnv, CODEX_HOME: dirname(pAuth) }, signal)
      if (!current()) return
      profile.five = result.five
      profile.week = result.week
      profile.at = result.at
      profile.error = undefined

      // Metadata is optional. A transient metadata read must not invalidate fresh limits.
      let refreshedMeta: CodexAccountMeta | null = null
      try { refreshedMeta = parseCodexAuthMeta(readFileSync(pAuth, 'utf8')) } catch { /* optional */ }
      profile.plan = resolveCodexPlan(result.plan, refreshedMeta?.plan ?? profile.plan)
      if (refreshedMeta) {
        if (refreshedMeta.activeUntil) profile.activeUntil = refreshedMeta.activeUntil
        if (!active && refreshedMeta.lastRefresh) profile.lastRefresh = refreshedMeta.lastRefresh
        if (refreshedMeta.email) {
          profile.email = refreshedMeta.email
          profile.displayName = refreshedMeta.email
        }
      }
    } catch (e) {
      if (current()) profile.error = diagnostic(e)
    } finally {
      if (this.queries.get(id) === token) this.queries.delete(id)
    }
  }

  refresh(includeExternal = false): Promise<void> {
    if (!this.enabled || this.stopSignal.signal.aborted || this.state.switchingId || this.state.adding) return Promise.resolve()
    if (this.pending) {
      const pending = this.pending
      return includeExternal && !pending.importing ? pending.task.then(() => this.refresh(true)) : pending.task
    }
    const task = Promise.resolve().then(() => this.collect(includeExternal)).finally(() => {
      this.pending = undefined
    })
    this.pending = { importing: includeExternal, task }
    return task
  }

  private async collect(includeExternal: boolean) {
    if (this.state.switchingId || this.state.adding || this.stopSignal.signal.aborted) return
    this.state.busy = true
    this.state.error = ''
    try {
      const added = this.syncLocalSources(includeExternal)
      if (includeExternal) {
        this.state.status = added > 0
          ? `已导入 ${added} 个本机 Codex 账号`
          : `已同步本机账号（共 ${this.profiles.length} 个）`
      }
      this.rebuildState()
      this.changed()
      const paths = await this.paths()
      if (!paths.codex) throw Error('未找到 codex.exe，请在设置中配置路径')
      const signal = this.stopSignal.signal
      const env = await cliEnv(false, signal)
      const jobs = this.profiles.map(async profile => {
        await this.querySingleProfile(paths.codex, profile, env, signal)
        this.rebuildState()
        this.changed()
      })
      // An unrecognised local account may still provide quota via the desktop CLI.
      if (!this.state.activeId) {
        jobs.push(this.readLimits(paths.codex, env, signal).then(row => {
          this.unbound = row
        }).catch(e => { this.unbound = { error: diagnostic(e) } }))
      }
      await Promise.all(jobs)
      this.state.updatedAt = Date.now()
      this.saveStore()
    } catch (e) {
      const error = diagnostic(e)
      this.state.error = error
      this.unbound = { error }
      for (const profile of this.profiles) profile.error = error
    } finally {
      this.state.busy = false
      this.rebuildState()
      this.changed()
    }
  }


  private async restartCodexDesktop(): Promise<'restarted' | 'not-running' | 'failed'> {
    if (process.platform !== 'win32') return 'not-running'
    const psExe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      "$procs = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '*WindowsApps*OpenAI.Codex*' })",
      "if ($procs.Count -eq 0) { Write-Output 'NOT_RUNNING'; exit 0 }",
      "foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }",
      "Start-Sleep -Milliseconds 650",
      "$app = Get-StartApps | Where-Object { $_.AppID -like 'OpenAI.Codex_*!App' } | Select-Object -First 1",
      `$aumid = if ($app -and $app.AppID) { $app.AppID } else { '${DEFAULT_CODEX_AUMID}' }`,
      "Start-Process explorer.exe -ArgumentList ('shell:AppsFolder\\' + $aumid)",
      "Write-Output 'RESTARTED'"
    ].join('; ')

    try {
      const res = await run(psExe, ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], {
        signal: this.stopSignal.signal,
        timeout: 15_000
      })
      if (res.out.includes('RESTARTED')) return 'restarted'
      if (res.out.includes('NOT_RUNNING')) return 'not-running'
      return 'failed'
    } catch {
      return 'failed'
    }
  }

  async switchAccount(id: string) {
    if (this.pending) await this.pending.task
    if (this.state.switchingId || this.state.adding || this.stopSignal.signal.aborted) return
    const target = this.profiles.find(p => p.id === id)
    if (!target) throw Error('未找到目标 Codex 账号')
    const targetAuth = this.profileAuthPath(target.id)
    if (!existsSync(targetAuth)) throw Error('目标账号缺少 auth.json 凭证')

    this.state.switchingId = id
    this.state.error = ''
    this.state.status = `正在切换至 ${target.displayName}…`
    this.changed()

    try {
      // 1. Preserve current ~/.codex/auth.json into its own profile & backup before swapping
      if (existsSync(this.liveAuthPath)) {
        this.upsertFromAuthFile(this.liveAuthPath, true)
        try {
          copyFileSync(this.liveAuthPath, this.liveAuthPath + '.until23.bak')
        } catch { /* ignore backup error */ }
      }

      // 2. Atomically write target auth.json -> ~/.codex/auth.json (never touches state_5.sqlite!)
      const raw = readFileSync(targetAuth)
      if (!parseCodexAuthMeta(raw.toString('utf8'))) {
        throw Error('目标账号凭证文件损坏，已取消切换')
      }
      atomicWriteFile(this.liveAuthPath, raw)
      this.rebuildState()
      this.changed()

      // 3. Auto-restart Codex Desktop if enabled and currently running
      if (this.autoRestart) {
        const restarted = await this.restartCodexDesktop()
        if (restarted === 'restarted') {
          this.state.status = `已切换至 ${target.displayName}，并重启 Codex 客户端`
        } else if (restarted === 'not-running') {
          this.state.status = `已切换至 ${target.displayName}（Codex 当前未运行）`
        } else {
          this.state.status = `已切换至 ${target.displayName}（请手动重启 Codex 生效）`
        }
      } else {
        this.state.status = `已切换至 ${target.displayName}`
      }

      this.saveStore()
      this.rebuildState()
      this.changed()

      // Refresh the selected profile once. Its result also drives the header and tray.
      try {
        const paths = await this.paths()
        if (!paths.codex) throw Error('未找到 codex.exe，请在设置中配置路径')
        const env = await cliEnv(false, this.stopSignal.signal)
        await this.querySingleProfile(paths.codex, target, env, this.stopSignal.signal)
      } catch (e) {
        target.error = diagnostic(e)
      }
      this.saveStore()
    } catch (e) {
      this.state.error = diagnostic(e)
      throw e
    } finally {
      this.state.switchingId = ''
      this.rebuildState()
      this.changed()
    }
  }

  async addAccount() {
    if (this.pending) await this.pending.task
    if (this.state.adding || this.state.switchingId || this.stopSignal.signal.aborted) return
    const paths = await this.paths()
    if (!paths.codex) throw Error('未找到 codex.exe，请在设置中配置路径')

    this.state.adding = true
    this.state.error = ''
    this.state.status = '已在浏览器打开 OpenAI 登录页，请完成授权…'
    this.changed()

    const tmpDir = join(this.storeDir, 'tmp-login-' + randomUUID())
    mkdirSync(tmpDir, { recursive: true })
    try {
      const env = await cliEnv(false, this.stopSignal.signal)
      const res = await run(paths.codex, ['login'], {
        env: { ...env, CODEX_HOME: tmpDir },
        signal: this.stopSignal.signal,
        timeout: 180_000
      })
      const tmpAuth = join(tmpDir, 'auth.json')
      if (res.code !== 0 || !existsSync(tmpAuth)) {
        throw Error('Codex 登录未完成或已取消')
      }
      const added = this.upsertFromAuthFile(tmpAuth, false)
      if (!added) throw Error('未能识别新登录账号的凭证信息')
      this.profiles = sortCodexProfiles(this.profiles)
      this.saveStore()
      this.state.status = `已添加账号 ${added.displayName}，正在读取额度…`
      this.rebuildState()
      this.changed()

      await this.querySingleProfile(paths.codex, added, env, this.stopSignal.signal)
      this.saveStore()
      this.state.status = `已添加账号 ${added.displayName}`
    } catch (e) {
      this.state.error = diagnostic(e)
      throw e
    } finally {
      try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
      this.state.adding = false
      this.rebuildState()
      this.changed()
    }
  }

  removeAccount(id: string) {
    if (this.state.switchingId || this.state.adding) throw Error('正在执行账号操作，请稍候')
    this.rebuildState()
    if (this.state.activeId === id) {
      throw Error('不能移除当前正在使用的账号，请先切换至其他账号')
    }
    const idx = this.profiles.findIndex(p => p.id === id)
    if (idx < 0) return
    const [removed] = this.profiles.splice(idx, 1)
    try { rmSync(this.profileDir(id), { recursive: true, force: true }) } catch { /* ignore */ }
    this.saveStore()
    this.state.status = `已移除账号 ${removed.displayName}`
    this.state.error = ''
    this.rebuildState()
    this.changed()
  }

  setAutoRestart(enabled: boolean) {
    this.autoRestart = enabled === true
    this.saveStore()
    this.rebuildState()
    this.changed()
  }

  stop() {
    this.stopSignal.abort()
  }
}
