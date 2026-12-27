import { spawn } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rmdir, unlink, writeFile } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { CommitSummary, ProjectPeriod } from '../../src/shared/projects'
import { normalizeDirectory } from './workspaceProof'

const MAX_COMMITS = 2000
const objectId = /^[a-f0-9]{40}$/
const absent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'

async function metadata(root: string, name: string, limit = 1024) {
  const file = join(root, name)
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.size > limit || info.nlink !== 1 ||
        normalizeDirectory(await realpath(file)) !== normalizeDirectory(file)) throw Error('metadata')
    return (await readFile(file, 'utf8')).trim()
  } catch (e) {
    if (absent(e)) return ''
    throw e
  }
}

async function head(gitDir: string) {
  const value = await metadata(gitDir, 'HEAD')
  if (objectId.test(value)) return value
  if (!value.startsWith('ref: refs/heads/')) throw Error('head')
  const ref = value.slice(5)
  if (ref.includes('..') || /[\s\\:*?[\]~^]/.test(ref) || ref.split('/').some(s => !s || s.startsWith('.'))) throw Error('ref')
  const loose = await metadata(gitDir, ref)
  if (objectId.test(loose)) return loose
  if (loose) throw Error('unsupported hash')
  const packed = await metadata(gitDir, 'packed-refs', 4 * 1024 * 1024)
  for (const line of packed.split(/\r?\n/)) {
    const [hash, name] = line.split(' ')
    if (name === ref && objectId.test(hash)) return hash
  }
  return '' // unborn branch
}

async function gitBinary() {
  const exe = process.platform === 'win32' ? 'git.exe' : 'git'
  for (const part of (process.env.PATH ?? '').split(delimiter)) {
    const dir = part.replace(/^"|"$/g, '')
    if (!isAbsolute(dir) || dir.startsWith('\\\\')) continue
    try {
      const file = await realpath(join(dir, exe))
      if ((await lstat(file)).isFile()) return file
    } catch { /* next installed Git */ }
  }
  throw Error('Git not installed')
}

function readHistory(exe: string, cwd: string, objects: string, hash: string, period: ProjectPeriod, signal: AbortSignal) {
  // Use an empty disposable Git directory so project-local config, includes,
  // hooks, notes, credentials, signatures, filters and remotes are not consulted.
  const env: NodeJS.ProcessEnv = {
    PATH: dirname(exe), SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
    HOME: cwd, XDG_CONFIG_HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
    GIT_OPTIONAL_LOCKS: '0', GIT_OBJECT_DIRECTORY: objects, GIT_DIR: cwd, LC_ALL: 'C'
  }
  const args = ['--no-pager', '-c', 'core.commitGraph=false', 'log', '--no-show-signature', '--no-decorate',
    '--no-notes', '--no-patch', '--format=%H%x09%ct', '--max-count=' + (MAX_COMMITS + 1),
    '--since=@' + Math.floor(period.from / 1000), '--until=@' + Math.floor((period.until - 1) / 1000), hash, '--']
  return new Promise<string>((resolve, reject) => {
    const child = spawn(exe, args, { cwd, env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = '', cancelled = false
    const stop = () => { cancelled = true; child.kill() }
    const timer = setTimeout(stop, 5000)
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
    child.stdout.setEncoding('ascii').on('data', (chunk: string) => {
      if (out.length + chunk.length > 180000) stop()
      else out += chunk
    })
    child.once('error', () => { cancelled = true })
    child.once('close', code => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      if (cancelled || code !== 0) reject(Error('git log'))
      else resolve(out)
    })
  })
}

export async function readGit(root: string, period: ProjectPeriod, dataDir: string, signal: AbortSignal): Promise<CommitSummary> {
  const unsupported: CommitSummary = { status: 'unsupported', count: 0 }
  try {
    if (signal.aborted || !isAbsolute(root) || root.startsWith('\\\\') ||
        normalizeDirectory(root) !== normalizeDirectory(await realpath(root))) return unsupported
  } catch { return { status: 'missing', count: 0 } }
  const git = join(root, '.git')
  let temp = ''
  try {
    const info = await lstat(git).catch(e => { if (!absent(e)) throw e })
    if (!info) return { status: 'none', count: 0 }
    // A .git file or linked worktree can point outside the selected root.
    if (!info.isDirectory() || info.isSymbolicLink()) return unsupported
    const objects = join(git, 'objects')
    if (!(await lstat(objects)).isDirectory() || (await readdir(objects, { withFileTypes: true })).some(i => i.isSymbolicLink())) return unsupported
    for (const sub of ['info/alternates', 'info/http-alternates']) {
      const entry = await lstat(join(objects, sub)).catch(e => { if (!absent(e)) throw e })
      if (entry) return unsupported
    }
    const hash = await head(git)
    if (!hash) return { status: 'ok', count: 0, recent: [] }
    const exe = await gitBinary()
    if (signal.aborted) throw Error()
    temp = await mkdtemp(join(dataDir, 'trajectory-git-'))
    await mkdir(join(temp, 'refs'))
    await writeFile(join(temp, 'HEAD'), hash + '\n', { flag: 'wx', mode: 0o600 })
    const lines = await readHistory(exe, temp, objects, hash, period, signal)
    const commits = new Map<string, number>()
    for (const line of lines.trim().split(/\r?\n/)) {
      const [id, ts] = line.split('\t')
      const at = Number(ts) * 1000
      if (objectId.test(id) && at >= period.from && at < period.until) commits.set(id, at)
    }
    return {
      status: 'ok', count: Math.min(commits.size, MAX_COMMITS), capped: commits.size > MAX_COMMITS,
      recent: [...commits].slice(0, 3).map(([id, at]) => ({ hash: id.slice(0, 8), at }))
    }
  } catch { return { status: 'failed', count: 0 } }
  finally {
    // Never walk or delete anything under the project, even on cancellation.
    const local = relative(resolve(dataDir), temp)
    if (temp && !local.includes(sep) && /^trajectory-git-[\da-zA-Z]+$/.test(local)) {
      await unlink(join(temp, 'HEAD')).catch(() => {})
      await rmdir(join(temp, 'refs')).catch(() => {})
      await rmdir(temp).catch(() => {})
    }
  }
}
