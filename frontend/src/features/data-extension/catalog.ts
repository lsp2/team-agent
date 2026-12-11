export type DataRequest = {
  url: string; method: 'GET' | 'POST'; headers: Record<string, string>; dynamic_headers: 'x-client'[]
  body: Record<string, unknown> | null
}
export type ApiLogin = {
  url: string; username_field: string; password_field: string; code_field: string | null
  token_pointer: string | null; dynamic_headers?: DataRequest['dynamic_headers']
}
export type ProbeSuccess = { pointer: string; value: string | number | boolean }
export type Platform = {
  id: string; name: string; login_url: string; probe_url: string | null; probe?: DataRequest | null
  api_login?: ApiLogin | null; probe_success?: ProbeSuccess | null
}
export type QueryParameter = { name: string; type: 'string' | 'integer' | 'number' | 'boolean'
  required?: boolean; description?: string; default?: string | number | boolean | null }
export type ReturnField = { pointer: string; name?: string | null }
export type DataTool = DataRequest & {
  id: string; platform_id: string; name: string; description: string
  parameters: (string | QueryParameter)[]; fields: (string | ReturnField)[]; script: string
}
export type Catalog = { platforms: Platform[]; tools: DataTool[] }
