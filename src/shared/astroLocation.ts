export interface AstroLocation { name: string; lat: number; lon: number; zone: string }

export const cities: AstroLocation[] = ([
  ['上海',31.2304,121.4737,'Asia/Shanghai'], ['北京',39.9042,116.4074,'Asia/Shanghai'],
  ['广州',23.1291,113.2644,'Asia/Shanghai'], ['深圳',22.5431,114.0579,'Asia/Shanghai'],
  ['成都',30.5728,104.0668,'Asia/Shanghai'], ['杭州',30.2741,120.1551,'Asia/Shanghai'],
  ['西安',34.3416,108.9398,'Asia/Shanghai'],
  ['香港',22.3193,114.1694,'Asia/Hong_Kong'], ['台北',25.033,121.5654,'Asia/Taipei'],
  ['东京',35.6762,139.6503,'Asia/Tokyo'], ['伦敦',51.5074,-0.1278,'Europe/London'],
  ['纽约',40.7128,-74.006,'America/New_York']
] as const).map(([name,lat,lon,zone]) => ({name,lat,lon,zone}))

export function validLocation(value: unknown): value is AstroLocation {
  if (!value || typeof value !== 'object') return false
  const {name,lat,lon,zone} = value as AstroLocation
  if (typeof name !== 'string' || !name.trim() || name.length > 48 || /[\r\n\0]/.test(name) ||
      !Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180 ||
      typeof zone !== 'string' || !zone || zone.length > 80) return false
  try { new Intl.DateTimeFormat('en', {timeZone:zone}); return true } catch { return false }
}

export function defaultLocation(zone = Intl.DateTimeFormat().resolvedOptions().timeZone, offset = -new Date().getTimezoneOffset() / 60): AstroLocation {
  const known = cities.find(c => c.zone === zone)
  if (known) return known
  if (offset === 8) return cities[0]
  return {name:'时区参考点',lat:0,lon:Math.max(-180, Math.min(180,offset*15)),zone}
}

const calendars = new Map<string,Intl.DateTimeFormat>()
// An integer civil date, independent of the workstation's time zone.
export function civilDate(time: number, zone: string) {
  let fmt = calendars.get(zone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'})
    calendars.set(zone,fmt)
  }
  const [month,day,year] = fmt.format(time).split('/').map(Number)
  return Date.UTC(year,month-1,day)
}

export const DAY = 86_400_000
// Find the first instant of the civil date, including DST shifts at midnight.
export function startOfDate(date: number, zone: string) {
  let lo = date - DAY, hi = date + DAY
  while (hi-lo > 1) {
    const mid = Math.floor((lo+hi)/2)
    if (civilDate(mid,zone) < date) lo=mid
    else hi=mid
  }
  return hi
}

