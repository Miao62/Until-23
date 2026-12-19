import { civilDate, validLocation, type AstroLocation } from '../../src/shared/astroLocation'
import { weatherKey, type AirQuality, type Forecast, type WeatherReport } from '../../src/shared/weather'

const minute = 60_000
const number = (v: unknown, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined
const temperature = (v: unknown) => number(v, -140, 120)
const time = (v: unknown) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(v) ? v : ''
type Data = { current?: Record<string, unknown>; daily?: Record<string, unknown[]> }

export function readForecast(data: unknown): Forecast | undefined {
  const { current: c, daily: d } = (data ?? {}) as Data
  const temp = temperature(c?.temperature_2m)
  if (!c || temp === undefined || !time(c.time)) return
  const days: Forecast['days'] = []
  if (Array.isArray(d?.time)) d.time.slice(0, 5).forEach((date, i) => {
    const high = temperature(d.temperature_2m_max?.[i])
    const low = temperature(d.temperature_2m_min?.[i])
    if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        low === undefined || high === undefined || low > high) return
    days.push({ date, high, low, code: number(d.weather_code?.[i], 0, 99),
      rain: number(d.precipitation_probability_max?.[i], 0, 100) })
  })
  return { time: time(c.time), temperature: temp, feels: temperature(c.apparent_temperature),
    wind: number(c.wind_speed_10m, 0, 500), humidity: number(c.relative_humidity_2m, 0, 100),
    code: number(c.weather_code, 0, 99), night: c.is_day === 0, days }
}

export function readAir(data: unknown): AirQuality | undefined {
  const c = (data as Data | undefined)?.current
  if (!c || !time(c.time)) return
  const aqi = number(c.us_aqi, 0, 9999)
  const pm25 = number(c.pm2_5, 0, 10000)
  if (aqi === undefined && pm25 === undefined) return
  return { time: time(c.time), aqi: aqi === undefined ? undefined : Math.round(aqi), pm25 }
}

type FetchJson = (url: string, signal: AbortSignal) => Promise<unknown>
interface Part<T> { value?: T; at: number; next: number; stale: boolean }
const empty = <T>(): Part<T> => ({ at: 0, next: 0, stale: false })

// Forecast and air quality have independent failure and retry windows. Keep only
// the selected place in memory. Multiple mounts share an in-flight request.
export class WeatherService {
  private key = ''
  private forecast = empty<Forecast>()
  private air = empty<AirQuality>()
  private pending?: Promise<WeatherReport>
  private controller?: AbortController
  constructor(private json: FetchJson) {}

  stop() {
    this.controller?.abort()
    this.pending = undefined
    this.controller = undefined
  }

  async read(loc: AstroLocation, force = false, now = Date.now()): Promise<WeatherReport> {
    if (!validLocation(loc)) throw Error('无效的观测地')
    const location = weatherKey(loc)
    if (this.key !== location) {
      this.stop()
      this.key = location
      this.forecast = empty()
      this.air = empty()
    }
    if (this.pending) return this.pending
    const controller = this.controller = new AbortController()
    const forecast = this.forecast, air = this.air
    const update = async <T,>(part: Part<T>, url: string, parse: (raw: unknown) => T | undefined) => {
      const newDay = civilDate(part.at, loc.zone) !== civilDate(now, loc.zone)
      if (now >= part.at && now < part.next && (!part.value || !newDay) && (!force || now - part.at < 30_000)) return
      try {
        const data = parse(await this.json(url, AbortSignal.any([controller.signal, AbortSignal.timeout(7500)])))
        if (controller.signal.aborted) return
        if (!data) throw Error('no data')
        part.value = data
        part.at = now
        part.next = now + 15 * minute
        part.stale = false
      } catch {
        if (controller.signal.aborted) return
        if (newDay || now < part.at || now - part.at > 2 * 60 * minute) part.value = undefined
        part.stale = !!part.value
        part.next = now + 2 * minute
      }
    }
    const meteo = 'https://api.open-meteo.com/v1/forecast?' + location +
      '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=5'
    const quality = 'https://air-quality-api.open-meteo.com/v1/air-quality?' + location + '&current=us_aqi,pm2_5&forecast_days=1'
    this.pending = Promise.all([update(forecast, meteo, readForecast), update(air, quality, readAir)]).then(() => ({
      location, forecast: forecast.value, air: air.value, staleWeather: forecast.stale, staleAir: air.stale
    })).finally(() => { if (this.controller === controller) this.pending = undefined })
    return this.pending
  }
}
