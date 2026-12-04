import { createRequestId } from '@/features/uploads/upload-api'

const base = '/api/v1/connectors/browser-extension'
export const releaseKey = ['connectors', 'browser-release'] as const
export const downloadUrl = base + '/download'

export type BrowserRelease = {
  version: string
  next_version: string | null
  description: string
  published_at: string | null
  can_publish: boolean
}

export type BrowserTab = { id: number; title: string; origin: string }
export type BrowserEmptyReason = 'no_web_tabs' | 'same_origin' | 'site_access'
export type BrowserConnection = {
  version: string
  tabs: BrowserTab[]
  livePreview?: boolean
  emptyReason?: BrowserEmptyReason
}

export function browserEmptyMessage(reason?: BrowserEmptyReason) {
  switch (reason) {
    case 'same_origin':
      return '同一窗口中的其他网页与工作台使用相同的协议、主机和端口，已从可操作列表排除。'
    case 'site_access':
      return 'Chrome 未向扩展开放部分标签页，请检查扩展的「网站访问权限」。'
    default:
      return '在工作台所在的 Chrome 窗口中打开要操作的 HTTP 或 HTTPS 网页。'
  }
}
export type BrowserPage = BrowserTab & { text?: string; image?: string; viewport?: { width: number; height: number } }
export type BrowserResult = {
  error?: string
  name?: string
  tabs?: BrowserTab[]
  page?: BrowserPage
  copied?: string
  image?: string
}
export type BrowserJob = { id: string; session_id: string; command: { action: string; tab_id?: number } }

async function request(path: string, signal?: AbortSignal, payload?: object) {
  const response = await fetch(base + path, {
    credentials: 'same-origin',
    signal,
    ...(payload ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {}),
  })
  if (!response.ok) {
    const result = await response.json().catch(() => null) as { detail?: string } | null
    throw new Error(result?.detail || '浏览器扩展服务暂时不可用')
  }
  return response.status === 204 ? null : response.json()
}

export const browserApi = {
  release: (signal?: AbortSignal) => request('', signal) as Promise<BrowserRelease>,
  publish: (upload_id: string, version: string, description: string) =>
    request('/releases', undefined, { upload_id, version, description }) as Promise<BrowserRelease>,
  claim: (client_id: string, signal?: AbortSignal) => request('/jobs/claim', signal, { client_id }) as Promise<BrowserJob | null>,
  finish: (job: string, client_id: string, result: Omit<BrowserResult, 'image'>, signal?: AbortSignal) =>
    request('/jobs/' + encodeURIComponent(job) + '/finish', signal, { client_id, result }),
}

export async function extensionRequest<T>(type: 'status' | 'execute' | 'preview-watch' | 'preview-stop' | 'preview-focus', action?: object, preview = false): Promise<T> {
  const id = createRequestId()
  return new Promise((resolve, reject) => {
    const origin = location.origin
    function finish() {
      window.clearTimeout(timeout)
      window.removeEventListener('message', receive)
    }
    function receive(event: MessageEvent) {
      if (event.source !== window || event.origin !== origin ||
          event.data?.source !== 'team-agent-extension' || event.data.id !== id) return
      finish()
      if (!event.data.result) reject(new Error('浏览器扩展未响应'))
      else resolve(event.data.result as T)
    }
    const timeout = window.setTimeout(() => {
      finish()
      reject(new Error('浏览器扩展未连接或响应超时'))
    }, type === 'status' ? 850 : type === 'execute' ? 17_000 : 5_000)
    window.addEventListener('message', receive)
    window.postMessage({ source: 'team-agent-web', id, type, action, preview }, origin)
  })
}
