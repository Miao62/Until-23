import { parentPort, workerData } from 'node:worker_threads'
import { TokenUsageService } from './services/tokenUsageService'

const port = parentPort
if (!port) throw new Error('用量统计需要后台线程')
const usage = new TokenUsageService(workerData.dataDir, () => {}, workerData.home)
if (usage.state.updatedAt) port.postMessage({ cached: true, state: usage.state })
const measure = (quiet: boolean) => {
  void usage.refresh(quiet).then(() => port.postMessage({ cached: false, state: usage.state }))
}
if (workerData.live) port.on('message', measure)
measure(!!workerData.live)
