import { LocalDocument } from '../safeFile'
import { existsSync } from 'node:fs'
import {isAbsolute,join} from 'node:path'
import {studioDefaults,type Config,type Mode} from '../../src/shared/studio'
import { validLocation } from '../../src/shared/astroLocation'
export function validate(c:Config){
  if (!validLocation(c.astroLocation)) throw Error('观测地坐标或时区无效')
  for(const [k,v] of Object.entries(studioDefaults)){
    const val=c[k as keyof Config]
    if(typeof val!==typeof v || typeof val==='string' && (val.length>2048||/[\r\n\0]/.test(val)))throw Error('配置无效 · '+k)
  }
  if(!Number.isInteger(c.interval)||c.interval<1||c.interval>120)throw Error('刷新间隔为 1 至 120 分钟')
  for(const k of ['agy','codex','everything'] as const)if(c[k]&&(!isAbsolute(c[k])||!c[k].toLowerCase().endsWith('.exe')||!existsSync(c[k])))throw Error('请填写已存在的 .exe 绝对路径，或留空自动发现')
  for(const k of ['Neon','Opus','Astra'] as const)if(!/^[a-zA-Z0-9][\w./:-]{0,160}$/.test(c[k]))throw Error('模型名无效')
}
export class Preferences{
  file:string
  private readonly document: LocalDocument
  get warning() { return this.document.warning }
  config={...studioDefaults}
  bounds:Partial<Record<Mode,Electron.Rectangle>>={}
  constructor(dir:string){
    this.file=join(dir,'studio.json')
    this.document = new LocalDocument(this.file)
    this.document.read(value => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid preferences')
        const data = value as { config?: Partial<Config> & { Sol?: string }; bounds?: unknown }
        if (data.config != null && (typeof data.config !== 'object' || Array.isArray(data.config))) throw Error('Invalid config')
        const { Sol: legacySol, ...saved } = data.config ?? {}
        if (legacySol !== undefined && saved.Astra === undefined) {
          saved.Astra = legacySol === 'gpt-6.2-sol' ? studioDefaults.Astra : legacySol
          if (saved.Neon === 'gemini-4-neon-medium') saved.Neon = studioDefaults.Neon
          if (saved.Opus === 'claude-opus-5-5-medium') saved.Opus = studioDefaults.Opus
        }
        if (!validLocation(saved.astroLocation)) delete saved.astroLocation
        this.config = { ...studioDefaults, ...saved }
        this.bounds=Object.fromEntries(Object.entries(data.bounds??{}).filter(([,r]:[string,any])=>r&&['x','y','width','height'].every(k=>Number.isFinite(r[k]))))
        return true
    })
  }
  patch(p:Partial<Config>){
    if(Object.keys(p).some(k=>!Object.hasOwn(studioDefaults,k)))throw Error('未知配置')
    const next={...this.config,...p};validate(next);this.write(next);this.config=next
  }
  write(config=this.config){ this.document.write({config,bounds:this.bounds}) }
}
