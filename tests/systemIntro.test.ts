import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SYSTEM_INTRO_PORTAL_START_MS,
  SYSTEM_INTRO_TOTAL_MS,
  sampleSystemIntro
} from '../src/components/SystemIntroOverlay'

test('性能页开场：硅晶芯片通电脉冲与四通道光路 → 向内收紧蓄力 → 精密圆角方框实时镂空扩幕扫清全屏', () => {
  const half = (f: ReturnType<typeof sampleSystemIntro>, size: number) => size * f.portalHalfPercent / 100 + f.portalHalfPx

  // Beat 1: Silicon die & 4-channel PCB traces ignite while inner heartbeat sweeps
  const fStart = sampleSystemIntro(0)
  const fIgnite = sampleSystemIntro(260)
  assert.equal(fStart.dieOpacity, 0)
  assert.equal(fStart.portalOpenFrac, 0)
  assert.ok(fIgnite.dieOpacity > 0.95, '通电阶段芯片核心清晰显现')
  assert.ok(fIgnite.pinExtend > 0.9, '四通道光路与微针脚平滑延展')
  assert.ok(fIgnite.pulseProgress > 0.5 && fIgnite.pulseProgress < 0.85, '芯片内部遥测脉冲自左向右扫过')
  assert.equal(fIgnite.portalOpenFrac, 0)

  // Beat 2: Retraction & tactile anticipation pinch right before aperture launch
  const fSnap = sampleSystemIntro(485)
  assert.equal(fSnap.pinExtend, 0, '扩幕前外围四通道光路与针脚已收紧归核')
  assert.equal(fSnap.haloOpacity, 0, '扩幕前光晕利落收紧蓄力')

  // Beat 3: Precision rounded-square live cutout aperture expands cleanly
  const fMidPortal = sampleSystemIntro(740)
  assert.ok(fMidPortal.portalOpenFrac > 0.95, '芯片光圈已转为实时透明取景窗')
  assert.ok(half(fMidPortal, 960) > 90 && half(fMidPortal, 640) > 70, '圆角方框正平滑加速扩幕')
  assert.ok(fMidPortal.rimOpacity > 0.75, '扩幕边缘呈现四通道色彩细光边')
  assert.equal(fMidPortal.dieOpacity, 0)

  const fCornerPortal = sampleSystemIntro(900)
  assert.ok(fCornerPortal.rimOpacity < 0.35, '扫出画布边缘前光边柔和渐隐，不刺眼')

  // End state: aperture completely clears all 4 edges inside ~0.96s
  const fEnd = sampleSystemIntro(SYSTEM_INTRO_TOTAL_MS)
  for (const [w, h] of [[320, 460], [960, 640], [1920, 1080]]) {
    assert.ok(half(fEnd, w) > w * 0.5 && half(fEnd, h) > h * 0.52, '窗口改尺寸后扩幕仍覆盖所有边缘')
  }
  assert.equal(fEnd.scrimOpacity, 0)
  assert.equal(fEnd.rimOpacity, 0)
  assert.equal(SYSTEM_INTRO_TOTAL_MS, 960)
  assert.equal(SYSTEM_INTRO_PORTAL_START_MS, 500)
})
