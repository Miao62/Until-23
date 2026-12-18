import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

import { RelayEvents, sshProblem, type RelayEvent } from './relayAddress'

// Pin localhost.run's published Ed25519 host key. No local SSH identity or config is used.
const host = 'localhost.run ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILVqOuSMnyeGDVO1lG6EaG5In/dXABCchhmHKkuRU2s9\n'

export class Relay {
  private child?: ChildProcess
  private cancelled = false
  private interrupt?: () => void
  close() {
    this.cancelled = true
    this.interrupt?.()
    this.child?.kill()
  }

  async connect(port: number, disconnected: () => void, update?: (e:RelayEvent)=>void) {
    if (process.platform !== 'win32') throw Error('跨网模式暂时只支持 Windows')
    const dir = await mkdtemp(join(tmpdir(),'until-relay-'))
    const file = join(dir,'known_hosts')
    const cleanup = () => { void rm(dir,{recursive:true,force:true}).catch(()=>{}) }
    try {
      await writeFile(file,host)
      if (this.cancelled) throw Error('已取消')
    } catch (err) { cleanup(); throw err }

    return new Promise<string>((resolve,reject) => {
      const exe = join(process.env.SystemRoot || 'C:\\Windows','System32','OpenSSH','ssh.exe')
      const child = this.child = spawn(exe,[
        '-F','none','-T','-o','UserKnownHostsFile="'+file.replace(/\\/g,'/')+'"',
        '-o','GlobalKnownHostsFile=none','-o','StrictHostKeyChecking=yes',
        '-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','IdentityFile=none','-o','IdentityAgent=none',
        '-o','ExitOnForwardFailure=yes','-o','ConnectTimeout=12','-o','ServerAliveInterval=12','-o','ServerAliveCountMax=3',
        '-R','80:127.0.0.1:'+port,'nokey@localhost.run','--','--output','json'
      ],{windowsHide:true,stdio:['ignore','pipe','pipe']})
      let ready=false, finished=false, diagnostics=''
      const parser = new RelayEvents()
      const finish = (error?:string) => {
        if (finished) return
        finished=true
        clearTimeout(timer)
        this.interrupt=undefined
        if (!ready) reject(Error(error || sshProblem(diagnostics)))
        else if (!this.cancelled) disconnected()
      }
      const timer = setTimeout(()=>{
        finish('申请跨网地址超时')
        child.kill()
      },22000)
      this.interrupt=()=>finish('已取消')
      child.once('error',()=>finish('无法启动 Windows OpenSSH 客户端，请检查系统可选功能'))
      child.stderr.setEncoding('utf8')
      child.stderr.on('data',chunk=>{ diagnostics=(diagnostics+chunk).slice(-4096) })
      child.stdout.setEncoding('utf8')
      child.stdout.on('data',chunk=>{
        parser.feed(chunk,event=>{
          if (this.cancelled || finished) return
          if (event.refused) { finish('中转站拒绝了本次连接'); child.kill(); return }
          if (!ready && event.address) {
            ready=true
            clearTimeout(timer)
            resolve(event.address)
          } else if (ready) update?.(event)
        })
      })
      child.once('close',()=>{ finish(); cleanup() })
    })
  }
}

// Frame = random 96-bit IV || ciphertext || 128-bit tag. Bind the direction and file ID.
export function seal(secret: string, purpose: string, data: Buffer | string) {
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',Buffer.from(secret,'base64url'),iv)
  cipher.setAAD(Buffer.from(purpose))
  return Buffer.concat([iv,cipher.update(Buffer.from(data)),cipher.final(),cipher.getAuthTag()])
}
export function unseal(secret: string, purpose: string, data: Buffer) {
  const decipher=createDecipheriv('aes-256-gcm',Buffer.from(secret,'base64url'),data.subarray(0,12))
  decipher.setAAD(Buffer.from(purpose))
  decipher.setAuthTag(data.subarray(-16))
  return Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()])
}
