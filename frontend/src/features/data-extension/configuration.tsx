import { ArrowLeft, Download, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useRoute } from '@/lib/router'
import type { Catalog, DataRequest, Platform } from './catalog'
import { FetchImport, InlineFeedback, errorText, useSetup, type Feedback } from './editor-controls'
import { packExtension } from './studio-api'
import { formId, identifierPattern, newTool, toolDraftKey } from './tool-draft'
import { ToolForm } from './tool-form'

const newPlatform: Platform = { id: '', name: '', login_url: '', probe_url: null }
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
          <Button type='button' variant='outline' onClick={onClose}>取消</Button>
          {toolEditor && <Button type='reset' variant='outline' form={formId}>重置</Button>}
          <Button type='submit' form={formId}>保存</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

function PlatformForm({ platform, onSave }: { platform?: Platform; onSave: (value: Platform) => void }) {
  const [form, setForm] = useState(platform ?? newPlatform)
  const [feedback, setFeedback] = useState<Feedback>()
  const test = useSetup()
  const patch = (value: Partial<Platform>) => {
    setFeedback(undefined)
    setForm((previous) => ({ ...previous, ...value }))
  }
  const probe = probeFor(form)

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try { onSave(form) }
    catch (error) { setFeedback({ error: true, message: errorText(error) }) }
  }

  function openLogin() {
    setFeedback(undefined)
    void test.run(form)
  }

  function verify(request: DataRequest) {
    setFeedback(undefined)
    void test.run(form, { ...newTool, ...request, id: 'probe', name: '登录验证', platform_id: form.id },
      false, '登录验证接口请求成功。')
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
      </div>
      {test.testing && <p role='status' className='text-sm text-muted-foreground'>请在 Chrome 打开的页面确认。</p>}
      <InlineFeedback feedback={feedback ?? test.feedback} />
    </form>
  )
}

export function DataExtensionConfiguration({ initial, version, starter }: { initial: Catalog; version: string; starter?: boolean }) {
  const draftPrefix = 'data-extension-draft:1.0.'
  const patch = Number(version.split('.')[2])
  const draftKey = draftPrefix + patch
  const nextVersion = patch < 65535 ? '1.0.' + (patch + 1) : null
  const [draft, setDraft] = useState<Catalog>(() => {
    try {
      const saved = localStorage.getItem(draftKey)
      if (saved) return JSON.parse(saved) as Catalog
      if (!starter) return initial
      const previous = Object.keys(localStorage)
        .filter((key) => key.startsWith(draftPrefix))
        .map((key) => Number(key.slice(draftPrefix.length)))
        .filter((number) => Number.isInteger(number) && number >= 0 && number < patch)
        .sort((left, right) => right - left)[0]
      const fallback = Number.isInteger(previous) ? localStorage.getItem(draftPrefix + previous) : null
      return fallback ? JSON.parse(fallback) as Catalog : initial
    } catch { return initial }
  })
  const route = useRoute()
  const platformId = /^platforms\/([a-z][a-z0-9_]{0,27})\/tools$/.exec(route)?.[1]
  const openPlatform = draft.platforms.find((platform) => platform.id === platformId)
  const tools = openPlatform ? draft.tools.filter((tool) => tool.platform_id === openPlatform.id) : []
  type Editor = { route: string; id?: string }
  const editorKey = 'data-extension-active-editor'
  const [editing, selectEditor] = useState<Editor | undefined>(() => {
    try { return JSON.parse(sessionStorage.getItem(editorKey) ?? 'null') as Editor | undefined }
    catch { return undefined }
  })
  const editor = editing?.route === route ? editing : undefined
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

  function saveDraft(next: Catalog) {
    try { localStorage.setItem(draftKey, JSON.stringify(next)) }
    catch {
      setFeedback({ error: true, message: '浏览器无法保存配置，请检查扩展的存储空间。' })
      return false
    }
    setDraft(next)
    setFeedback(undefined)
    setEditing(undefined)
    return true
  }

  function savePlatform(value: Platform) {
    if (!editor?.id && draft.platforms.some((item) => item.id === value.id)) throw new Error('平台标识已存在')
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
    const platforms = editor?.id
      ? draft.platforms.map((item) => item.id === editor.id ? value : item)
      : [...draft.platforms, value]
    saveDraft({ ...draft, platforms })
  }

  async function pack() {
    if (!nextVersion || saving) return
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
          <Button variant='outline' disabled={!nextVersion || saving} onClick={() => void pack()}>
            <Download />{saving ? '正在打包…' : '打包 ' + (nextVersion ?? '新版本')}
          </Button>
          <Button onClick={() => setEditing({ route })}><Plus />{openPlatform ? '添加业务工具' : '添加平台'}</Button>
        </div>
      </div>
      <InlineFeedback feedback={feedback} />
      {openPlatform ? (
        <Table>
          <TableHeader><TableRow><TableHead>工具名称</TableHead><TableHead>接口</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
          <TableBody>
            {tools.map((item) => <TableRow key={item.id}>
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
          <TableHeader><TableRow><TableHead>平台名称</TableHead><TableHead>登录地址</TableHead><TableHead>登录验证接口</TableHead><TableHead>工具数</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
          <TableBody>
            {draft.platforms.map((item) => {
              const count = draft.tools.filter((tool) => tool.platform_id === item.id).length
              const probe = probeFor(item)
              return <TableRow key={item.id}>
                <TableCell>{item.name}</TableCell><TableCell className='max-w-md truncate' title={item.login_url}>{item.login_url}</TableCell>
                <TableCell>{probe?.method ?? '—'}</TableCell>
                <TableCell>{count}</TableCell>
                <TableCell>
                  <div className='flex gap-2'>
                    <Button size='sm' variant='outline' onClick={() => setEditing({ route, id: item.id })}>配置</Button>
                    <Button asChild size='sm' variant='outline'><a href={'#platforms/' + item.id + '/tools'}>业务工具</a></Button>
                    <Button size='icon-sm' variant='destructive' aria-label={'移除 ' + item.name} disabled={count > 0}
                      onClick={() => saveDraft({ ...draft, platforms: draft.platforms.filter((platform) => platform.id !== item.id) })}><Trash2 /></Button>
                  </div>
                </TableCell>
              </TableRow>
            })}
            {!draft.platforms.length && <TableRow><TableCell colSpan={5}>暂无结果</TableCell></TableRow>}
          </TableBody>
        </Table>
      )}
      {editor && <ConfigurationDrawer key={editor.id ?? route} toolEditor={!!openPlatform}
        title={openPlatform ? (editor.id ? '编辑业务工具' : '添加业务工具') : (editor.id ? '编辑平台' : '添加平台')}
        description={openPlatform ? openPlatform.name + '的接口与返回字段' : '配置平台的登录页和可选的验证接口。'}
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
