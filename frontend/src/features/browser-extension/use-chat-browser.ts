import { useEffect, useRef, useState } from 'react'
import { createRequestId } from '@/features/uploads/upload-api'
import { browserApi, extensionRequest, type BrowserPage, type BrowserResult } from './api'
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

function asPreview(result: BrowserResult): BrowserPage | undefined {
  if (!result.page) return undefined
  return {
    ...result.page,
    image: typeof result.image === 'string' && result.image.length <= 1_500_023 &&
      /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(result.image) ? result.image : undefined,
  }
}

export function useChatBrowser(scope: string, active: boolean, showPage: (sessionId: string, page: BrowserPage) => void) {
  const status = useBrowserStatus()
  const [clientId] = useState(() => workspaceClient(scope))
  const connected = Boolean(status.data)
  const tabs = useRef(status.data?.tabs)
  tabs.current = status.data?.tabs
  const handler = useRef(showPage)
  handler.current = showPage

  useEffect(() => {
    if (!connected || !active) return
    const controller = new AbortController()
    let timer = 0
    async function poll() {
      let delay = 850
      try {
        const job = await browserApi.claim(clientId, controller.signal)
        if (job && !controller.signal.aborted) {
          const target = tabs.current?.find((tab) => tab.id === job.command.tab_id)
          if (target) handler.current(job.session_id, target)
          const result = await extensionRequest<BrowserResult>('execute', { ...job.command, session_id: job.session_id })
            .catch((error: Error): BrowserResult => ({ error: error.message }))
          if (job.command.action === 'open' && result.error === '浏览器操作不受支持') {
            result.error = '当前扩展版本不能打开网页，请下载并重新加载新版浏览器扩展'
          }
          const { image, ...reply } = result
          // Screenshots remain local to the workbench tab.
          const opened = job.command.action === 'open' ? reply.tabs?.[0] : undefined
          const page = asPreview({ ...reply, image }) ?? opened
          if (page && !controller.signal.aborted) handler.current(job.session_id, page)
          await browserApi.finish(job.id, clientId, reply)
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

  async function read(tabId: number, sessionId: string) {
    const result = await extensionRequest<BrowserResult>('execute', { action: 'read', tab_id: tabId, session_id: sessionId }, true)
    const page = asPreview(result)
    if (!page) throw new Error(result.error || '浏览器页面暂时不可用')
    handler.current(sessionId, page)
  }

  return { clientId: connected ? clientId : undefined, tabs: status.data?.tabs ?? [], emptyReason: status.data?.emptyReason, connected, livePreview: status.data?.livePreview === true, read }
}
