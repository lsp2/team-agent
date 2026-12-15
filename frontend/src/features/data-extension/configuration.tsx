import { TablePagination, useLocalTablePage } from '@/components/table-pagination'
import { endpointPath, platformBase, platformURL } from './platform-urls'
import { ArrowLeft, Download, Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useRoute } from '@/lib/router'
import { loginFields, type ApiLogin, type Catalog, type DataRequest, type Platform, type ProbeSuccess } from './catalog'
import { Checkbox } from '@/components/ui/checkbox'
import { FetchImport, InlineFeedback, errorText, type Feedback } from './editor-controls'
import { connectPlatform, forgetPlatformLogin, packExtension, platformStatuses, syncPrivateCatalog, workbenchCatalog, type ConnectionStatus, type StudioReply } from './studio-api'
import { PlatformConnection } from './platform-connection'
import { RemoteConfiguration } from './remote-configuration'
import { formId, identifierPattern, toolDraftKey } from './tool-draft'
import { ToolForm } from './tool-form'

const newPlatform: Platform = { id: '', name: '', login_url: '', probe_url: null }
const defaultApi: ApiLogin = { url: '', token_pointer: null, fields: [
  { name: 'username', label: '账号', required: true, secret: false },
  { name: 'password', label: '密码', required: true, secret: true },
] }
const loginFieldPattern = '[A-Za-z][A-Za-z0-9_.\\-]{0,48}'
const pointerPattern = /^(?:\/(?:[^/~\x00-\x1f]|~[01])*){1,12}$/
const statusLabels = {
  connected: '已连接', pending: '未连接', expired: '未连接', unconfigured: '未连接', unreachable: '不可达',
}
const defaultProbe: DataRequest = { url: '', method: 'GET', headers: {}, dynamic_headers: [], body: null }

function probeFor(platform: Platform) {
  return platform.probe ?? (platform.probe_url ? { ...defaultProbe, url: platform.probe_url } : null)
}

function ConfigurationDrawer({ title, description, toolEditor, onClose, children }: {
  title: string; description: string; toolEditor: boolean; onClose: () => void; children: ReactNode
}) {
  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose() }}>
      <SheetContent side='right' className={toolEditor ? 'gap-0 sm:max-w-2xl' : 'gap-0 sm:max-w-lg'}>
        <SheetHeader className='shrink-0 border-b pe-12'>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <ScrollArea className='min-h-0 flex-1 px-2.5' viewportClassName='p-1.5'>{children}</ScrollArea>
        <SheetFooter className='shrink-0 flex-row justify-end border-t'>
          {toolEditor && <Button type='reset' variant='outline' form={formId}>重置</Button>}
          <Button type='submit' form={formId}>保存</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

function PlatformForm({ platform, onSave }: { platform?: Platform; onSave: (value: Platform) => void }) {
  const [baseURL, setBaseURL] = useState(() => platform?.login_url ? new URL(platform.login_url).origin : '')
  const [form, setForm] = useState(() => {
    if (!platform) return { ...newPlatform, login_url: '/' }
    const probe = probeFor(platform)
    return { ...platform, login_url: endpointPath(platform.login_url), probe_url: null,
      probe: probe && { ...probe, url: endpointPath(probe.url) },
      api_login: platform.api_login && { ...platform.api_login, url: endpointPath(platform.api_login.url) } }
  })
  const [successPath, setSuccessPath] = useState(platform?.probe_success?.pointer ?? '')
  const [successValue, setSuccessValue] = useState(platform?.probe_success ? JSON.stringify(platform.probe_success.value) : '')
  const [feedback, setFeedback] = useState<Feedback>()
  const patch = (value: Partial<Platform>) => {
    setFeedback(undefined)
    setForm((previous) => ({ ...previous, ...value }))
  }
  const api = form.api_login
  const probe = probeFor(form)
  const needsRule = !platform || !!api
  const fields = api ? loginFields(api) : []
  const patchApi = (value: Partial<ApiLogin>) => patch({
    api_login: { ...(api ?? defaultApi), fields: api ? fields : defaultApi.fields, ...value,
      username_field: null, password_field: null, code_field: null },
  })
  function updateField(index: number, value: Partial<ReturnType<typeof loginFields>[number]>) {
    patchApi({ fields: fields.map((field, position) => position === index ? { ...field, ...value } : field) })
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try {
      let probeSuccess: ProbeSuccess | null = null
      if (needsRule || successPath || successValue) {
        if (!probe || successPath.length > 160 || !pointerPattern.test(successPath.trim())) throw new Error('请填写验证接口和有效的 JSON 路径')
        let value: unknown
        try { value = JSON.parse(successValue) }
        catch { throw new Error('请输入 JSON 标量，例如 0、true 或带引号的字符串') }
        if (typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value)) &&
            !(typeof value === 'string' && value.length <= 200)) throw new Error('验证期望值须为字符串、数字或布尔值')
        if (typeof value !== 'number' && typeof value !== 'boolean' && typeof value !== 'string') return
        probeSuccess = { pointer: successPath.trim(), value }
      }
      if (api) {
        const names = fields.map(({ name }) => name)
        if (!names.length || new Set(names).size !== names.length || names.some((name) => ['__proto__', 'prototype', 'constructor'].includes(name))) {
          throw new Error('至少填写一项登录字段，字段名不能重复或使用保留名称')
        }
        if (api.token_pointer !== null && (!pointerPattern.test(api.token_pointer) || api.token_pointer.length > 160)) {
          throw new Error('请填写有效的 Bearer 令牌 JSON 路径')
        }
      }
      const base = platformBase(baseURL.trim())
      const loginURL = platformURL(base, form.login_url.trim(), true)
      const finalProbe = probe && { ...probe, url: platformURL(base, probe.url.trim()) }
      const finalAPI = api && { ...api, url: platformURL(base, api.url.trim()) }
      if (finalAPI && finalProbe && new URL(finalAPI.url).pathname === new URL(finalProbe.url).pathname) {
        throw new Error('请使用独立的验证接口')
      }
      onSave({ ...form, login_url: loginURL, probe: finalProbe, api_login: finalAPI, probe_success: probeSuccess })
    } catch (error) { setFeedback({ error: true, message: errorText(error) }) }
  }

  return (
    <form id={formId} className='grid gap-4' onSubmit={save}>
      <div className='grid gap-4 sm:grid-cols-2'>
        <Field><FieldLabel htmlFor='data-platform-name'>平台名称</FieldLabel>
          <Input id='data-platform-name' required maxLength={120} value={form.name} onChange={(event) => patch({ name: event.target.value })} /></Field>
        <Field><FieldLabel htmlFor='data-platform-id'>平台标识</FieldLabel>
          <Input id='data-platform-id' required readOnly={!!platform} pattern={identifierPattern}
            value={form.id} onChange={(event) => patch({ id: event.target.value })} />
          <FieldDescription>小写字母开头，可包含数字和下划线。</FieldDescription></Field>
      </div>
      <Field><FieldLabel htmlFor='data-base-url'>Base URL</FieldLabel>
        <Input id='data-base-url' type='url' required placeholder='http://192.168.1.61:880' value={baseURL}
          onChange={(event) => setBaseURL(event.target.value)} />
        <FieldDescription>只填写协议、主机和端口。修改后会更新此平台的全部关联地址。</FieldDescription>
      </Field>
      <Field><FieldLabel htmlFor='data-login-url'>登录页路径</FieldLabel>
        <Input id='data-login-url' required value={form.login_url}
          onChange={(event) => patch({ login_url: event.target.value })} /></Field>
      <Field>
        <FieldLabel htmlFor='data-login-method'>登录方式</FieldLabel>
        <Select value={api ? 'api' : 'browser'} onValueChange={(value) => patch({ api_login: value === 'api' ? defaultApi : null })}>
          <SelectTrigger id='data-login-method'><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value='browser'>网页登录（Cookie）</SelectItem><SelectItem value='api'>接口登录</SelectItem></SelectContent>
        </Select>
        <FieldDescription>接口登录适用于目标平台提供的 JSON 登录接口。各用户连接时填写本平台需要的登录字段。</FieldDescription>
      </Field>
      {api && <>
        <Field><FieldLabel htmlFor='data-api-url'>登录接口路径（POST JSON）</FieldLabel>
          <Input id='data-api-url' required value={api.url} onChange={(event) => patchApi({ url: event.target.value })} />
        </Field>
        <FieldSet>
          <FieldLegend>登录字段</FieldLegend>
          {fields.map((field, index) => <div key={index} className='grid gap-2'>
            <div className='flex items-end gap-2'>
              <Field><FieldLabel htmlFor={'login-key-' + index}>请求字段名</FieldLabel>
                <Input id={'login-key-' + index} pattern={loginFieldPattern} required value={field.name}
                  onChange={(event) => updateField(index, { name: event.target.value })} /></Field>
              <Field><FieldLabel htmlFor={'login-label-' + index}>显示名称</FieldLabel>
                <Input id={'login-label-' + index} maxLength={120} required value={field.label}
                  onChange={(event) => updateField(index, { label: event.target.value })} /></Field>
              <Button type='button' variant='outline' size='icon' aria-label={'移除字段 ' + (field.label || index + 1)}
                onClick={() => patchApi({ fields: fields.filter((_, position) => position !== index) })}><Trash2 /></Button>
            </div>
            <div className='flex gap-4'>
              <Field orientation='horizontal'><Checkbox id={'login-secret-' + index} checked={field.secret}
                onCheckedChange={(checked) => updateField(index, { secret: checked === true })} />
                <FieldLabel htmlFor={'login-secret-' + index}>隐藏输入</FieldLabel></Field>
              <Field orientation='horizontal'><Checkbox id={'login-required-' + index} checked={field.required}
                onCheckedChange={(checked) => updateField(index, { required: checked === true })} />
                <FieldLabel htmlFor={'login-required-' + index}>必填</FieldLabel></Field>
              <Field orientation='horizontal'><Checkbox id={'login-once-' + index} checked={!!field.one_time}
                onCheckedChange={(checked) => updateField(index, { one_time: checked === true })} />
                <FieldLabel htmlFor={'login-once-' + index}>一次性值</FieldLabel></Field>
            </div>
          </div>)}
          <div><Button type='button' variant='outline' size='sm' disabled={fields.length >= 16}
            onClick={() => patchApi({ fields: [...fields, { name: '', label: '', secret: false, required: true }] })}><Plus />添加字段</Button></div>
        </FieldSet>
        {platform && <div><Button type='button' variant='outline' size='sm' onClick={() => {
          void forgetPlatformLogin(platform)
            .then(() => setFeedback({ message: '已清除本机保存的登录信息。' }),
              (error) => setFeedback({ message: errorText(error), error: true }))
        }}>清除本机登录信息</Button></div>}
          <Field><FieldLabel htmlFor='data-api-session'>会话类型</FieldLabel>
            <Select value={api.token_pointer !== null ? 'bearer' : 'cookie'}
              onValueChange={(value) => patchApi({ token_pointer: value === 'bearer' ? '/access_token' : null })}>
              <SelectTrigger id='data-api-session'><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value='cookie'>Cookie</SelectItem><SelectItem value='bearer'>Bearer</SelectItem></SelectContent>
            </Select>
          </Field>
        {api.token_pointer !== null && <Field><FieldLabel htmlFor='data-token-pointer'>令牌 JSON 路径</FieldLabel>
          <Input id='data-token-pointer' required maxLength={160} placeholder='/data/access_token' value={api.token_pointer}
            onChange={(event) => patchApi({ token_pointer: event.target.value })} />
          <FieldDescription>填写登录响应中令牌所在的位置。</FieldDescription>
        </Field>}
      </>}
      <Field><FieldLabel htmlFor='data-probe-url'>验证接口路径</FieldLabel>
        <Input id='data-probe-url' required={needsRule} value={probe?.url ?? ''} onChange={(event) =>
          patch({ probe_url: null, probe: event.target.value ? { ...(probe ?? defaultProbe), url: event.target.value } : null })} />
        <FieldDescription>{probe ? probe.method + ' · ' : ''}填写只有登录后才可访问的同源 JSON 查询。也可以从 Copy as fetch 导入。</FieldDescription>
      </Field>
      {(probe || needsRule) && <div className='grid gap-4 sm:grid-cols-2'>
        <Field><FieldLabel htmlFor='data-probe-path'>验证结果路径</FieldLabel>
          <Input id='data-probe-path' required={needsRule} maxLength={160} placeholder='/code' value={successPath}
            onChange={(event) => setSuccessPath(event.target.value)} /></Field>
        <Field><FieldLabel htmlFor='data-probe-value'>期望值</FieldLabel>
          <Input id='data-probe-value' required={needsRule} maxLength={210} placeholder='0' value={successValue}
            onChange={(event) => setSuccessValue(event.target.value)} />
          <FieldDescription>例如 0、true 或 &quot;success&quot;。匹配时才显示已连接。</FieldDescription>
        </Field>
      </div>}
      <FetchImport onImport={(value) => {
        if (value.kind === 'sign-in') {
          if (!baseURL) setBaseURL(value.origin)
          patchApi({ ...value.login, url: endpointPath(value.login.url) })
          return '已导入登录地址及字段名。请选择会话类型，并填写独立的验证接口。'
        }
        const { kind: _kind, dropped, ...request } = value
        if (!baseURL) setBaseURL(new URL(request.url).origin)
        patch({ probe_url: null, probe: { ...request, url: endpointPath(request.url) } })
        return dropped.length ? '已导入验证接口，已跳过凭据与浏览器专用请求字段。' : '已导入验证接口。'
      }} />
      <InlineFeedback feedback={feedback} />
    </form>
  )
}

export function DataExtensionConfiguration({ initial, local, scopeKey, version }: { initial: Catalog; local?: Catalog; scopeKey?: string; version: string; starter?: boolean }) {
  const legacyPrefix = 'data-extension-draft:1.0.'
  const [major, minor, currentPatch] = version.split('.')
  const draftPrefix = 'data-extension-draft:' + (scopeKey ?? 'unbound') + ':' + major + '.' + minor + '.'
  const patch = Number(currentPatch)
  const draftKey = draftPrefix + patch
  const nextVersion = patch < 65535 ? [major, minor, patch + 1].join('.') : null
  const [draft, setDraft] = useState<Catalog>(() => {
    try {
      const saved = localStorage.getItem(draftKey)
      if (local) return local
      if (saved) return JSON.parse(saved) as Catalog
      const previousPatch = Object.keys(localStorage)
        .filter((key) => key.startsWith(draftPrefix))
        .map((key) => Number(key.slice(draftPrefix.length)))
        .filter((number) => Number.isInteger(number) && number >= 0 && number < patch)
        .sort((left, right) => right - left)[0]
      const previousDraft = localStorage.getItem(draftPrefix + previousPatch)
      if (previousDraft) return JSON.parse(previousDraft) as Catalog
      const ownerKey = 'data-extension-legacy-owner'
      const legacyOwner = localStorage.getItem(ownerKey)
      if (!scopeKey || (legacyOwner && legacyOwner !== scopeKey)) return initial
      const previous = Object.keys(localStorage)
        .filter((key) => key.startsWith(legacyPrefix))
        .map((key) => Number(key.slice(legacyPrefix.length)))
        .filter((number) => Number.isInteger(number) && number >= 0 && (Number(minor) > 0 || number <= patch))
        .sort((left, right) => right - left)[0]
      const fallback = Number.isInteger(previous) ? localStorage.getItem(legacyPrefix + previous) : null
      if (fallback) {
        const migrated = JSON.parse(fallback) as Catalog
        localStorage.setItem(ownerKey, scopeKey)
        localStorage.setItem(draftKey, JSON.stringify(migrated))
        return migrated
      }
      return initial
    } catch { return initial }
  })
  const route = useRoute()
  const platformId = /^platforms\/([a-z][a-z0-9_]{0,27})\/tools$/.exec(route)?.[1]
  const openPlatform = draft.platforms.find((platform) => platform.id === platformId)
  const tools = openPlatform ? draft.tools.filter((tool) => tool.platform_id === openPlatform.id) : []
  const platformPage = useLocalTablePage(draft.platforms)
  const toolPage = useLocalTablePage(tools, platformId ?? '')
  type Editor = { route: string; id?: string }
  const editorKey = 'data-extension-active-editor'
  const [editing, selectEditor] = useState<Editor | undefined>(() => {
    try { return JSON.parse(sessionStorage.getItem(editorKey) ?? 'null') as Editor | undefined }
    catch { return undefined }
  })
  const editor = editing?.route === route ? editing : undefined
  const [connecting, setConnecting] = useState<{ platform: Platform; reply?: StudioReply }>()
  const [connectingId, setConnectingId] = useState<string>()
  const [statuses, setStatuses] = useState<Record<string, ConnectionStatus>>({})
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>()
  function setEditing(value: Editor | undefined) {
    selectEditor(value)
    try {
      if (value) sessionStorage.setItem(editorKey, JSON.stringify(value))
      else sessionStorage.removeItem(editorKey)
    } catch { /* The tool draft is independent from drawer navigation. */ }
  }

  useEffect(() => {
    if (editing && editing.route !== route) setEditing(undefined)
  }, [editing, route])

  const statusRequest = useRef(0)
  const platformsRef = useRef(draft.platforms)
  const [checking, setChecking] = useState(false)
  platformsRef.current = draft.platforms

  useEffect(() => {
    const revision = ++statusRequest.current
    void platformStatuses(draft.platforms).then((result) => {
      if (revision === statusRequest.current) setStatuses(result)
    }, () => undefined)
    return () => { if (revision === statusRequest.current) statusRequest.current++ }
  }, [draft.platforms])

  async function checkConnections() {
    if (checking || !draft.platforms.length) return
    const platforms = draft.platforms
    const revision = ++statusRequest.current
    setChecking(true)
    setFeedback(undefined)
    try {
      const next = await platformStatuses(platforms, true)
      if (revision === statusRequest.current && platforms === platformsRef.current) setStatuses(next)
    } catch (error) { setFeedback({ error: true, message: errorText(error) }) }
    finally { setChecking(false) }
  }

  async function startConnection(platform: Platform) {
    if (connectingId) return
    if (!statuses[platform.id]?.remembered) {
      setConnecting({ platform })
      return
    }
    setConnectingId(platform.id)
    try {
      const reply = await connectPlatform(platform, undefined, draft !== initial ? draft : undefined, undefined, scopeKey)
      if (reply.status) {
        const { status, verified, remembered } = reply
        setStatuses((current) => ({ ...current, [platform.id]: { status, verified, remembered } }))
      }
      if (reply.status !== 'connected') setConnecting({ platform, reply })
    } catch (error) {
      setConnecting({ platform, reply: { error: errorText(error) } })
    } finally {
      setConnectingId(undefined)
    }
  }

  function saveDraft(next: Catalog) {
    try { localStorage.setItem(draftKey, JSON.stringify(next)) }
    catch {
      setFeedback({ error: true, message: '浏览器无法保存配置，请检查扩展的存储空间。' })
      return false
    }
    setDraft(next)
    setFeedback(undefined)
    if (scopeKey) void syncPrivateCatalog(next, scopeKey).catch((error) => setFeedback({ error: true, message: errorText(error) }))
    setEditing(undefined)
    return true
  }

  function savePlatform(value: Platform) {
    if (!editor?.id && draft.platforms.some((item) => item.id === value.id)) throw new Error('平台标识已存在')
    const login = new URL(value.login_url)
    if (!['http:', 'https:'].includes(login.protocol) || login.username || login.password) {
      throw new Error('登录页须使用不含凭据的 HTTP(S) 地址')
    }
    for (const address of [probeFor(value)?.url, value.api_login?.url]) {
      if (!address) continue
      const url = new URL(address)
      if (!['http:', 'https:'].includes(url.protocol) || url.hash || url.username || url.password) {
        throw new Error('接口地址须使用不含凭据或片段的 HTTP(S) 地址')
      }
    }
    const platforms = editor?.id
      ? draft.platforms.map((item) => item.id === editor.id ? value : item)
      : [...draft.platforms, value]
    const tools = draft.tools.map((tool) => tool.platform_id === value.id
      ? { ...tool, url: platformURL(login.origin, endpointPath(tool.url)) }
      : tool)
    const previous = draft.platforms.find((item) => item.id === value.id)
    const addressChanged = previous && new URL(previous.login_url).origin !== login.origin
    if (saveDraft({ ...draft, platforms, tools }) && addressChanged) {
      setFeedback({ message: '已更新本机平台及所属工具的地址。重新连接平台后即可试用。' })
    }
  }

  function downloadConfig() {
    const content = JSON.stringify({ platforms: draft.platforms, tools: draft.tools }, null, 2)
    const blob = new Blob([content], { type: 'application/json' })
    if (blob.size > 512 * 1024) {
      setFeedback({ error: true, message: '工具配置超过 512 KiB，请精简定义' })
      return
    }
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = '数据接口扩展配置.json'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
  }

  async function pack() {
    if (saving) return
    setSaving(true)
    setFeedback(undefined)
    try {
      const targetVersion = scopeKey ? (await workbenchCatalog(scopeKey)).nextVersion : nextVersion
      if (!targetVersion) throw new Error('扩展版本已达到上限')
      const blob = await packExtension(draft, targetVersion)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = '数据接口扩展-' + targetVersion + '.zip'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
      setFeedback({ message: '已打包 ' + targetVersion + '，可在工作台连接器页面上传发布。' })
    } catch (error) { setFeedback({ error: true, message: errorText(error) }) }
    finally { setSaving(false) }
  }

  return (
    <section className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        {openPlatform ? (
          <div className='flex items-center gap-2'>
            <Button asChild variant='outline' size='icon-sm'>
              <a href='#platforms' aria-label='返回平台列表'><ArrowLeft /></a>
            </Button>
            <h2 className='font-medium'>{openPlatform.name} · 业务工具</h2>
          </div>
        ) : <h2 className='font-medium'>平台接入</h2>}
        <div className='flex flex-wrap gap-2'>
          {!openPlatform && <RemoteConfiguration scopeKey={scopeKey} onImported={(catalog) => {
            setDraft(catalog)
            setStatuses({})
            setEditing(undefined)
            setFeedback({ message: '已导入远程配置并保存到当前浏览器。' })
          }} />}
          {!openPlatform && <Button variant='outline' disabled={checking || !!connectingId || !!connecting || !draft.platforms.length}
            onClick={() => void checkConnections()}>{checking ? '检测中…' : '一键检测'}</Button>}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant='outline' size='icon' aria-label='下载' title='下载'><Download /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end'>
              <DropdownMenuItem disabled={(!nextVersion && !scopeKey) || saving} onSelect={() => void pack()}>
                {saving ? '正在打包…' : '打包新版本'}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={downloadConfig}>下载配置文件</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button onClick={() => setEditing({ route })}><Plus />{openPlatform ? '添加业务工具' : '添加平台'}</Button>
        </div>
      </div>
      <InlineFeedback feedback={feedback} />
      {openPlatform ? (
        <Table>
          <TableHeader><TableRow><TableHead>工具名称</TableHead><TableHead>接口</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
          <TableBody>
            {toolPage.rows.map((item) => <TableRow key={item.id}>
              <TableCell>{item.name}</TableCell><TableCell className='max-w-md truncate'>{item.method} {item.url}</TableCell>
              <TableCell><div className='flex gap-2'><Button size='sm' variant='outline' onClick={() => setEditing({ route, id: item.id })}>配置</Button>
                <Button size='icon-sm' variant='destructive' aria-label={'移除 ' + item.name}
                  onClick={() => {
                    if (saveDraft({ ...draft, tools: draft.tools.filter((tool) => tool.id !== item.id) })) {
                      localStorage.removeItem(toolDraftKey(openPlatform.id, item.id))
                    }
                  }}><Trash2 /></Button></div></TableCell>
            </TableRow>)}
            {!tools.length && <TableRow><TableCell colSpan={3}>暂无结果</TableCell></TableRow>}
          </TableBody>
        </Table>
      ) : (
        <Table>
          <TableHeader><TableRow><TableHead>平台名称</TableHead><TableHead>登录地址</TableHead><TableHead>登录方式</TableHead><TableHead>连接状态</TableHead><TableHead>工具数</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
          <TableBody>
            {platformPage.rows.map((item) => {
              const count = draft.tools.filter((tool) => tool.platform_id === item.id).length
              const status = statuses[item.id]?.status ?? (probeFor(item) ? 'pending' : 'unconfigured')
              return <TableRow key={item.id}>
                <TableCell>{item.name}</TableCell><TableCell className='max-w-md truncate' title={item.login_url}>{item.login_url}</TableCell>
                <TableCell>{item.api_login ? (item.api_login.token_pointer ? '接口 · Bearer' : '接口 · Cookie') : '网页登录'}</TableCell>
                <TableCell><Badge variant={status === 'connected' ? 'default' : status === 'unreachable' ? 'destructive' : 'outline'}
                  title={statuses[item.id]?.error}>{statusLabels[status]}</Badge></TableCell>
                <TableCell>{count}</TableCell>
                <TableCell>
                  <div className='flex gap-2'>
                    <Button size='sm' variant='outline' disabled={checking || !!connectingId} onClick={() => void startConnection(item)}>{connectingId === item.id ? '连接中…' : '连接'}</Button>
                    <Button size='sm' variant='outline' onClick={() => setEditing({ route, id: item.id })}>配置</Button>
                    <Button asChild size='sm' variant='outline'><a href={'#platforms/' + item.id + '/tools'}>业务工具</a></Button>
                    <Button size='icon-sm' variant='destructive' aria-label={'移除 ' + item.name} disabled={count > 0}
                      onClick={() => saveDraft({ ...draft, platforms: draft.platforms.filter((platform) => platform.id !== item.id) })}><Trash2 /></Button>
                  </div>
                </TableCell>
              </TableRow>
            })}
            {!draft.platforms.length && <TableRow><TableCell colSpan={6}>暂无结果</TableCell></TableRow>}
          </TableBody>
        </Table>
      )}
      <TablePagination {...(openPlatform ? toolPage.pagination : platformPage.pagination)} />
      {connecting && <PlatformConnection scopeKey={scopeKey} platform={connecting.platform} status={statuses[connecting.platform.id]} initialReply={connecting.reply} catalog={draft !== initial ? draft : undefined}
        onStatus={(status) => setStatuses((current) => ({ ...current, [connecting.platform.id]: status }))}
        onClose={() => setConnecting(undefined)} />}
      {editor && <ConfigurationDrawer key={editor.id ?? route} toolEditor={!!openPlatform}
        title={openPlatform ? (editor.id ? '编辑业务工具' : '添加业务工具') : (editor.id ? '编辑平台' : '添加平台')}
        description={openPlatform ? openPlatform.name + '的接口与返回字段' : '配置登录方式和验证规则。保存后可在平台列表连接。'}
        onClose={() => setEditing(undefined)}>
        {openPlatform ? <ToolForm platform={openPlatform} tool={tools.find((item) => item.id === editor.id)}
          onSave={(value) => {
            if (!editor.id && draft.tools.some((item) => item.id === value.id)) throw new Error('工具标识已存在')
            const next = editor.id ? draft.tools.map((item) => item.id === editor.id ? value : item) : [...draft.tools, value]
            if (!saveDraft({ ...draft, tools: next })) throw new Error('无法保存配置，当前内容仍保留在抽屉中。')
          }} /> : <PlatformForm platform={draft.platforms.find((item) => item.id === editor.id)} onSave={savePlatform} />}
      </ConfigurationDrawer>}
    </section>
  )
}
