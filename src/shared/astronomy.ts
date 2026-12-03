import { DAY, type AstroLocation } from './astroLocation'

// Meeus, Astronomical Algorithms, chapters 13, 25, 47 and 48.
// All public angles are degrees, instants are UTC Unix milliseconds.
export const RAD = Math.PI / 180
export const SYNODIC = 29.530588853
export const wrap = (x: number) => ((x % 360) + 360) % 360
export const signed = (x: number) => wrap(x + 180) - 180
export const sin = (x: number) => Math.sin(x * RAD)
export const cos = (x: number) => Math.cos(x * RAD)
export const atan = (y: number,x: number) => Math.atan2(y,x)/RAD
const asin = (x: number) => Math.asin(Math.max(-1,Math.min(1,x)))/RAD
const epoch = Date.UTC(2000,0,1,12)
export const centuries = (t: number) => ((t-epoch)/DAY + 69.184/86400)/36525
const obliquity = (t: number) => 23.439291 - 0.0130042*centuries(t)
export function solar(t: number) {
  const T = centuries(t), L = 280.46646 + T*(36000.76983 + 0.0003032*T)
  const M = 357.52911 + T*(35999.05029 - 0.0001537*T)
  const center = (1.914602-T*(0.004817+0.000014*T))*sin(M) + (0.019993-0.000101*T)*sin(2*M) + 0.000289*sin(3*M)
  const lon = wrap(L+center-0.00569-0.00478*sin(125.04-1934.136*T))
  return {lon,lat:0,distance:149597870.7*(1.000001018*(1-0.0167086**2))/(1+0.0167086*cos(M+center))}
}

// Leading periodic terms of lunar longitude/radius (microdegrees / metres)
// and latitude (microdegrees). Columns of each argument are D, M, M', F.
const longitudeRadius = [
  [0,0,1,0,6288774,-20905355],[2,0,-1,0,1274027,-3699111],[2,0,0,0,658314,-2955968],
  [0,0,2,0,213618,-569925],[0,1,0,0,-185116,48888],[0,0,0,2,-114332,-3149],
  [2,0,-2,0,58793,246158],[2,-1,-1,0,57066,-152138],[2,0,1,0,53322,-170733],
  [2,-1,0,0,45758,-204586],[0,1,-1,0,-40923,-129620],[1,0,0,0,-34720,108743],
  [0,1,1,0,-30383,104755],[2,0,0,-2,15327,10321],[0,0,1,2,-12528,0],
  [0,0,1,-2,10980,79661],[4,0,-1,0,10675,-34782],[0,0,3,0,10034,-23210],
  [4,0,-2,0,8548,-21636],[2,1,-1,0,-7888,24208],[2,1,0,0,-6766,30824],
  [1,0,-1,0,-5163,-8379],[1,1,0,0,4987,-16675],[2,-1,1,0,4036,-12831],
  [2,0,2,0,3994,-10445],[4,0,0,0,3861,-11650],[2,0,-3,0,3665,14403],
  [0,1,-2,0,-2689,-7003],[2,0,-1,2,-2602,0],[2,-1,-2,0,2390,10056],
  [1,0,1,0,-2348,6322],[2,-2,0,0,2236,-9884],[0,1,2,0,-2120,5751],
  [0,2,0,0,-2069,0],[2,-2,-1,0,2048,-4950],[2,0,1,-2,-1773,4130],
  [2,0,0,2,-1595,0],[4,-1,-1,0,1215,-3958],[0,0,2,2,-1110,0],[3,0,-1,0,-892,3258],
  [2,0,2,-2,0,8752]
]
const latitude = [
  [0,0,0,1,5128122],[0,0,1,1,280602],[0,0,1,-1,277693],[2,0,0,-1,173237],
  [2,0,-1,1,55413],[2,0,-1,-1,46271],[2,0,0,1,32573],[0,0,2,1,17198],
  [2,0,1,-1,9266],[0,0,2,-1,8822],[2,-1,0,-1,8216],[2,0,-2,-1,4324],
  [2,0,1,1,4200],[2,1,0,-1,-3359],[2,-1,-1,1,2463],[2,-1,0,1,2211],
  [2,-1,-1,-1,2065],[0,1,-1,-1,-1870],[4,0,-1,-1,1828],[0,1,0,1,-1794],
  [0,0,0,3,-1749],[0,1,-1,1,-1565],[1,0,0,1,-1491],[0,1,1,1,-1475]
]
export function lunar(t: number) {
  const T = centuries(t), T2=T*T
  const L=wrap(218.3164477+481267.88123421*T-0.0015786*T2)
  const D=wrap(297.8501921+445267.1114034*T-0.0018819*T2)
  const M=wrap(357.5291092+35999.0502909*T-0.0001536*T2)
  const P=wrap(134.9633964+477198.8675055*T+0.0087414*T2)
  const F=wrap(93.272095+483202.0175233*T-0.0036539*T2)
  const E=1-0.002516*T-0.0000074*T2
  let lon=3958*sin(119.75+131.849*T)+1962*sin(L-F)+318*sin(53.09+479264.29*T)
  let dist=0, lat=-2235*sin(L)+382*sin(313.45+481266.484*T)
  for (const [d,m,p,f,l,r] of longitudeRadius) {
    const a=d*D+m*M+p*P+f*F, scale=E**Math.abs(m)
    lon+=l*scale*sin(a); dist+=r*scale*cos(a)
  }
  for (const [d,m,p,f,b] of latitude) lat+=b*E**Math.abs(m)*sin(d*D+m*M+p*P+f*F)
  return {lon:wrap(L+lon/1e6-0.00478*sin(125.04-1934.136*T)),lat:lat/1e6,distance:385000.56+dist/1000}
}

export function equatorial(lon: number,lat: number,t: number) {
  const e=obliquity(t)
  return {ra:atan(sin(lon)*cos(lat)*cos(e)-sin(lat)*sin(e),cos(lon)*cos(lat)),
    dec:asin(sin(lat)*cos(e)+cos(lat)*sin(e)*sin(lon))}
}
function hourAngle(t: number,lon: number,ra: number) {
  return signed(280.46061837+360.98564736629*(t-epoch)/DAY+lon-ra)
}
export function altitude(t: number,loc: AstroLocation,ra: number,dec: number) {
  return asin(sin(loc.lat)*sin(dec)+cos(loc.lat)*cos(dec)*cos(hourAngle(t,loc.lon,ra)))
}
// True bearing, clockwise from geographic north.
export function bearing(t:number,loc:AstroLocation,ra:number,dec:number) {
  const H=hourAngle(t,loc.lon,ra)
  return wrap(atan(-cos(dec)*sin(H),sin(dec)*cos(loc.lat)-cos(dec)*sin(loc.lat)*cos(H)))
}
export function sunHeight(t: number,loc: AstroLocation) {
  const p=equatorial(solar(t).lon,0,t)
  return altitude(t,loc,p.ra,p.dec)
}
export function moonHeight(t: number,loc: AstroLocation) {
  const m=lunar(t), p=equatorial(m.lon,m.lat,t), h=altitude(t,loc,p.ra,p.dec)
  return h-asin(6378.14/m.distance)*cos(h)
}
export function moonLight(t: number) {
  const m=lunar(t), s=solar(t), phase=wrap(m.lon-s.lon)
  const c=cos(m.lat)*cos(phase)
  const i=atan(s.distance*Math.sqrt(Math.max(0,1-c*c)),m.distance-s.distance*c)
  return {phase, fraction:(1+cos(i))/2, distance:m.distance}
}
export const phaseNames = [
  ['新月','New Moon'],['蛾眉月','Waxing Crescent'],['上弦月','First Quarter'],['盈凸月','Waxing Gibbous'],
  ['满月','Full Moon'],['亏凸月','Waning Gibbous'],['下弦月','Last Quarter'],['残月','Waning Crescent']
] as const
// Newton correction near a chosen revolution; the signed angle handles the 360° seam.
function refineAngle(guess: number,target: number,angle: (t:number)=>number,speed: number) {
  let t=guess
  for (let i=0;i<10;i++) {
    const err=signed(angle(t)-target)
    if (Math.abs(err)<0.000005) break
    t-=err/speed*DAY
  }
  return t
}
const elongation=(t:number)=>wrap(lunar(t).lon-solar(t).lon)
export function phaseEvent(t:number,target:number,next=true) {
  const difference=next ? wrap(target-elongation(t)) : -wrap(elongation(t)-target)
  return refineAngle(t+difference/360*SYNODIC*DAY,target,elongation,360/SYNODIC)
}
export function solarLongitudeEvent(t:number,target:number) {
  const speed=360/365.2422
  return refineAngle(t+wrap(target-solar(t).lon)/speed*DAY,target,x=>solar(x).lon,speed)
}
export function moonView(t:number,loc:AstroLocation) {
  const light=moonLight(t), m=lunar(t), s=solar(t)
  const a=equatorial(m.lon,m.lat,t), b=equatorial(s.lon,0,t)
  const poleAngle=atan(cos(b.dec)*sin(b.ra-a.ra),sin(b.dec)*cos(a.dec)-cos(b.dec)*sin(a.dec)*cos(b.ra-a.ra))
  const H=hourAngle(t,loc.lon,a.ra)
  const zenith=atan(sin(H)*cos(loc.lat),sin(loc.lat)*cos(a.dec)-cos(loc.lat)*sin(a.dec)*cos(H))
  const quadrant=Math.round(light.phase/90)%4
  const index=Math.abs(signed(light.phase-quadrant*90))<=6 ? quadrant*2 : Math.floor(light.phase/90)*2+1
  return {...light, name:phaseNames[index], age:(t-phaseEvent(t,0,false))/DAY,
    rotation:zenith-poleAngle-90, special:index===4 ? fullMoonSize(m.distance) : ''}
}
export function fullMoonSize(km:number) {
  return km<360000 ? '超级月亮' : km>405000 ? '微月亮' : ''
}

export type Interval = [number,number]
interface Crossing {time:number; up:boolean}
export function aboveIntervals(start:number,end:number,fn:(t:number)=>number,step=10*60000) {
  const crossings: Crossing[]=[]
  let a=start, va=fn(a)
  const above:Interval[]=[]
  let opened:number|null=va>=0 ? start : null
  while(a<end) {
    const b=Math.min(a+step,end), vb=fn(b)
    if ((va>=0)!==(vb>=0)) {
      let lo=a,hi=b
      while(hi-lo>500) {
        const mid=(lo+hi)/2
        if ((fn(mid)>=0)===(va>=0)) lo=mid
        else hi=mid
      }
      const time=(lo+hi)/2
      crossings.push({time,up:vb>=0})
      if(vb>=0) opened=time
      else if(opened!==null) {above.push([opened,time]);opened=null}
    }
    a=b; va=vb
  }
  if(opened!==null) above.push([opened,end])
  return {above,rise:crossings.find(x=>x.up)?.time,set:crossings.find(x=>!x.up)?.time}
}
export const span=(ranges:Interval[])=>ranges.reduce((sum,[a,b])=>sum+b-a,0)
export function solarDay(start:number,end:number,loc:AstroLocation) {
  const height=(t:number)=>sunHeight(t,loc)
  const curve=Array.from({length:97},(_,i)=>({t:start+(end-start)*i/96,h:height(start+(end-start)*i/96)}))
  const peak=curve.reduce((a,b)=>a.h>b.h?a:b)
  let lo=Math.max(start,peak.t-DAY/48),hi=Math.min(end,peak.t+DAY/48)
  while(hi-lo>500) {
    const a=lo+(hi-lo)/3,b=hi-(hi-lo)/3
    if(height(a)<height(b)) lo=a
    else hi=b
  }
  const noon=(hi+lo)/2
  const levels=[-18,-12,-6,-4,-0.833,6].map(deg=>aboveIntervals(start,end,t=>height(t)-deg))
  const [astro,nautical,civil,blue,sun,gold]=levels
  return {curve,noon,peak:height(noon),astro,nautical,civil,blue,sun,gold,daylight:span(sun.above)}
}
export function nightSky(start:number,end:number,loc:AstroLocation) {
  const dark=aboveIntervals(start,end,t=>-18-sunHeight(t,loc)).above
  let best:Interval|null=null, exposure=0
  const darkMs=span(dark)
  for(const [a,b] of dark) {
    const down=aboveIntervals(a,b,t=>-0.83-moonHeight(t,loc)).above
    for(const range of down) if(!best || range[1]-range[0]>best[1]-best[0]) best=range
    for(let t=a;t<b;t+=600000) {
      const dt=Math.min(b-t,600000),mid=t+dt/2,h=moonHeight(mid,loc)
      if(h>-0.83) exposure+=dt*moonLight(mid).fraction*(0.3+0.7*Math.max(0,sin(h)))
    }
  }
  const interference=darkMs ? exposure/darkMs : 0
  const score=Math.round(100*Math.min(1,darkMs/(4*3600000))*(1-interference))
  return {dark,best,score,interference, darkMs}
}

