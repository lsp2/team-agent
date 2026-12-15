import { useEffect, useState } from 'react'
import { createRequestId } from '@/features/uploads/upload-api'

const source = 'team-agent-local-file-extension'
const attribute = 'data-agent-local-files'
export type LocalFileStatus = { connected: boolean; clientInstalled?: boolean; account?: [string, string]; version?: string; extensionVersion?: string }

export function localFileExtensionRequest<T>(type: 'status' | 'execute', payload?: object): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = createRequestId()
    function finish() {
      window.clearTimeout(timeout)
      window.removeEventListener('message', receive)
    }
    function receive(event: MessageEvent) {
      if (event.source !== window || event.origin !== location.origin || event.data?.source !== source || event.data.id !== id) return
      finish()
      if (!event.data.result) reject(new Error('本地文件连接器未响应'))
      else resolve(event.data.result as T)
    }
    const timeout = window.setTimeout(() => {
      finish()
      reject(new Error('本地文件连接器未连接或响应超时'))
    }, type === 'status' ? 2500 : 51_000)
    window.addEventListener('message', receive)
    window.postMessage({ source: 'team-agent-local-file-web', id, type, payload }, location.origin)
  })
}

function readStatus(): LocalFileStatus | null {
  try {
    return JSON.parse(document.documentElement.getAttribute(attribute) || 'null')
  } catch {
    return null
  }
}

export function useLocalFileStatus() {
  const [status, setStatus] = useState<LocalFileStatus | null>(readStatus)
  useEffect(() => {
    function changed(event: MessageEvent) {
      if (event.source === window && event.origin === location.origin &&
          event.data?.source === source && event.data.type === 'connection-change') setStatus(event.data.result ?? null)
    }
    window.addEventListener('message', changed)
    function refresh() {
      void localFileExtensionRequest<LocalFileStatus>('status').then(setStatus, () => undefined)
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      window.removeEventListener('message', changed)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  return status
}
