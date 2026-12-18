import { Relay } from './relay'

export type LinkStatus = 'connecting' | 'ready' | 'offline'
export type LinkCallbacks = {
  address: (url:string) => void
  failed: (message:string) => void
}

// Own the SSH connection separately from the file session. A lost tunnel must
// not revoke an already established WebRTC channel or erase the queue.
export class TransferLink {
  private child?: Relay
  private current = 0
  private reconnects: number[] = []
  private retry?: () => void
  private timer?: NodeJS.Timeout
  state: LinkStatus = 'connecting'
  attempt = 0
  congested = false
  constructor(private readonly port:number, private readonly events:LinkCallbacks,
              private readonly make:()=>Relay=()=>new Relay(), private readonly delay=750) {}

  private release() {
    this.current++
    this.retry?.()
    clearTimeout(this.timer)
    this.child?.close()
    this.child=undefined
  }
  close() { this.release(); this.state='offline' }

  private wait(ms:number) {
    return new Promise<void>(resolve=>{
      this.retry=resolve
      this.timer=setTimeout(resolve,ms)
    })
  }

  async open(manual = true) {
    this.release()
    const version=this.current
    if (manual) this.reconnects=[]
    this.state='connecting'
    this.congested=false
    let problem='暂时无法获取跨网地址'
    for (let n=1;n<=3;n++) {
      if (version!==this.current) return
      this.attempt=n
      if (n>1) await this.wait(this.delay*(n-1))
      if (version!==this.current) return
      const child=this.child=this.make()
      try {
        const url=await child.connect(this.port,()=>{
          if (version!==this.current || child!==this.child) return
          const now=Date.now()
          this.reconnects=this.reconnects.filter(t=>now-t<90000)
          if (this.reconnects.length>=3) {
            this.state='offline'
            this.events.failed('当前网络反复断开，可点击「重新获取」恢复连接')
            return
          }
          this.reconnects.push(now)
          void this.open(false)
        },event=>{
          if (version!==this.current || child!==this.child) return
          if (event.address) this.events.address(event.address)
          if (event.busy) this.congested=true
        })
        if (version!==this.current || child!==this.child) return
        this.state='ready'
        this.events.address(url)
        return
      } catch (e) {
        if (version!==this.current) return
        this.child=undefined
        child.close()
        if (e instanceof Error) problem=e.message
        if (/身份验证|OpenSSH|只支持 Windows/.test(problem)) break
      }
    }
    if (version!==this.current) return
    this.state='offline'
    this.events.failed(problem)
  }
}
