import type { AstroLocation } from './astroLocation'

export interface WeatherDay {
  date: string
  code?: number
  low: number
  high: number
  rain?: number
}
export interface Forecast {
  time: string
  temperature: number
  feels?: number
  humidity?: number
  wind?: number
  code?: number
  night: boolean
  days: WeatherDay[]
}
export interface AirQuality { time: string; aqi?: number; pm25?: number }
export interface WeatherReport {
  location: string
  forecast?: Forecast
  air?: AirQuality
  staleWeather: boolean
  staleAir: boolean
}

// Do not send the saved place name or high precision coordinates to the provider.
export function weatherKey(loc: AstroLocation) {
  return new URLSearchParams({ latitude: loc.lat.toFixed(2), longitude: loc.lon.toFixed(2), timezone: loc.zone }).toString()
}

export function airBand(aqi: number) {
  if (aqi <= 50) return '优'
  if (aqi <= 100) return '良'
  if (aqi <= 150) return '敏感人群不健康'
  if (aqi <= 200) return '不健康'
  if (aqi <= 300) return '很不健康'
  return '危险'
}

export function weatherLabel(code?: number) {
  if (code === 0) return '晴'
  if (code === 1) return '晴间多云'
  if (code === 2) return '多云'
  if (code === 3) return '阴'
  if (code === 45 || code === 48) return '雾'
  if (code === 51 || code === 53 || code === 55) return '毛毛雨'
  if (code === 56 || code === 57 || code === 66 || code === 67) return '冻雨'
  if (code === 61 || code === 63 || code === 65) return code === 61 ? '小雨' : code === 63 ? '中雨' : '大雨'
  if (code === 71 || code === 73 || code === 75 || code === 77) return code === 75 ? '大雪' : code === 73 ? '中雪' : '小雪'
  if (code === 80 || code === 81 || code === 82) return '阵雨'
  if (code === 85 || code === 86) return '阵雪'
  if (code === 95) return '雷雨'
  if (code === 96 || code === 99) return '雷暴冰雹'
  return '—'
}
