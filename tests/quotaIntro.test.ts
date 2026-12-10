import test from 'node:test'
import assert from 'node:assert/strict'
import {
  QUOTA_INTRO_PORTAL_START_MS,
  QUOTA_INTRO_TOTAL_MS,
  sampleQuotaIntro
} from '../src/components/QuotaIntroOverlay'

test('额度页开场：三家公司图标快速轻浮 → 收光蓄力 → Gemini 四芒星星门 1 秒内旋转扩幕扫清四角', () => {
  const w = 940
  const h = 640
  const halfDiag = Math.hypot(w * 0.5, h * 0.5)

  // Beat 1: Three brands emerge swiftly & gently levitate
  const fStart = sampleQuotaIntro(0, w, h)
  const fFloat = sampleQuotaIntro(260, w, h)
  assert.equal(fStart.flankOpacity, 0)
  assert.ok(fFloat.flankOpacity > 0.95, '悬浮阶段左右品牌图标完全显现')
  assert.ok(fFloat.haloOpacity > 0.9, '悬浮阶段 Gemini 光晕柔和显现')
  assert.equal(fFloat.portalOpenFrac, 0)
  assert.equal(fFloat.starRotateDeg, 0)

  // Beat 2: Anticipation snap right before portal launch
  const fSnap = sampleQuotaIntro(520, w, h)
  assert.equal(fSnap.flankOpacity, 0, '扩幕前左右图标已轻退淡出')
  assert.equal(fSnap.haloOpacity, 0, '扩幕前 Gemini 外光晕利落收紧蓄力')

  // Beat 3: Fast rotating Gemini star cutout portal with restrained tapering rim
  const fMidPortal = sampleQuotaIntro(760, w, h)
  assert.ok(fMidPortal.portalOpenFrac > 0.95, '星门已转为实时透明取景窗')
  assert.ok(fMidPortal.starRotateDeg > 4, '星门扩幕伴随优雅旋转')
  assert.ok(fMidPortal.rimOpacity > 0.8, '星门弧边呈现克制柔和的渐隐描边')
  assert.equal(fMidPortal.geminiOpacity, 0)

  const fCornerPortal = sampleQuotaIntro(915, w, h)
  assert.ok(fCornerPortal.rimOpacity < 0.35, '星门扫至四角收尾时描边柔和渐隐，不刺眼')

  // End state: completely clears all 4 corners cleanly inside ~1s
  const fEnd = sampleQuotaIntro(QUOTA_INTRO_TOTAL_MS, w, h)
  assert.ok(0.474 * fEnd.portalRadius > halfDiag, '星门凹腰半径完全覆盖并扫出画布四角')
  assert.equal(fEnd.scrimOpacity, 0)
  assert.equal(fEnd.rimOpacity, 0)
  assert.equal(QUOTA_INTRO_TOTAL_MS, 980)
  assert.ok(QUOTA_INTRO_PORTAL_START_MS > 450 && QUOTA_INTRO_PORTAL_START_MS < 620)
})
