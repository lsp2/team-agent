import { strToU8, zipSync } from 'fflate'
import type { Catalog, DataTool, Platform } from './catalog'

type ExtensionRuntime = { getURL: (path: string) => string; sendMessage: (message: object) => Promise<unknown> }
const runtime = (globalThis as unknown as { chrome: { runtime: ExtensionRuntime } }).chrome.runtime
type SetupReply = { error?: string; pending?: string; opened?: boolean; fields?: string[]; preview?: string }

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

export async function waitForSetup(platform: Platform, signal: AbortSignal, tool?: DataTool, transform?: boolean) {
  let result = await runtime.sendMessage({ type: 'studio-setup', platform, tool, transform }) as SetupReply
  const stopAt = Date.now() + 120_000
  while (result.pending && Date.now() < stopAt && !signal.aborted) {
    await new Promise((resolve) => window.setTimeout(resolve, 1500))
    if (signal.aborted) break
    result = await runtime.sendMessage({ type: 'studio-setup-status', id: result.pending }) as SetupReply
  }
  if (signal.aborted) throw new DOMException('请求已取消', 'AbortError')
  if (result.error) throw new Error(result.error)
  if (result.pending) throw new Error('请重新打开授权或测试，并在 Chrome 中确认')
  return result
}
