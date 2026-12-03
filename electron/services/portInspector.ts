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

export async function listListeningPorts(): Promise<PortInfo[]> {
  if (process.platform !== 'win32') return []
  const [netRes, taskRes] = await Promise.all([
    execFileAsync('netstat.exe', ['-ano', '-p', 'tcp'], { windowsHide: true, timeout: 5000 }).catch(() => ({ stdout: '' })),
    execFileAsync('tasklist.exe', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 5000 }).catch(() => ({ stdout: '' }))
  ])
  const pidMap = new Map<number, string>()
  for (const line of taskRes.stdout.split(/\r?\n/)) {
    const m = /^"([^"]+)","(\d+)"/.exec(line.trim())
    if (m) pidMap.set(Number(m[2]), m[1])
  }
  return parseNetstatListening(netRes.stdout, pidMap)
}

export async function killProcessByPid(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 4 || pid === process.pid) {
    throw Error('受保护的系统进程不可结束')
  }
  const ports = await listListeningPorts()
  const hit = ports.find(p => p.pid === pid)
  if (hit?.protected) {
    throw Error(`受保护的系统进程 (${hit.process}) 不可结束`)
  }
  await execFileAsync('taskkill.exe', ['/PID', String(pid), '/F'], { windowsHide: true, timeout: 5000 })
}
