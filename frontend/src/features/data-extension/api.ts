import { useEffect, useState } from 'react'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { useConnectionSignals } from '@/features/browser-extension/use-connection-signals'
import type { QueryParameter } from './catalog'
import type { BrowserRelease } from '@/features/browser-extension/api'
import { createRequestId } from '@/features/uploads/upload-api'

export const dataKey = ['connectors', 'data-extension-release'] as const
const statusKey = ['connectors', 'data-extension-local'] as const
const base = '/api/v1/connectors/data-extension'
export const dataDownloadUrl = base + '/download'

export type DataConfiguration = {
  revision: number | null
  description: string
  updated_at: string | null
  can_publish: boolean
  account: [string, string]
}
export type DataRelease = BrowserRelease & { tool_count: number; fingerprint: string; package_revision?: string; configuration: DataConfiguration }
export type DataConnection = { version: string; fingerprint: string | null; packageRevision?: string; privateCatalog?: boolean }
export type PrivateDataCatalog = {
  revision: string
  tools: { id: string; name: string; description: string; parameters: QueryParameter[] }[]
}

export async function readPrivateDataCatalog(client: QueryClient) {
  if (!client.getQueryData<DataConnection>(statusKey)?.privateCatalog) return
  const result = await dataExtensionRequest<{ catalog?: PrivateDataCatalog | null; error?: string }>('catalog')
  if (result.error) throw new Error(result.error)
  return result.catalog ?? undefined
}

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
  publishConfiguration: async (file: File, description: string, configuration: DataConfiguration) => {
    const [tenant_id, user_id] = configuration.account
    const query = new URLSearchParams({ tenant_id, user_id })
    if (configuration.revision != null) query.set('revision', String(configuration.revision))
    const catalog: unknown = await file.text().then(JSON.parse).catch(() => { throw new Error('配置文件不是有效的 JSON') })
    return (await request('/catalog.json?' + query, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ catalog, description }),
    })).json() as Promise<DataConfiguration>
  },
  publish: async (file: File, version: string, description: string, signal: AbortSignal) =>
    (await request('/releases?' + new URLSearchParams({ version, description }), {
      method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file, signal,
    })).json() as Promise<DataRelease>,
}

export function dataExtensionRequest<T>(type: 'status' | 'execute' | 'catalog', payload?: object): Promise<T> {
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
    }, type === 'execute' ? 17_000 : type === 'catalog' ? 4_000 : 2_000)
    window.addEventListener('message', onMessage)
    window.postMessage({ source: 'team-agent-data-web', id, type, payload }, origin)
  })
}

export function useDataConnection(enabled = true) {
  useConnectionSignals(statusKey, 'team-agent-data-extension', enabled, 'data-agent-data-extension')
  return useQuery({
    queryKey: statusKey, enabled, staleTime: 15_000,
    refetchInterval: (query) => query.state.data ? 8_000 : false,
    queryFn: async () => {
      const connection = await dataExtensionRequest<DataConnection>('status').catch(() => null)
      if (typeof connection?.version !== 'string') return null
      return { version: connection.version, fingerprint: typeof connection.fingerprint === 'string' ? connection.fingerprint : null,
        ...(connection.privateCatalog === true ? { privateCatalog: true } : {}),
        ...(typeof connection.packageRevision === 'string' ? { packageRevision: connection.packageRevision } : {}) }
    },
  })
}

export function useDataConnectionProgress() {
  const [connecting, setConnecting] = useState(false)
  useEffect(() => {
    let timeout: number | undefined
    function receive(event: MessageEvent) {
      if (event.source !== window || event.origin !== location.origin || event.data?.source !== 'team-agent-data-extension') return
      if (event.data.type === 'connection-progress') {
        window.clearTimeout(timeout)
        setConnecting(true)
        timeout = window.setTimeout(() => setConnecting(false), 15_000)
      } else if (event.data.type === 'connection-change' &&
          (event.data.connection === null || typeof event.data.connection?.version === 'string')) {
        window.clearTimeout(timeout)
        setConnecting(false)
      }
    }
    window.addEventListener('message', receive)
    return () => {
      window.clearTimeout(timeout)
      window.removeEventListener('message', receive)
    }
  }, [])
  return connecting
}
