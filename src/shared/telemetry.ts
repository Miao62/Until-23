import type { TelemetryProcess, TelemetrySample } from './studio'

export type Resource = 'cpu' | 'gpu' | 'memory'
export type LoadLevel = 'normal' | 'warn' | 'high'
export interface Capacity { ramMb: number; vramMb: number }

const resources = ['cpu', 'gpu', 'memory'] as const
const weight = { normal: 0, warn: 1, high: 2 }
const names: Record<string, string> = {
  chrome: 'Chrome', msedge: 'Edge', code: 'VS Code', antigravity: 'Antigravity',
  dwm: '桌面窗口管理器', explorer: '资源管理器', msmpeng: 'Microsoft Defender',
  python: 'Python', pythonw: 'Python', firefox: 'Firefox', node: 'Node.js',
  wallpaper64: 'Wallpaper Engine', wallpaper32: 'Wallpaper Engine'
}

export function appName(raw: string) {
  const name = raw.replace(/\.exe$/i, '')
  const key = name.toLowerCase()
  return Object.hasOwn(names, key) ? names[key] : name
}

function share(value: number, total: number) {
  return total > 0 ? 100 * value / total : 0
}

function sizeLabel(mb: number) {
  return mb >= 1024 ? (mb / 1024).toFixed(2) + ' GB' : Math.round(mb) + ' MB'
}

function tier(value: number, warn: number, high: number): LoadLevel {
  if (value >= high) return 'high'
  return value >= warn ? 'warn' : 'normal'
}

function stronger(a: LoadLevel, b: LoadLevel) {
  return weight[a] >= weight[b] ? a : b
}

function gpuReading(p: TelemetryProcess, capacity: Capacity) {
  const gpu = p.gpuPct ?? 0
  const mb = p.vramMb ?? 0
  const pct = share(mb, capacity.vramMb)
  const engineLevel = tier(gpu, 15, 40)
  const memoryLevel = stronger(tier(mb, 512, 1536), tier(pct, 15, 30))
  const memoryScore = Math.max(mb / 1536, pct / 30)
  const engineLeads = engineLevel === memoryLevel
    ? gpu / 40 >= memoryScore : weight[engineLevel] > weight[memoryLevel]
  const values: string[] = []
  if (p.gpuPct !== undefined && (gpu > 0 || !mb)) values.push(gpu.toFixed(1) + '%')
  if (mb > 0) values.push(sizeLabel(mb))
  return {
    level: stronger(engineLevel, memoryLevel),
    label: values.join(' · ') || '—',
    reason: engineLeads ? 'GPU ' + gpu.toFixed(1) + '%' : '显存 ' + sizeLabel(mb),
    percent: Math.max(gpu, pct), score: Math.max(gpu / 40, memoryScore)
  }
}

function reading(dim: Resource, p: TelemetryProcess, capacity: Capacity) {
  if (dim === 'gpu') return gpuReading(p, capacity)
  if (dim === 'memory') {
    const pct = share(p.memMb, capacity.ramMb)
    const label = sizeLabel(p.memMb)
    return { level: stronger(tier(p.memMb, 1536, 3072), tier(pct, 10, 20)),
      label, reason: '内存 ' + label, percent: pct, score: p.memMb }
  }
  const label = p.cpu.toFixed(1) + '%'
  return { level: tier(p.cpu, 15, 35), label, reason: 'CPU ' + label, percent: p.cpu, score: p.cpu }
}

export function resourceLevel(dim: Resource, p: TelemetryProcess, capacity: Capacity) {
  return reading(dim, p, capacity).level
}

export function processTip(p: TelemetryProcess) {
  return [p.name + ' ×' + p.count, 'CPU ' + p.cpu.toFixed(1) + '%',
    'GPU ' + (p.gpuPct === undefined ? '—' : p.gpuPct.toFixed(1) + '%'),
    '专用显存 ' + (p.vramMb === undefined ? '—' : p.vramMb + ' MB'), '内存 ' + p.memMb + ' MB'].join(' · ')
}

export function resourceHotspots(sample: TelemetrySample | null) {
  const capacity = {
    ramMb: (sample?.memory.totalGb ?? 0) * 1024,
    vramMb: sample?.processVramTotalMb ?? sample?.gpu?.vramTotalMb ?? 0
  }
  const columns = resources.map(dim => {
    // A legacy collector has only the composite ranking. An empty new ranking is authoritative.
    const candidates = sample?.topBy?.[dim] ?? sample?.top ?? []
    const rows = candidates.filter(p => dim !== 'gpu' || (p.gpuPct ?? 0) > 0 || (p.vramMb ?? 0) >= 64)
      .map(app => ({ app, ...reading(dim, app, capacity) }))
      .sort((a, b) => weight[b.level] - weight[a.level] || b.score - a.score ||
        (dim === 'gpu' ? (b.app.gpuPct ?? 0) - (a.app.gpuPct ?? 0) : 0) || a.app.name.localeCompare(b.app.name))
      .slice(0, 4)
    return { dim, rows, count: rows.filter(row => row.level !== 'normal').length }
  })
  // Each alert represents one application and one resource.
  const flagged = columns.flatMap(col => col.rows.filter(row => row.level !== 'normal'))
  const level: LoadLevel = flagged.some(row => row.level === 'high') ? 'high' : flagged.length ? 'warn' : 'normal'
  const leading = flagged.filter(row => row.level === level)
  let message = sample ? '当前各资源负载平稳，暂无大额占用应用' : '正在采集应用资源占用…'
  if (leading.length) {
    const examples = leading.slice(0, 2).map(row => appName(row.app.name) + '（' + row.reason + '）')
    message = '榜单中 ' + leading.length + ' 项' + (level === 'high' ? '大额占用' : '占用偏高') + ' · ' + examples.join(' · ')
  }
  return { columns, level, message }
}

