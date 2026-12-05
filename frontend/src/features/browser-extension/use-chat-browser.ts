import { useEffect, useState } from 'react'
import { createRequestId } from '@/features/uploads/upload-api'
import { browserApi, extensionRequest, type BrowserResult } from './api'
import { useBrowserStatus } from './use-browser-status'

function workspaceClient(scope: string) {
  const key = 'browser-workspace:' + scope
  try {
    const previous = sessionStorage.getItem(key)
    if (previous && /^[a-f0-9-]{36}$/.test(previous)) return previous
    const id = createRequestId()
    sessionStorage.setItem(key, id)
    return id
  } catch {
    return createRequestId()
  }
}

export function useChatBrowser(scope: string, active: boolean) {
  const status = useBrowserStatus()
  const [clientId] = useState(() => workspaceClient(scope))
  const connected = status.data?.taskWindows === true

  useEffect(() => {
    if (!connected || !active) return
    const controller = new AbortController()
    let timer = 0
    async function poll() {
      let delay = 850
      try {
        const job = await browserApi.claim(clientId, controller.signal)
        if (job && !controller.signal.aborted) {
          const result = await extensionRequest<BrowserResult>('execute', { ...job.command, turn_id: job.turn_id })
            .catch((error: Error): BrowserResult => ({ error: error.message }))
          await browserApi.finish(job.id, clientId, result)
          delay = 150
        }
      } catch {
        delay = 1500
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(() => void poll(), delay)
      }
    }
    void poll()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [active, clientId, connected])

  return { clientId: connected ? clientId : undefined }
}
