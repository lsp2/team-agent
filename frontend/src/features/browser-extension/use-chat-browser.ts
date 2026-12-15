import { useEffect, useState } from 'react'
import { createRequestId } from '@/features/uploads/upload-api'
import { browserApi, extensionRequest, type BrowserConnectorKind, type BrowserJob, type BrowserResult } from './api'
import type { ClaimWorkerMessage } from './claim-worker'
import { useBrowserStatus } from './use-browser-status'
import { dataExtensionRequest, useDataConnection } from '@/features/data-extension/api'

import { localFileExtensionRequest, useLocalFileStatus } from '@/features/local-files/extension'

function workspaceClient(scope: string, kind: BrowserConnectorKind, replace = false) {
  const key = kind + '-workspace:' + scope
  try {
    const previous = sessionStorage.getItem(key)
    if (!replace && previous && /^[a-f0-9-]{36}$/.test(previous)) return previous
    const id = createRequestId()
    sessionStorage.setItem(key, id)
    return id
  } catch {
    return createRequestId()
  }
}

async function executeJob(job: BrowserJob, clientId: string, signal: AbortSignal, verified: boolean, kind: BrowserConnectorKind) {
  if (signal.aborted) return
  const request = kind === 'local-file' ? localFileExtensionRequest<BrowserResult>
    : kind === 'data' ? dataExtensionRequest<BrowserResult> : extensionRequest<BrowserResult>
  const result = verified
    ? await request('execute', { job_id: job.id, client_id: clientId })
      .catch((error: Error): BrowserResult => ({ error: error.message }))
    : { error: kind === 'data' ? '数据接口扩展已连接。请从工作台下载最新版、在 Chrome 重新加载后再执行。'
      : '请从连接器下载新版浏览器操作扩展并重新加载后再操作' }
  await browserApi.finish(job.id, clientId, result)
}

export function useChatBrowser(scope: string, active: boolean) {
  const status = useBrowserStatus()
  return useBrowserBridge(scope, active && status.data?.taskWindows === true, status.data?.verifiedJobs === true, 'browser')
}

export function useChatDataConnector(scope: string, active: boolean) {
  const status = useDataConnection(active)
  return useBrowserBridge(scope, active && !!status.data, !!(status.data?.fingerprint || status.data?.privateCatalog), 'data')
}

export function useChatLocalFiles(scope: string, active: boolean) {
  const status = useLocalFileStatus()
  const ready = active && status?.connected === true && JSON.stringify(status.account) === scope
  const connection = useBrowserBridge(scope, ready, ready, 'local-file')
  return { ...connection, status: JSON.stringify(status?.account) === scope ? status : null }
}

function useBrowserBridge(scope: string, active: boolean, verified: boolean, kind: BrowserConnectorKind) {
  const [clientId, setClientId] = useState(() => workspaceClient(scope, kind))

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    let retryTimer: number | undefined
    let startupTimer: number | undefined
    let heartbeat: number | undefined
    let port: MessagePort | undefined
    let fallback = false

    async function poll() {
      if (controller.signal.aborted) return
      try {
        const job = await browserApi.claim(clientId, controller.signal, undefined, scope, kind)
        if (job) await executeJob(job, clientId, controller.signal, verified, kind)
        void poll()
      } catch {
        if (!controller.signal.aborted) retryTimer = window.setTimeout(() => void poll(), 2500)
      }
    }

    function register() {
      port?.postMessage({ type: 'register', scope, clientId, kind })
    }

    function unregister() {
      port?.postMessage({ type: 'unregister' })
    }

    function closePort() {
      window.clearTimeout(startupTimer)
      window.clearInterval(heartbeat)
      window.removeEventListener('pagehide', unregister)
      window.removeEventListener('pageshow', register)
      unregister()
      port?.close()
      port = undefined
    }

    function pollDirectly() {
      if (controller.signal.aborted || fallback) return
      fallback = true
      closePort()
      void poll()
    }

    const start = window.setTimeout(() => {
      try {
        const worker = new SharedWorker(new URL('./claim-worker.ts', import.meta.url), { type: 'module' })
        worker.onerror = pollDirectly
        port = worker.port
        port.onmessage = ({ data }: MessageEvent<ClaimWorkerMessage>) => {
          if (controller.signal.aborted || fallback) return
          if (data.type === 'registered') window.clearTimeout(startupTimer)
          else if (data.type === 'duplicate') {
            closePort()
            setClientId(workspaceClient(scope, kind, true))
          } else if (data.type === 'register-again') register()
          else if (data.type === 'job') {
            void executeJob(data.job, clientId, controller.signal, verified, kind).catch(() => undefined)
              .finally(() => port?.postMessage({ type: 'ready' }))
          }
        }
        window.addEventListener('pagehide', unregister)
        window.addEventListener('pageshow', register)
        startupTimer = window.setTimeout(pollDirectly, 2000)
        heartbeat = window.setInterval(() => port?.postMessage({ type: 'heartbeat' }), 25_000)
        register()
      } catch {
        pollDirectly()
      }
    }, 0)

    return () => {
      controller.abort()
      window.clearTimeout(start)
      window.clearTimeout(retryTimer)
      closePort()
    }
  }, [active, clientId, kind, scope, verified])

  return { clientId: active ? clientId : undefined }
}
