import { strToU8, zipSync } from 'fflate'
import type { Catalog, DataTool, Platform } from './catalog'

type ExtensionRuntime = { getURL: (path: string) => string; sendMessage: (message: object) => Promise<unknown> }
const { runtime, permissions } = (globalThis as unknown as { chrome: {
  runtime: ExtensionRuntime
  permissions: { request: (details: { origins: string[] }) => Promise<boolean> }
} }).chrome
export type StudioReply = { error?: string; login?: boolean; opened?: boolean; fields?: string[]; preview?: string }

async function load(path: string) {
  const response = await fetch(runtime.getURL(path))
  if (!response.ok) throw new Error('扩展包缺少 ' + path)
  return response
}

export async function installedCatalog(): Promise<Catalog & { version: string; starter?: boolean }> {
  return (await load('tools.json')).json()
}

export async function packExtension(catalog: Catalog, version: string) {
  const files: string[] = await (await load('package-files.json')).json()
  const manifest: Record<string, unknown> = await (await load('manifest.json')).json()
  const contents = await Promise.all(files.map(async (file) => {
    const response = await load(file)
    return [file, new Uint8Array(await response.arrayBuffer())] as const
  }))
  const definition = strToU8(JSON.stringify({ ...catalog, version }))
  if (definition.byteLength > 512 * 1024) throw new Error('工具配置超过 512 KiB，请精简定义')
  const zipped = zipSync({
    ...Object.fromEntries(contents),
    'manifest.json': strToU8(JSON.stringify({ ...manifest, version })),
    'package-files.json': strToU8(JSON.stringify(files)),
    'tools.json': definition,
  })
  if (zipped.byteLength > 768 * 1024) throw new Error('扩展包超过 768 KiB')
  return new Blob([Uint8Array.from(zipped).buffer], { type: 'application/zip' })
}

export async function runStudioRequest(platform: Platform, signal: AbortSignal, tool?: DataTool, transform?: boolean) {
  const url = new URL(platform.login_url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('请填写有效的平台登录页地址')
  // Chrome requires the permission request to run during the initiating button click.
  const allowed = await permissions.request({ origins: [url.protocol + '//' + url.hostname + '/*'] })
  if (signal.aborted) throw new DOMException('请求已取消', 'AbortError')
  if (!allowed) throw new Error('请允许扩展访问目标平台')
  const result = await runtime.sendMessage({ type: 'studio-request', platform, tool, transform }) as StudioReply | undefined
  if (signal.aborted) throw new DOMException('请求已取消', 'AbortError')
  if (!result) throw new Error('数据接口扩展未响应')
  return result
}
