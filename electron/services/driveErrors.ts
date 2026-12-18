type Transient = 'rate' | 'server' | 'network'
export class DriveError extends Error {
  constructor(message: string, readonly transient?: Transient, readonly retryAfterMs = 0) {
    super(message)
  }
}

type Diagnostic = { level?: string, msg?: string, stats?: { lastError?: string } }

// Never match loose numbers in progress, elapsed time, file names, URLs or socket addresses.
// Keep only the diagnosis. Raw rclone messages may contain private paths and upload URLs.
export function driveProblem(event: Diagnostic): DriveError | undefined {
  const raw = event.stats ? event.stats.lastError :
    /^(error|critical|alert|emergency)$/i.test(event.level || '') || /^Failed to [^:]+:/i.test(event.msg || '') ? event.msg : undefined
  if (typeof raw !== 'string' || !raw) return
  const msg = raw.replace(/https?:\/\/\S+/gi, '[url]')
  const match = msg.match(/(?:\bgoogleapi:\s*error\s+|\bhttp(?:\/[\d.]+)?(?:\s+error)?[\s:]+|\bstatus(?: code)?[\s:=]+|\blast error\s+|"code"\s*:\s*)([45]\d\d)\b/i)
  const status = Number(match?.[1])
  const after = msg.match(/\bretry[- ]after\s*[:=]\s*(\d{1,8})\b/i)
  const retryAfter = after ? 1000 * Number(after[1]) : 0
  if (/invalid_grant|invalid_client|unauthorized_client|invalid credentials|token (?:has )?expired|token has been expired or revoked/i.test(msg) || status === 401)
    return new DriveError('Google 登录已失效，请断开后重新连接')
  if (/storageQuotaExceeded|drive storage quota|storage quota has been exceeded/i.test(msg))
    return new DriveError('Google 云盘空间不足，请先释放空间')
  if (/insufficient space|no space left|disk full|not enough space on the disk/i.test(msg))
    return new DriveError('本机磁盘空间不足，请先释放空间')
  if (/downloadQuotaExceeded|download quota (?:for this file )?(?:has been )?exceeded/i.test(msg))
    return new DriveError('此文件已达 Google 下载限额，请稍后再试')
  if (/dailyLimitExceeded|daily limit exceeded|uploadLimitExceeded|daily upload limit|upload quota exceeded|per day\b/i.test(msg))
    return new DriveError('已达 Google 每日配额，请等配额恢复后再试')
  if (/teamDriveFileLimitExceeded|numChildrenInNonRootLimitExceeded/i.test(msg))
    return new DriveError('云端目录已达文件数量上限，请更换目录')
  if (/immutable file modified|already exists/i.test(msg)) return new DriveError('同名文件已存在，请刷新后重试')
  if (/address already in use|bind:|auth webserver/i.test(msg)) return new DriveError('登录端口被占用，请结束其他授权操作后重试')
  if (status === 429 || /\b429\s+too many requests\b|\b(?:user)?rateLimitExceeded\b(?!\.\w)|\b(?:user )?rate limit exceeded\b|too many requests\b/i.test(msg))
    return new DriveError('Google 请求过于频繁，请稍后再试', 'rate', retryAfter)
  if (/\bquotaExceeded\b/i.test(msg)) return new DriveError('Google API 配额已用尽，请等待恢复或检查 OAuth 项目配额')
  if (status === 403 || /access_denied|insufficientPermissions|insufficientFilePermissions|forbidden/i.test(msg))
    return new DriveError('Google 拒绝访问，请检查文件权限和授权范围')
  if (/access is denied|permission denied|being used by another process|sharing violation/i.test(msg))
    return new DriveError('本机无法访问文件，请检查文件权限或占用情况')
  if (status >= 500 || /backendError|internalError|service unavailable|bad gateway/i.test(msg))
    return new DriveError('Google 服务暂时不可用，请稍后重试', 'server', retryAfter)
  if (status === 408 || /\b(?:unexpected )?EOF\b|timeout|timed out|no such host|connection (?:reset|refused|aborted|closed)|forcibly closed|broken pipe|dial tcp|tls handshake|proxyconnect|incomplete upload|network is unreachable|context deadline exceeded/i.test(msg))
    return new DriveError('传输连接中断，请检查网络或代理', 'network')
  if (status === 404 || /not found|does not exist|doesn't exist|cannot find the file/i.test(msg))
    return new DriveError('找不到文件或文件夹，请刷新后重试')
  if (status) return new DriveError('云盘请求未成功（HTTP ' + status + '）')
}

// Wait before starting a new transfer, in addition to rclone's in-session chunk retries.
export const maxDriveRetries = 3
export function driveRetryDelay(error: unknown, retry: number): number | undefined {
  if (!(error instanceof DriveError) || !error.transient || retry >= maxDriveRetries || error.retryAfterMs > 300000) return
  const base = error.transient === 'rate' ? 8000 : 4000
  return Math.max(error.retryAfterMs, base * 2 ** retry + Math.floor(Math.random() * 1000))
}
