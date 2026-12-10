import { Download, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import type { Catalog, DataTool, Platform } from './catalog'
import { packExtension, waitForSetup } from './studio-api'
import { importFetch } from './import-fetch'

const identifierPattern = '[a-z][a-z0-9_]{0,27}'
const newPlatform: Platform = { id: '', name: '', login_url: '', probe_url: null }
const newTool: DataTool = {
  id: '', platform_id: '', name: '', description: '', url: '', method: 'GET',
  headers: {}, dynamic_headers: [], body: null, parameters: [], fields: [], script: '',
}
const dataFieldsPattern = /^(?:\/(?:[^/~\u0000-\u001f]|~[01])*){1,12}$/
const dedupeLines = (value: string) => [...new Set(value.split('\n').map((line) => line.trim()).filter(Boolean))]
const errorText = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试'

function FetchImport({ onImport }: { onImport: (value: ReturnType<typeof importFetch>) => void }) {
  const [code, setCode] = useState('')
  function apply() {
    try {
      let result: ReturnType<typeof importFetch>
      try { result = importFetch(code) } catch (error) {
        throw error instanceof SyntaxError ? new Error('无法解析，请粘贴 Chrome DevTools 的 Copy as fetch 内容') : error
      }
      onImport(result)
      setCode('')
      if (result.dropped.length) toast.info('已忽略不可共享的请求字段')
    } catch (error) { toast.error(errorText(error)) }
  }
  return (
    <Field>
      <FieldLabel htmlFor='data-fetch-import'>Copy as fetch</FieldLabel>
      <Textarea id='data-fetch-import' value={code} onChange={(event) => setCode(event.target.value)}
        autoComplete='off' spellCheck={false} maxLength={80_000} placeholder='粘贴 Chrome DevTools 复制的 fetch 请求' />
      <div><Button type='button' variant='outline' disabled={!code.trim()} onClick={apply}>解析请求</Button></div>
    </Field>
  )
}

function useSetup() {
  const pending = useRef<AbortController | undefined>(undefined)
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<{ fields?: string[]; preview?: string }>()
  useEffect(() => () => pending.current?.abort(), [])
  async function run(platform: Platform, tool?: DataTool, transform?: boolean) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setResult(undefined)
    setTesting(true)
    try {
      const reply = await waitForSetup(platform, controller.signal, tool, transform)
      setResult(reply)
      toast.success(tool ? '接口测试通过' : '请在 Chrome 完成平台登录')
    } catch (error) {
      if (!controller.signal.aborted) toast.error(errorText(error))
    } finally {
      if (!controller.signal.aborted) setTesting(false)
      pending.current = undefined
    }
  }
  return { run, testing, result, clear: () => setResult(undefined) }
}

function PlatformForm({ platform, connected, onSave }: { platform?: Platform; connected: boolean; onSave: (value: Platform) => void }) {
  const [form, setForm] = useState(platform ?? newPlatform)
  const test = useSetup()
  const patch = (value: Partial<Platform>) => setForm((previous) => ({ ...previous, ...value }))
  const probe = form.probe_url ? {
    ...newTool, id: 'probe', name: '登录验证', description: '验证已登录平台的 JSON 接口', platform_id: form.id, url: form.probe_url,
  } : undefined
  return (
    <form className='grid gap-4' onSubmit={(event) => { event.preventDefault(); onSave(form) }}>
      <div className='grid gap-4 sm:grid-cols-2'>
        <Field><FieldLabel htmlFor='data-platform-name'>平台名称</FieldLabel>
          <Input id='data-platform-name' required maxLength={120} value={form.name} onChange={(event) => patch({ name: event.target.value })} /></Field>
        <Field><FieldLabel htmlFor='data-platform-id'>平台标识</FieldLabel>
          <Input id='data-platform-id' required readOnly={!!platform} pattern={identifierPattern}
            value={form.id} onChange={(event) => patch({ id: event.target.value })} />
          <FieldDescription>小写字母开头，可包含数字和下划线。</FieldDescription></Field>
      </div>
      <Field><FieldLabel htmlFor='data-login-url'>登录页地址</FieldLabel>
        <Input id='data-login-url' type='url' required value={form.login_url} onChange={(event) => patch({ login_url: event.target.value })} /></Field>
      <Field><FieldLabel htmlFor='data-probe-url'>登录验证接口</FieldLabel>
        <Input id='data-probe-url' type='url' value={form.probe_url ?? ''} onChange={(event) => patch({ probe_url: event.target.value || null })} />
        <FieldDescription>选填。填入登录后可读取的同源 GET JSON 接口。</FieldDescription></Field>
      <FetchImport onImport={(value) => {
        if (value.method !== 'GET') throw new Error('登录验证接口须为 GET')
        patch({ probe_url: value.url })
      }} />
      <div className='flex flex-wrap gap-2'>
        <Button variant='outline' type='button' disabled={!connected || !form.id || !form.login_url || test.testing} onClick={() => void test.run(form)}>打开登录页</Button>
        <Button variant='outline' type='button' disabled={!connected || !form.id || !form.login_url || !probe || test.testing}
          onClick={() => void test.run(form, probe)}>验证登录</Button>
        <Button type='submit'>保存平台</Button>
      </div>
      {test.testing && <p role='status' className='text-sm text-muted-foreground'>请在 Chrome 打开的页面确认。</p>}
    </form>
  )
}

function ToolForm({ platforms, tool, connected, onSave }: {
  platforms: Platform[]; tool?: DataTool; connected: boolean; onSave: (value: DataTool) => void
}) {
  const [form, setForm] = useState(tool ?? { ...newTool, platform_id: platforms[0]?.id ?? '' })
  const [headers, setHeaders] = useState(JSON.stringify(form.headers, null, 2))
  const [body, setBody] = useState(form.body ? JSON.stringify(form.body, null, 2) : '')
  const [parameters, setParameters] = useState(form.parameters.join('\n'))
  const [fields, setFields] = useState(form.fields.join('\n'))
  const test = useSetup()
  const platform = platforms.find((platform) => platform.id === form.platform_id)
  const patch = (value: Partial<DataTool>) => setForm((previous) => ({ ...previous, ...value }))
  const selectedFields = dedupeLines(fields)
  const candidates = test.result?.fields ?? []

  function readJSON(value: string, name: string): Record<string, unknown> {
    if (!value.trim()) return {}
    try {
      const result: unknown = JSON.parse(value)
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error()
      return result as Record<string, unknown>
    } catch { throw new Error(name + '应为 JSON 对象') }
  }

  function definition() {
    const requestHeaders = readJSON(headers, '请求头')
    if (Object.entries(requestHeaders).some(([key, value]) =>
      !['accept', 'accept-language', 'content-type'].includes(key) || typeof value !== 'string')) {
      throw new Error('固定请求头只接受 accept、accept-language 和 content-type')
    }
    if (!platform || new URL(form.url).origin !== new URL(platform.login_url).origin) throw new Error('业务接口地址必须与登录页同源')
    return {
      ...form, headers: requestHeaders as Record<string, string>,
      body: form.method === 'POST' && body.trim() ? readJSON(body, '请求正文') : null,
      parameters: dedupeLines(parameters), fields: selectedFields,
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try {
      if (!selectedFields.length || selectedFields.some((field) => field.length > 160 || !dataFieldsPattern.test(field))) {
        throw new Error('请选择有效的返回值字段，每行一个 JSON Pointer')
      }
      onSave(definition())
    } catch (error) { toast.error(errorText(error)) }
  }

  function runTest(transform: boolean) {
    if (!platform) return
    try {
      const value = definition()
      void test.run(platform, { ...value, id: value.id || 'preview', name: value.name || '接口测试',
        description: value.description || '测试业务接口' }, transform)
    }
    catch (error) { toast.error(errorText(error)) }
  }

  return (
    <form className='grid gap-4' onSubmit={save}>
      <div className='grid gap-4 sm:grid-cols-2'>
        <Field><FieldLabel htmlFor='data-tool-name'>工具名称</FieldLabel>
          <Input id='data-tool-name' required maxLength={120} value={form.name} onChange={(event) => patch({ name: event.target.value })} /></Field>
        <Field><FieldLabel htmlFor='data-tool-id'>工具标识</FieldLabel>
          <Input id='data-tool-id' required readOnly={!!tool} pattern={identifierPattern}
            value={form.id} onChange={(event) => patch({ id: event.target.value })} /></Field>
        <Field><FieldLabel htmlFor='data-tool-platform'>所属平台</FieldLabel>
          <Select value={form.platform_id} onValueChange={(platform_id) => { test.clear(); patch({ platform_id }) }}>
            <SelectTrigger id='data-tool-platform'><SelectValue placeholder='选择平台' /></SelectTrigger>
            <SelectContent>{platforms.map((platform) => <SelectItem key={platform.id} value={platform.id}>{platform.name}</SelectItem>)}</SelectContent>
          </Select></Field>
        <Field><FieldLabel htmlFor='data-tool-method'>请求方式</FieldLabel>
          <Select value={form.method} onValueChange={(value) => patch({ method: value as DataTool['method'] })}>
            <SelectTrigger id='data-tool-method'><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value='GET'>GET</SelectItem><SelectItem value='POST'>POST（JSON 查询）</SelectItem></SelectContent>
          </Select></Field>
      </div>
      <Field><FieldLabel htmlFor='data-tool-desc'>工具描述</FieldLabel>
        <Textarea id='data-tool-desc' required maxLength={600} value={form.description} onChange={(event) => patch({ description: event.target.value })} /></Field>
      <FetchImport onImport={({ url, method, headers, dynamic_headers, body }) => {
        test.clear()
        patch({ url, method, dynamic_headers })
        setHeaders(JSON.stringify(headers, null, 2))
        setBody(body ? JSON.stringify(body, null, 2) : '')
      }} />
      <Field><FieldLabel htmlFor='data-tool-url'>接口地址</FieldLabel>
        <Input id='data-tool-url' type='url' required value={form.url} onChange={(event) => patch({ url: event.target.value })} /></Field>
      <div className='grid gap-4 sm:grid-cols-2'>
        <Field><FieldLabel htmlFor='data-tool-headers'>固定请求头</FieldLabel>
          <Textarea id='data-tool-headers' className='font-mono' value={headers} spellCheck={false} onChange={(event) => setHeaders(event.target.value)} /></Field>
        {form.method === 'POST' && <Field><FieldLabel htmlFor='data-tool-body'>JSON 查询正文</FieldLabel>
          <Textarea id='data-tool-body' className='font-mono' value={body} spellCheck={false} onChange={(event) => setBody(event.target.value)} /></Field>}
      </div>
      <Field orientation='horizontal'>
        <Checkbox id='data-generate-client' checked={form.dynamic_headers.includes('x-client')}
          onCheckedChange={(checked) => patch({ dynamic_headers: checked ? ['x-client'] : [] })} />
        <FieldLabel htmlFor='data-generate-client'>由浏览器为每次请求生成 x-client</FieldLabel>
      </Field>
      <Field><FieldLabel htmlFor='data-tool-parameters'>允许智能体传入的查询参数</FieldLabel>
        <Textarea id='data-tool-parameters' value={parameters} onChange={(event) => setParameters(event.target.value)} placeholder='每行一个，例如 q' /></Field>
      <Field><FieldLabel htmlFor='data-tool-script'>返回值处理脚本</FieldLabel>
        <Textarea id='data-tool-script' className='font-mono' maxLength={8000} spellCheck={false} value={form.script}
          onChange={(event) => patch({ script: event.target.value })} placeholder='return { items: data.items.slice(0, 10) };' />
        <FieldDescription>选填。脚本收到 JSON 变量 data，须返回 JSON。</FieldDescription></Field>
      <div className='flex flex-wrap gap-2'>
        <Button type='button' variant='outline' disabled={!connected || !form.url || test.testing} onClick={() => runTest(false)}>测试接口</Button>
        <Button type='button' variant='outline' disabled={!connected || !form.url || !form.script.trim() || test.testing} onClick={() => runTest(true)}>测试处理脚本</Button>
      </div>
      {test.testing && <p role='status' className='text-sm text-muted-foreground'>请在 Chrome 打开的页面确认测试请求。</p>}
      {test.result?.preview && <ScrollArea viewportClassName='max-h-48'>
        <pre className='whitespace-pre-wrap break-all text-sm'>{test.result.preview}</pre>
      </ScrollArea>}
      {candidates.length > 0 && <ScrollArea viewportClassName='max-h-48 p-1.5'>
        <div className='grid gap-2'>
          {candidates.map((field, index) => <Field key={field} orientation='horizontal'>
            <Checkbox id={'data-output-' + index} checked={selectedFields.includes(field)}
              onCheckedChange={(checked) => setFields((checked ? [...selectedFields, field] : selectedFields.filter((item) => item !== field)).join('\n'))} />
            <FieldLabel htmlFor={'data-output-' + index}>{field}</FieldLabel>
          </Field>)}
        </div>
      </ScrollArea>}
      <Field><FieldLabel htmlFor='data-tool-fields'>返回给智能体的字段</FieldLabel>
        <Textarea id='data-tool-fields' required value={fields} onChange={(event) => setFields(event.target.value)} placeholder='每行一个 JSON Pointer，例如 /items' /></Field>
      <div><Button type='submit'>保存工具</Button></div>
    </form>
  )
}

export function DataExtensionConfiguration({ initial, version }: { initial: Catalog; version: string }) {
  const draftKey = 'data-extension-draft:' + version
  const nextPatch = Number(version.split('.')[2]) + 1
  const nextVersion = nextPatch <= 65535 ? '1.0.' + nextPatch : null
  const [draft, setDraft] = useState<Catalog>(() => {
    try { return JSON.parse(localStorage.getItem(draftKey) || 'null') as Catalog | null ?? initial }
    catch { return initial }
  })
  const [tab, setTab] = useState('platforms')
  const [selected, setSelected] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [editing, setEditing] = useState(false)

  function saveDraft(next: Catalog) {
    setDraft(next)
    try { localStorage.setItem(draftKey, JSON.stringify(next)) }
    catch { toast.error('浏览器无法暂存草稿，请在关闭前打包') }
    setEditing(false)
    setSelected(null)
  }

  async function pack() {
    if (!nextVersion || saving) return
    setSaving(true)
    try {
      const blob = await packExtension(draft, nextVersion)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = 'team-agent-data-' + nextVersion + '.zip'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
      toast.success('已打包 ' + nextVersion + '，可在工作台连接器页面上传发布')
    } catch (error) { toast.error(errorText(error)) }
    finally { setSaving(false) }
  }

  function edit(id: string | null) {
    setSelected(id)
    setEditing(true)
  }

  return (
    <Tabs value={tab} onValueChange={(value) => { setTab(value); setEditing(false); setSelected(null) }}>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <TabsList><TabsTrigger value='platforms'>平台接入</TabsTrigger><TabsTrigger value='tools'>业务工具</TabsTrigger></TabsList>
        <Button variant='outline' disabled={!nextVersion || saving} onClick={() => void pack()}><Download />{saving ? '正在打包…' : '打包 ' + (nextVersion ?? '新版本')}</Button>
      </div>
      <TabsContent value='platforms' className='space-y-3'>
        <div className='flex justify-end'><Button size='sm' onClick={() => edit(null)}><Plus />添加平台</Button></div>
        <Table>
          <TableHeader><TableRow><TableHead>平台名称</TableHead><TableHead>登录地址</TableHead><TableHead>工具数</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
          <TableBody>
            {draft.platforms.map((item) => <TableRow key={item.id}>
              <TableCell>{item.name}</TableCell><TableCell className='max-w-md truncate'>{item.login_url}</TableCell>
              <TableCell>{draft.tools.filter((tool) => tool.platform_id === item.id).length}</TableCell>
              <TableCell><div className='flex gap-2'><Button size='sm' variant='outline' onClick={() => edit(item.id)}>配置</Button>
                <Button size='icon-sm' variant='destructive' aria-label={'移除 ' + item.name}
                  disabled={draft.tools.some((tool) => tool.platform_id === item.id)}
                  onClick={() => saveDraft({ ...draft, platforms: draft.platforms.filter((platform) => platform.id !== item.id) })}><Trash2 /></Button></div></TableCell>
            </TableRow>)}
            {!draft.platforms.length && <TableRow><TableCell colSpan={4}>暂无结果</TableCell></TableRow>}
          </TableBody>
        </Table>
        {editing && <PlatformForm key={selected ?? 'create'} platform={draft.platforms.find((item) => item.id === selected)} connected
          onSave={(value) => {
            if (!selected && draft.platforms.some((item) => item.id === value.id)) { toast.error('平台标识已存在'); return }
            try {
              const login = new URL(value.login_url)
              if (!['http:', 'https:'].includes(login.protocol)) throw new Error()
              if (value.probe_url && new URL(value.probe_url).origin !== login.origin) throw new Error()
              if (draft.tools.some((tool) => tool.platform_id === value.id && new URL(tool.url).origin !== login.origin)) throw new Error()
            } catch { toast.error('登录及关联业务地址须使用同源的 HTTP(S) 地址'); return }
            saveDraft({ ...draft, platforms: selected ? draft.platforms.map((item) => item.id === selected ? value : item) : [...draft.platforms, value] })
          }} />}
      </TabsContent>
      <TabsContent value='tools' className='space-y-3'>
        <div className='flex justify-end'><Button size='sm' disabled={!draft.platforms.length} onClick={() => edit(null)}><Plus />添加工具</Button></div>
        <Table>
          <TableHeader><TableRow><TableHead>工具名称</TableHead><TableHead>所属平台</TableHead><TableHead>接口</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
          <TableBody>
            {draft.tools.map((item) => <TableRow key={item.id}>
              <TableCell>{item.name}</TableCell><TableCell>{draft.platforms.find((platform) => platform.id === item.platform_id)?.name}</TableCell>
              <TableCell className='max-w-md truncate'>{item.method} {item.url}</TableCell>
              <TableCell><div className='flex gap-2'><Button size='sm' variant='outline' onClick={() => edit(item.id)}>配置</Button>
                <Button size='icon-sm' variant='destructive' aria-label={'移除 ' + item.name}
                  onClick={() => saveDraft({ ...draft, tools: draft.tools.filter((tool) => tool.id !== item.id) })}><Trash2 /></Button></div></TableCell>
            </TableRow>)}
            {!draft.tools.length && <TableRow><TableCell colSpan={4}>暂无结果</TableCell></TableRow>}
          </TableBody>
        </Table>
        {editing && <ToolForm key={selected ?? 'create'} platforms={draft.platforms} tool={draft.tools.find((item) => item.id === selected)} connected
          onSave={(value) => {
            if (!selected && draft.tools.some((item) => item.id === value.id)) { toast.error('工具标识已存在'); return }
            saveDraft({ ...draft, tools: selected ? draft.tools.map((item) => item.id === selected ? value : item) : [...draft.tools, value] })
          }} />}
      </TabsContent>
    </Tabs>
  )
}
