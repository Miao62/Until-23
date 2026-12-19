import test from 'node:test'
import assert from 'node:assert/strict'
import { cities } from '../src/shared/astroLocation'
import { airBand, weatherKey, weatherLabel } from '../src/shared/weather'
import { readAir, readForecast, WeatherService } from '../electron/services/weatherService'

const shanghai = cities[0]
const noon = Date.parse('2026-12-19T12:00+08:00')
const time = '2026-12-19T12:00'
const meteo = { current: { time, temperature_2m: 0, apparent_temperature: -2.7, relative_humidity_2m: 0, weather_code: 2, is_day: 1 },
  daily: { time: ['2026-12-19', '2026-12-20','2026-12-21'], temperature_2m_max: [6, null, -2], temperature_2m_min: [-1, -1, 0],
    precipitation_probability_max: [0], weather_code: [51] } }
const quality = { current: { time, us_aqi: 0, pm2_5: 0 } }

test('天气和空气质量保留真实的 0；忽略空值、倒挂日温和非法读数', () => {
  const parsed = readForecast(meteo)!
  assert.equal(parsed.temperature, 0)
  assert.equal(parsed.feels, -2.7)
  assert.equal(parsed.humidity, 0)
  assert.deepEqual(parsed.days, [{date:'2026-12-19',high:6,low:-1,code:51,rain:0}])
  assert.equal(readForecast({current:{time, temperature_2m:null}}), undefined)
  assert.equal(readAir({current:{time, us_aqi:-2, pm2_5:null}}), undefined)
  assert.deepEqual(readAir(quality), {time,aqi:0,pm25:0})
  assert.equal(readAir({current:{time, us_aqi:null, pm2_5:22}})?.pm25, 22)
  assert.deepEqual([50,51,101,151,201,301].map(airBand), ['优','良','敏感人群不健康','不健康','很不健康','危险'])
  assert.equal(weatherLabel(0), '晴')
  assert.equal(weatherLabel(95), '雷雨')
  assert.equal(weatherLabel(undefined), '—')
})

test('使用观测地时区和粗略坐标，不上传地点名；非法地点不发请求', async () => {
  const requests: URL[] = []
  const service = new WeatherService(async url => { requests.push(new URL(url)); return url.includes('air-quality') ? quality : meteo })
  const place = {...shanghai, name:'家庭地址'}
  await assert.rejects(service.read({...place,lat:95}), /无效/)
  await assert.rejects(service.read({...place,zone:'Invalid/Nowhere'}), /无效/)
  assert.equal(requests.length,0)
  const [a,b] = await Promise.all([service.read(place,false,noon),service.read(place,true,noon)])
  assert.deepEqual(a,b)
  assert.equal(requests.length,2)
  for (const u of requests) {
    assert.equal(u.protocol,'https:')
    assert.equal(u.searchParams.get('latitude'),'31.23')
    assert.equal(u.searchParams.get('longitude'),'121.47')
    assert.equal(u.searchParams.get('timezone'),'Asia/Shanghai')
    assert.ok(!decodeURIComponent(u.href).includes(place.name))
  }
  await service.read(shanghai,true,noon+1000)
  assert.equal(requests.length,2)
})

test('天气和空气质量独立缓存，网络中断短期显示缓存，超过两小时或跨当地日期即丢弃', async () => {
  let failAir = false, failWeather = false
  let air = 0, weather = 0
  const service = new WeatherService(async url => {
    if (url.includes('air-quality')) { air++; if (failAir) throw Error('offline'); return quality }
    weather++
    if (failWeather) throw Error('offline')
    return meteo
  })
  const read = (minutes: number) => service.read(shanghai,false,noon+minutes*60_000)
  await read(0)
  failAir = true
  const stale = await read(16)
  assert.ok(stale.air && stale.staleAir && stale.forecast && !stale.staleWeather)
  await read(17)
  assert.deepEqual([air,weather],[2,2])
  await read(19)
  assert.deepEqual([air,weather],[3,2])
  assert.equal((await read(121)).air,undefined)
  failWeather = true
  assert.equal((await read(122)).forecast?.temperature,0)
  await service.read(shanghai,false,noon+11.9*3600000)
  failWeather = false
  await service.read(shanghai,true,noon+11.95*3600000)
  failWeather = true
  assert.equal((await read(721)).forecast,undefined)
})

test('换城市取消旧请求，迟到响应无法污染新城市，单独获取空气质量也可用', async () => {
  const old: AbortSignal[] = []
  let finish!: () => void
  const delayed = new Promise<void>(resolve => { finish = resolve })
  const service = new WeatherService(async (url,signal) => {
    if (url.includes('31.23')) { old.push(signal); await delayed; return meteo }
    if (!url.includes('air-quality')) throw Error('offline')
    return quality
  })
  const job = service.read(shanghai,false,noon)
  const updated = await service.read(cities[1],false,noon)
  finish()
  await job
  assert.ok(old.length === 2 && old.every(signal => signal.aborted))
  assert.equal(updated.location,weatherKey(cities[1]))
  assert.equal(updated.forecast,undefined)
  assert.equal(updated.air?.aqi,0)
  assert.deepEqual(await service.read(cities[1],false,noon+1000),updated)
})
