import { createHash } from 'node:crypto'
import { posix, win32 } from 'node:path'

// Match local directory boundaries only. Neither the original working
// directory nor project names are stored in the usage ledger.
export function normalizeDirectory(input: unknown) {
  if (typeof input !== 'string' || !input || /[\0\r\n]/.test(input)) return ''
  const path = input.replace(/^\\\\\?\\(?=[a-z]:[\\/])/i, '')
  if (/^[a-z]:[\\/]/i.test(path)) {
    if (/[:*?"<>|]/.test(path.slice(2))) return ''
    return win32.normalize(path).replace(/\\+$/, '').toLowerCase()
  }
  if (path.startsWith('/') && !path.startsWith('//')) return posix.normalize(path).replace(/\/+$/, '')
  return ''
}

export function workspaceDigest(dir: unknown) {
  const path = normalizeDirectory(dir)
  return path ? createHash('sha256').update(path).digest('hex') : ''
}

export function projectForDirectory(cwd: string, roots: readonly { id: string; path: string }[]) {
  const dir = normalizeDirectory(cwd)
  let length = 0, match: string | undefined
  for (const root of roots) {
    const base = normalizeDirectory(root.path)
    if (!base || base.length < length || !(dir === base || dir.startsWith(base + (base.startsWith('/') ? '/' : '\\')))) continue
    match = length === base.length ? undefined : root.id
    length = base.length
  }
  return match
}
