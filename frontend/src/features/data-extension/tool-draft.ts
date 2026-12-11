import type { DataTool, Platform, QueryParameter, ReturnField } from './catalog'

export const formId = 'data-extension-editor'
export const identifierPattern = '[a-z][a-z0-9_]{0,27}'
export const parameterNamePattern = '[A-Za-z][A-Za-z0-9_.-]{0,48}'
const fieldPath = /^(?:\/(?:[^/~\u0000-\u001f]|~[01])*){1,12}$/
const reserved = /password|passwd|^passcode$|^totp$|code.?2fa|two.?factor|(^|_)otp($|_)|secret|credential|authorization|cookie|token|session.?id|api.?key|csrf|signature|^sid$|^jwt$|^__proto__$|^prototype$|^constructor$/i
const parameterName = new RegExp('^' + parameterNamePattern + '$')

export const newTool: DataTool = {
  id: '', platform_id: '', name: '', description: '', url: '', method: 'GET',
  headers: {}, dynamic_headers: [], body: null, parameters: [], fields: [], script: '',
}

export type QueryRow = {
  key: string; name: string; type: QueryParameter['type']; description: string; required: boolean
  defaultValue: string | null; testValue: string | null; bodyPointer?: string | null
}
export type FieldRow = { key: string; pointer: string; name: string }
export type ToolDraft = Omit<DataTool, 'headers' | 'body' | 'parameters' | 'fields'> & {
  headerText: string; bodyText: string; parameters: QueryRow[]; fields: FieldRow[]
}

export function queryRow(key: string, value?: string | QueryParameter): QueryRow {
  const parameter = typeof value === 'string' ? { name: value, type: 'string' as const } : value
  return {
    key, name: parameter?.name ?? '', type: parameter?.type ?? 'string', required: parameter?.required ?? false,
    description: parameter?.description ?? '', defaultValue: parameter?.default == null ? null : String(parameter.default),
    testValue: null, bodyPointer: parameter?.body_pointer ?? null,
  }
}

export function fieldRow(key: string, value?: string | ReturnField): FieldRow {
  return typeof value === 'string'
    ? { key, pointer: value, name: '' }
    : { key, pointer: value?.pointer ?? '', name: value?.name ?? '' }
}

export function initToolDraft(platformId: string, tool = newTool): ToolDraft {
  const { headers, body, parameters, fields, ...details } = tool
  return {
    ...details, platform_id: platformId, headerText: JSON.stringify(headers, null, 2),
    bodyText: body ? JSON.stringify(body, null, 2) : '',
    parameters: parameters.map((parameter, index) => queryRow('query-' + index, parameter)),
    fields: fields.map((field, index) => fieldRow('field-' + index, field)),
  }
}

export function toolDraftKey(platformId: string, toolId?: string) {
  return 'data-extension-tool-draft:' + platformId + ':' + (toolId ?? '+')
}

export function readToolDraft(storage: Pick<Storage, 'getItem'>, key: string, initial: ToolDraft) {
  try {
    const saved = JSON.parse(storage.getItem(key) ?? 'null') as ToolDraft | null
    if (saved?.platform_id === initial.platform_id && Array.isArray(saved.parameters) && Array.isArray(saved.fields)) {
      return { ...initial, ...saved, id: initial.id || saved.id }
    }
  } catch { /* A corrupt or unavailable draft does not block the editor. */ }
  return initial
}

function typedValue(value: string | null, parameter: QueryRow) {
  if (value === null) return null
  if (parameter.type === 'string') return value
  if (parameter.type === 'boolean' && ['true', 'false'].includes(value)) return value === 'true'
  if (parameter.type === 'integer' || parameter.type === 'number') {
    const number = Number(value)
    if (value.trim() && Number.isFinite(number) &&
        (Number.isInteger(number) ? Number.isSafeInteger(number) : parameter.type === 'number')) return number
  }
  throw new Error('「' + parameter.name + '」的值与参数类型不一致')
}

function readObject(value: string, name: string): Record<string, unknown> {
  if (!value.trim()) return {}
  try {
    const result: unknown = JSON.parse(value)
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error()
    return result as Record<string, unknown>
  } catch { throw new Error(name + '应为 JSON 对象') }
}

export function toolDefinition(draft: ToolDraft, platform: Platform, preview = false): DataTool {
  const { headerText, bodyText, parameters, fields, ...details } = draft
  const headers = readObject(headerText, '请求头')
  if (Object.entries(headers).some(([key, value]) =>
    !['accept', 'accept-language', 'content-type'].includes(key) || typeof value !== 'string')) {
    throw new Error('固定请求头只接受 accept、accept-language 和 content-type')
  }
  const origin = new URL(platform.login_url).origin
  if (draft.url.startsWith('//') || (draft.url.startsWith('/') && draft.url.includes('\\'))) throw new Error('接口路径须以单个 / 开头')
  const address = new URL(draft.url.startsWith('/') ? origin + draft.url : draft.url)
  if (!['http:', 'https:'].includes(address.protocol) || address.hash || address.username || address.password ||
      [...address.searchParams.keys()].some((key) => reserved.test(key))) {
    throw new Error('接口地址须使用不含凭据或片段的 HTTP(S) 地址')
  }

  if (preview && address.origin !== origin) throw new Error('测试接口须与登录页同源')

  const queries = parameters.map((parameter): QueryParameter => {
    const name = parameter.name.trim()
    if (!parameterName.test(name) || reserved.test(name)) throw new Error('请填写有效的请求参数名')
    const pointer = parameter.bodyPointer?.trim()
    if (pointer != null && draft.method !== 'POST') throw new Error('仅 POST 可以配置正文参数')
    if (pointer != null && (pointer.length > 160 || !fieldPath.test(pointer) ||
        pointer.slice(1).split('/').some((part) => !part || reserved.test(part.replace(/~1/g, '/').replace(/~0/g, '~'))))) {
      throw new Error('请填写有效的正文参数路径，例如 /filters/status')
    }
    const value = preview ? parameter.testValue ?? parameter.defaultValue : parameter.defaultValue
    if (preview && parameter.required && (value == null || value === '')) {
      throw new Error('请填写必填参数「' + name + '」的测试值')
    }
    return {
      name, type: parameter.type, description: parameter.description.trim(),
      ...(pointer != null ? { body_pointer: pointer } : {}),
      required: !preview && parameter.required, default: typedValue(parameter.required && value === '' ? null : value, parameter),
    }
  })
  if (new Set(queries.map((item) => item.name)).size !== queries.length) throw new Error('请求参数名称不能重复')
  const paths = queries.flatMap(({ body_pointer }) => body_pointer ? [body_pointer] : [])
  if (paths.some((path, index) => paths.slice(0, index)
    .some((other) => other === path || other.startsWith(path + '/') || path.startsWith(other + '/')))) {
    throw new Error('正文参数路径不能重复或互相包含')
  }

  const outputs = preview ? [] : fields.map(({ pointer, name }) => ({ pointer: pointer.trim(), name: name.trim() || null }))
  if (!preview) {
    if (!outputs.length || outputs.some(({ pointer, name }) =>
      pointer.length > 160 || !fieldPath.test(pointer) || reserved.test(pointer) || (name !== null && reserved.test(name)))) {
      throw new Error('请选择有效的返回字段路径，例如 /data/items')
    }
    if (new Set(outputs.map((item) => item.pointer)).size !== outputs.length ||
        new Set(outputs.map((item) => item.name ?? item.pointer)).size !== outputs.length) {
      throw new Error('返回字段的路径和输出名称不能重复')
    }
  }
  return {
    ...details, url: address.href, headers: headers as DataTool['headers'], body: draft.method === 'POST' && bodyText.trim() ? readObject(bodyText, '请求正文') : null,
    parameters: queries, fields: outputs,
  }
}
