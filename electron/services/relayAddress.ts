// The SSH endpoint emits JSON events (one per line). Some installations return
// the legacy human-readable banner. Never treat links to its dashboard as tunnels.
export function publicAddress(input: unknown): string | undefined {
  if (typeof input !== 'string') return
  const host = input.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '')
  // Restrict the origin to the provider's temporary hostnames. Leave room for the QR secret.
  if (host.length > 53 || !/^[a-z0-9][a-z0-9-]{2,46}[a-z0-9]\.(?:[a-z0-9-]{1,12}\.)?lhr\.life$/.test(host)) return
  return 'https://' + host
}

export type RelayEvent = { address?: string; busy?: boolean; refused?: boolean }

export class RelayEvents {
  private buffer = ''
  feed(chunk: string, emit: (e:RelayEvent) => void) {
    this.buffer += chunk
    const lines = this.buffer.split(/\r?\n/)
    this.buffer = lines.pop()!.slice(-32768)
    for (const line of lines) {
      const text = line.trim().replace(/\x1b\[[0-9;]*[a-zA-Z]/g,'')
      if (!text) continue
      if (text.startsWith('{')) {
        try {
          const value = JSON.parse(text)
          const type = String(value?.type || '').split('.').pop()
          if (type === 'registered' || type === 'rotated') {
            const address = publicAddress(value.subject) || publicAddress(value.data?.address)
            if (address) emit({address})
          } else if (type === 'throttled') emit({busy:true})
          else if (type === 'error' || type === 'rejected') emit({refused:true})
        } catch { /* Unrecognised events do not establish a connection. */ }
        continue
      }
      if (/tunneled with tls termination|forwarding https/i.test(text)) {
        const url = text.match(/https:\/\/[a-z0-9.-]+(?:\/)?(?=$|[\s,])/i)?.[0]
        const address = publicAddress(url)
        if (address) emit({address})
      } else if (/free tier is busy/i.test(text)) emit({busy:true})
    }
  }
}

export function sshProblem(stderr: string) {
  if (/host key verification failed|identification has changed/i.test(stderr))
    return '中转站身份验证失败，已停止连接'
  if (/could not resolve hostname|getaddrinfo/i.test(stderr))
    return '无法解析中转站地址，请检查网络或 DNS'
  if (/permission denied|too many connections|rate limit|forwarding failed/i.test(stderr))
    return '中转站暂时拒绝分配地址，请稍后重试'
  if (/timed out|connection closed|connection reset|connection refused|network is unreachable/i.test(stderr))
    return '中转连接被中断，请检查网络是否允许连接 localhost.run'
  return '未能获取跨网地址，请稍后重试'
}
