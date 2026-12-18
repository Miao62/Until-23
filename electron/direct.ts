import { ipcRenderer } from 'electron'

// Runs in the isolated preload world. No file paths, session key or renderer APIs
// are exposed to the peer. Only encrypted payloads and a small request header cross IPC.
const connections = new Map<string, RTCPeerConnection>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()
function arm(id:string,ms=0) {
  clearTimeout(timers.get(id))
  timers.delete(id)
  if(ms) timers.set(id,setTimeout(()=>close(id),ms))
}

// Exchange one complete SDP over the tunnel. Allow a slower mobile network to
// obtain a public candidate, but do not wait for a second unused interface.
async function gather(pc: RTCPeerConnection) {
  if (pc.iceGatheringState==='complete') return
  await new Promise<void>(resolve=>{
    const limit=setTimeout(done,4500)
    let settle:ReturnType<typeof setTimeout> | undefined
    function done() {
      clearTimeout(limit)
      clearTimeout(settle)
      pc.onicecandidate=null
      resolve()
    }
    function ready() { settle ??= setTimeout(done,180) }
    pc.onicecandidate=({candidate})=>{
      if (!candidate) done()
      else if(candidate.type==='srflx'||candidate.type==='relay') ready()
    }
    if (/ typ (?:srflx|relay)\b/.test(pc.localDescription?.sdp||'')) ready()
  })
}
const max = 20 * 1024 * 1024 + 28
const block = 16 * 1024

function close(id: string) {
  const pc = connections.get(id)
  if (!pc) return
  connections.delete(id)
  arm(id)
  pc.close()
  ipcRenderer.send('until:peer-state', id, false)
}
ipcRenderer.on('until:sharing', (_,active:boolean) => {
  if(active)return
  for (const id of connections.keys()) close(id)
})

function drain(dc: RTCDataChannel) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(fail, 20000)
    function cleanup() {
      clearTimeout(timer)
      dc.removeEventListener('bufferedamountlow', ok)
      dc.removeEventListener('close', fail)
    }
    function ok() { cleanup(); resolve() }
    function fail() { cleanup(); reject(Error('连接中断')) }
    dc.addEventListener('bufferedamountlow', ok)
    dc.addEventListener('close', fail)
    if (dc.bufferedAmount <= dc.bufferedAmountLowThreshold) ok()
  })
}

function accept(id: string, dc: RTCDataChannel) {
  dc.binaryType = 'arraybuffer'
  dc.bufferedAmountLowThreshold = 256 * 1024
  let header: {path:string;size:number;name?:string;id?:string} | undefined
  let data = new Uint8Array(0), offset = 0, serving = false
  dc.onopen = () => ipcRenderer.send('until:peer-state', id, true)
  dc.onclose = dc.onerror = () => close(id)
  dc.onmessage = async ({data: packet}) => {
    try {
      if (serving) throw Error()
      if (!header) {
        if (typeof packet !== 'string' || packet.length > 6000) throw Error()
        const h = JSON.parse(packet)
        if (!Number.isInteger(h?.size) || h.size < 0 || h.size > max) throw Error()
        header = h
        data = new Uint8Array(h.size)
        offset = 0
        return
      }
      if (packet instanceof ArrayBuffer) {
        if (packet.byteLength > block || !packet.byteLength) throw Error()
        data.set(new Uint8Array(packet),offset)
        offset += packet.byteLength
        return
      }
      if (packet !== 'end' || offset !== data.length) throw Error()
      serving = true
      const response = await ipcRenderer.invoke('until:peer-request',id,header,data)
      header = undefined
      data = new Uint8Array(0)
      const bytes: Uint8Array = response.data
      dc.send(JSON.stringify({status:response.status,size:bytes.length}))
      for (let p=0; p<bytes.length; p+=block) {
        if (dc.bufferedAmount > 1024*1024) await drain(dc)
        dc.send(bytes.subarray(p,p+block) as Uint8Array<ArrayBuffer>)
      }
      dc.send('end')
      serving = false
    } catch { close(id) }
  }
}

ipcRenderer.on('until:offer',async (_,id:string,sdp:string) => {
  try {
    if (connections.size >= 4) throw Error()
    const pc = new RTCPeerConnection({iceServers:[{urls:'stun:stun.cloudflare.com:3478'}]})
    connections.set(id,pc)
    arm(id,30000)
    let attached = false
    pc.ondatachannel = ({channel}) => {
      if (attached || channel.label !== 'until23') { channel.close(); return }
      attached = true
      arm(id)
      accept(id,channel)
      if (channel.readyState === 'open') ipcRenderer.send('until:peer-state',id,true)
    }
    pc.onconnectionstatechange = () => {
      if (!connections.has(id)) return
      if (pc.connectionState==='failed'||pc.connectionState==='closed') close(id)
      else if (pc.connectionState==='disconnected') arm(id,10000)
      else if (pc.connectionState==='connected' && attached) arm(id)
    }
    await pc.setRemoteDescription({type:'offer',sdp})
    await pc.setLocalDescription(await pc.createAnswer())
    await gather(pc)
    if (connections.has(id)) ipcRenderer.send('until:answer',id,pc.localDescription?.sdp)
  } catch { ipcRenderer.send('until:answer',id,''); close(id) }
})
