import type { Rectangle, Size } from 'electron'

// Frameless Windows windows may report an extra DIP at either edge on a
// fractional-scale display. Never infer maximization just from a large width.
export function sameArea(a: Rectangle, b: Rectangle, tolerance = 2) {
  return Math.abs(a.x - b.x) <= tolerance && Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.x + a.width - b.x - b.width) <= tolerance &&
    Math.abs(a.y + a.height - b.y - b.height) <= tolerance
}

export function centeredTop(y: number, before: number, after: number) {
  // Rounding an odd delta in both directions moves the window on every cycle.
  return y + Math.floor(before / 2) - Math.floor(after / 2)
}

// Predict the rectangle Electron will read back after converting a DIP
// rectangle to screen pixels and back. Pick the nearest representable size
// before the single setBounds call, without a visible sequence of resizes.
export function fitDips(target: Rectangle, minimum: Size, project: (r: Rectangle) => Rectangle): Rectangle {
  const best = { ...target }
  const trial = { ...target }
  const error = { width: Infinity, height: Infinity }
  for (let pass = 0; pass < 3; pass++) {
    const actual = project(trial)
    for (const axis of ['width', 'height'] as const) {
      const diff = actual[axis] - target[axis]
      if (Math.abs(diff) < error[axis]) {
        best[axis] = trial[axis]
        error[axis] = Math.abs(diff)
      }
      trial[axis] = Math.max(minimum[axis], trial[axis] - diff)
    }
    if (!error.width && !error.height) break
  }
  return best
}

export function restoreRect(saved: Rectangle | undefined, area: Rectangle, fallback: Size): Rectangle {
  // An older build could persist the maximized rectangle as the normal one.
  // Give it a usable first restore even when no normal bounds survived.
  if (saved && !sameArea(saved, area)) return saved
  const width = Math.min(area.width, fallback.width)
  const height = Math.min(area.height, fallback.height)
  return { x: area.x + Math.floor((area.width - width) / 2),
    y: area.y + Math.floor((area.height - height) / 2), width, height }
}
