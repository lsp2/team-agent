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
const prompt = '根据需求返回 JSON。字段为 id（小写字母开头，最多28位小写字母数字下划线）、name、description、script（custom）、program（含 runtime: sandbox 和 source）。source 是 JavaScript async 函数体，使用 await page.snapshot() 读取 title 和 headings，或 await page.table(1) 读取 columns、rows、truncated，并 return JSON。没有原始 DOM 或网络能力。根据需求编写或修改现有源码，仅输出 JSON。'

export async function generateDraft(task: string, source: string) {
  const settings = (await storage.local.get('draftModel')).draftModel as Settings | undefined
  if (!settings?.url) return studioRequest<Omit<Tool, 'page_url'>>('draft', { task, source })
  const auth = (await storage.session.get('draftAuth')).draftAuth as { url: string; key: string } | undefined
  const url = settings.url.replace(/\/+$/, '') + '/chat/completions'
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(45000),
    headers: { 'Content-Type': 'application/json', ...(auth?.key && auth.url === settings.url ? { Authorization: 'Bearer ' + auth.key } : {}) },
    body: JSON.stringify({ model: settings.model, messages: [{ role: 'system', content: prompt }, { role: 'user', content: task + (source ? '\n现有代码：\n' + source : '') }] }),
  })
  if (!response.ok) throw new Error('脚本模型请求失败，HTTP ' + response.status + '。请检查模型设置和 API Key。')
  const body = await response.json()
  const raw = body.choices?.[0]?.message?.content
  if (typeof raw !== 'string' || raw.length > 20000) throw new Error('模型未返回有效草稿')
  const result = JSON.parse(raw.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\s*\x60\x60\x60$/, ''))
  if (result.script !== 'custom' || !result.program || typeof result.program.source !== 'string' ||
      !['id', 'name', 'description'].every((field) => typeof result[field] === 'string')) throw new Error('模型返回的工具定义不完整')
  return { id: result.id, name: result.name, description: result.description, script: 'custom',
    program: { runtime: 'sandbox', source: result.program.source, parameters: {}, endpoint: '', selector: '' } } as Omit<Tool, 'page_url'>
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
