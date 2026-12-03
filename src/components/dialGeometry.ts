export const dial = { width: 300, height: 229, cx: 150, cy: 117, radius: 103, orbit: 119.5, begin: -139, sweep: 278 }
export const radians = (degrees: number) => degrees * Math.PI / 180

export function dialPoint(angle: number, radius: number) {
  const a = radians(angle)
  return { x: dial.cx + radius * Math.sin(a), y: dial.cy - radius * Math.cos(a) }
}

export function elapsedArc(fraction: number) {
  const span = dial.sweep * fraction
  const start = dialPoint(dial.begin, dial.radius)
  const end = dialPoint(dial.begin + span, dial.radius)
  return `M ${start.x} ${start.y} A ${dial.radius} ${dial.radius} 0 ${span > 180 ? 1 : 0} 1 ${end.x} ${end.y}`
}

export const ticks = Array.from({ length: 83 }, (_, i) => {
  const angle = dial.begin + dial.sweep * i / 82
  const major = i % 5 === 1
  return { angle, major, a: dialPoint(angle, major ? 110 : 112.5), b: dialPoint(angle, 116), hi: dialPoint(angle, 108.5) }
})
