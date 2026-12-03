import { existsSync, readdirSync, statSync } from 'node:fs'
import { delimiter, join, isAbsolute } from 'node:path'
import { run } from './process'
import type { Config } from '../../src/shared/studio'
const env=process.env
function file(p:string|undefined){try{return !!p && isAbsolute(p) && statSync(p).isFile()}catch{return false}}
function inPath(name:string){return (env.PATH||'').split(delimiter).map(p=>join(p.replace(/^"|"$/g,''),name))}
export async function discover(c:Config){
  const agy=[c.agy,env.QUOTA_AGY_EXE,env.ROUNDTABLE_AGY_EXE,env.AGY_EXE,
    join(env.LOCALAPPDATA||'','agy/bin/agy.exe'),...inPath('agy.exe')].find(file)||''
  const explicit=[c.codex,env.QUOTA_CODEX_EXE,env.ROUNDTABLE_CODEX_EXE,env.CODEX_EXE,env.CODEX_APP_RUNTIME_CLI_PATH].find(file)
  if(explicit) return {agy,codex:explicit}
  const root=join(env.ProgramFiles||'C:\\Program Files','WindowsApps')
  let paths:string[]=[]
  try{paths=readdirSync(root).filter(p=>/^OpenAI\.Codex_/i.test(p)).sort((a,b)=>b.localeCompare(a,'en',{numeric:true})).map(p=>join(root,p,'app/resources/codex.exe'))}catch{}
  if(!paths.some(file)){
    const script="[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | ForEach-Object {$_.InstallLocation}; Get-ItemProperty 'HKCU:\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages\\OpenAI.Codex_*' -ErrorAction SilentlyContinue | Sort-Object PSChildName -Descending | ForEach-Object {$_.PackageRootFolder}"
    try{const r=await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{timeout:8000})
      paths.push(...r.out.split(/\r?\n/).filter(p=>p&&existsSync(p)).flatMap(p=>['app/resources/codex.exe','resources/codex.exe','codex.exe'].map(f=>join(p,f))))}catch{}
  }
  return {agy,codex:[...paths,...inPath('codex.exe')].find(file)||''}
}
