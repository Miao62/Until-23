import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

import { DriveError, driveProblem } from './driveErrors'
export { DriveError } from './driveErrors'

export interface DriveHost {
  encrypt(value: string): Buffer
  decrypt(value: Buffer): string
  browser(url: string): Promise<void>
  proxy(): Promise<string | undefined>
}
type Secret = { password: string; id?: string; secret?: string }
type RunOptions = {
  signal?: AbortSignal
  timeout?: number
  progress?: (done: number, total: number, speed: number) => void
  authorize?: boolean
  initial?: boolean
}
const scope = 'drive.readonly,drive.file'
// Only this process sees credentials. The encrypted config stays writable for OAuth refreshes.
export class DriveClient {
  private readonly config: string
  private readonly key: string
  private active = new Set<ReturnType<typeof spawn>>()
  private stopped = false
  constructor(private exe: string, private dir: string, private host: DriveHost) {
    this.config = join(dir, 'google.conf')
    this.key = join(dir, 'google.key')
  }
  get connected() { return existsSync(this.key) && existsSync(this.config) }
  stop() {
    this.stopped = true
    for (const p of this.active) p.kill()
  }
  async disconnect() {
    for (const file of [this.key, this.config, this.config + '.old', this.key + '.tmp']) await rm(file, { force: true })
  }

  async connect(signal: AbortSignal, jsonFile?: string) {
    if (this.connected) return
    const secret: Secret = { password: randomBytes(32).toString('hex') }
    if (jsonFile) {
      try {
        const json = JSON.parse((await readFile(jsonFile, 'utf8')).replace(/^\uFEFF/, '')).installed
        if (!/^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(json.client_id) ||
            typeof json.client_secret !== 'string' || !/^[a-zA-Z0-9_-]{5,256}$/.test(json.client_secret)) throw Error()
        secret.id = json.client_id
        secret.secret = json.client_secret
      } catch { throw new DriveError('请选择 Google Cloud 下载的桌面应用 OAuth 客户端 JSON 文件') }
    }
    const sealed = this.host.encrypt(JSON.stringify(secret))
    await mkdir(this.dir, { recursive: true })
    await this.disconnect()
    try {
      // Set encryption BEFORE authorizing. Only a fixed environment variable name is passed to cmd.
      const command = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe') + ' /d /c echo %UNTIL_DRIVE_KEY%'
      await this.run(['config', 'encryption', 'set', '--password-command', command], secret, { signal, initial: true, timeout: 15000 })
      if (!(await readFile(this.config, 'utf8')).includes('RCLONE_ENCRYPT_V0:')) throw new DriveError('本机加密配置失败')
      await this.run(['config', 'create', 'until', 'drive', 'scope', scope, 'config_shared_client_id', 'true',
        'config_is_local', 'true', 'config_auth_no_browser', 'true', 'config_change_team_drive', 'false',
        '--no-output'], secret, { signal, authorize: true, timeout: 300000 })
      signal.throwIfAborted()
      await writeFile(this.key + '.tmp', sealed, { mode: 0o600 })
      await rename(this.key + '.tmp', this.key)
    } catch (e) {
      await this.disconnect()
      throw e
    }
  }

  async execute(args: string[], folderId = '', options: RunOptions = {}) {
    let secret: Secret
    try { secret = JSON.parse(this.host.decrypt(await readFile(this.key))) }
    catch { throw new DriveError('无法解锁本机登录信息，请断开后重新连接') }
    const folder = folderId ? ['--drive-root-folder-id', folderId] : []
    return this.run([...args, ...folder], secret, options)
  }

  private async run(args: string[], secret: Secret, options: RunOptions) {
    const env: NodeJS.ProcessEnv = {}
    for (const [k,v] of Object.entries(process.env)) {
      if (/^(SystemRoot|windir|Path|PATHEXT|USERPROFILE|LOCALAPPDATA|APPDATA|TEMP|TMP|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|ALL_PROXY)$/i.test(k)) env[k] = v
    }
    if (!options.initial) {
      const proxy = await this.host.proxy().catch(() => undefined)
      if (proxy) env.HTTPS_PROXY = proxy
      env.RCLONE_CONFIG_PASS = secret.password
      if (secret.id && secret.secret) {
        env.RCLONE_CONFIG_UNTIL_CLIENT_ID = secret.id
        env.RCLONE_CONFIG_UNTIL_CLIENT_SECRET = secret.secret
      }
    } else env.UNTIL_DRIVE_KEY = secret.password
    options.signal?.throwIfAborted()
    if (this.stopped) throw new DriveError('云盘已退出')
    return new Promise<string>((resolve, reject) => {
      const flags = ['--config', this.config, '--ask-password=false', '--use-json-log', '--contimeout=15s',
        '--drive-pacer-burst=2', '--drive-pacer-min-sleep=200ms']
      if (options.progress) {
        // Let rclone retry individual chunks in the same upload session. The queue owns full restarts.
        flags.push('--stats=1s', '--stats-log-level=NOTICE', '--retries=1', '--low-level-retries=10', '--timeout=3m')
      } else {
        flags.push('--retries=2', '--retries-sleep=2s', '--low-level-retries=3', '--timeout=90s')
      }
      const child = spawn(this.exe, [...args, ...flags], { windowsHide: true, stdio: ['ignore','pipe','pipe'], env })
      this.active.add(child)
      const abort = () => { child.kill() }
      let failure = '', opened = false, length = 0
      let detail: DriveError | undefined
      const timer = options.timeout === 0 ? undefined : setTimeout(() => {
        failure = options.authorize ? '登录超时，请重新连接' : '请求超时，请稍后刷新'
        abort()
      }, options.timeout ?? 90000)
      options.signal?.addEventListener('abort', abort, { once: true })
      const chunks: Buffer[] = []
      child.stdout.on('data', (data: Buffer) => {
        length += data.length
        if (length > 64 * 1024 * 1024) { failure = '当前目录文件过多，请在网页版中整理后重试'; abort() }
        else chunks.push(data)
      })
      // Never forward raw logs, filenames, browser state, or OAuth responses to the renderer.
      createInterface({ input: child.stderr }).on('line', line => {
        try {
          const event = JSON.parse(line)
          const { msg, stats } = event
          if (stats && options.progress) options.progress(Number(stats.bytes)||0, Number(stats.totalBytes)||0, Number(stats.speed)||0)
          const problem = driveProblem(event)
          if (problem) {
            // Keep any Retry-After from earlier detail when the terminal summary omits it.
            if (!detail || !problem.transient || detail.transient !== problem.transient || problem.retryAfterMs >= detail.retryAfterMs) detail = problem
          }
          if (typeof msg !== 'string') return
          if (options.authorize && !opened) {
            const local = msg.match(/http:\/\/127\.0\.0\.1:53682\/auth\?state=[\w-]+(?=\s|$)/)?.[0]
            if (local) {
              opened = true
              void this.host.browser(local).catch(() => { failure = '无法打开默认浏览器，请检查系统设置'; abort() })
            }
          }
        } catch { /* ignore unstructured diagnostic output */ }
      })
      child.on('error', () => { failure = '无法启动云盘组件，请检查安装文件' })
      child.on('close', code => {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', abort)
        this.active.delete(child)
        if (options.signal?.aborted || this.stopped) reject(new DriveError('操作已取消'))
        else if (failure) reject(new DriveError(failure))
        else if (code !== 0 || (options.authorize && !opened))
          reject(detail ?? new DriveError(options.authorize ? '未完成 Google 授权，请重试或导入个人 OAuth 配置' :
            '云盘操作失败（传输组件返回 ' + (code ?? '中断') + '），请检查网络或文件权限'))
        else resolve(Buffer.concat(chunks).toString('utf8'))
      })
    })
  }
}
