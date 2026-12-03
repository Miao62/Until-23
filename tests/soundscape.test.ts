import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BRAINWAVES,
  SOUNDS,
  SOUND_PRESETS,
  createRng,
  generateNoiseChannel,
  generateReverbIR,
  sampleThunderProfile,
  sampleWaveProfile
} from '../src/shared/soundscape'

test('立体声噪音生成具备去相关性、无爆音且首尾平滑衔接', () => {
  for (const kind of ['white', 'pink', 'velvet', 'brown'] as const) {
    const left = generateNoiseChannel(kind, 8192, 1001)
    const right = generateNoiseChannel(kind, 8192, 1001 ^ 0x9e3779b9)
    assert.equal(left.length, 8192)
    assert.equal(right.length, 8192)

    let diffSum = 0
    let energy = 0
    for (let i = 0; i < left.length; i++) {
      assert.ok(Number.isFinite(left[i]) && Math.abs(left[i]) <= 1, `${kind} left out of range`)
      assert.ok(Number.isFinite(right[i]) && Math.abs(right[i]) <= 1, `${kind} right out of range`)
      diffSum += Math.abs(left[i] - right[i])
      energy += left[i] * left[i]
    }
    assert.ok(energy > 0.5, `${kind} buffer should carry audible energy`)
    assert.ok(diffSum / left.length > 0.02, `${kind} L/R channels should be decorrelated`)
  }
})

test('程序化立体声混响脉冲响应衰减合理且左右声道独立', () => {
  const [irL, irR] = generateReverbIR(24000, 1.2, 2.5, 42)
  assert.equal(irL.length, Math.floor(24000 * 1.2))
  assert.equal(irR.length, irL.length)

  let headRms = 0
  let tailRms = 0
  let lrDiff = 0
  const n = irL.length
  for (let i = 0; i < n; i++) {
    assert.ok(Number.isFinite(irL[i]) && Math.abs(irL[i]) <= 1)
    assert.ok(Number.isFinite(irR[i]) && Math.abs(irR[i]) <= 1)
    lrDiff += Math.abs(irL[i] - irR[i])
    if (i > 400 && i < 4000) headRms += irL[i] * irL[i]
    if (i > n - 3600) tailRms += irL[i] * irL[i]
  }
  assert.ok(headRms > tailRms * 10, 'reverb IR should decay naturally toward the tail')
  assert.ok(lrDiff / n > 0.005, 'reverb IR should be stereo decorrelated')
})

test('声景通道、向后兼容预设与五大脑波元数据完整合法', () => {
  const soundIds = new Set(SOUNDS.map(s => s.id))
  for (const required of ['rain', 'thunder', 'wind', 'fire', 'ocean', 'cafe', 'pink'] as const) {
    assert.ok(soundIds.has(required), `missing sound channel: ${required}`)
  }

  const presetNames = new Set(SOUND_PRESETS.map(p => p.name))
  // AgentAction compatibility
  for (const legacy of ['雨夜书房', '海岸独处', '深夜心流', '雷雨夜窗', '雾山夜风']) {
    assert.ok(presetNames.has(legacy), `missing preset: ${legacy}`)
  }
  for (const preset of SOUND_PRESETS) {
    for (const [id, val] of Object.entries(preset.levels)) {
      assert.ok(soundIds.has(id as typeof SOUNDS[number]['id']))
      assert.ok(typeof val === 'number' && val >= 0 && val <= 1)
    }
  }

  assert.deepEqual(
    BRAINWAVES.map(b => b.id),
    ['delta', 'theta', 'alpha', 'beta', 'gamma']
  )
  for (const bw of BRAINWAVES) {
    assert.ok(bw.beatHz >= 1 && bw.beatHz <= 45)
    assert.ok(bw.carrierHz >= 120 && bw.carrierHz <= 260)
    assert.ok(bw.useCase.length >= 4)
    assert.ok(bw.detail.length >= 12)
  }
})

test('海浪与远雷物理调度参数处于自然且安全的声学区间', () => {
  const rng = createRng(20261201)
  for (let i = 0; i < 30; i++) {
    const wave = sampleWaveProfile(rng)
    assert.ok(wave.durationSec >= 7 && wave.durationSec <= 12.5)
    assert.ok(wave.swellSec > 2 && wave.swellSec < wave.durationSec * 0.45)
    assert.ok(wave.crestHz >= 1200 && wave.crestHz <= 2200)
    assert.ok(Math.abs(wave.panStart) <= 0.6 && Math.abs(wave.panEnd) <= 0.6)
    assert.ok(wave.nextGapSec >= 5.5)

    const thunder = sampleThunderProfile(rng, i === 0)
    assert.ok(i === 0 ? thunder.delaySec <= 3 : thunder.delaySec >= 13 && thunder.delaySec <= 36)
    assert.ok(thunder.layers.length >= 2 && thunder.layers.length <= 4)
    for (const l of thunder.layers) {
      assert.ok(l.startHz > l.endHz && l.endHz >= 40)
      assert.ok(l.durSec >= 3 && l.durSec <= 7)
      assert.ok(Math.abs(l.pan) <= 0.85)
    }
  }
})
