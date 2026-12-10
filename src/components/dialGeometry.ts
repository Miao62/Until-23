export const dial = {
  width: 300,
  height: 229,
  cx: 150,
  cy: 117,
  radius: 103,
  orbit: 119.5,
  minuteR: 91.5,
  focusR: 84.5,
  begin: -139,
  sweep: 278
}
export const radians = (degrees: number) => degrees * Math.PI / 180

export function dialPoint(angle: number, radius: number) {
  const a = radians(angle)
  return { x: dial.cx + radius * Math.sin(a), y: dial.cy - radius * Math.cos(a) }
}

export function elapsedArc(fraction: number, radius = dial.radius) {
  const span = dial.sweep * fraction
  const start = dialPoint(dial.begin, radius)
  const end = dialPoint(dial.begin + span, radius)
  return `M ${start.x} ${start.y} A ${radius} ${radius} 0 ${span > 180 ? 1 : 0} 1 ${end.x} ${end.y}`
}

export const ticks = Array.from({ length: 83 }, (_, i) => {
  const angle = dial.begin + dial.sweep * i / 82
  const major = i % 5 === 1
  return { angle, major, a: dialPoint(angle, major ? 110 : 112.5), b: dialPoint(angle, 116), hi: dialPoint(angle, 108.5) }
})

// 12 precision inner complication ticks (5-minute / clock-hour indices along r=91.5)
export const minuteTicks = Array.from({ length: 12 }, (_, i) => {
  const angle = i * 30
  const cardinal = i % 3 === 0
  return {
    angle,
    cardinal,
    a: dialPoint(angle, cardinal ? dial.minuteR - 3.2 : dial.minuteR - 1.8),
    b: dialPoint(angle, dial.minuteR + 0.6)
  }
})
