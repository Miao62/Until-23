import { DAY, civilDate, startOfDate, type AstroLocation } from './astroLocation'
import { RAD, aboveIntervals, altitude, bearing, atan, centuries, cos, equatorial, fullMoonSize, lunar,
  nightSky, phaseEvent, signed, sin, solar, solarLongitudeEvent, span, sunHeight, wrap } from './astronomy'

// JPL Solar System Dynamics, Approximate Positions, table 1 (1800–2050).
// J2000 elements [a,e,I,L,perihelion,node] and their rates per Julian century.
const orbits = [
  ['水星',[.38709927,.20563593,7.00497902,252.2503235,77.45779628,48.33076593],[.00000037,.00001906,-.00594749,149472.67411175,.16047689,-.12534081]],
  ['金星',[.72333566,.00677672,3.39467605,181.9790995,131.60246718,76.67984255],[.0000039,-.00004107,-.00078890,58517.81538729,.00268329,-.27769418]],
  ['地球',[1.00000261,.01671123,-.00001531,100.46457166,102.93768193,0],[.00000562,-.00004392,-.01294668,35999.37244981,.32327364,0]],
  ['火星',[1.52371034,.09339410,1.84969142,-4.55343205,-23.94362959,49.55953891],[.00001847,.00007882,-.00813131,19140.30268499,.44441088,-.29257343]],
  ['木星',[5.202887,.04838624,1.30439695,34.39644051,14.72847983,100.47390909],[-.00011607,-.00013253,-.00183714,3034.74612775,.21252668,.20469106]],
  ['土星',[9.53667594,.05386179,2.48599187,49.95424423,92.59887831,113.66242448],[-.00125060,-.00050991,.00193609,1222.49362201,-.41897216,-.28867794]]
] as const
function position(index:number,t:number) {
  const [,v,rates]=orbits[index], T=centuries(t)
  const [a,e,i,L,p,node]=v.map((v,j)=>v+rates[j]*T)
  const M=signed(L-p)*RAD
  let E=M
  for(let n=0;n<6;n++) E-=(E-e*Math.sin(E)-M)/(1-e*Math.cos(E))
  const x=a*(Math.cos(E)-e), y=a*Math.sqrt(1-e*e)*Math.sin(E)
  const u=x*cos(p-node)-y*sin(p-node), v2=x*sin(p-node)+y*cos(p-node)
  return [u*cos(node)-v2*cos(i)*sin(node),u*sin(node)+v2*cos(i)*cos(node),v2*sin(i)]
}
export function planetReading(index:number,t:number) {
  const earth=position(2,t), [x,y,z]=position(index,t).map((c,i)=>c-earth[i])
  const lon=wrap(atan(y,x)+1.397*centuries(t)),lat=atan(z,Math.hypot(x,y))
  const delta=signed(lon-solar(t).lon)
  const elongation=Math.acos(Math.max(-1,Math.min(1,cos(delta)*cos(lat))))/RAD
  return {name:orbits[index][0],...equatorial(lon,lat,t),delta,elongation}
}
export function planetNight(start:number,end:number,loc:AstroLocation,t:number) {
  const dusk=aboveIntervals(start,end,v=>-4-sunHeight(v,loc)).above
  return [0,1,3,4,5].map(index=>{
    const p=planetReading(index,t),mid=planetReading(index,(start+end)/2)
    const visible=dusk.flatMap(([a,b])=>aboveIntervals(a,b,v=>altitude(v,loc,mid.ra,mid.dec)-5).above)
    const window=visible.reduce<typeof visible[number]|undefined>((best,w)=>!best || w[1]-w[0]>best[1]-best[0]?w:best,undefined)
    const status=p.elongation<10?'近日不可见':!window?'本地难见':
      p.elongation>150 && span(visible)>=span(dusk)*0.85?'整夜可见':p.delta>0?'昏星':'晨星'
    let bestAt: number | undefined
    let direction: string | undefined
    if (window && status !== '近日不可见') {
      const [a,b]=window
      bestAt=(a+b)/2
      let highest=altitude(bestAt,loc,mid.ra,mid.dec)
      for (let i=0;i<=24;i++) {
        const at=a+(b-a)*i/24, h=altitude(at,loc,mid.ra,mid.dec)
        if (h>highest) {bestAt=at; highest=h}
      }
      const az=bearing(bestAt,loc,mid.ra,mid.dec)
      direction=['北','东北','东','东南','南','西南','西','西北'][Math.round(az/45)%8]
    }
    return {...p,status,window,bestAt,direction}
  })
}
const terms='春分 清明 谷雨 立夏 小满 芒种 夏至 小暑 大暑 立秋 处暑 白露 秋分 寒露 霜降 立冬 小雪 大雪 冬至 小寒 大寒 立春 雨水 惊蛰'.split(' ')
const termNotes=[
  '太阳北越天赤道，南北半球日长接近。','北半球春日渐长，适合记录日落方位。','传统春季的最后一个节气。','北半球进入传统夏季，日落继续推迟。',
  '北半球太阳正午高度继续上升。','北半球接近一年中最长的白昼。','太阳直射点最北，北半球昼长达到峰值。','北半球日长开始缩短。',
  '北半球盛夏，留意暮光结束时刻。','传统秋季开始，北半球日落渐早。','北半球夜长逐渐增加。','北半球清晨凉意渐显。',
  '太阳南越天赤道，南北半球日长接近。','北半球夜晚长于白昼。','传统秋季的最后一个节气。','北半球进入传统冬季。',
  '北半球正午太阳高度继续下降。','北半球接近一年中最长的夜。','太阳直射点最南，北半球白昼最短。','北半球日长开始回升。',
  '传统冬季的最后一个节气。','北半球传统春季开始。','北半球正午太阳逐渐升高。','太阳继续向天赤道靠近。'
]
export function solarTerms(start:number,end:number) {
  const list=[]
  let index=Math.ceil(solar(start).lon/15)%24, cursor=start
  for(let n=0;n<24;n++) {
    const at=solarLongitudeEvent(cursor,index*15)
    if(at>=end) break
    list.push({at,name:terms[index],note:termNotes[index],longitude:index*15})
    index=(index+1)%24;cursor=at+DAY
  }
  return list
}
export function moonInterference(darkMs:number,exposure:number) {
  if(!darkMs) return '无天文黑夜'
  if(exposure<.02) return '月光极弱'
  return exposure<.18?'轻度月光':exposure<.45?'中度月光':'强月光'
}
// Typical annual solar longitudes (J2000), ZHR and radiant from the IMO working list.
// Individual years can have displaced or enhanced peaks.
const showers=[
  ['象限仪座',283.15,80,'牧夫座北部'],['天琴座',32.32,18,'织女星附近'],
  ['宝瓶座η',45.5,50,'宝瓶座'],['宝瓶座δ南',127,25,'宝瓶座南部'],
  ['英仙座',140,100,'英仙座'],['猎户座',208,20,'猎户座北部'],
  ['狮子座',235.27,15,'狮子座头部'],['双子座',262.2,150,'双子座北河二附近'],['小熊座',270.7,10,'小熊座']
] as const
export interface SkyEvent {at:number; name:string; kind:'节气'|'流星雨'|'月相'; label:string; advice:string}
export function almanac(start:number,end:number,loc:AstroLocation):SkyEvent[] {
  const list:SkyEvent[]=solarTerms(start,end).map(e=>({
    ...e,kind:'节气',label:'太阳视黄经 '+e.longitude+'°',advice:e.note+' 可用固定地面的竖杆，在当地太阳正午记录影长。'
  }))
  for(const [name,l,zhr,radiant] of showers) {
    const at=solarLongitudeEvent(start,wrap(l+1.397*centuries(start)))
    if(at>=end) continue
    const date=civilDate(at,loc.zone),midnight=startOfDate(date,loc.zone)
    const evening=at<midnight+DAY/2?date-DAY:date
    const night=nightSky(startOfDate(evening,loc.zone)+DAY/2,startOfDate(evening+DAY,loc.zone)+DAY/2,loc)
    const fmt=(t:number)=>new Intl.DateTimeFormat('zh-CN',{timeZone:loc.zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(t)
    const time=night.best?'本地无月窗口 '+night.best.map(fmt).join('–')+'。':night.darkMs?'当晚有月光，可背向月亮观测。':'此地当晚没有天文黑夜。'
    list.push({at,kind:'流星雨',name:name+'流星雨',label:'约 ZHR '+zhr+' · '+moonInterference(night.darkMs,night.interference),
      advice:time+'辐射点在'+radiant+'，裸眼扫视远离辐射点的开阔天空。极大期按常年太阳黄经估算，ZHR 为理想条件下的天顶每小时流量。'})
  }
  for(let at=phaseEvent(start,180);at<end;at=phaseEvent(at+2*DAY,180)) {
    const previous=phaseEvent(at-2*DAY,180,false)
    const month=(t:number)=>new Date(civilDate(t,loc.zone)).toISOString().slice(0,7)
    const blue=month(previous)===month(at),km=lunar(at).distance
    const labels=[fullMoonSize(km),blue?'蓝月亮':''].filter(Boolean)
    list.push({at,kind:'月相',name:labels.join(' · ')||'满月',label:'地月距离 '+Math.round(km).toLocaleString('zh-CN')+' km',
      advice:(blue?'这是观测地本月第二次满月。':'')+'可在当地月出时面向东侧开阔地平线，用肉眼或双筒镜观月；低角度月面适合与地景同框。'})
  }
  return list.sort((a,b)=>a.at-b.at)
}

