export type SoundId = 'rain' | 'thunder' | 'wind' | 'fire' | 'ocean' | 'cafe' | 'pink'
export type BrainwaveId = 'off' | 'delta' | 'theta' | 'alpha' | 'beta' | 'gamma'

export interface SoundMeta {
  id: SoundId
  name: string
  sub: string
}

export interface BrainwaveMeta {
  id: Exclude<BrainwaveId, 'off'>
  symbol: string
  name: string
  beatHz: number
  carrierHz: number
  bandLabel: string
  useCase: string
  detail: string
}

export interface SoundPreset {
  name: string
  levels: Partial<Record<SoundId, number>>
  brainwave?: BrainwaveId
  brainwaveLevel?: number
}

export interface SoundscapeState {
  playing: boolean
  levels: Record<SoundId, number>
  brainwave: BrainwaveId
  brainwaveLevel: number
}

export const SOUNDS: SoundMeta[] = [
  { id: 'rain', name: '夜雨', sub: '屋檐细雨' },
  { id: 'thunder', name: '远雷', sub: '雷雨低鸣' },
  { id: 'wind', name: '雾风', sub: '雾天山风' },
  { id: 'fire', name: '壁炉', sub: '暖木微响' },
  { id: 'ocean', name: '深海', sub: '潮汐呼吸' },
  { id: 'cafe', name: '书房', sub: '木屋暖室' },
  { id: 'pink', name: '粉噪', sub: '丝绒遮罩' }
]

export const BRAINWAVES: BrainwaveMeta[] = [
  {
    id: 'delta',
    symbol: 'δ',
    name: 'Delta',
    beatHz: 2,
    carrierHz: 150,
    bandLabel: '0.5–4 Hz · 深度休眠',
    useCase: '深度放松 · 睡前助眠',
    detail: '适合 23:00 收工后放空神经、舒缓焦虑与睡前酝酿困意，搭配夜雨或深海效果更佳。'
  },
  {
    id: 'theta',
    symbol: 'θ',
    name: 'Theta',
    beatHz: 6,
    carrierHz: 170,
    bandLabel: '4–8 Hz · 潜意识漫游',
    useCase: '灵感构思 · 冥想小憩',
    detail: '适合头脑风暴、创意发散、自由写作、闭目冥想，或午后 15 分钟恢复性小憩。'
  },
  {
    id: 'alpha',
    symbol: 'α',
    name: 'Alpha',
    beatHz: 10,
    carrierHz: 186,
    bandLabel: '8–13 Hz · 放松清醒',
    useCase: '平静专注 · 顺畅心流',
    detail: '最百搭耐听。适合日常写代码、阅读文献、学习吸收与长时段无压力心流工作。'
  },
  {
    id: 'beta',
    symbol: 'β',
    name: 'Beta',
    beatHz: 16,
    carrierHz: 200,
    bandLabel: '13–30 Hz · 活跃思维',
    useCase: '逻辑分析 · 高效推进',
    detail: '适合调试复杂 Bug、数学与架构推导、分析数据和需要保持高度清醒的工作时段。'
  },
  {
    id: 'gamma',
    symbol: 'γ',
    name: 'Gamma',
    beatHz: 40,
    carrierHz: 210,
    bandLabel: '30–50 Hz · 高频同步',
    useCase: '峰值聚焦 · 信息整合',
    detail: '适合短时冲刺攻坚、高密度记忆整理与深度复盘（建议单次聆听 20–45 分钟）。'
  }
]

// Preserve original preset names ('雨夜书房' | '海岸独处' | '深夜心流') for AgentAction compatibility
export const SOUND_PRESETS: SoundPreset[] = [
  { name: '雨夜书房', levels: { rain: 0.56, fire: 0.34, cafe: 0.16 }, brainwave: 'off' },
  { name: '雷雨夜窗', levels: { rain: 0.62, thunder: 0.52, wind: 0.24 }, brainwave: 'off' },
  { name: '雾山夜风', levels: { wind: 0.58, rain: 0.22 }, brainwave: 'theta', brainwaveLevel: 0.42 },
  { name: '海岸独处', levels: { ocean: 0.64, wind: 0.16, pink: 0.14 }, brainwave: 'off' },
  { name: '深夜心流', levels: { rain: 0.28, cafe: 0.34, pink: 0.24 }, brainwave: 'alpha', brainwaveLevel: 0.46 }
]

/* ================= Pure Testable DSP & Acoustic Helpers ================= */

export function createRng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0
  return Math.max(0, Math.min(1, v))
}

export function emptyLevels(): Record<SoundId, number> {
  return { rain: 0, thunder: 0, wind: 0, fire: 0, ocean: 0, cafe: 0, pink: 0 }
}

/**
 * Generates a single channel of bounded [-1, 1] noise with an equal-power
 * cosine crossfade seam so long buffers loop with zero click or dip.
 */
export function generateNoiseChannel(
  kind: 'white' | 'pink' | 'velvet' | 'brown',
  length: number,
  seed: number
): Float32Array {
  const n = Math.max(64, Math.floor(length))
  const out = new Float32Array(n)
  const rng = createRng(seed)

  if (kind === 'white') {
    for (let i = 0; i < n; i++) out[i] = rng() * 2 - 1
  } else if (kind === 'pink') {
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0
    for (let i = 0; i < n; i++) {
      const w = rng() * 2 - 1
      b0 = 0.99886 * b0 + w * 0.0555179
      b1 = 0.99332 * b1 + w * 0.0750759
      b2 = 0.96900 * b2 + w * 0.1538520
      b3 = 0.86650 * b3 + w * 0.3104856
      b4 = 0.55000 * b4 + w * 0.5329522
      b5 = -0.7616 * b5 - w * 0.0168980
      const sample = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.085
      b6 = w * 0.115926
      out[i] = Math.tanh(sample)
    }
  } else if (kind === 'velvet') {
    // Psychoacoustically warm pink-brown tilt (~ -4.2 dB/oct) for zero ear fatigue
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0
    let lp = 0
    for (let i = 0; i < n; i++) {
      const w = rng() * 2 - 1
      b0 = 0.99886 * b0 + w * 0.0555179
      b1 = 0.99332 * b1 + w * 0.0750759
      b2 = 0.96900 * b2 + w * 0.1538520
      b3 = 0.86650 * b3 + w * 0.3104856
      b4 = 0.55000 * b4 + w * 0.5329522
      b5 = -0.7616 * b5 - w * 0.0168980
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.095
      b6 = w * 0.115926
      lp = lp * 0.72 + pink * 0.28
      out[i] = Math.tanh(lp * 1.45)
    }
  } else {
    let last = 0
    for (let i = 0; i < n; i++) {
      const w = rng() * 2 - 1
      last = (last + 0.024 * w) / 1.024
      out[i] = Math.tanh(last * 3.0)
    }
  }

  // Equal-power cosine crossfade over leading/trailing edge so loops are seamless
  const fade = Math.min(4096, Math.max(16, Math.floor(n * 0.06)))
  for (let i = 0; i < fade; i++) {
    const t = i / fade
    const gainIn = Math.sin(t * Math.PI * 0.5)
    const gainOut = Math.cos(t * Math.PI * 0.5)
    out[i] = Math.max(-1, Math.min(1, out[i] * gainIn + out[n - fade + i] * gainOut))
  }

  return out
}

/**
 * Generates a warm stereo procedural room/sky impulse response (high-frequency damped)
 * for gluing dry noise channels into a believable physical space.
 */
export function generateReverbIR(
  sampleRate: number,
  seconds = 1.45,
  decay = 2.6,
  seed = 9001
): [Float32Array, Float32Array] {
  const len = Math.max(256, Math.floor(sampleRate * seconds))
  const left = new Float32Array(len)
  const right = new Float32Array(len)
  const rngL = createRng(seed)
  const rngR = createRng(seed ^ 0x5bf03635)

  let lpL = 0
  let lpR = 0
  for (let i = 0; i < len; i++) {
    const frac = i / len
    const env = Math.pow(1 - frac, decay)
    // Gentle early reflection swell in first 18ms so reverb feels warm, not harsh
    const onset = i < sampleRate * 0.018 ? i / (sampleRate * 0.018) : 1
    const damp = 0.22 + frac * 0.58
    lpL = lpL * damp + (rngL() * 2 - 1) * (1 - damp)
    lpR = lpR * damp + (rngR() * 2 - 1) * (1 - damp)
    left[i] = Math.max(-1, Math.min(1, lpL * env * onset * 0.9))
    right[i] = Math.max(-1, Math.min(1, lpR * env * onset * 0.9))
  }
  return [left, right]
}

export interface WaveProfile {
  durationSec: number
  swellSec: number
  crestHz: number
  panStart: number
  panEnd: number
  amp: number
  nextGapSec: number
}

export function sampleWaveProfile(rng: () => number): WaveProfile {
  const durationSec = 7.4 + rng() * 4.4
  const swellSec = durationSec * (0.31 + rng() * 0.08)
  const crestHz = 1250 + rng() * 850
  const dir = rng() > 0.5 ? 1 : -1
  const panStart = dir * -(0.22 + rng() * 0.26)
  const panEnd = dir * (0.22 + rng() * 0.26)
  const amp = 0.58 + rng() * 0.34
  const nextGapSec = Math.max(5.8, durationSec * (0.78 + rng() * 0.28))
  return { durationSec, swellSec, crestHz, panStart, panEnd, amp, nextGapSec }
}

export interface ThunderProfile {
  delaySec: number
  layers: { offsetSec: number; durSec: number; startHz: number; endHz: number; pan: number; amp: number }[]
}

export function sampleThunderProfile(rng: () => number, initial = false): ThunderProfile {
  const delaySec = initial ? 1.2 + rng() * 1.1 : 13 + rng() * 22
  const count = 2 + Math.floor(rng() * 3) // 2..4 rolling cloud layers
  const basePan = (rng() * 2 - 1) * 0.65
  const layers = Array.from({ length: count }, (_, idx) => {
    const offsetSec = idx === 0 ? 0 : idx * (0.45 + rng() * 0.55)
    const durSec = idx === 0 ? 3.8 + rng() * 2.2 : 3.0 + rng() * 3.2
    const startHz = idx === 0 ? 190 + rng() * 150 : 120 + rng() * 95
    const endHz = 44 + rng() * 28
    const pan = Math.max(-0.85, Math.min(0.85, basePan + (rng() - 0.5) * 0.45))
    const amp = idx === 0 ? 0.68 + rng() * 0.25 : (0.45 + rng() * 0.28) / (1 + idx * 0.25)
    return { offsetSec, durSec, startHz, endHz, pan, amp }
  })
  return { delaySec, layers }
}

/* ================= Web Audio Physical Soundscape Engine ================= */

interface ChannelNode {
  gain: GainNode
  startSchedulers?: () => void
  stopSchedulers?: () => void
  cleanup: () => void
}

function createStereoBuffer(
  ctx: AudioContext,
  kind: 'white' | 'pink' | 'velvet' | 'brown',
  seconds: number,
  seed: number
): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds)
  const buf = ctx.createBuffer(2, len, ctx.sampleRate)
  buf.getChannelData(0).set(generateNoiseChannel(kind, len, seed))
  buf.getChannelData(1).set(generateNoiseChannel(kind, len, seed ^ 0x9e3779b9))
  return buf
}

function createShortBurstBuffer(ctx: AudioContext, seconds: number, kind: 'white' | 'pink' | 'brown', seed: number): AudioBuffer {
  return createStereoBuffer(ctx, kind, seconds, seed)
}

class SoundscapeEngine {
  private ctx: AudioContext | null = null
  private master: GainNode | null = null
  private dryBus: GainNode | null = null
  private reverbSend: GainNode | null = null
  private compressor: DynamicsCompressorNode | null = null
  private channels = new Map<SoundId, ChannelNode>()

  // Brainwave true-stereo binaural nodes (bypasses reverb to preserve L/R phase separation)
  private bwLeftOsc: OscillatorNode | null = null
  private bwRightOsc: OscillatorNode | null = null
  private bwGain: GainNode | null = null

  private playing = false
  private levels: Record<SoundId, number> = { ...emptyLevels(), rain: 0.5 }
  private brainwave: BrainwaveId = 'off'
  private brainwaveLevel = 0.45
  private suspendTimer: ReturnType<typeof setTimeout> | null = null
  private thunderPrimed = false

  private ensureContext() {
    if (this.ctx) return this.ctx
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const ctx = new AudioCtx()

    // Master dynamics & acoustic polish bus
    const dcBlock = ctx.createBiquadFilter()
    dcBlock.type = 'highpass'
    dcBlock.frequency.value = 28

    const airSoft = ctx.createBiquadFilter()
    airSoft.type = 'lowpass'
    airSoft.frequency.value = 10800

    const compressor = ctx.createDynamicsCompressor()
    compressor.threshold.value = -14
    compressor.knee.value = 18
    compressor.ratio.value = 3
    compressor.attack.value = 0.012
    compressor.release.value = 0.22

    const master = ctx.createGain()
    master.gain.value = 0.0001

    const dryBus = ctx.createGain()
    dryBus.gain.value = 1
    dryBus.connect(dcBlock).connect(airSoft).connect(compressor)

    // Procedural warm room / sky reverb bus
    const reverbSend = ctx.createGain()
    reverbSend.gain.value = 1
    const convolver = ctx.createConvolver()
    const [irL, irR] = generateReverbIR(ctx.sampleRate, 1.45, 2.6, 2323)
    const irBuf = ctx.createBuffer(2, irL.length, ctx.sampleRate)
    irBuf.getChannelData(0).set(irL)
    irBuf.getChannelData(1).set(irR)
    convolver.buffer = irBuf

    const revLp = ctx.createBiquadFilter()
    revLp.type = 'lowpass'
    revLp.frequency.value = 3600
    const revWet = ctx.createGain()
    revWet.gain.value = 0.42
    reverbSend.connect(convolver).connect(revLp).connect(revWet).connect(compressor)

    compressor.connect(master).connect(ctx.destination)

    this.ctx = ctx
    this.master = master
    this.dryBus = dryBus
    this.reverbSend = reverbSend
    this.compressor = compressor

    this.buildChannels(ctx, dryBus, reverbSend)
    this.buildBrainwave(ctx, compressor)
    return ctx
  }

  private buildBrainwave(ctx: AudioContext, destination: AudioNode) {
    const leftOsc = ctx.createOscillator()
    const rightOsc = ctx.createOscillator()
    leftOsc.type = 'sine'
    rightOsc.type = 'sine'
    leftOsc.frequency.value = 186
    rightOsc.frequency.value = 196

    // Warm low-pass softening so binaural tone feels plush and soothing
    const leftLp = ctx.createBiquadFilter()
    leftLp.type = 'lowpass'
    leftLp.frequency.value = 420
    const rightLp = ctx.createBiquadFilter()
    rightLp.type = 'lowpass'
    rightLp.frequency.value = 420

    const merger = ctx.createChannelMerger(2)
    leftOsc.connect(leftLp).connect(merger, 0, 0)
    rightOsc.connect(rightLp).connect(merger, 0, 1)

    const bwGain = ctx.createGain()
    bwGain.gain.value = 0.0001
    merger.connect(bwGain).connect(destination)

    leftOsc.start()
    rightOsc.start()

    this.bwLeftOsc = leftOsc
    this.bwRightOsc = rightOsc
    this.bwGain = bwGain
  }

  private buildChannels(ctx: AudioContext, dryBus: GainNode, reverbSend: GainNode) {
    // Shared short event burst buffers (each with distinct seeds) for procedural micro-events
    const dropBurstBuf = createShortBurstBuffer(ctx, 0.25, 'white', 101)
    const thunderBuf = createShortBurstBuffer(ctx, 8, 'brown', 202)
    const crackleBurstBuf = createShortBurstBuffer(ctx, 0.2, 'white', 303)
    const waveBrownBuf = createShortBurstBuffer(ctx, 13, 'brown', 404)
    const waveFoamBuf = createShortBurstBuffer(ctx, 11, 'pink', 505)
    const pageBuf = createShortBurstBuffer(ctx, 0.5, 'pink', 606)

    // 1. RAIN (夜雨 · 屋檐细雨): Distant rain bed + gust filter drift + eaves patter + stochastic raindrops
    {
      const gain = ctx.createGain()
      gain.gain.value = 0
      gain.connect(dryBus)
      const revTap = ctx.createGain()
      revTap.gain.value = 0.2
      gain.connect(revTap).connect(reverbSend)

      // Layer A: Distant rain curtain with slow wind-gust LP drift
      const bedSrc = ctx.createBufferSource()
      bedSrc.buffer = createStereoBuffer(ctx, 'pink', 15, 1101)
      bedSrc.loop = true
      const hp = ctx.createBiquadFilter()
      hp.type = 'highpass'
      hp.frequency.value = 340
      const lp = ctx.createBiquadFilter()
      lp.type = 'lowpass'
      lp.frequency.value = 2400
      const gustLfo = ctx.createOscillator()
      gustLfo.type = 'sine'
      gustLfo.frequency.value = 0.067
      const gustDepth = ctx.createGain()
      gustDepth.gain.value = 620
      gustLfo.connect(gustDepth).connect(lp.frequency)
      const bedGain = ctx.createGain()
      bedGain.gain.value = 0.64
      bedSrc.connect(hp).connect(lp).connect(bedGain).connect(gain)

      // Layer B: Mid-high fine eaves/leaves rain patter (decorrelated & slightly pitched)
      const patSrc = ctx.createBufferSource()
      patSrc.buffer = createStereoBuffer(ctx, 'pink', 13, 1102)
      patSrc.loop = true
      patSrc.playbackRate.value = 1.018
      const patBp = ctx.createBiquadFilter()
      patBp.type = 'bandpass'
      patBp.frequency.value = 3600
      patBp.Q.value = 0.75
      const patGain = ctx.createGain()
      patGain.gain.value = 0.22
      patSrc.connect(patBp).connect(patGain).connect(gain)

      bedSrc.start()
      patSrc.start()
      gustLfo.start()

      // Layer C: Stochastic close raindrops on window/eaves
      let timer: ReturnType<typeof setTimeout> | null = null
      let active = false
      const scheduleDrop = () => {
        if (!active || !this.ctx) return
        const now = ctx.currentTime
        const dropsInCluster = Math.random() > 0.76 ? 2 : 1
        for (let k = 0; k < dropsInCluster; k++) {
          const offset = k * (0.04 + Math.random() * 0.07)
          const src = ctx.createBufferSource()
          src.buffer = dropBurstBuf
          const bp = ctx.createBiquadFilter()
          bp.type = 'bandpass'
          bp.frequency.value = 1400 + Math.random() * 3400
          bp.Q.value = 2.4 + Math.random() * 3.2
          const env = ctx.createGain()
          const dur = 0.012 + Math.random() * 0.032
          const peak = 0.035 + Math.random() * 0.065
          env.gain.setValueAtTime(0.0001, now + offset)
          env.gain.exponentialRampToValueAtTime(peak, now + offset + 0.0025)
          env.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur)
          const pan = ctx.createStereoPanner()
          pan.pan.value = (Math.random() * 2 - 1) * 0.85
          src.connect(bp).connect(env).connect(pan).connect(gain)
          src.start(now + offset, Math.random() * 0.14, dur + 0.02)
        }
        timer = setTimeout(scheduleDrop, 85 + Math.random() * 235)
      }

      this.channels.set('rain', {
        gain,
        startSchedulers: () => {
          if (active) return
          active = true
          timer = setTimeout(scheduleDrop, 120)
        },
        stopSchedulers: () => {
          active = false
          if (timer) { clearTimeout(timer); timer = null }
        },
        cleanup: () => {
          active = false
          if (timer) clearTimeout(timer)
          bedSrc.stop(); patSrc.stop(); gustLfo.stop()
        }
      })
    }

    // 2. THUNDER (远雷 · 雷雨低鸣): Distant low storm atmosphere + multi-layered rolling thunder
    {
      const gain = ctx.createGain()
      gain.gain.value = 0
      gain.connect(dryBus)
      const revTap = ctx.createGain()
      revTap.gain.value = 0.58 // Deep sky echo for distant thunder
      gain.connect(revTap).connect(reverbSend)

      // Faint low storm pressure floor
      const floorSrc = ctx.createBufferSource()
      floorSrc.buffer = createStereoBuffer(ctx, 'brown', 14, 2101)
      floorSrc.loop = true
      const floorLp = ctx.createBiquadFilter()
      floorLp.type = 'lowpass'
      floorLp.frequency.value = 92
      const floorGain = ctx.createGain()
      floorGain.gain.value = 0.11
      floorSrc.connect(floorLp).connect(floorGain).connect(gain)
      floorSrc.start()

      let timer: ReturnType<typeof setTimeout> | null = null
      let active = false
      const triggerThunder = () => {
        if (!active || !this.ctx) return
        const profile = sampleThunderProfile(Math.random, false)
        const now = ctx.currentTime
        for (const layer of profile.layers) {
          const startAt = now + layer.offsetSec
          const src = ctx.createBufferSource()
          src.buffer = thunderBuf
          src.loop = true
          const lp = ctx.createBiquadFilter()
          lp.type = 'lowpass'
          lp.Q.value = 0.85
          lp.frequency.setValueAtTime(layer.startHz, startAt)
          lp.frequency.exponentialRampToValueAtTime(layer.endHz, startAt + layer.durSec)

          const env = ctx.createGain()
          const attack = 0.22 + Math.random() * 0.35
          env.gain.setValueAtTime(0.0001, startAt)
          env.gain.linearRampToValueAtTime(layer.amp, startAt + attack)
          // Subtle rolling secondary rumble mid-decay
          const midT = startAt + attack + layer.durSec * 0.32
          env.gain.linearRampToValueAtTime(layer.amp * 0.56, midT)
          env.gain.linearRampToValueAtTime(layer.amp * 0.72, midT + 0.35)
          env.gain.exponentialRampToValueAtTime(0.0001, startAt + layer.durSec)

          const pan = ctx.createStereoPanner()
          pan.pan.value = layer.pan
          src.connect(lp).connect(env).connect(pan).connect(gain)
          src.start(startAt, Math.random() * 3)
          src.stop(startAt + layer.durSec + 0.15)
        }
        timer = setTimeout(triggerThunder, profile.delaySec * 1000)
      }

      this.channels.set('thunder', {
        gain,
        startSchedulers: () => {
          if (active) return
          active = true
          const first = sampleThunderProfile(Math.random, !this.thunderPrimed)
          this.thunderPrimed = true
          timer = setTimeout(triggerThunder, first.delaySec * 1000)
        },
        stopSchedulers: () => {
          active = false
          if (timer) { clearTimeout(timer); timer = null }
        },
        cleanup: () => {
          active = false
          if (timer) clearTimeout(timer)
          floorSrc.stop()
        }
      })
    }

    // 3. WIND (雾风 · 雾天山风): Misty mountain air + dual high-Q drifting resonant gusts
    {
      const gain = ctx.createGain()
      gain.gain.value = 0
      gain.connect(dryBus)
      const revTap = ctx.createGain()
      revTap.gain.value = 0.36
      gain.connect(revTap).connect(reverbSend)

      // Layer A: Humid misty mountain air floor
      const airSrc = ctx.createBufferSource()
      airSrc.buffer = createStereoBuffer(ctx, 'velvet', 16, 3101)
      airSrc.loop = true
      const airLp = ctx.createBiquadFilter()
      airLp.type = 'lowpass'
      airLp.frequency.value = 420
      const airGain = ctx.createGain()
      airGain.gain.value = 0.44
      const airLfo = ctx.createOscillator()
      airLfo.type = 'sine'
      airLfo.frequency.value = 0.055
      const airLfoDepth = ctx.createGain()
      airLfoDepth.gain.value = 0.15
      airLfo.connect(airLfoDepth).connect(airGain.gain)
      airSrc.connect(airLp).connect(airGain).connect(gain)

      // Layer B1: Low whistling ridge gust (drifting 210–510 Hz)
      const g1Src = ctx.createBufferSource()
      g1Src.buffer = createStereoBuffer(ctx, 'pink', 15, 3102)
      g1Src.loop = true
      const g1Bp = ctx.createBiquadFilter()
      g1Bp.type = 'bandpass'
      g1Bp.frequency.value = 340
      g1Bp.Q.value = 4.2
      const g1FreqLfo = ctx.createOscillator()
      g1FreqLfo.type = 'sine'
      g1FreqLfo.frequency.value = 0.043
      const g1FreqDepth = ctx.createGain()
      g1FreqDepth.gain.value = 145
      g1FreqLfo.connect(g1FreqDepth).connect(g1Bp.frequency)
      const g1Pan = ctx.createStereoPanner()
      const g1PanLfo = ctx.createOscillator()
      g1PanLfo.type = 'sine'
      g1PanLfo.frequency.value = 0.029
      const g1PanDepth = ctx.createGain()
      g1PanDepth.gain.value = 0.55
      g1PanLfo.connect(g1PanDepth).connect(g1Pan.pan)
      const g1Gain = ctx.createGain()
      g1Gain.gain.value = 0.34
      g1Src.connect(g1Bp).connect(g1Gain).connect(g1Pan).connect(gain)

      // Layer B2: Upper mist-through-pines sigh (drifting 380–760 Hz)
      const g2Src = ctx.createBufferSource()
      g2Src.buffer = createStereoBuffer(ctx, 'pink', 14, 3103)
      g2Src.loop = true
      const g2Bp = ctx.createBiquadFilter()
      g2Bp.type = 'bandpass'
      g2Bp.frequency.value = 560
      g2Bp.Q.value = 5.4
      const g2FreqLfo = ctx.createOscillator()
      g2FreqLfo.type = 'sine'
      g2FreqLfo.frequency.value = 0.061
      const g2FreqDepth = ctx.createGain()
      g2FreqDepth.gain.value = 185
      g2FreqLfo.connect(g2FreqDepth).connect(g2Bp.frequency)
      const g2Gain = ctx.createGain()
      g2Gain.gain.value = 0.22
      const g2AmpLfo = ctx.createOscillator()
      g2AmpLfo.type = 'sine'
      g2AmpLfo.frequency.value = 0.037
      const g2AmpDepth = ctx.createGain()
      g2AmpDepth.gain.value = 0.14
      g2AmpLfo.connect(g2AmpDepth).connect(g2Gain.gain)
      const g2Pan = ctx.createStereoPanner()
      g2Pan.pan.value = 0.28
      g2Src.connect(g2Bp).connect(g2Gain).connect(g2Pan).connect(gain)

      airSrc.start(); airLfo.start()
      g1Src.start(); g1FreqLfo.start(); g1PanLfo.start()
      g2Src.start(); g2FreqLfo.start(); g2AmpLfo.start()

      this.channels.set('wind', {
        gain,
        cleanup: () => {
          airSrc.stop(); airLfo.stop()
          g1Src.stop(); g1FreqLfo.stop(); g1PanLfo.stop()
          g2Src.stop(); g2FreqLfo.stop(); g2AmpLfo.stop()
        }
      })
    }

    // 4. FIRE (壁炉 · 暖木微响): Flickering hearth draft + flame hiss + real-time wood pops & crackles
    {
      const gain = ctx.createGain()
      gain.gain.value = 0
      gain.connect(dryBus)
      const revTap = ctx.createGain()
      revTap.gain.value = 0.18
      gain.connect(revTap).connect(reverbSend)

      // Layer A: Flickering low hearth draft (dual non-harmonic LFOs)
      const rumbleSrc = ctx.createBufferSource()
      rumbleSrc.buffer = createStereoBuffer(ctx, 'brown', 14, 4101)
      rumbleSrc.loop = true
      const lp = ctx.createBiquadFilter()
      lp.type = 'lowpass'
      lp.frequency.value = 185
      const lfoA = ctx.createOscillator()
      lfoA.frequency.value = 0.23
      const lfoADepth = ctx.createGain()
      lfoADepth.gain.value = 48
      lfoA.connect(lfoADepth).connect(lp.frequency)
      const lfoB = ctx.createOscillator()
      lfoB.frequency.value = 0.61
      const lfoBDepth = ctx.createGain()
      lfoBDepth.gain.value = 0.14
      const rumbleGain = ctx.createGain()
      rumbleGain.gain.value = 0.72
      lfoB.connect(lfoBDepth).connect(rumbleGain.gain)
      rumbleSrc.connect(lp).connect(rumbleGain).connect(gain)

      // Layer B: Soft flame air hiss
      const hissSrc = ctx.createBufferSource()
      hissSrc.buffer = createStereoBuffer(ctx, 'pink', 12, 4102)
      hissSrc.loop = true
      const hissBp = ctx.createBiquadFilter()
      hissBp.type = 'bandpass'
      hissBp.frequency.value = 920
      hissBp.Q.value = 0.85
      const hissGain = ctx.createGain()
      hissGain.gain.value = 0.11
      hissSrc.connect(hissBp).connect(hissGain).connect(gain)

      rumbleSrc.start(); hissSrc.start(); lfoA.start(); lfoB.start()

      // Layer C: Stochastic wood sap pops & ember crackles (zero looping!)
      let timer: ReturnType<typeof setTimeout> | null = null
      let active = false
      const scheduleCrackle = () => {
        if (!active || !this.ctx) return
        const now = ctx.currentTime
        const burstCount = Math.random() > 0.72 ? (Math.random() > 0.5 ? 3 : 2) : 1
        for (let i = 0; i < burstCount; i++) {
          const offset = i * (0.025 + Math.random() * 0.065)
          const isWoodPop = Math.random() > 0.68
          const src = ctx.createBufferSource()
          src.buffer = crackleBurstBuf
          const bp = ctx.createBiquadFilter()
          bp.type = 'bandpass'
          bp.frequency.value = isWoodPop ? 780 + Math.random() * 920 : 2800 + Math.random() * 3400
          bp.Q.value = isWoodPop ? 2.8 : 2.1
          const dur = isWoodPop ? 0.016 + Math.random() * 0.022 : 0.004 + Math.random() * 0.009
          const peak = isWoodPop ? 0.24 + Math.random() * 0.24 : 0.14 + Math.random() * 0.22
          const env = ctx.createGain()
          env.gain.setValueAtTime(0.0001, now + offset)
          env.gain.exponentialRampToValueAtTime(peak, now + offset + 0.0018)
          env.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur)
          const pan = ctx.createStereoPanner()
          pan.pan.value = (Math.random() * 2 - 1) * 0.58
          src.connect(bp).connect(env).connect(pan).connect(gain)
          src.start(now + offset, Math.random() * 0.12, dur + 0.015)
        }
        timer = setTimeout(scheduleCrackle, 110 + Math.random() * 640)
      }

      this.channels.set('fire', {
        gain,
        startSchedulers: () => {
          if (active) return
          active = true
          timer = setTimeout(scheduleCrackle, 180)
        },
        stopSchedulers: () => {
          active = false
          if (timer) { clearTimeout(timer); timer = null }
        },
        cleanup: () => {
          active = false
          if (timer) clearTimeout(timer)
          rumbleSrc.stop(); hissSrc.stop(); lfoA.stop(); lfoB.stop()
        }
      })
    }

    // 5. OCEAN (深海 · 潮汐呼吸): Distant undercurrent + asymmetric physical shoreline wave scheduler
    {
      const gain = ctx.createGain()
      gain.gain.value = 0
      gain.connect(dryBus)
      const revTap = ctx.createGain()
      revTap.gain.value = 0.26
      gain.connect(revTap).connect(reverbSend)

      // Steady deep ocean undercurrent so troughs never drop to awkward silence
      const bedSrc = ctx.createBufferSource()
      bedSrc.buffer = createStereoBuffer(ctx, 'brown', 17, 5101)
      bedSrc.loop = true
      const bedLp = ctx.createBiquadFilter()
      bedLp.type = 'lowpass'
      bedLp.frequency.value = 210
      const bedGain = ctx.createGain()
      bedGain.gain.value = 0.22
      bedSrc.connect(bedLp).connect(bedGain).connect(gain)
      bedSrc.start()

      let timer: ReturnType<typeof setTimeout> | null = null
      let active = false
      const spawnWave = () => {
        if (!active || !this.ctx) return
        const w = sampleWaveProfile(Math.random)
        const now = ctx.currentTime

        // Main wave body (brown surge + dynamic LP opening at crest)
        const body = ctx.createBufferSource()
        body.buffer = waveBrownBuf
        body.loop = true
        const lp = ctx.createBiquadFilter()
        lp.type = 'lowpass'
        lp.frequency.setValueAtTime(155, now)
        lp.frequency.exponentialRampToValueAtTime(w.crestHz, now + w.swellSec)
        lp.frequency.exponentialRampToValueAtTime(150, now + w.durationSec)

        const bodyEnv = ctx.createGain()
        bodyEnv.gain.setValueAtTime(0.0001, now)
        bodyEnv.gain.linearRampToValueAtTime(w.amp * 0.78, now + w.swellSec)
        bodyEnv.gain.exponentialRampToValueAtTime(0.0001, now + w.durationSec)

        const pan = ctx.createStereoPanner()
        pan.pan.setValueAtTime(w.panStart, now)
        pan.pan.linearRampToValueAtTime(w.panEnd, now + w.durationSec)

        body.connect(lp).connect(bodyEnv).connect(pan).connect(gain)
        body.start(now, Math.random() * 5)
        body.stop(now + w.durationSec + 0.15)

        // Shoreline whitewater foam bloom at crest & slow shingle recede
        const foam = ctx.createBufferSource()
        foam.buffer = waveFoamBuf
        foam.loop = true
        const foamHp = ctx.createBiquadFilter()
        foamHp.type = 'highpass'
        foamHp.frequency.value = 920
        const foamLp = ctx.createBiquadFilter()
        foamLp.type = 'lowpass'
        foamLp.frequency.value = 4600
        const foamEnv = ctx.createGain()
        const foamStart = now + w.swellSec * 0.72
        foamEnv.gain.setValueAtTime(0.0001, foamStart)
        foamEnv.gain.linearRampToValueAtTime(w.amp * 0.22, now + w.swellSec * 1.08)
        foamEnv.gain.exponentialRampToValueAtTime(0.0001, now + w.durationSec * 0.96)
        foam.connect(foamHp).connect(foamLp).connect(foamEnv).connect(pan)
        foam.start(foamStart, Math.random() * 5)
        foam.stop(now + w.durationSec + 0.1)

        timer = setTimeout(spawnWave, w.nextGapSec * 1000)
      }

      this.channels.set('ocean', {
        gain,
        startSchedulers: () => {
          if (active) return
          active = true
          spawnWave()
        },
        stopSchedulers: () => {
          active = false
          if (timer) { clearTimeout(timer); timer = null }
        },
        cleanup: () => {
          active = false
          if (timer) clearTimeout(timer)
          bedSrc.stop()
        }
      })
    }

    // 6. CAFE / STUDY (书房 · 木屋暖室): Warm room tone + diffused formant murmur + subtle page rustle
    {
      const gain = ctx.createGain()
      gain.gain.value = 0
      gain.connect(dryBus)
      const revTap = ctx.createGain()
      revTap.gain.value = 0.44
      gain.connect(revTap).connect(reverbSend)

      // Warm enclosed wooden room tone
      const roomSrc = ctx.createBufferSource()
      roomSrc.buffer = createStereoBuffer(ctx, 'velvet', 16, 6101)
      roomSrc.loop = true
      const roomLp = ctx.createBiquadFilter()
      roomLp.type = 'lowpass'
      roomLp.frequency.value = 340
      const roomGain = ctx.createGain()
      roomGain.gain.value = 0.48
      roomSrc.connect(roomLp).connect(roomGain).connect(gain)
      roomSrc.start()

      // Soft diffused 3-band formant murmur (warm distant room presence, non-distracting)
      const murSrc = ctx.createBufferSource()
      murSrc.buffer = createStereoBuffer(ctx, 'pink', 15, 6102)
      murSrc.loop = true
      const formants: OscillatorNode[] = []
      const specs: [number, number, number, number][] = [
        [310, 0.08, 0.14, -0.32],
        [760, 0.13, 0.11, 0.25],
        [1450, 0.19, 0.06, -0.1]
      ]
      for (const [freq, rate, baseGain, panVal] of specs) {
        const bp = ctx.createBiquadFilter()
        bp.type = 'bandpass'
        bp.frequency.value = freq
        bp.Q.value = 2.0
        const fg = ctx.createGain()
        fg.gain.value = baseGain
        const lfo = ctx.createOscillator()
        lfo.frequency.value = rate
        const ld = ctx.createGain()
        ld.gain.value = baseGain * 0.55
        lfo.connect(ld).connect(fg.gain)
        const pan = ctx.createStereoPanner()
        pan.pan.value = panVal
        murSrc.connect(bp).connect(fg).connect(pan).connect(gain)
        lfo.start()
        formants.push(lfo)
      }
      murSrc.start()

      // Rare whisper-soft study details (gentle page turn rustle)
      let timer: ReturnType<typeof setTimeout> | null = null
      let active = false
      const scheduleDetail = () => {
        if (!active || !this.ctx) return
        const now = ctx.currentTime
        const src = ctx.createBufferSource()
        src.buffer = pageBuf
        const bp = ctx.createBiquadFilter()
        bp.type = 'bandpass'
        bp.frequency.setValueAtTime(1900, now)
        bp.frequency.exponentialRampToValueAtTime(3600, now + 0.17)
        bp.Q.value = 1.6
        const env = ctx.createGain()
        env.gain.setValueAtTime(0.0001, now)
        env.gain.linearRampToValueAtTime(0.042, now + 0.055)
        env.gain.exponentialRampToValueAtTime(0.0001, now + 0.22)
        const pan = ctx.createStereoPanner()
        pan.pan.value = (Math.random() * 2 - 1) * 0.45
        src.connect(bp).connect(env).connect(pan).connect(gain)
        src.start(now, Math.random() * 0.15, 0.26)
        timer = setTimeout(scheduleDetail, 5500 + Math.random() * 8500)
      }

      this.channels.set('cafe', {
        gain,
        startSchedulers: () => {
          if (active) return
          active = true
          timer = setTimeout(scheduleDetail, 3200 + Math.random() * 3000)
        },
        stopSchedulers: () => {
          active = false
          if (timer) { clearTimeout(timer); timer = null }
        },
        cleanup: () => {
          active = false
          if (timer) clearTimeout(timer)
          roomSrc.stop(); murSrc.stop()
          for (const o of formants) o.stop()
        }
      })
    }

    // 7. PINK (粉噪 · 丝绒专注遮罩): Independent 18s velvet pink-brown blanket
    {
      const gain = ctx.createGain()
      gain.gain.value = 0
      gain.connect(dryBus)

      const src = ctx.createBufferSource()
      src.buffer = createStereoBuffer(ctx, 'velvet', 18, 7101)
      src.loop = true
      const warm = ctx.createBiquadFilter()
      warm.type = 'lowshelf'
      warm.frequency.value = 160
      warm.gain.value = 2.0
      const lp = ctx.createBiquadFilter()
      lp.type = 'lowpass'
      lp.frequency.value = 4600
      const inner = ctx.createGain()
      inner.gain.value = 0.68
      src.connect(warm).connect(lp).connect(inner).connect(gain)
      src.start()
      this.channels.set('pink', { gain, cleanup: () => src.stop() })
    }
  }

  private syncGains() {
    if (!this.ctx || !this.master) return
    const now = this.ctx.currentTime
    const targetMaster = this.playing ? 0.62 : 0.0001

    if (this.suspendTimer) {
      clearTimeout(this.suspendTimer)
      this.suspendTimer = null
    }

    this.master.gain.cancelScheduledValues(now)
    this.master.gain.setTargetAtTime(targetMaster, now, this.playing ? 0.18 : 0.16)

    for (const [id, ch] of this.channels) {
      const v = clamp01(this.levels[id] ?? 0)
      ch.gain.gain.cancelScheduledValues(now)
      ch.gain.gain.setTargetAtTime(v * 0.78, now, 0.14)
      if (this.playing && v > 0.01) ch.startSchedulers?.()
      else ch.stopSchedulers?.()
    }

    // Sync binaural brainwave oscillators & gentle background level
    if (this.bwLeftOsc && this.bwRightOsc && this.bwGain) {
      const meta = BRAINWAVES.find(b => b.id === this.brainwave)
      if (meta && this.playing && this.brainwaveLevel > 0.01) {
        this.bwLeftOsc.frequency.setTargetAtTime(meta.carrierHz, now, 0.22)
        this.bwRightOsc.frequency.setTargetAtTime(meta.carrierHz + meta.beatHz, now, 0.22)
        // Conservative, warm level so brainwave blends naturally under ambient noise
        this.bwGain.gain.cancelScheduledValues(now)
        this.bwGain.gain.setTargetAtTime(clamp01(this.brainwaveLevel) * 0.13, now, 0.24)
      } else {
        this.bwGain.gain.cancelScheduledValues(now)
        this.bwGain.gain.setTargetAtTime(0.0001, now, 0.18)
      }
    }

    // Suspend AudioContext after smooth fade-out so idle CPU stays 0%
    if (!this.playing) {
      this.thunderPrimed = false
      const ctxRef = this.ctx
      this.suspendTimer = setTimeout(() => {
        if (!this.playing && ctxRef.state === 'running') {
          void ctxRef.suspend()
        }
      }, 750)
    }
  }

  private hasAnyActiveSource() {
    const anySound = Object.values(this.levels).some(v => v > 0.01)
    const anyBw = this.brainwave !== 'off' && this.brainwaveLevel > 0.01
    return anySound || anyBw
  }

  setPlaying(next: boolean) {
    this.playing = next
    if (next) {
      if (!this.hasAnyActiveSource()) this.levels.rain = 0.5
      const ctx = this.ensureContext()
      if (ctx.state === 'suspended') void ctx.resume()
    }
    this.syncGains()
  }

  setLevel(id: SoundId, value: number) {
    const v = clamp01(value)
    const wasOff = (this.levels[id] ?? 0) <= 0.01
    this.levels[id] = v
    if (id === 'thunder' && wasOff && v > 0.01) this.thunderPrimed = false
    if (v > 0.01 && !this.playing) {
      this.playing = true
      const ctx = this.ensureContext()
      if (ctx.state === 'suspended') void ctx.resume()
    }
    if (this.ctx) this.syncGains()
  }

  setBrainwave(id: BrainwaveId) {
    this.brainwave = id
    if (id !== 'off') {
      if (this.brainwaveLevel <= 0.02) this.brainwaveLevel = 0.45
      if (!this.playing) {
        this.playing = true
        const ctx = this.ensureContext()
        if (ctx.state === 'suspended') void ctx.resume()
      }
    }
    if (this.ctx) this.syncGains()
  }

  setBrainwaveLevel(value: number) {
    this.brainwaveLevel = clamp01(value)
    if (this.brainwaveLevel > 0.01 && this.brainwave !== 'off' && !this.playing) {
      this.playing = true
      const ctx = this.ensureContext()
      if (ctx.state === 'suspended') void ctx.resume()
    }
    if (this.ctx) this.syncGains()
  }

  applyPreset(presetOrLevels: SoundPreset | Partial<Record<SoundId, number>>) {
    const isPreset = 'levels' in presetOrLevels && typeof (presetOrLevels as SoundPreset).name === 'string'
    const lvls = isPreset ? (presetOrLevels as SoundPreset).levels : (presetOrLevels as Partial<Record<SoundId, number>>)
    const wasThunderOff = this.levels.thunder <= 0.01
    for (const s of SOUNDS) this.levels[s.id] = clamp01(lvls[s.id] ?? 0)
    if (wasThunderOff && this.levels.thunder > 0.01) this.thunderPrimed = false
    if (isPreset) {
      const p = presetOrLevels as SoundPreset
      this.brainwave = p.brainwave ?? 'off'
      if (p.brainwaveLevel !== undefined) this.brainwaveLevel = clamp01(p.brainwaveLevel)
    }
    this.setPlaying(true)
  }

  getState(): SoundscapeState {
    return {
      playing: this.playing,
      levels: { ...this.levels },
      brainwave: this.brainwave,
      brainwaveLevel: this.brainwaveLevel
    }
  }
}

export const soundscape = new SoundscapeEngine()
