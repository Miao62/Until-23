import assert from 'node:assert/strict'
import test from 'node:test'
import { appName, processTip, resourceHotspots, resourceLevel } from '../src/shared/telemetry'
import type { TelemetryProcess, TelemetrySample } from '../src/shared/studio'

const capacity = { ramMb: 65536, vramMb: 16384 }
const processRow = (patch: Partial<TelemetryProcess> = {}): TelemetryProcess =>
  ({ name: 'example', count: 1, cpu: 0, memMb: 10, ...patch })
function sample(top: TelemetryProcess[], topBy?: TelemetrySample['topBy']): TelemetrySample {
  return { at: 0, uptimeSec: 0, cpu: { name: '', percent: 0, ghz: 0, cores: 1, processes: 0, threads: 0 },
    memory: { usedGb: 0, totalGb: 64, percent: 0 }, disk: { active: 0, readMb: 0, writeMb: 0, drives: [] },
    network: { name: '', downKb: 0, upKb: 0, linkMbps: 0 }, gpu: null, top, topBy }
}

test('CPU 的 15% 与 35% 分级包含边界值', () => {
  assert.deepEqual([14.9, 15, 34.9, 35].map(cpu => resourceLevel('cpu', processRow({ cpu }), capacity)),
    ['normal', 'warn', 'warn', 'high'])
})

test('GPU 算力、专用显存及容量占比独立触发告警', () => {
  assert.deepEqual([14.9, 15, 39.9, 40].map(gpuPct => resourceLevel('gpu', processRow({ gpuPct }), capacity)),
    ['normal', 'warn', 'warn', 'high'])
  assert.deepEqual([511, 512, 1535, 1536].map(vramMb => resourceLevel('gpu', processRow({ vramMb }), capacity)),
    ['normal', 'warn', 'warn', 'high'])
  assert.deepEqual([149, 150, 299, 300].map(vramMb =>
    resourceLevel('gpu', processRow({ vramMb }), { ...capacity, vramMb: 1000 })), ['normal', 'warn', 'warn', 'high'])
  assert.equal(resourceLevel('gpu', processRow(), { ramMb: 0, vramMb: 0 }), 'normal')
  assert.equal(resourceLevel('gpu', processRow({ gpuPct: 18, vramMb: 1800 }), capacity), 'high')
})

test('内存同时检查绝对容量与物理内存占比，缺少容量时仍能按 MB 判断', () => {
  assert.deepEqual([1535, 1536, 3071, 3072].map(memMb => resourceLevel('memory', processRow({ memMb }), capacity)),
    ['normal', 'warn', 'warn', 'high'])
  assert.deepEqual([199, 200, 399, 400].map(memMb =>
    resourceLevel('memory', processRow({ memMb }), { ...capacity, ramMb: 2000 })), ['normal', 'warn', 'warn', 'high'])
  assert.equal(resourceLevel('memory', processRow({ memMb: 3072 }), { ramMb: 0, vramMb: 0 }), 'high')
})

test('分维度排序与告警数独立，同应用可同时触发两项', () => {
  const chrome = processRow({ name: 'chrome', count: 5, cpu: 37, memMb: 4200 })
  const python = processRow({ name: 'python', gpuPct: 0, vramMb: 5950 })
  const engine = processRow({ name: '3D', gpuPct: 38 })
  const mixed = processRow({ name: 'mixed', gpuPct: 14.9, vramMb: 512 })
  const others = processRow({ name: 'quiet', gpuPct: 0, vramMb: 63 })
  const pool = [others, engine, mixed, python, chrome]
  const result = resourceHotspots(sample([], { cpu: [engine, chrome], gpu: pool, memory: [python, chrome] }))
  const [cpu, gpu, memory] = result.columns
  assert.equal(cpu.rows[0].app.name, 'chrome')
  assert.equal(memory.rows[0].app.name, 'chrome')
  assert.deepEqual(gpu.rows.map(r => r.app.name), ['python', '3D', 'mixed'])
  assert.equal(gpu.rows[0].label, '5.81 GB')
  assert.equal(gpu.rows[2].label, '14.9% · 512 MB')
  assert.equal(gpu.rows[2].reason, '显存 512 MB')
  assert.deepEqual(result.columns.map(col => col.count), [1, 3, 1])
  assert.equal(result.level, 'high')
  assert.match(result.message, /3 项大额占用.*Chrome.*CPU 37.0%.*Python.*显存 5.81 GB/)
  assert.equal(pool[0], others)
})

test('综合榜向后兼容，新分榜可为空，未知显存总量不触发容量占比', () => {
  const app = processRow({ name: 'Code.exe', cpu: 16, memMb: 320 })
  const legacy = resourceHotspots(sample([app]))
  assert.deepEqual(legacy.columns.map(col => col.rows.length), [1, 0, 1])
  assert.equal(legacy.level, 'warn')
  assert.match(legacy.message, /1 项占用偏高.*VS Code/)
  const native = sample([app], { cpu: [], gpu: [processRow({ vramMb: 120 })], memory: [] })
  native.gpu = { name: 'adapter', vramUsedMb: 120, vramTotalMb: 400, util: 0, tempC: 0 }
  assert.equal(resourceHotspots(native).level, 'high')
  native.processVramTotalMb = 0
  const calm = resourceHotspots(native)
  assert.deepEqual(calm.columns.map(col => col.rows.length), [0, 1, 0])
  assert.equal(calm.message, '当前各资源负载平稳，暂无大额占用应用')
  assert.match(resourceHotspots(null).message, /正在采集/)
})

test('友好名称不区分大小写，悬浮读数保留原始进程信息', () => {
  assert.deepEqual(['chrome', 'MSEDGE.EXE', 'Code', 'Antigravity', 'dwm', 'explorer', 'python', 'MyApp.exe']
    .map(appName), ['Chrome', 'Edge', 'VS Code', 'Antigravity', '桌面窗口管理器', '资源管理器', 'Python', 'MyApp'])
  assert.equal(processTip(processRow({ name: 'Code.exe', count: 3, cpu: 15, memMb: 1234, gpuPct: 8.1, vramMb: 65 })),
    'Code.exe ×3 · CPU 15.0% · GPU 8.1% · 专用显存 65 MB · 内存 1234 MB')
  assert.match(processTip(processRow()), /GPU — · 专用显存 —/)
})
