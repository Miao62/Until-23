import { workspaceDigest } from './workspaceProof'
import { closeSync, fstatSync, openSync, readSync, watch, type FSWatcher } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { parseCodexRolloutJsonl, type SessionLedgerEntry } from '../../src/shared/tokenUsage'
import { weekMs } from '../../src/shared/tokenInsights'

// Only watch local usage sources while the third tab is visible. A heartbeat
// coalesces a burst of writes into one worker job. A slow poll covers missed events.
export class UsageWatch {
  private watches:FSWatcher[]=[]
  private expire?:ReturnType<typeof setTimeout>
  private dirty=true
  private full=true
  private lastScan=0
  private offset?:number
  private paths=new Set<string>()
  private batch?: string[]
  private last=0
  constructor(private home:string) {}
  stop(){
    clearTimeout(this.expire)
    this.expire=undefined
    for(const w of this.watches)w.close()
    this.watches=[]
    this.dirty=true
    this.full=true
    this.paths.clear()
    this.batch=undefined
  }
  take() { const paths=this.batch; this.batch=undefined; return paths }
  due(now:number){
    if(!this.expire){
      const roots=[join(this.home,'.codex','sessions'),join(this.home,'.gemini','antigravity','conversations')]
      for(const [i,path] of roots.entries()){
        try{
          const watcher=watch(path,{persistent:false,recursive:i===0},(event,file)=>{
            if (!file || event === 'rename' || i !== 0 || this.paths.size >= 64) {
              if (!file || i === 0 || /\.db(?:-wal)?$/i.test(file)) this.full = this.dirty = true
            } else if (/\.jsonl$/i.test(file)) {
              this.dirty = true
              this.paths.add(join(path, file))
            }
          })
          watcher.on('error',()=>{ watcher.close(); this.full = this.dirty = true })
          this.watches.push(watcher)
        }catch{ /* first use or unsupported watcher */ }
      }
    }
    clearTimeout(this.expire)
    this.expire=setTimeout(()=>this.stop(),7500)
    // A busy stream must not indefinitely postpone reconciliation of missed events.
    const offset = new Date(now).getTimezoneOffset()
    if(offset !== this.offset || now < this.last || now-this.lastScan >= 30000) this.full = true
    this.offset = offset
    if(!this.dirty && !this.full)return false
    this.batch = !this.full && this.paths.size ? [...this.paths] : undefined
    if (!this.batch) this.lastScan = now
    this.paths.clear()
    this.full=false
    this.last=now
    this.dirty=false
    return true
  }
}

export function needsMeter(entry?:SessionLedgerEntry) {
  if(!entry)return false
  // Older Codex samples only stored the reset timestamp. Rebuild recent
  // samples once, even if the file hasn't changed since the upgrade.
  if(entry.meter){
    const cutoff=Date.now()-weekMs
    return entry.source==='codex' && entry.meter.some(row=>row.length<9 && row[0]>=cutoff)
  }
  if(entry.updatedAt>=Date.now()-weekMs-86400000)return true
  return Object.values(entry.daily).some(d=>!d.priced && Object.keys(d.models).length>1)
}

function fingerprint(fd:number,offset:number){
  const n=Math.min(offset,2048)
  const tail=Buffer.alloc(n)
  if(readSync(fd,tail,0,n,offset-n)!==n)throw Error('读取用量时文件已变更')
  return createHash('sha256').update(tail).digest('hex')
}

// Don't load multi-hundred-MB transcripts into V8. Filter complete lines by
// their event header before decoding. Never persist their text or a partial line.
export function readRollout(file:string,model:string,fallback:number,previous?:SessionLedgerEntry){
  const fd=openSync(file,'r')
  try{
    const stat=fstatSync(fd)
    const old=previous?.cursor
    const resume=old && previous && !needsMeter(previous) && !previous.unsplitTokens && old.size>0 && old.size<stat.size &&
      stat.birthtimeMs===old.created && fingerprint(fd,old.size)===old.tail
    let offset=resume ? old.size : 0
    const buf=Buffer.allocUnsafe(Math.max(1, Math.min(512*1024, stat.size - offset)))
    let selected:string[]=[]
    let size=0
    let seed=resume ? previous : undefined
    let workspaceProof=resume ? previous?.workspaceProof ?? '?' : undefined
    let rolloutId=resume ? previous?.rolloutId : undefined
    const flush = () => {
      const part = parseCodexRolloutJsonl(selected.join('\n'), model, fallback, seed)
      if (part.uncertainTime) workspaceProof = '?'
      selected=[]; size=0
      return part
    }
    let carry:Buffer=Buffer.alloc(0),skipping=false
    const include=(line:Buffer)=>{
      const header=line.subarray(0,384)
      if (header.includes('"session_meta"') || header.includes('"turn_context"')) {
        try {
          const event = JSON.parse(line.toString('utf8'))
          if (event.type === 'session_meta' || event.type === 'turn_context') {
            const proof = workspaceDigest(event.payload?.cwd)
            if (proof) workspaceProof = workspaceProof && workspaceProof !== proof ? '?' : proof
            else workspaceProof = '?'
            if (event.type === 'session_meta') {
              const id = String(event.payload?.id ?? '').toLowerCase()
              rolloutId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) &&
                (!rolloutId || rolloutId === id) ? id : '?'
            }
          }
        } catch { workspaceProof = '?' }
      }
      if (header.includes('"token_count"') && !workspaceProof) workspaceProof = '?'
      if (!header.includes('"turn_context"') && !header.includes('"token_count"')) return
      if (header.includes('"token_count"') && !header.includes('"timestamp"')) workspaceProof = '?'
      selected.push(line.toString('utf8'))
      size+=line.length
      // Bound transient decoded data, including a very large active session.
      if (size >= 4*1024*1024) {
        const part = flush()
        seed = {
          key: '', id: '', source: 'codex', isAutomated: false, createdAt: fallback, updatedAt: fallback,
          hasBreakdown: true, longestTurnMs: 0, unsplitTokens: 0,
          ...part, cursor: {size: 0, created: 0, tail: '', counts: part.counts}
        }
      }
    }
    while(offset<stat.size){
      const n=readSync(fd,buf,0,Math.min(buf.length,stat.size-offset),offset)
      if(!n)throw Error('用量文件正在变化')
      const chunk=buf.subarray(0,n)
      offset+=n
      let i=0
      while(i<n){
        const nl=chunk.indexOf(10,i)
        const part=chunk.subarray(i,nl<0?n:nl)
        if(!skipping){
          const row=carry.length ? Buffer.concat([carry,part]) : part
          if(nl>=0)include(row)
          else if(row.length>1024*1024 || (row.length>=384 && !row.subarray(0,384).includes('"turn_context"') && !row.subarray(0,384).includes('"token_count"') && !row.subarray(0,384).includes('"session_meta"'))){
            const header = row.subarray(0,384)
            if (header.includes('"turn_context"') || header.includes('"session_meta"') || header.includes('"token_count"')) workspaceProof = '?'
            skipping=true;carry=Buffer.alloc(0)
          }else carry=Buffer.from(row)
        }
        if(nl<0)break
        i=nl+1
        carry=Buffer.alloc(0);skipping=false
      }
    }
    if(carry.length)include(carry)
    const parsed=flush()
    const cursor=carry.length || skipping ? undefined :
      {size:offset,created:stat.birthtimeMs,tail:fingerprint(fd,offset),counts:parsed.counts}
    return {...parsed,cursor,workspaceProof:workspaceProof ?? '?',rolloutId}
  }finally{closeSync(fd)}
}
