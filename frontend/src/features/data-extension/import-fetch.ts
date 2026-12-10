import { parse } from 'acorn'
import type { DataTool } from './catalog'

const sensitive = /password|passwd|secret|credential|authorization|cookie|token|session.?id|api.?key|csrf|signature|^sid$|^jwt$/i
const publicHeaders = ['accept', 'accept-language', 'content-type']

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请使用 JSON 对象')
  return value as Record<string, unknown>
}

function cleanBody(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cleanBody)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([name]) => !sensitive.test(name)).map(([name, item]) => [name, cleanBody(item)]))
}

export function importFetch(code: string): Pick<DataTool, 'url' | 'method' | 'headers' | 'dynamic_headers' | 'body'> & { dropped: string[] } {
  if (!code.trim() || code.length > 80_000) throw new Error('请粘贴有效的 Copy as fetch 文本')
  const ast = parse(code, { ecmaVersion: 2022, allowAwaitOutsideFunction: true })
  const statement = ast.body[0]
  if (ast.body.length !== 1 || statement?.type !== 'ExpressionStatement') throw new Error('只接受单条 fetch 请求')
  const expr = statement.expression.type === 'AwaitExpression' ? statement.expression.argument : statement.expression
  if (expr.type !== 'CallExpression' || expr.callee.type !== 'Identifier' || expr.callee.name !== 'fetch' ||
      expr.arguments.length < 1 || expr.arguments.length > 2) throw new Error('只接受单条 fetch 请求')
  const [target, config] = expr.arguments
  if (target.type !== 'Literal' || typeof target.value !== 'string') throw new Error('接口地址须为文本')
  const url = new URL(target.value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error('请输入不含凭据的 HTTP(S) 地址')
  const dropped = new Set<string>()
  const keys = [...url.searchParams.keys()]
  for (const key of keys) {
    if (sensitive.test(key)) {
      url.searchParams.delete(key)
      dropped.add(key)
    }
  }
  if (config && config.type !== 'ObjectExpression') throw new Error('fetch 参数须为对象')
  const init = config ? object(JSON.parse(code.slice(config.start, config.end))) : {}
  const method = String(init.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'POST') throw new Error('只支持 GET 和用于查询的 POST')
  const headers: DataTool['headers'] = {}
  const dynamic_headers: DataTool['dynamic_headers'] = []
  for (const [key, value] of Object.entries(init.headers === undefined ? {} : object(init.headers))) {
    const name = key.toLowerCase()
    if (name === 'x-client') {
      if (!dynamic_headers.length) dynamic_headers.push('x-client')
    } else if (publicHeaders.includes(name) && typeof value === 'string' &&
               (name !== 'content-type' || /^application\/json(?:;|$)/i.test(value))) {
      headers[name] = value
    } else {
      dropped.add(key)
    }
  }
  let body = null
  if (method === 'POST' && init.body != null) {
    if (typeof init.body !== 'string') throw new Error('POST 查询只接受 JSON 字符串正文')
    const original = object(JSON.parse(init.body))
    body = object(cleanBody(original))
    if (JSON.stringify(body) !== JSON.stringify(original)) dropped.add('正文中的敏感字段')
  }
  return { url: url.href, method, headers, dynamic_headers, body, dropped: [...dropped] }
}
