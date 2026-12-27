import test from 'node:test'
import assert from 'node:assert/strict'
import type { Rectangle } from 'electron'
import { centeredTop, fitDips, restoreRect, sameArea } from '../electron/windowBounds'

test('maximized on a 175% display can report extra device-independent pixels, including on a left-hand monitor', () => {
  const area = { x: -1463, y: 0, width: 1463, height: 867 }
  assert(sameArea(area, { ...area, width: 1464, height: 868 }))
  assert(!sameArea(area, { ...area, x: 0 }))
  assert(!sameArea(area, { ...area, height: 915 }))
  assert(!sameArea(area, { ...area, y: 5 }))
})

test('first restore after an older version saved a work-area-sized window has a normal, centered fallback', () => {
  const area = { x: 0, y: 0, width: 1463, height: 867 }
  const fallback = { width: 1203, height: 733 }
  const normal = { ...fallback, x: 130, y: 67 }
  assert.deepEqual(restoreRect({ ...area, width: 1464, height: 868 }, area, fallback), normal)
  assert.deepEqual(restoreRect(undefined, area, fallback), normal)
  const saved = { x: 44, y: 35, width: 820, height: 530 }
  assert.deepEqual(restoreRect(saved, area, fallback), saved)
})

test('alternating focus and studio heights is reversible for odd sizes', () => {
  for (const height of [732, 733, 744, 749, 818]) {
    let y = 27
    for (let i = 0; i < 100; i++) y = centeredTop(centeredTop(y, height, 601), 601, height)
    assert.equal(y, 27)
  }
})

test('DIP rounding compensation stays bounded, respects minimum dimensions and avoids a size feedback loop', () => {
  const target = { x: 32, y: 33, width: 1208, height: 750 }
  const minimum = { width: 780, height: 520 }
  let calls = 0
  const project = (r: Rectangle) => {
    calls++
    return { ...r, width: r.width + (r.width % 4 ? 1 : 0), height: r.height + (r.height % 4 === 2 ? 2 : 1) }
  }
  const input = fitDips(target, minimum, project)
  assert(calls <= 3)
  assert.deepEqual(project(input), target)
  assert.deepEqual(fitDips({ ...target, ...minimum }, minimum, project), { ...target, ...minimum })
  const identity = fitDips(target, minimum, r => r)
  assert.deepEqual(identity, target)
  assert.deepEqual(target, { x: 32, y: 33, width: 1208, height: 750 })
})
