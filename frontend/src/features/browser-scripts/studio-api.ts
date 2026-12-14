import { strToU8, zipSync } from 'fflate'

export const scriptLabels = { custom: '自定义脚本', page_headings: '页面标题与章节', table_rows: '读取可见表格' } as const
export type Script = keyof typeof scriptLabels
export type Program = { runtime?: 'legacy' | 'sandbox'; method?: 'GET' | 'POST'; source: string; parameters: Record<string, string>; endpoint: string; selector: string }
export type Tool = { id: string; name: string; description: string; script: Script; page_url: string; program?: Program | null }
export type Catalog = { tools: Tool[]; revision: number | null; can_publish: boolean; version: string; next_version: string | null; account: [string, string] }

const { runtime, permissions } = (globalThis as unknown as { chrome: {
  runtime: { getURL(path: string): string; sendMessage(message: object): Promise<unknown> }
  permissions: { request(permissions: { origins: string[] }): Promise<boolean> }
} }).chrome

export async function studioRequest<T>(type: string, payload?: object) {
  const result = await runtime.sendMessage({ type, payload }) as (T & { error?: string }) | undefined
  if (!result || result.error) throw new Error(result?.error ?? '浏览器远程执行扩展未响应')
  return result
}

export function grantSite(value: string) {
  const url = new URL(value)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('请填写有效的目标页面地址')
  return permissions.request({ origins: [url.protocol + '//' + url.hostname + '/*'] })
}

export async function previewTool(tool: Tool, number: number, args: Record<string, string>) {
  if (!await grantSite(tool.page_url)) throw new Error('请授予目标站点访问权限')
  const result = await runtime.sendMessage({ type: 'preview', action: {
    action: 'browser_script', page_url: tool.page_url, script: tool.script, table_number: number, program: tool.program, arguments: args,
  } }) as { text?: string; error?: string } | undefined
  if (!result?.text) throw new Error(result?.error ?? '浏览器脚本未返回结果')
  return JSON.stringify(JSON.parse(result.text), null, 2)
}

async function resource(path: string) {
  const result = await fetch(runtime.getURL(path))
  if (!result.ok) throw new Error('扩展包不完整，请重新下载')
  return result
}

export async function packTools(catalog: Catalog) {
  if (!catalog.next_version) throw new Error('扩展版本已达到上限')
  const files = await (await resource('package-files.json')).json() as string[]
  const manifest = await (await resource('manifest.json')).json() as Record<string, unknown>
  const entries = await Promise.all(files.map(async (name) => [name, new Uint8Array(await (await resource(name)).arrayBuffer())] as const))
  const archive = zipSync({
    ...Object.fromEntries(entries),
    'manifest.json': strToU8(JSON.stringify({ ...manifest, version: catalog.next_version })),
    'tools.json': strToU8(JSON.stringify({ tools: catalog.tools })),
    'package-files.json': strToU8(JSON.stringify(files)),
    'package-revision.json': new Uint8Array(await (await resource('package-revision.json')).arrayBuffer()),
  })
  if (archive.byteLength > 768 * 1024) throw new Error('扩展包超过 768 KiB')
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([Uint8Array.from(archive).buffer], { type: 'application/zip' }))
  link.download = '浏览器远程执行-' + catalog.next_version + '.zip'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
}
