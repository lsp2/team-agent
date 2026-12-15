const base = '/api/v1/connectors/custom'
export const customConnectorsKey = ['connectors', 'custom'] as const

export type CustomConnector = {
  id: string
  slug: string
  name: string
  description: string
  version: string
  build_id: string
  updated_at: string
  tools: string[]
}

type ConnectorList = { items: CustomConnector[]; can_manage: boolean }
export type ConnectorJob = { id: string; slug: string; version: string; build_id: string; tool: string; arguments: Record<string, unknown> }
export type ConnectorResult = { text?: string; error?: string }
const json = { 'Content-Type': 'application/json' }

async function request(path: string, init?: RequestInit) {
  const response = await fetch(base + path, init)
  if (!response.ok) {
    const error = await response.json().catch(() => null)
    throw new Error(typeof error?.detail === 'string' ? error.detail : '连接器请求失败')
  }
  return response
}

export const customConnectorApi = {
  list: async (signal: AbortSignal): Promise<ConnectorList> => (await request('', { signal })).json(),
  publish: (body: FormData) => request('', { method: 'POST', body }),
  remove: (item: CustomConnector) => request('/' + item.slug + '?version=' + encodeURIComponent(item.version), { method: 'DELETE' }),
  download: (slug: string) => base + '/' + slug + '/download',
  async claim(clientId: string, scope: string, signal: AbortSignal): Promise<ConnectorJob | null> {
    const response = await request('/jobs/claim', { method: 'POST', signal, headers: json,
      body: JSON.stringify({ client_id: clientId, scope: JSON.parse(scope) }) })
    return response.status === 204 ? null : response.json()
  },
  finish: (jobId: string, clientId: string, result: ConnectorResult, signal: AbortSignal) => request('/jobs/' + jobId + '/finish', {
    method: 'POST', headers: json, signal, body: JSON.stringify({ client_id: clientId, ...result }),
  }),
}
