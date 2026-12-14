import { useQuery } from '@tanstack/react-query'
import { useConnectionSignals } from '@/features/browser-extension/use-connection-signals'
import type { BrowserRelease } from '@/features/browser-extension/api'
import { createRequestId } from '@/features/uploads/upload-api'

const base = '/api/v1/connectors/browser-scripts'
const source = 'team-agent-script-extension'
export const scriptReleaseKey = ['connectors', 'script-release'] as const
const statusKey = ['connectors', 'script-connection'] as const
export const scriptDownloadUrl = base + '/download'

async function request(path: string, options: RequestInit) {
  const response = await fetch(base + path, { credentials: 'same-origin', ...options })
  const result = await response.json()
  if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : '浏览器远程执行服务暂时不可用')
  return result as BrowserRelease & { package_revision: string }
}

export const scriptApi = {
  release: (signal?: AbortSignal) => request('', { signal }),
  publish: (file: File, version: string, description: string, signal: AbortSignal) =>
    request('/releases?' + new URLSearchParams({ version, description }), { method: 'POST', body: file, signal }),
}

export function scriptExtensionRequest<T>(type: 'status' | 'execute', payload?: object): Promise<T> {
  const id = createRequestId()
  return new Promise((resolve, reject) => {
    function cleanup() {
      window.clearTimeout(timer)
      window.removeEventListener('message', receive)
    }
    function receive(event: MessageEvent) {
      if (event.source !== window || event.origin !== location.origin || event.data?.source !== source || event.data.id !== id) return
      cleanup()
      if (event.data.result) resolve(event.data.result as T)
      else reject(new Error('浏览器远程执行扩展未连接'))
    }
    const timer = window.setTimeout(() => {
      cleanup()
      reject(new Error('浏览器远程执行扩展未响应'))
    }, type === 'status' ? 2_000 : 17_000)
    window.addEventListener('message', receive)
    window.postMessage({ source: 'team-agent-script-web', id, type, payload }, location.origin)
  })
}

export function useScriptConnection(enabled = true) {
  useConnectionSignals(statusKey, source, enabled, 'data-agent-script-extension')
  return useQuery({
    queryKey: statusKey, enabled, retry: false, staleTime: 15_000,
    queryFn: async () => {
      const result = await scriptExtensionRequest<{ version?: string; packageRevision?: string }>('status').catch(() => null)
      return typeof result?.version === 'string' ? { version: result.version, packageRevision: result.packageRevision } : null
    },
  })
}
