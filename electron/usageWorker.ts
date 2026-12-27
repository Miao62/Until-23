import { readProjectUsage } from './services/projectUsage'
import { isDeepStrictEqual } from 'node:util'
import { usagePatch } from '../src/shared/incremental'
import { parentPort, workerData } from 'node:worker_threads'
import { TokenUsageService } from './services/tokenUsageService'

const port = parentPort
if (!port) throw new Error('用量统计需要后台线程')
if (workerData.projectEvidence) {
  port.postMessage(readProjectUsage(workerData.projectEvidence))
} else {
  startUsage()
}

function startUsage() {
  const usage = new TokenUsageService(workerData.dataDir, () => {}, workerData.home)
  if (usage.state.updatedAt) port!.postMessage({ cached: true, state: usage.state })
  type Job = { quiet: boolean; paths?: string[] }
  let sent = false
  async function measure({ quiet, paths }: Job) {
    const prev = usage.state
    await usage.refresh(quiet, paths)
    const next = usage.state
    if (sent) {
      for (let i = 0; i < next.days.length && i < prev.days.length; i++) {
        if (!isDeepStrictEqual(next.days[i], prev.days[i])) break
        next.days[i] = prev.days[i]
      }
      port!.postMessage({ cached: false, patch: usagePatch(prev, next) })
    } else {
      port!.postMessage({ cached: false, state: next })
      sent = true
    }
  }
  if (workerData.live) port!.on('message', (job: Job | { flush: true }) => {
    if ('flush' in job) usage.checkpoint()
    else void measure(job)
  })
  void measure({ quiet: !!workerData.live })
}
