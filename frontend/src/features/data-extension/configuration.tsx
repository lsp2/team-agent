import { ArrowLeft, CircleAlert, Download, Info, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import type { Catalog, DataRequest, DataTool, Platform } from './catalog'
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

type Feedback = { message: string; error?: boolean }

function InlineFeedback({ feedback }: { feedback?: Feedback }) {
  if (!feedback) return null
  const Icon = feedback.error ? CircleAlert : Info
  return (
    <Alert variant={feedback.error ? 'destructive' : 'default'} role={feedback.error ? 'alert' : 'status'}>
      <Icon aria-hidden='true' />
      <AlertDescription>{feedback.message}</AlertDescription>
    </Alert>
  )
}

function FetchImport({ onImport }: { onImport: (value: ReturnType<typeof importFetch>) => string }) {
  const [code, setCode] = useState('')
  const [feedback, setFeedback] = useState<Feedback>()
  function apply() {
    try {
      const result = importFetch(code)
      setFeedback({ message: onImport(result) })
      setCode('')
    } catch (error) {
      setFeedback({ error: true, message: error instanceof SyntaxError
        ? '无法解析，请粘贴 Chrome DevTools 的 Copy as fetch 内容'
        : errorText(error) })
    }
  }
  return (
    <Field data-invalid={feedback?.error || undefined}>
      <FieldLabel htmlFor='data-fetch-import'>Copy as fetch</FieldLabel>
      <Textarea id='data-fetch-import' value={code} aria-invalid={feedback?.error || undefined}
        aria-describedby={feedback?.error ? 'data-fetch-error' : undefined}
        onChange={(event) => { setCode(event.target.value); setFeedback(undefined) }}
        autoComplete='off' spellCheck={false} maxLength={80_000} placeholder='粘贴 Chrome DevTools 复制的 fetch 请求' />
      {feedback?.error ? <FieldError id='data-fetch-error'>{feedback.message}</FieldError> : <InlineFeedback feedback={feedback} />}
      <div><Button type='button' variant='outline' disabled={!code.trim()} onClick={apply}>解析请求</Button></div>
    </Field>
  )
}

function useSetup() {
  const pending = useRef<AbortController | undefined>(undefined)
  const [testing, setTesting] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>()
  const [result, setResult] = useState<{ fields?: string[]; preview?: string }>()
  useEffect(() => () => pending.current?.abort(), [])
  async function run(platform: Platform, tool?: DataTool, transform?: boolean, success?: string) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setResult(undefined)
    setFeedback(undefined)
    setTesting(true)
    try {
      const reply = await waitForSetup(platform, controller.signal, tool, transform)
      setResult(reply)
      setFeedback({ message: success || (tool ? '接口测试通过。' : '请在打开的 Chrome 页面完成登录。') })
      return reply
    } catch (error) {
      if (!controller.signal.aborted) setFeedback({ error: true, message: errorText(error) })
    } finally {
      if (!controller.signal.aborted) setTesting(false)
      pending.current = undefined
    }
  }
  function clear() {
    setResult(undefined)
    setFeedback(undefined)
  }
  return { run, testing, result, feedback, clear }
}

const defaultProbe: DataRequest = { url: '', method: 'GET', headers: {}, dynamic_headers: [], body: null }
type AccessKind = 'verified' | 'confirmed' | 'published'
type PlatformAccess = { key: string; kind: AccessKind }

function probeFor(platform: Platform) {
  return platform.probe ?? (platform.probe_url ? { ...defaultProbe, url: platform.probe_url } : null)
}

function accessKey(platform: Platform) {
  const probe = probeFor(platform)
  return JSON.stringify([platform.login_url, probe?.url, probe?.method, probe?.headers, probe?.dynamic_headers, probe?.body])
}

function accessLabel(access?: PlatformAccess) {
  if (access?.kind === 'verified') return '已验证'
  if (access?.kind === 'confirmed') return '已确认登录'
  return access?.kind === 'published' ? '已接入' : '待接入'
}

function PlatformForm({ platform, access, onSave }: {
  platform?: Platform; access?: PlatformAccess; onSave: (value: Platform, proof?: PlatformAccess) => void
}) {
  const [form, setForm] = useState(platform ?? newPlatform)
  const [feedback, setFeedback] = useState<Feedback>()
  const [opened, setOpened] = useState<string>()
  const [proof, setProof] = useState<PlatformAccess>()
  const test = useSetup()
  const patch = (value: Partial<Platform>) => {
    setFeedback(undefined)
    setForm((previous) => ({ ...previous, ...value }))
  }
  const probe = probeFor(form)
  const key = accessKey(form)
  const currentAccess = proof?.key === key ? proof : access?.key === key ? access : undefined

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try { onSave(form, currentAccess) }
    catch (error) { setFeedback({ error: true, message: errorText(error) }) }
  }

  async function openLogin() {
    setFeedback(undefined)
    if ((await test.run(form))?.opened) setOpened(key)
  }

  async function verify(request: DataRequest) {
    setFeedback(undefined)
    const reply = await test.run(form, { ...newTool, ...request, id: 'probe', name: '登录验证', platform_id: form.id },
      false, '登录验证接口请求成功。')
    if (reply) setProof({ key, kind: 'verified' })
  }

  return (
    <form className='grid gap-4' onSubmit={save}>
      <div className='grid gap-4 sm:grid-cols-2'>
        <Field><FieldLabel htmlFor='data-platform-name'>平台名称</FieldLabel>
          <Input id='data-platform-name' required maxLength={120} value={form.name} onChange={(event) => patch({ name: event.target.value })} /></Field>
        <Field><FieldLabel htmlFor='data-platform-id'>平台标识</FieldLabel>
          <Input id='data-platform-id' required readOnly={!!platform} pattern={identifierPattern}
            value={form.id} onChange={(event) => patch({ id: event.target.value })} />
          <FieldDescription>小写字母开头，可包含数字和下划线。</FieldDescription></Field>
      </div>
      <Field><FieldLabel htmlFor='data-login-url'>登录页地址</FieldLabel>
        <Input id='data-login-url' type='url' required value={form.login_url}
          onChange={(event) => { test.clear(); patch({ login_url: event.target.value }) }} /></Field>
      <Field><FieldLabel htmlFor='data-probe-url'>登录验证接口</FieldLabel>
        <Input id='data-probe-url' type='url' value={probe?.url ?? ''} onChange={(event) => {
          test.clear()
          patch({ probe_url: null, probe: event.target.value ? { ...(probe ?? defaultProbe), url: event.target.value } : null })
        }} />
        <FieldDescription>
          {probe ? probe.method + ' · ' : ''}选填。可导入登录后才能访问的同源 GET 或 POST JSON 查询。
        </FieldDescription>
      </Field>
      <FetchImport onImport={(value) => {
        if (value.kind === 'sign-in') {
          if (form.login_url && new URL(form.login_url).origin !== value.origin) throw new Error('登录请求须与登录页同源')
          return '已识别登录提交。点击「打开登录页」，在目标平台输入账号和验证码。登录验证接口可留空。'
        }
        const { kind: _kind, dropped, ...request } = value
        if (form.login_url && new URL(form.login_url).origin !== new URL(request.url).origin) throw new Error('登录验证接口须与登录页同源')
        test.clear()
        patch({ probe_url: null, probe: request })
        return dropped.length ? '已导入登录验证接口，已跳过凭据与浏览器专用请求字段。' : '已导入登录验证接口。'
      }} />
      <div className='flex flex-wrap gap-2'>
        <Button variant='outline' type='button' disabled={!form.id || !form.login_url || test.testing} onClick={() => void openLogin()}>打开登录页</Button>
        <Button variant='outline' type='button' disabled={!form.id || !form.login_url || !probe || test.testing}
          onClick={() => { if (probe) void verify(probe) }}>验证登录</Button>
        {!probe && opened === key && !currentAccess && (
          <Button variant='outline' type='button' onClick={() => {
            setProof({ key, kind: 'confirmed' })
            setFeedback({ message: '已确认平台登录，保存后可以配置业务工具。' })
          }}>确认已登录</Button>
        )}
        <Button type='submit'>保存平台</Button>
      </div>
      {test.testing && <p role='status' className='text-sm text-muted-foreground'>请在 Chrome 打开的页面确认。</p>}
      <InlineFeedback feedback={feedback ?? test.feedback} />
      {!currentAccess && !feedback && !test.feedback && <FieldDescription>完成登录验证或在登录后手动确认，即可配置业务工具。</FieldDescription>}
    </form>
  )
}

function ToolForm({ platform, tool, onSave }: {
  platform: Platform; tool?: DataTool; onSave: (value: DataTool) => void
}) {
  const [form, setForm] = useState(tool ?? { ...newTool, platform_id: platform.id })
  const [headers, setHeaders] = useState(JSON.stringify(form.headers, null, 2))
  const [body, setBody] = useState(form.body ? JSON.stringify(form.body, null, 2) : '')
  const [parameters, setParameters] = useState(form.parameters.join('\n'))
  const [fields, setFields] = useState(form.fields.join('\n'))
  const [feedback, setFeedback] = useState<Feedback>()
  const test = useSetup()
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
    if (new URL(form.url).origin !== new URL(platform.login_url).origin) throw new Error('业务接口地址必须与登录页同源')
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
    } catch (error) { setFeedback({ error: true, message: errorText(error) }) }
  }

  function runTest(transform: boolean) {
    setFeedback(undefined)
    try {
      const value = definition()
      void test.run(platform, { ...value, id: value.id || 'preview', name: value.name || '接口测试',
        description: value.description || '测试业务接口' }, transform)
    }
    catch (error) { setFeedback({ error: true, message: errorText(error) }) }
  }

  return (
    <form className='grid gap-4' onSubmit={save}>
      <div className='grid gap-4 sm:grid-cols-2'>
        <Field><FieldLabel htmlFor='data-tool-name'>工具名称</FieldLabel>
          <Input id='data-tool-name' required maxLength={120} value={form.name} onChange={(event) => patch({ name: event.target.value })} /></Field>
        <Field><FieldLabel htmlFor='data-tool-id'>工具标识</FieldLabel>
          <Input id='data-tool-id' required readOnly={!!tool} pattern={identifierPattern}
            value={form.id} onChange={(event) => patch({ id: event.target.value })} /></Field>
        <Field><FieldLabel htmlFor='data-tool-method'>请求方式</FieldLabel>
          <Select value={form.method} onValueChange={(value) => patch({ method: value as DataTool['method'] })}>
            <SelectTrigger id='data-tool-method'><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value='GET'>GET</SelectItem><SelectItem value='POST'>POST（JSON 查询）</SelectItem></SelectContent>
          </Select></Field>
      </div>
      <Field><FieldLabel htmlFor='data-tool-desc'>工具描述</FieldLabel>
        <Textarea id='data-tool-desc' required maxLength={600} value={form.description} onChange={(event) => patch({ description: event.target.value })} /></Field>
      <FetchImport onImport={(value) => {
        if (value.kind === 'sign-in') throw new Error('这是平台的登录提交。请在「平台接入」中打开登录页。')
        const { url, method, headers, dynamic_headers, body, dropped } = value
        test.clear()
        setFeedback(undefined)
        patch({ url, method, dynamic_headers })
        setHeaders(JSON.stringify(headers, null, 2))
        setBody(body ? JSON.stringify(body, null, 2) : '')
        return dropped.length ? '已导入请求，已跳过凭据与浏览器专用请求字段。' : '已导入请求。'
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
        <Button type='button' variant='outline' disabled={!form.url || test.testing} onClick={() => runTest(false)}>测试接口</Button>
        <Button type='button' variant='outline' disabled={!form.url || !form.script.trim() || test.testing} onClick={() => runTest(true)}>测试处理脚本</Button>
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
      <InlineFeedback feedback={feedback ?? test.feedback} />
    </form>
  )
}

export function DataExtensionConfiguration({ initial, version, starter }: { initial: Catalog; version: string; starter?: boolean }) {
  const draftKey = 'data-extension-draft:' + version
  const verificationKey = 'data-extension-platform-access'
  const patch = Number(version.split('.')[2])
  const nextPatch = patch + 1
  const nextVersion = nextPatch <= 65535 ? '1.0.' + nextPatch : null
  const [draft, setDraft] = useState<Catalog>(() => {
    try {
      const previous = starter && patch > 0 ? localStorage.getItem('data-extension-draft:1.0.' + (patch - 1)) : null
      return JSON.parse(localStorage.getItem(draftKey) ?? previous ?? 'null') as Catalog | null ?? initial
    } catch { return initial }
  })
  const [platformAccess, setPlatformAccess] = useState<Record<string, PlatformAccess>>(() => {
    try { return JSON.parse(localStorage.getItem(verificationKey) || '{}') as Record<string, PlatformAccess> }
    catch { return {} }
  })
  const [openPlatformId, setOpenPlatformId] = useState<string>()
  const [editing, setEditing] = useState<{ id?: string }>()
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>()
  const openPlatform = draft.platforms.find((platform) => platform.id === openPlatformId)
  const tools = openPlatform ? draft.tools.filter((tool) => tool.platform_id === openPlatform.id) : []

  function accessFor(platform: Platform): PlatformAccess | undefined {
    const key = accessKey(platform)
    const local = platformAccess[platform.id]
    if (local?.key === key) return local
    const published = initial.platforms.find((item) => item.id === platform.id)
    if (published && accessKey(published) === key && initial.tools.some((tool) => tool.platform_id === published.id)) {
      return { key, kind: 'published' }
    }
  }

  function saveDraft(next: Catalog, verified = platformAccess) {
    setDraft(next)
    setPlatformAccess(verified)
    setFeedback(undefined)
    try {
      localStorage.setItem(draftKey, JSON.stringify(next))
      localStorage.setItem(verificationKey, JSON.stringify(verified))
    } catch {
      setFeedback({ error: true, message: '浏览器无法暂存草稿，请在关闭前打包。' })
    }
    setEditing(undefined)
  }

  function savePlatform(value: Platform, access?: PlatformAccess) {
    if (!editing?.id && draft.platforms.some((item) => item.id === value.id)) throw new Error('平台标识已存在')
    try {
      const login = new URL(value.login_url)
      if (!['http:', 'https:'].includes(login.protocol) || login.username || login.password) throw new Error()
      const probe = probeFor(value)
      if (probe) {
        const url = new URL(probe.url)
        if (url.origin !== login.origin || url.hash || url.username || url.password) throw new Error()
      }
      if (draft.tools.some((tool) => tool.platform_id === value.id && new URL(tool.url).origin !== login.origin)) throw new Error()
    } catch { throw new Error('登录页须使用 HTTP(S)，验证和业务接口须与登录页同源。') }
    const verified = { ...platformAccess }
    if (access) verified[value.id] = access
    else delete verified[value.id]
    const platforms = editing?.id
      ? draft.platforms.map((item) => item.id === editing.id ? value : item)
      : [...draft.platforms, value]
    saveDraft({ ...draft, platforms }, verified)
  }

  function deletePlatform(id: string) {
    const verified = { ...platformAccess }
    delete verified[id]
    saveDraft({ ...draft, platforms: draft.platforms.filter((item) => item.id !== id) }, verified)
  }

  async function pack() {
    if (!nextVersion || saving) return
    const pendingPlatform = draft.platforms.find((platform) =>
      draft.tools.some((tool) => tool.platform_id === platform.id) && !accessFor(platform))
    if (pendingPlatform) {
      setFeedback({ error: true, message: '请先重新确认「' + pendingPlatform.name + '」的平台接入。' })
      return
    }
    setSaving(true)
    setFeedback(undefined)
    try {
      const blob = await packExtension(draft, nextVersion)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = 'team-agent-data-' + nextVersion + '.zip'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
      setFeedback({ message: '已打包 ' + nextVersion + '，可在工作台连接器页面上传发布。' })
    } catch (error) { setFeedback({ error: true, message: errorText(error) }) }
    finally { setSaving(false) }
  }

  function openTools(platform: Platform) {
    setOpenPlatformId(platform.id)
    setEditing(undefined)
    setFeedback(undefined)
  }

  const editedPlatform = draft.platforms.find((item) => item.id === editing?.id)
  return (
    <section className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        {openPlatform ? (
          <div className='flex items-center gap-2'>
            <Button variant='outline' size='icon-sm' aria-label='返回平台列表' onClick={() => {
              setOpenPlatformId(undefined)
              setEditing(undefined)
              setFeedback(undefined)
            }}><ArrowLeft /></Button>
            <h2 className='font-medium'>{openPlatform.name}</h2>
            <Badge variant='secondary'>{accessLabel(accessFor(openPlatform))}</Badge>
          </div>
        ) : <h2 className='font-medium'>平台接入</h2>}
        <div className='flex flex-wrap gap-2'>
          <Button variant='outline' disabled={!nextVersion || saving} onClick={() => void pack()}>
            <Download />{saving ? '正在打包…' : '打包 ' + (nextVersion ?? '新版本')}
          </Button>
          <Button onClick={() => setEditing({})}><Plus />{openPlatform ? '添加业务工具' : '添加平台'}</Button>
        </div>
      </div>
      <InlineFeedback feedback={feedback} />
      {openPlatform ? (
        <>
          <Table>
            <TableHeader><TableRow><TableHead>工具名称</TableHead><TableHead>接口</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
            <TableBody>
              {tools.map((item) => <TableRow key={item.id}>
                <TableCell>{item.name}</TableCell><TableCell className='max-w-md truncate'>{item.method} {item.url}</TableCell>
                <TableCell><div className='flex gap-2'><Button size='sm' variant='outline' onClick={() => setEditing({ id: item.id })}>配置</Button>
                  <Button size='icon-sm' variant='destructive' aria-label={'移除 ' + item.name}
                    onClick={() => saveDraft({ ...draft, tools: draft.tools.filter((tool) => tool.id !== item.id) })}><Trash2 /></Button></div></TableCell>
              </TableRow>)}
              {!tools.length && <TableRow><TableCell colSpan={3}>暂无结果</TableCell></TableRow>}
            </TableBody>
          </Table>
          {editing && <ToolForm key={editing.id ?? 'create-tool'} platform={openPlatform} tool={tools.find((item) => item.id === editing.id)}
            onSave={(value) => {
              if (!editing.id && draft.tools.some((item) => item.id === value.id)) throw new Error('工具标识已存在')
              const next = editing.id ? draft.tools.map((item) => item.id === editing.id ? value : item) : [...draft.tools, value]
              saveDraft({ ...draft, tools: next })
            }} />}
        </>
      ) : (
        <>
          <Table>
            <TableHeader><TableRow><TableHead>平台名称</TableHead><TableHead>登录地址</TableHead><TableHead>接入状态</TableHead><TableHead>工具数</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
            <TableBody>
              {draft.platforms.map((item) => {
                const access = accessFor(item)
                const count = draft.tools.filter((tool) => tool.platform_id === item.id).length
                return <TableRow key={item.id}>
                  <TableCell>{item.name}</TableCell><TableCell className='max-w-md truncate' title={item.login_url}>{item.login_url}</TableCell>
                  <TableCell><Badge variant={access ? 'secondary' : 'outline'}>{accessLabel(access)}</Badge></TableCell>
                  <TableCell>{count}</TableCell>
                  <TableCell>
                    <div className='flex gap-2'>
                      <Button size='sm' variant='outline' onClick={() => setEditing({ id: item.id })}>配置</Button>
                      <Button size='sm' variant='outline' disabled={!access} onClick={() => openTools(item)}>业务工具</Button>
                      <Button size='icon-sm' variant='destructive' aria-label={'移除 ' + item.name} disabled={count > 0}
                        onClick={() => deletePlatform(item.id)}><Trash2 /></Button>
                    </div>
                  </TableCell>
                </TableRow>
              })}
              {!draft.platforms.length && <TableRow><TableCell colSpan={5}>暂无结果</TableCell></TableRow>}
            </TableBody>
          </Table>
          {editing && <PlatformForm key={editing.id ?? 'create-platform'} platform={editedPlatform}
            access={editedPlatform && accessFor(editedPlatform)} onSave={savePlatform} />}
        </>
      )}
    </section>
  )
}
