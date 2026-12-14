import { strToU8, zipSync } from 'fflate'
import type { BrowserScriptId, Catalog, DataTool, Platform } from './catalog'

type ExtensionRuntime = { getURL: (path: string) => string; sendMessage: (message: object) => Promise<unknown> }
const { runtime, permissions } = (globalThis as unknown as { chrome: {
  runtime: ExtensionRuntime
  permissions: { request: (details: { origins: string[] }) => Promise<boolean> }
} }).chrome
export type PlatformStatus = 'connected' | 'pending' | 'expired' | 'unconfigured'
export type ConnectionStatus = { status: PlatformStatus; verified?: number; remembered?: boolean }
export type Credentials = Record<string, string>
export type StudioReply = Partial<ConnectionStatus> & { error?: string; notice?: string; needsOneTime?: boolean; login?: boolean; opened?: boolean; fields?: string[]; preview?: string }

async function grantPlatformAccess(...platforms: Platform[]) {
  const origins = platforms.map((platform) => {
    const url = new URL(platform.login_url)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('请填写有效的平台登录页地址')
    return url.protocol + '//' + url.hostname + '/*'
  })
  // Start permission requests directly from the initiating button click.
  const allowed = await permissions.request({ origins: [...new Set(origins)] })
  if (!allowed) throw new Error('请允许扩展访问目标平台')
}

export async function syncPrivateCatalog(catalog: Catalog) {
  const reply = await runtime.sendMessage({ type: 'studio-save-catalog', catalog }) as { error?: string } | undefined
  if (!reply || reply.error) throw new Error(reply?.error ?? '扩展未响应')
}

export async function connectPlatform(platform: Platform, credentials?: Credentials, catalog?: Catalog, remember?: boolean) {
  await grantPlatformAccess(platform)
  const reply = await runtime.sendMessage({ type: 'studio-connect', platform, credentials, catalog, remember }) as StudioReply | undefined
  if (!reply) throw new Error('数据接口扩展未响应')
  return reply
}

export async function forgetPlatformLogin(platform: Platform) {
  const reply = await runtime.sendMessage({ type: 'studio-forget-login', platform }) as { error?: string } | undefined
  if (!reply || reply.error) throw new Error(reply?.error ?? '扩展未响应')
}

export async function platformStatuses(platforms: Platform[], verify = false) {
  if (!platforms.length) return {}
  const reply = await runtime.sendMessage({ type: 'studio-status', platforms, verify }) as { statuses?: Record<string, ConnectionStatus> } | undefined
  return reply?.statuses ?? {}
}

async function load(path: string) {
  const response = await fetch(runtime.getURL(path))
  if (!response.ok) throw new Error('扩展包缺少 ' + path)
  return response
}

export async function loadPrivateCatalog() {
  return await runtime.sendMessage({ type: 'studio-load-catalog' }) as { catalog?: Catalog | null; scopeKey?: string | null } | undefined
}

export type RemoteCatalog = { catalog: Catalog | null; canPublish: boolean; revision: number | null; nextVersion: string | null }

export async function workbenchCatalog(scopeKey: string | undefined, action?: { revision: number | null; catalog?: Catalog }) {
  if (!scopeKey) throw new Error('请先登录工作台，在工作台页面启用扩展后重新打开工具配置')
  const type = action ? (action.catalog ? 'studio-publish-catalog' : 'studio-import-catalog') : 'studio-remote-catalog'
  const result = await runtime.sendMessage({ type, scopeKey, ...action }) as (RemoteCatalog & { error?: string }) | undefined
  if (!result || result.error) throw new Error(result?.error ?? '扩展未响应')
  return result
}

export async function draftBrowserScript(scopeKey: string | undefined, task: string) {
  if (!scopeKey) throw new Error('请在已登录的工作台启用扩展，并重新打开工具配置')
  const reply = await runtime.sendMessage({ type: 'studio-script-draft', scopeKey, task }) as
    { id: string; browser_script: BrowserScriptId; name: string; description: string; error?: string } | undefined
  if (!reply || reply.error) throw new Error(reply?.error ?? '扩展未响应')
  return reply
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
  await grantPlatformAccess(platform)
  if (signal.aborted) throw new DOMException('请求已取消', 'AbortError')
  const result = await runtime.sendMessage({ type: 'studio-request', platform, tool, transform }) as StudioReply | undefined
  if (signal.aborted) throw new DOMException('请求已取消', 'AbortError')
  if (!result) throw new Error('数据接口扩展未响应')
  return result
}
