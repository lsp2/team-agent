export type DataRequest = {
  url: string; method: 'GET' | 'POST'; headers: Record<string, string>; dynamic_headers: 'x-client'[]
  body: Record<string, unknown> | null
}
export type LoginField = { name: string; label: string; secret: boolean; required: boolean; one_time?: boolean }
export type ApiLogin = {
  url: string; fields?: LoginField[] | null
  username_field?: string | null; password_field?: string | null; code_field?: string | null
  token_pointer: string | null; dynamic_headers?: DataRequest['dynamic_headers']
}
export type ProbeSuccess = { pointer: string; value: string | number | boolean }
export type Platform = {
  id: string; name: string; login_url: string; probe_url: string | null; probe?: DataRequest | null
  api_login?: ApiLogin | null; probe_success?: ProbeSuccess | null
}
export type QueryParameter = { name: string; type: 'string' | 'integer' | 'number' | 'boolean'
  required?: boolean; description?: string; default?: string | number | boolean | null; body_pointer?: string | null }
export type ReturnField = { pointer: string; name?: string | null }
export type BrowserScriptId = 'page_headings' | 'table_rows'
export type DataTool = DataRequest & {
  id: string; platform_id: string; name: string; description: string
  parameters: (string | QueryParameter)[]; fields: (string | ReturnField)[]; script: string
  browser_script?: BrowserScriptId | null
}
export type Catalog = { platforms: Platform[]; tools: DataTool[] }

export function loginFields(api: ApiLogin): LoginField[] {
  return api.fields ?? [
    ...(api.username_field ? [{ name: api.username_field, label: '账号', secret: false, required: true }] : []),
    ...(api.password_field ? [{ name: api.password_field, label: '密码', secret: true, required: true }] : []),
    ...(api.code_field ? [{ name: api.code_field, label: '验证码', secret: true, required: false, one_time: true }] : []),
  ]
}

export function isOneTimeLoginField(field: LoginField) {
  return field.one_time === true ||
    /(?:^|[_-])(?:otp|totp|mfa)(?:$|[_-])|code.?2fa|captcha|verification.?code|one.?time/i.test(field.name)
}
