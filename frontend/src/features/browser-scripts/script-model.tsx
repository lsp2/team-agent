import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { ScrollArea } from '@/components/ui/scroll-area'
import { grantSite, studioRequest, type Tool } from './studio-api'

type Settings = { url: string; model: string }
type Storage = { get(key: string): Promise<Record<string, unknown>>; set(value: Record<string, unknown>): Promise<void> }
const storage = (globalThis as unknown as { chrome: { storage: { local: Storage; session: Storage } } }).chrome.storage
const empty = { url: '', model: '' }
const prompt = '按需求返回 JSON，字段为 id（小写字母开头，最多28位小写字母数字下划线）、name、description、script（custom）、program。program 含 source、parameters、method、endpoint、selector。source 是 JavaScript async 函数体，应 return JSON。parameters 为必需字符串入参名到中文说明的对象，使用 args.name。await api.get({key: args.name}) 查询 endpoint 固定同源 GET JSON 接口，POST 查询使用 api.post({key: args.name}) 并设置 method 为 POST。请求值只能来自 args。await page.text() 读取 selector 元素可见文字，await page.scroll() 滚动到它，await page.expand() 展开 details，await page.activate() 激活 role=tab 页签。支持条件、循环、数据映射，无其他浏览器 API。只使用需求明确给出的接口路径和选择器，未知时留空。仅输出 JSON。'

export async function generateDraft(task: string) {
  const settings = (await storage.local.get('draftModel')).draftModel as Settings | undefined
  if (!settings?.url) return studioRequest<Omit<Tool, 'page_url'>>('draft', { task })
  const auth = (await storage.session.get('draftAuth')).draftAuth as { url: string; key: string } | undefined
  const url = settings.url.replace(/\/+$/, '') + '/chat/completions'
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(45000),
    headers: { 'Content-Type': 'application/json', ...(auth?.key && auth.url === settings.url ? { Authorization: 'Bearer ' + auth.key } : {}) },
    body: JSON.stringify({ model: settings.model, messages: [{ role: 'system', content: prompt }, { role: 'user', content: task }] }),
  })
  if (!response.ok) throw new Error('脚本模型请求失败，HTTP ' + response.status + '。请检查模型设置和 API Key。')
  const body = await response.json()
  const raw = body.choices?.[0]?.message?.content
  if (typeof raw !== 'string' || raw.length > 20000) throw new Error('模型未返回有效草稿')
  const result = JSON.parse(raw.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\s*\x60\x60\x60$/, ''))
  if (result.script !== 'custom' || !result.program || typeof result.program.source !== 'string' ||
      !['id', 'name', 'description'].every((field) => typeof result[field] === 'string') ||
      !result.program.parameters || Array.isArray(result.program.parameters) || typeof result.program.parameters !== 'object' ||
      !Object.values(result.program.parameters).every((value) => typeof value === 'string')) throw new Error('模型返回的工具定义不完整')
  return { id: result.id, name: result.name, description: result.description, script: 'custom',
    program: { method: result.program.method === 'POST' ? 'POST' : 'GET', source: result.program.source, parameters: result.program.parameters, endpoint: typeof result.program.endpoint === 'string' ? result.program.endpoint : '',
      selector: typeof result.program.selector === 'string' ? result.program.selector : '' } } as Omit<Tool, 'page_url'>
}

export function ModelSettings({ close }: { close: () => void }) {
  const [settings, setSettings] = useState(empty)
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  useEffect(() => { void Promise.all([storage.local.get('draftModel'), storage.session.get('draftAuth')]).then(([local, session]) => {
    const saved = local.draftModel as Settings | undefined
    setSettings(saved ?? empty)
    const auth = session.draftAuth as { url: string; key: string } | undefined
    setKey(auth && auth.url === saved?.url ? auth.key : '')
  }).catch(() => setError('无法读取模型设置')).finally(() => setBusy(false)) }, [])
  async function save() {
    setBusy(true)
    try {
      const base = new URL(settings.url)
      if (base.search || base.hash || !settings.model.trim()) throw new Error('请填写模型名称和服务根地址')
      if (!await grantSite(base.href)) throw new Error('请授权扩展访问模型服务')
      const url = base.href.replace(/\/+$/, '')
      await storage.session.set({ draftAuth: { url, key: key.trim() } })
      await storage.local.set({ draftModel: { url, model: settings.model.trim() } })
      close()
    } catch (err) { setError(err instanceof Error ? err.message : '保存失败') }
    finally { setBusy(false) }
  }
  return <Sheet open onOpenChange={(open) => { if (!open) close() }}><SheetContent className='gap-0'>
    <SheetHeader className='border-b'><SheetTitle>脚本生成模型</SheetTitle></SheetHeader>
    <ScrollArea className='min-h-0 flex-1 p-4' viewportClassName='p-1.5'><form id='script-model' className='grid gap-4' onSubmit={(e) => { e.preventDefault(); void save() }}>
      <Field><FieldLabel htmlFor='model-url'>OpenAI 兼容服务地址</FieldLabel><Input id='model-url' required type='url' placeholder='https://model.example/v1' value={settings.url} onChange={(e) => { setKey(''); setSettings({ ...settings, url: e.target.value }) }} /></Field>
      <Field><FieldLabel htmlFor='model-name'>模型名称</FieldLabel><Input id='model-name' required value={settings.model} onChange={(e) => setSettings({ ...settings, model: e.target.value })} /></Field>
      <Field><FieldLabel htmlFor='model-key'>API Key（仅保存在本次浏览器会话）</FieldLabel><Input id='model-key' type='password' autoComplete='off' value={key} onChange={(e) => setKey(e.target.value)} /></Field>
      {error && <Alert variant='destructive'><AlertDescription>{error}</AlertDescription></Alert>}
    </form></ScrollArea>
    <SheetFooter className='border-t'><div className='flex justify-end'><Button form='script-model' disabled={busy}>保存</Button></div></SheetFooter>
  </SheetContent></Sheet>
}
