import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http'
import { seal, unseal } from './relay'
import { exchange, pipeOrigin, readTicket, type PipeFetch, type Ticket } from './transferPipe'
import { TransferLink } from './transferLink'
import { brotliCompressSync, constants as zlib, gunzip, gzipSync } from 'node:zlib'
import { promisify } from 'node:util'
import { createHash, randomBytes, randomInt } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { basename, extname, join } from 'node:path'
import { createWriteStream, constants } from 'node:fs'
import { copyFile, link, lstat, mkdir, open, rm, writeFile } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import type { TransferFile, TransferState } from '../../src/shared/transfer'

const decompress = promisify(gunzip)
const MB = 1024 ** 2
function reply(status:number,body:Buffer|string) {
  return {status,data:typeof body==='string'?Buffer.from(body):body}
}
async function packet(req:IncomingMessage,max:number) {
  const chunks:Buffer[]=[]
  let size=0
  for await(const part of req){
    size+=part.length
    if(size>max) throw Error('请求过大')
    chunks.push(part)
  }
  if(!req.complete)throw Error('连接中断')
  return Buffer.concat(chunks,size)
}
const key = () => randomBytes(16).toString('base64url')
type Share = TransferFile & { path: string; stamp: number; ino: number }

export function addresses() {
  return Object.entries(networkInterfaces()).flatMap(([name, entries]) =>
    (entries || []).filter(i => !i.internal && i.family === 'IPv4' &&
      /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address))
      .map(i => ({ ip: i.address, rank: /wlan|wi-?fi|无线/i.test(name) ? 0 :
        /vmnet|vmware|virtual|vpn|wsl|vethernet|tun|tap|docker/i.test(name) ? 2 : 1 }))
  ).sort((a,b) => a.rank - b.rank).map(i => i.ip)
}

function safeName(raw: string) {
  let name = decodeURIComponent(raw).replace(/[<>:"/\\|?*\x00-\x1f\p{Cf}]/gu, '_').replace(/^[ .]+|[ .]+$/g, '')
  if (!name || name.length > 180 || Buffer.byteLength(name) > 240) throw Error('文件名无效或过长')
  if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name)) name = '_' + name
  if (/^desktop\.ini$|\.(lnk|url|scf|library-ms|search-ms|settingcontent-ms|local)$/i.test(name)) name += '.txt'
  return name
}

// Publish complete files only. Never replace a pre-existing download.
async function publish(temp: string, folder: string, name: string) {
  const ext = extname(name), stem = name.slice(0, name.length - ext.length)
  for (let i = 0; i < 1000; i++) {
    const next = i ? stem + ' (' + i + ')' + ext : name
    const path = join(folder, next)
    try {
      try { await link(temp, path) }
      catch (e: any) {
        if (!['EPERM','ENOSYS','EXDEV','ENOTSUP'].includes(e.code)) throw e
        await copyFile(temp, path, constants.COPYFILE_EXCL)
      }
      return next
    } catch (e: any) { if (e.code !== 'EEXIST') throw e }
  }
  throw Error('重名过多')
}

export class Transfer {
  private server?: Server
  private relay?: TransferLink
  private renewed=false
  private via?: 'direct' | 'pipe' | 'relay'
  private aborter = new AbortController()
  private fileVersion = 0
  private tickets = new Map<string,{result:Promise<ReturnType<typeof reply>>; loaded:number; size:number}>()
  private pendingPipes = new Map<string,AbortController>()
  private latestPipeFailure = 0
  pipeFetch:PipeFetch = (url,options)=>fetch(url,options)
  private page?: {source: Buffer; gzip: Buffer; br: Buffer}
  private addressChanged(url:string) {
    if (this.url && this.url!==url) {
      this.renewed=true
      if (!this.connected.size) this.lastSeen=0
    }
    this.url=url
    this.problem=''
  }
  async renew() {
    if (!this.server || !this.relay) throw Error('请先开启跨网互传')
    if (this.relay.state==='connecting') return
    if (this.active) throw Error('正在传输，请稍后再换二维码')
    this.problem=''
    await this.relay.open()
  }
  private auth = ''
  private used = new Set<string>()
  private receipts = new Map<string,string>()
  private peers = new Set<string>()
  private offers = new Map<string,(sdp:string)=>void>()
  private connected = new Set<string>()
  offer?: (id:string, sdp:string) => void

  answer(id:string,sdp:string) {
    this.offers.get(id)?.(typeof sdp==='string' && sdp.length<32000 ? sdp : '')
  }
  peerState(id:string,open:boolean) {
    if (!this.peers.has(id)) return
    if (open) this.connected.add(id)
    else { this.connected.delete(id); this.peers.delete(id) }
  }
  private negotiate(sdp:string) {
    const id=key()
    this.peers.add(id)
    return new Promise<string>(resolve=>{
      const timer=setTimeout(()=>this.answer(id,''),8000)
      this.offers.set(id,answer=>{
        clearTimeout(timer)
        this.offers.delete(id)
        if (!answer) this.peers.delete(id)
        resolve(answer)
      })
      this.offer?.(id,sdp)
    })
  }

  // All three remote transports use the same encrypted frames, file allowlist,
  // quotas and receipts. A WebRTC frame never needs a second HTTP round trip.
  async direct(id:string,h:{path:string;name?:string;id?:string;original?:number},body:Uint8Array) {
    if (!this.connected.has(id) || !this.relay || !this.server ||
        !(body instanceof Uint8Array) || body.length>20*MB+28 ||
        typeof h?.path!=='string' || !/^\/(?:put|list|sync\/-?\d{1,10}|f\/[a-zA-Z0-9_-]{22})$/.test(h.path) ||
        (h.path!=='/put' && body.length)) throw Error('请求无效')
    this.lastSeen=Date.now()
    return this.encrypted(h.path,body.length,h.id,h.name,'direct',async ()=>Buffer.from(body.buffer,body.byteOffset,body.byteLength),undefined,h.original)
  }

  private problem = ''
  private url = ''
  private token = ''
  private code = ''
  private failures = 0
  private blockedUntil = 0
  private lastSeen = 0
  private lastUse = 0
  private timer?: NodeJS.Timeout
  private active = 0
  private total = 0
  private shares: Share[] = []
  private received: TransferFile[] = []
  private available: string[] = []
  constructor(readonly folder: string, private html: string, private onChange = () => {},
              private networks = addresses) {}

  state(error?: string): TransferState {
    const current=this.tickets.get(this.pendingPipes.keys().next().value || '')
    return {
      progress:current && this.active===1 && current.loaded>0 ? Math.min(99,Math.floor(100*current.loaded/current.size)) : undefined,
      fastRelay:!!this.relay && this.latestPipeFailure+45000<Date.now(),
      link:this.relay?.state, attempt:this.relay?.attempt, congested:this.relay?.congested,
      pairing:this.peers.size>0 && !this.connected.size, renewed:this.renewed, via:this.via,
      direct: this.connected.size>0, remote: !!this.relay, address: this.relay && this.relay.state!=='ready'?'':this.url, pin: this.code, key: this.token, online: Date.now() - this.lastSeen < (this.relay ? 50000 : 9500),
      active: this.active, networks: this.url ? this.available : this.networks(), error: error || this.problem,
      outgoing: this.shares.map(({ id, name, size, sent }) => ({ id, name, size, sent })),
      incoming: this.received.slice() }
  }
  stop() {
    const server = this.server
    this.server = undefined
    this.aborter.abort()
    this.relay?.close()
    this.problem=''
    this.via=undefined
    this.renewed=false
    this.fileVersion=0
    this.relay = undefined
    this.auth = ''
    this.tickets.clear()
    this.pendingPipes.clear()
    this.latestPipeFailure=0
    this.used.clear()
    this.receipts.clear()
    this.connected.clear()
    this.peers.clear()
    for (const resolve of this.offers.values()) resolve('')
    clearInterval(this.timer)
    server?.close()
    server?.closeAllConnections()
    this.shares = []
    this.url = this.token = this.code = ''
    this.lastSeen = this.failures = this.blockedUntil = this.total = this.active = 0
    this.onChange()
  }
  async start(ip?: string) {
    if (this.server) throw Error('请先停止当前互传')
    this.aborter=new AbortController()
    this.available = this.networks()
    this.problem = ''
    const remote = ip === 'remote'
    const addr = remote ? '127.0.0.1' : ip || this.available[0]
    if (!addr || (!remote && !this.available.includes(addr))) throw Error('请先连接 Wi-Fi 或有线局域网，再开启互传')
    const server = createServer({ maxHeaderSize: 8192, requestTimeout: 300000, headersTimeout: 10000 }, (req,res) => {
      void this.handle(req,res,server).catch(() => {
        if (!res.headersSent) { res.statusCode = 500; res.end('传输失败，请检查文件和磁盘空间') }
        else res.destroy()
      })
    })
    this.server = server
    server.maxConnections = 24
    server.setTimeout(remote ? 120000 : 30000)
    server.on('upgrade', (_, socket) => socket.destroy())
    try {
      await new Promise<void>((resolve,reject) => {
        server.once('error',reject)
        server.listen(0, addr, () => { server.off('error',reject); resolve() })
      })
    } catch {
      if (this.server === server) this.stop()
      throw Error('无法开启互传，请检查网络或切换网卡')
    }
    const local = server.address()
    if (!local || typeof local === 'string' || this.server !== server) { server.close(); return }
    server.on('error', () => { if (this.server === server) this.stop() })
    this.received = []
    this.token = remote ? randomBytes(32).toString('base64url') : key()
    this.auth = remote ? createHash('sha256').update(this.token).digest('hex') : this.token
    this.code = remote ? '' : String(randomInt(1000000)).padStart(6,'0')
    this.lastUse = Date.now()
    this.timer = setInterval(() => {
      if (!this.active && Date.now() - this.lastUse >= 900000) this.stop()
    }, 5000)
    if (remote) {
      const link=this.relay=new TransferLink(local.port,{
        address:url=>{
          if (this.server!==server) return
          const initial=!this.url
          this.addressChanged(url)
          if (initial) this.onChange()
        },
        failed:message=>{ if(this.server===server) this.problem=message }
      })
      await link.open()
      return
    }
    this.url='http://' + addr + ':' + local.port
    this.onChange()
  }
  async add(paths: string[]) {
    const session = this.server
    if (!session || (!this.url && !this.relay)) throw Error('请先开启互传')
    let added = 0
    for (const path of paths.slice(0,200)) {
      if (this.shares.length >= 200) break
      const file = await lstat(path).catch(() => null)
      if (this.server !== session) return
      if (!file?.isFile() || file.size > (this.relay ? 20 : 100) * MB || this.shares.some(f => f.path === path)) continue
      this.fileVersion++
      this.shares.unshift({ id:key(), name:basename(path), size:file.size, path, stamp:file.mtimeMs, ino:file.ino })
      added++
    }
    this.lastUse = Date.now()
    if (added !== paths.length) return '已添加 ' + added + ' 个，跳过重复、不可读、超限文件或文件夹'
  }
  remove(id: string) { this.fileVersion++; this.shares = this.shares.filter(f => f.id !== id) }

  private listing() {
    return this.shares.map(({id,name,size})=>({id,name:encodeURIComponent(name),size}))
  }

  private sendPage(res:ServerResponse,remote:boolean,encoding:string) {
    res.setHeader('Content-Type','text/html; charset=utf-8')
    if (!remote) { res.end(this.html); return }
    // Cache only the static application. No per-session credentials or file info.
    if (!this.page) {
      const source=Buffer.from(this.html.replace('const remote=false','const remote=true'))
      this.page={source,gzip:gzipSync(source,{level:6}),
        br:brotliCompressSync(source,{params:{[zlib.BROTLI_PARAM_QUALITY]:5}})}
    }
    res.setHeader('Vary','Accept-Encoding')
    const accepts=encoding.split(',').map(v=>v.trim().toLowerCase())
    const fmt=accepts.includes('br')?'br':accepts.includes('gzip')?'gzip':'source'
    if(fmt!=='source')res.setHeader('Content-Encoding',fmt)
    res.setHeader('Content-Length',this.page[fmt].length)
    res.end(this.page[fmt])
  }

  private async encrypted(path:string,size:number,id:string|undefined,name:string|undefined,
        via:'relay'|'pipe'|'direct',load:()=>Promise<Buffer>,deliver?:(data:Buffer)=>Promise<void>,original?:number) {
    const session=this.server, secret=this.token
    if (!session || !secret || !this.relay) return reply(410,'连接已结束')
    const protect=(purpose:string,value:string)=>seal(secret,purpose,value).toString('base64')
    if (path==='/list') return reply(200,protect('list',JSON.stringify(this.listing())))
    if (/^\/sync\/-?\d{1,10}$/.test(path)) {
      const changed=Number(path.slice(6))!==this.fileVersion
      return reply(200,protect('sync',JSON.stringify({
        version:this.fileVersion,files:changed?this.listing():undefined,
        pipe:this.latestPipeFailure+45000<Date.now(),busy:this.relay.congested
      })))
    }
    const upload=path==='/put'
    if (upload && id && this.receipts.has(id)) return reply(200,this.receipts.get(id)!)
    if (!upload && !/^\/f\/[a-zA-Z0-9_-]{22}$/.test(path)) return reply(404,'文件不存在')
    if (this.active>=3) return reply(429,'同时传输的文件过多，请稍后重试')
    this.active++
    this.via=via
    try {
      if (!upload) {
        const file=this.shares.find(f=>f.id===path.slice(3))
        if (!file) return reply(404,'文件已撤回')
        const handle=await open(file.path,'r').catch(()=>null)
        if (!handle) return reply(410,'请在电脑上重新添加文件')
        let payload:Buffer
        try {
          const before=await handle.stat()
          if(before.ino!==file.ino||before.size!==file.size||before.mtimeMs!==file.stamp||before.size>20*MB)
            return reply(409,'文件已更改，请在电脑上重新添加')
          payload=Buffer.allocUnsafe(file.size)
          let offset=0
          while(offset<file.size) {
            const {bytesRead}=await handle.read(payload,offset,file.size-offset,offset)
            if(!bytesRead)return reply(409,'文件已变化')
            offset+=bytesRead
          }
          if((await handle.stat()).mtimeMs!==file.stamp) return reply(409,'文件已变化')
        } finally { await handle.close() }
        if (session!==this.server || !this.shares.includes(file)) return reply(410,'文件已撤回')
        const frame=seal(secret,'file:'+file.id,payload)
        if (deliver) await deliver(frame)
        if(session===this.server) file.sent=true
        return reply(200,deliver?'OK':frame)
      }
      if (!Number.isSafeInteger(size)||size<28||size>20*MB+28) return reply(413,'跨网单个文件最大 20 MB')
      if (!id || !/^[a-f0-9]{32}$/.test(id) || !name || name.length>4096) return reply(400,'无效文件')
      if (this.used.has(id)) return reply(409,'电脑正在处理此文件')
      // Charge the original bytes to the quota before decompressing, and
      // authenticate the uncompressed length as part of the AES-GCM purpose.
      const storedSize=original??(size-28)
      if (original!==undefined && (!Number.isSafeInteger(original)||original<=size-28||original>20*MB))
        return reply(413,'无效的原始文件大小')
      if (this.total+storedSize>1024*MB || this.received.length+this.active>200)
        return reply(429,'本次接收已达上限，请重新开启互传')
      let filename:string
      try { filename=safeName(unseal(secret,'name:'+id,Buffer.from(name,'base64')).toString()) }
      catch { return reply(400,'请缩短文件名或更换名称') }
      this.used.add(id)
      this.total+=storedSize
      const temp=join(this.folder,'.'+key()+'.part')
      let saved=false,created=false
      try {
        const packet=await load()
        if (session!==this.server) return reply(410,'连接已结束')
        if(packet.length!==size) return reply(400,'文件不完整')
        let plain:Buffer
        try {
          const purpose='upload:'+id+(original!==undefined?':gzip:'+original:'')
          plain=unseal(secret,purpose,packet)
          if(original!==undefined)plain=await decompress(plain,{maxOutputLength:original})
          if(plain.length!==storedSize)throw Error()
        } catch { return reply(400,'文件校验失败') }
        if (session!==this.server) return reply(410,'连接已结束')
        await mkdir(this.folder,{recursive:true})
        created=true
        await writeFile(temp,plain,{flag:'wx',mode:0o600})
        if (process.platform==='win32') await writeFile(temp+':Zone.Identifier','[ZoneTransfer]\r\nZoneId=3\r\n').catch(()=>{})
        if (session!==this.server) return reply(410,'连接已结束')
        const actual=await publish(temp,this.folder,filename)
        saved=true
        if (session!==this.server) return reply(410,'连接已结束')
        this.received.unshift({id:key(),name:actual,size:plain.length})
        const receipt=protect('saved:'+id,actual)
        this.receipts.set(id,receipt)
        return reply(200,receipt)
      } finally {
        if (!saved && this.server===session) { this.total-=storedSize; this.used.delete(id) }
        if (created) await rm(temp,{force:true}).catch(()=>{})
      }
    } finally {
      if (this.server===session) { this.active--; this.lastUse=Date.now() }
    }
  }

  // A slow mobile upload can outlive the tunnel's HTTP timeout. Return a short
  // progress response and let the same authenticated ticket collect its receipt.
  private async pipeResult(t:Ticket, res:ServerResponse, check:boolean) {
    let job=this.tickets.get(t.ticket)
    if (!check) {
      if (job || this.tickets.size>=1000) return reply(409,'中转请求已过期')
      job={result:this.pipe(t,res),loaded:0,size:t.size}
      this.tickets.set(t.ticket,job)
    }
    if (!job) return reply(410,'中转已结束')
    const current=job
    let delay:NodeJS.Timeout | undefined
    const progress=new Promise<ReturnType<typeof reply>>(resolve=>{
      delay=setTimeout(()=>resolve(reply(202,String(current.loaded))),10000)
    })
    try {return await Promise.race([current.result,progress])}
    finally {clearTimeout(delay)}
  }

  private async pipe(t:Ticket, res:ServerResponse) {
    const session=this.server, ctrl=new AbortController()
    const abort=()=>ctrl.abort()
    const stop=this.aborter.signal
    const reset=()=>{ if (!res.writableFinished) abort() }
    stop.addEventListener('abort',abort,{once:true})
    res.once('close',reset)
    this.pendingPipes.set(t.ticket,ctrl)
    try {
      const progress=(loaded:number)=>{
        const task=this.tickets.get(t.ticket)
        if(task && session===this.server)task.loaded=loaded
      }
      const send=async (buf:Buffer)=>{ await exchange(this.pipeFetch,t,ctrl.signal,buf,progress) }
      const result=await this.encrypted(t.path,t.size,t.id,t.name,'pipe',
        ()=>exchange(this.pipeFetch,t,ctrl.signal,undefined,progress),t.path==='/put'?undefined:send,t.original)
      if (session===this.server && result.status===200) this.latestPipeFailure=0
      return result
    } catch {
      if(session===this.server && !ctrl.signal.aborted)this.latestPipeFailure=Date.now()
      return reply(503,'备用线路暂时不可用')
    } finally {
      this.pendingPipes.delete(t.ticket)
      stop.removeEventListener('abort',abort)
      res.off('close',reset)
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse, session: Server) {
    const send = (status: number, msg: string|Buffer) => { res.statusCode=status; res.end(msg) }
    const h=req.headers, remote=!!this.relay, secret=this.token
    res.setHeader('Content-Type','text/plain; charset=utf-8')
    res.setHeader('Cache-Control','private,no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'"+(remote?' '+pipeOrigin:'')+"; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
    if (!this.url || session !== this.server || (remote?'https://':'http://')+h.host!==this.url ||
       (h.origin && h.origin!==this.url) || (!remote && h['transfer-encoding'])) return send(403,'访问被拒绝')
    const route=req.method+' '+req.url
    if (route==='GET /') return this.sendPage(res,remote,String(h['accept-encoding']||''))
    if (!remote && route === 'POST /pair') {
      if (Date.now() < this.blockedUntil) return send(429,'请一分钟后重试，或直接扫码')
      if (h['x-code'] !== this.code) {
        if (++this.failures >= 5) { this.failures=0; this.blockedUntil=Date.now()+60000 }
        return send(403,'连接码有误，请核对电脑上的六位数字')
      }
      this.failures=0
      return send(200,this.token)
    }
    const download=route.startsWith('GET /f/') && this.shares.find(f=>f.id===route.slice(7))
    if ((remote || !download) && h['x-key']!==this.auth) return send(401,'连接已失效，请重新扫码')
    this.lastSeen=Date.now()
    if (remote) {
      if (route==='POST /direct') {
        if (!this.offer || this.peers.size>=4) return send(503,'')
        if (Number(h['content-length'])>32000) return send(413,'')
        const body=await packet(req,32000)
        if (this.server!==session || this.peers.size>=4) return send(409,'')
        let offer:string
        try { offer=unseal(secret,'offer',body).toString() } catch { return send(403,'') }
        if (!offer.includes('m=application ') || /m=(audio|video) /.test(offer)) return send(400,'')
        const answer=await this.negotiate(offer)
        if (!answer || this.server!==session) return send(503,'')
        return send(200,seal(secret,'answer',answer).toString('base64'))
      }
      if (route==='POST /pipe'||route==='POST /pipe-status') {
        if (Number(h['content-length'])>8192) return send(413,'')
        let t:Ticket
        try { t=readTicket(secret,await packet(req,8192)) } catch { return send(400,'中转信息校验失败') }
        if (session!==this.server) return send(410,'连接已结束')
        const result=await this.pipeResult(t,res,route==='POST /pipe-status')
        return send(result.status,result.data)
      }
      if (route==='POST /cancel-pipe') {
        const id=String(h['x-ticket']||'')
        this.pendingPipes.get(id)?.abort()
        return send(200,'')
      }
      if (req.method!=='GET' && route!=='POST /put' || route==='GET /put') return send(404,'请求不存在')
      const result=await this.encrypted(req.url||'',Number(h['content-length']||h['x-size']),String(h['x-id']||''),
        String(h['x-name']||''),'relay',()=>packet(req,20*MB+28),undefined,
        h['x-original']===undefined?undefined:Number(h['x-original']))
      if (download && result.status===200) res.setHeader('Content-Type','application/octet-stream')
      return send(result.status,result.data)
    }
    if (route==='GET /list') return send(200,JSON.stringify(this.listing()))
    if (this.active>=6) return send(429,'同时传输的文件过多，请稍后重试')
    this.active++
    try {
      if (download) {
        const f=await open(download.path,'r').catch(()=>null)
        if (!f) return send(410,'文件已移动，请在电脑上重新添加')
        try {
          const info=await f.stat()
          if (!this.shares.includes(download)||info.ino!==download.ino||info.mtimeMs!==download.stamp||info.size!==download.size)
            return send(409,'文件已更改，请在电脑上重新添加')
          res.setHeader('Content-Type','application/octet-stream')
          res.setHeader('Content-Length',info.size)
          res.setHeader('Content-Disposition',"attachment; filename=\"download\"; filename*=UTF-8''"+encodeURIComponent(download.name).replace(/'/g,'%27'))
          await pipeline(f.createReadStream({ end: Math.max(0,info.size-1) }),res)
          download.sent=true
        } finally { await f.close() }
        return
      }
      if (route!=='POST /put') return send(404,'文件不存在')
      const size=Number(h['content-length'])
      if (!Number.isSafeInteger(size)||size<0||size>100*MB) return send(413,'单个文件不能超过 100 MB')
      if (this.total+size>1024*MB||this.received.length+this.active>200) return send(429,'接收已达上限，请在电脑端重新开启互传')
      let name:string
      try { name=safeName(String(h['x-name']||'')) } catch { return send(400,'请缩短文件名或更换名称') }
      const temp=join(this.folder,'.'+key()+'.part')
      this.total+=size
      let saved=false
      try {
        await mkdir(this.folder,{recursive:true})
        await pipeline(req,createWriteStream(temp,{flags:'wx',mode:0o600}))
        if (process.platform==='win32') await writeFile(temp+':Zone.Identifier','[ZoneTransfer]\r\nZoneId=3\r\n').catch(()=>{})
        if ((await lstat(temp)).size!==size||!req.complete||session!==this.server) return send(409,'传输已中断')
        const actual=await publish(temp,this.folder,name)
        saved=true
        if (this.server===session) this.received.unshift({id:key(),name:actual,size})
        send(200,actual)
      } finally {
        if (!saved && this.server===session) this.total-=size
        await rm(temp,{force:true}).catch(()=>{})
      }
    } finally {
      if (this.server===session) { this.active--; this.lastUse=Date.now() }
    }
  }
}
