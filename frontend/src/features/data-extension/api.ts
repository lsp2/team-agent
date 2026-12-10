import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { BrowserRelease } from '@/features/browser-extension/api'
import { createRequestId } from '@/features/uploads/upload-api'

export const dataKey = ['connectors', 'data-extension-release'] as const
const statusKey = ['connectors', 'data-extension-local'] as const
const base = '/api/v1/connectors/data-extension'
export const dataDownloadUrl = base + '/download'

export type DataRelease = BrowserRelease & { tool_count: number; fingerprint: string }
export type DataConnection = { version: string; fingerprint: string }

async function request(path: string, options?: RequestInit) {
  const response = await fetch(base + path, { credentials: 'same-origin', ...options })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { detail?: string } | null
    throw new Error(body?.detail || '数据接口扩展服务暂时不可用')
  }
  return response
}

export const dataApi = {
  release: async (signal?: AbortSignal) => (await request('', { signal })).json() as Promise<DataRelease>,
  publish: async (file: File, version: string, description: string, signal: AbortSignal) =>
    (await request('/releases?' + new URLSearchParams({ version, description }), {
      method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file, signal,
    })).json() as Promise<DataRelease>,
}

export function dataExtensionRequest<T>(type: 'status' | 'execute', payload?: object): Promise<T> {
  const id = createRequestId()
  return new Promise((resolve, reject) => {
    const origin = location.origin
    function dispose() {
      window.clearTimeout(timer)
      window.removeEventListener('message', onMessage)
    }
    function onMessage(event: MessageEvent) {
      if (event.source !== window || event.origin !== origin || event.data?.source !== 'team-agent-data-extension' ||
          event.data.id !== id) return
      dispose()
      if (!event.data.result) reject(new Error('数据接口扩展未响应'))
      else resolve(event.data.result as T)
    }
    const timer = window.setTimeout(() => {
      dispose()
      reject(new Error('数据接口扩展未连接或响应超时'))
    }, type === 'execute' ? 17_000 : 4_500)
    window.addEventListener('message', onMessage)
    window.postMessage({ source: 'team-agent-data-web', id, type, payload }, origin)
  })
}

export function useDataConnection(enabled = true) {
  const client = useQueryClient()
  useEffect(() => {
    if (!enabled) return
    function connected(event: MessageEvent) {
      if (event.source === window && event.origin === location.origin &&
          event.data?.source === 'team-agent-data-extension' && event.data?.type === 'connected') {
        void client.invalidateQueries({ queryKey: statusKey }, { cancelRefetch: false })
      }
    }
    window.addEventListener('message', connected)
    return () => window.removeEventListener('message', connected)
  }, [client, enabled])
  return useQuery({
    queryKey: statusKey, enabled, staleTime: 15_000,
    queryFn: async () => {
      const connection = await dataExtensionRequest<DataConnection>('status').catch(() => null)
      return connection && typeof connection.fingerprint === 'string' ? connection : null
    },
  })
}
