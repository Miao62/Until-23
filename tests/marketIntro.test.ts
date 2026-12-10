import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CURATED_COMPOSITION,
  DISPERSE_DUR_MS,
  INTRO_REVEAL_MS,
  INTRO_TOTAL_MS,
  KLINE_SHAPES,
  generateFloatingCandles,
  sampleFloatingCandle
} from '../src/components/MarketIntroOverlay'

test('固定手工构图的 8 根半透琉璃光晕红绿 K 线保持 5 红 3 绿且短距轻散不浮躁', () => {
  assert.equal(CURATED_COMPOSITION.length, 8)
  assert.equal(KLINE_SHAPES.length, 8)
  assert.equal(new Set(KLINE_SHAPES.map(k => k.id)).size, 8)

  for (let i = 1; i < CURATED_COMPOSITION.length; i++) {
    assert.ok(CURATED_COMPOSITION[i].xNorm > CURATED_COMPOSITION[i - 1].xNorm + 0.06)
  }
  for (const k of KLINE_SHAPES) {
    assert.ok(k.wickTop <= k.bodyTop && k.bodyBottom <= k.wickBottom && k.bodyBottom > k.bodyTop)
  }

  const a = generateFloatingCandles(920, 560, [])
  const b = generateFloatingCandles(920, 560, [])
  assert.equal(a.length, 8)
  assert.deepEqual(a.map(c => c.startX), b.map(c => c.startX))
  assert.deepEqual(a.map(c => c.shape.id), b.map(c => c.shape.id))

  // Short calm dispersion distance (never flying across the whole screen)
  for (const c of a) {
    const dist = Math.hypot(c.driftX, c.driftY)
    assert.ok(dist >= 28 && dist <= 64, `分散距离应克制在 28..64px 内，实际 ${dist.toFixed(1)}px`)
  }
  assert.ok(a.every(c => c.polarity === 'bull' || c.polarity === 'bear'))
  assert.equal(a.filter(c => c.polarity === 'bull').length, 5, '固定构图保持 5 根阳线（红涨绿跌下为 5 红）')
  assert.equal(a.filter(c => c.polarity === 'bear').length, 3, '固定构图保持 3 根阴线（红涨绿跌下为 3 绿）')
})

test('丝滑纯缓出动力学：垂直缓沉持续减速 → 短距向外轻散并快速柔和淡出', () => {
  const candles = generateFloatingCandles(920, 560, [])

  for (const c of candles) {
    const f0 = sampleFloatingCandle(c, c.sinkDelayMs)
    const f1 = sampleFloatingCandle(c, c.sinkDelayMs + 125)
    const f2 = sampleFloatingCandle(c, c.sinkDelayMs + 250)
    const f3 = sampleFloatingCandle(c, c.sinkDelayMs + 375)
    const fPartMid = sampleFloatingCandle(c, c.disperseStartMs + DISPERSE_DUR_MS * 0.5)
    const fEnd = sampleFloatingCandle(c, INTRO_TOTAL_MS)

    // Strictly vertical ease-out deceleration during Act I (x locked, velocity strictly decreasing)
    assert.equal(f0.x, c.startX)
    assert.equal(f1.x, c.startX)
    assert.equal(f2.x, c.startX)
    assert.equal(f3.x, c.startX)
    const dy1 = f1.y - f0.y
    const dy2 = f2.y - f1.y
    const dy3 = f3.y - f2.y
    assert.ok(dy1 > dy2 && dy2 > dy3 && dy3 > 0, `全程平滑缓出减速: ${dy1}, ${dy2}, ${dy3}`)

    // By the midpoint of the outward drift the candles have mostly dissolved.
    assert.ok(fPartMid.opacity < 0.25, `分散中段已迅速淡化 (${fPartMid.opacity})`)
    const beforePart = sampleFloatingCandle(c, c.disperseStartMs)
    const early = sampleFloatingCandle(c, c.sinkDelayMs + 200)
    assert.ok(early.sinkProgress > 0.70 && early.sinkProgress < 0.79, '前 200 毫秒利落走完约四分之三，随后丝滑缓停')
    assert.ok(beforePart.sinkProgress > 0.96 && beforePart.sinkProgress < 1, '开始向外散开时仍保留柔和下落余韵')
    const afterPart = sampleFloatingCandle(c, c.disperseStartMs + 1)
    assert.ok(Math.abs(afterPart.x - beforePart.x) < 0.01, '向外散开时不应突然加速')
    const reveal = sampleFloatingCandle(c, INTRO_REVEAL_MS)
    assert.ok(reveal.opacity > 0.45 && reveal.opacity < 0.98, 'K 线仍清晰可见时开始显露卡片')

    // Lands at short gentle offset and fully evaporated
    assert.ok(Math.abs(fEnd.x - (c.startX + c.driftX)) < 0.5)
    assert.equal(fEnd.opacity, 0)
  }

  assert.equal(DISPERSE_DUR_MS, 345)
  assert.ok(INTRO_REVEAL_MS > 500 && INTRO_REVEAL_MS < 600, '约半秒多开始显露卡片，兼顾从容与利落')
  assert.ok(INTRO_TOTAL_MS >= INTRO_REVEAL_MS + 430 + 58, '清理开场前卡片和页脚已归位')
})
