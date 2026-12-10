import { browserApi, type BrowserJob } from './api'

type Workspace = { port: MessagePort; clientId: string; seenAt: number; busy: boolean }
type Queue = { workspaces: Set<Workspace>; polling: boolean; cursor: number }
const queues = new Map<string, Queue>()
const heartbeatLimit = 150_000

async function receiveJobs(key: string, scope: string, dataConnector: boolean, queue: Queue) {
  if (queue.polling) return
  queue.polling = true
  let failures = 0
  try {
    while (true) {
      const now = Date.now()
      for (const workspace of queue.workspaces) {
        if (now - workspace.seenAt > heartbeatLimit) queue.workspaces.delete(workspace)
      }
      const available = [...queue.workspaces].filter((workspace) => !workspace.busy)
      if (!available.length) break
      const start = queue.cursor % available.length
      const [first, ...others] = [...available.slice(start), ...available.slice(0, start)].slice(0, 50)
      queue.cursor += 50
      try {
        const job = await browserApi.claim(first.clientId, undefined, others.map((workspace) => workspace.clientId), scope, dataConnector)
        failures = 0
        if (!job) continue
        const workspace = [first, ...others].find((item) => item.clientId === job.client_id && queue.workspaces.has(item))
        if (workspace) {
          workspace.busy = true
          workspace.port.postMessage({ type: 'job', job })
        }
      } catch {
        failures += 1
        await new Promise((resolve) => setTimeout(resolve, Math.min(2500 * failures, 15_000)))
      }
    }
  } finally {
    queue.polling = false
    if (!queue.workspaces.size) queues.delete(key)
  }
}

type WorkerMessage =
  | { type: 'register'; scope: string; clientId: string; dataConnector: boolean }
  | { type: 'ready' | 'heartbeat' | 'unregister' }

const worker = globalThis as unknown as { onconnect: (event: MessageEvent) => void }
worker.onconnect = ({ ports: [port] }) => {
  let workspace: Workspace | undefined
  let key: string | undefined
  let scope: string | undefined
  let dataConnector = false
  port.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
    if (data.type === 'register') {
      if (workspace && key) queues.get(key)?.workspaces.delete(workspace)
      scope = data.scope
      dataConnector = data.dataConnector
      key = (dataConnector ? "data:" : "browser:") + scope
      const queue = queues.get(key) ?? { workspaces: new Set(), polling: false, cursor: 0 }
      if ([...queue.workspaces].some((entry) => entry.clientId === data.clientId && Date.now() - entry.seenAt <= heartbeatLimit)) {
        port.postMessage({ type: 'duplicate' })
        return
      }
      workspace = { port, clientId: data.clientId, seenAt: Date.now(), busy: false }
      queue.workspaces.add(workspace)
      queues.set(key, queue)
      port.postMessage({ type: 'registered' })
      void receiveJobs(key, scope, dataConnector, queue)
    } else if (workspace && key && scope) {
      const queue = queues.get(key)
      if (data.type === 'unregister') {
        queue?.workspaces.delete(workspace)
        if (queue && !queue.polling && !queue.workspaces.size) queues.delete(key)
        workspace = undefined
        return
      }
      if (!queue?.workspaces.has(workspace)) {
        port.postMessage({ type: 'register-again' })
        return
      }
      workspace.seenAt = Date.now()
      if (data.type === 'ready') {
        workspace.busy = false
        void receiveJobs(key, scope, dataConnector, queue)
      }
    }
  }
}

export type ClaimWorkerMessage =
  | { type: 'registered' | 'duplicate' | 'register-again' }
  | { type: 'job'; job: BrowserJob }
