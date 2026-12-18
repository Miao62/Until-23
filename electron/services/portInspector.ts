import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { PortInfo } from '../../src/shared/studio'

const execFileAsync = promisify(execFile)

const PROTECTED_NAMES = new Set([
  'system', 'registry', 'smss.exe', 'csrss.exe', 'wininit.exe', 'services.exe',
  'lsass.exe', 'svchost.exe', 'explorer.exe', 'dwm.exe', 'winlogon.exe', 'until 23.exe'
])

export function parseNetstatListening(netstatText: string, pidNames: Map<number, string>): PortInfo[] {
  const seen = new Set<string>()
  const out: PortInfo[] = []
  for (const raw of netstatText.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith('TCP')) continue
    const cols = line.split(/\s+/)
    if (cols.length < 5) continue
    const state = cols[3].toUpperCase()
    if (state !== 'LISTENING' && state !== 'LISTEN') continue
    const local = cols[1]
    const lastColon = local.lastIndexOf(':')
    if (lastColon <= 0) continue
    const address = local.slice(0, lastColon)
    const port = Number(local.slice(lastColon + 1))
    const pid = Number(cols[4])
    if (!Number.isInteger(port) || port <= 0 || !Number.isInteger(pid) || pid <= 0) continue
    const dedupeKey = `${port}:${pid}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    const procName = pidNames.get(pid) || `PID ${pid}`
    const isProtected = pid <= 4 || pid === process.pid || PROTECTED_NAMES.has(procName.toLowerCase())
    out.push({ port, address, pid, process: procName, protected: isProtected })
  }
  return out.sort((a, b) => a.port - b.port)
}

export async function listListeningPorts(names: Map<number, string>): Promise<PortInfo[]> {
  if (process.platform !== 'win32') return []
  const exe = join(process.env.SystemRoot!, 'System32', 'netstat.exe')
  const { stdout } = await execFileAsync(exe, ['-ano', '-p', 'tcp'], { windowsHide: true, timeout: 5000, maxBuffer: 4194304 })
  return parseNetstatListening(stdout, names)
}
