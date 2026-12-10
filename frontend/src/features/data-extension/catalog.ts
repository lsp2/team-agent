export type Platform = { id: string; name: string; login_url: string; probe_url: string | null }
export type DataTool = {
  id: string; platform_id: string; name: string; description: string; url: string
  method: 'GET' | 'POST'; headers: Record<string, string>; dynamic_headers: 'x-client'[]
  body: Record<string, unknown> | null; parameters: string[]; fields: string[]; script: string
}
export type Catalog = { platforms: Platform[]; tools: DataTool[] }
