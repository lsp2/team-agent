import { useEffect, useState, type FormEvent } from 'react'
import { parse } from 'acorn'
import { createRoot } from 'react-dom/client'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import '@/styles/index.css'
import { generateDraft, ModelSettings } from './script-model'
import { grantSite, packTools, previewTool, scriptLabels, studioRequest, type Catalog, type Script, type Tool, type Program } from './studio-api'

const sample: Program = { source: 'const result = await api.get({ keyword: args.keyword });\nreturn result;', parameters: { keyword: '查询关键词' }, endpoint: '', selector: '' }
const blank: Tool = { id: '', name: '', description: '', page_url: '', script: 'custom', program: sample }
const errorText = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试'

function ToolEditor({ tool, onSave, onClose }: { tool?: Tool; onSave: (tool: Tool) => Promise<void>; onClose: () => void }) {
  const [draft, setDraft] = useState<Tool>(tool ?? blank)
  const [task, setTask] = useState('')
  const [testArgs, setTestArgs] = useState<Record<string, string>>({})
  const [tableNumber, setTableNumber] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState('')

  function change(fields: Partial<Tool>) {
    setDraft((previous) => ({ ...previous, ...fields }))
    setPreview('')
  }

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await action() }
    catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(async () => {
      if (draft.program) {
        try { parse('async function tool(args, api, page) {\n' + draft.program.source + '\n}', { ecmaVersion: 2022 }) }
        catch (reason) { throw new Error('脚本语法错误 · ' + errorText(reason)) }
      }
      await onSave(draft)
    })
  }

  async function generate() {
    const result = await generateDraft(task.trim())
    change({ ...result, ...(tool ? { id: tool.id } : {}) })
  }

  const program = draft.program ?? sample
  const entries = Object.entries(program.parameters)
  function updateProgram(fields: Partial<Program>) { change({ program: { ...program, ...fields } }) }
  function updateParameter(index: number, name: string, description: string) {
    if (entries.some(([key], i) => key === name && i !== index)) return
    updateProgram({ parameters: Object.fromEntries(entries.map((entry, i) => i === index ? [name, description] : entry)) })
  }
  return <Sheet open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
    <SheetContent className='gap-0 sm:max-w-lg'>
      <SheetHeader className='border-b'>
        <SheetTitle>{tool ? '编辑脚本工具' : '添加脚本工具'}</SheetTitle>
        <SheetDescription>目标页地址与 Chrome 中已打开的页面须完全一致。</SheetDescription>
      </SheetHeader>
      <ScrollArea className='min-h-0 flex-1 p-4' viewportClassName='p-1.5'>
        <form id='script-editor' className='grid gap-4' onSubmit={save}>
          <Field><FieldLabel htmlFor='script-task'>工具用途</FieldLabel>
            <Textarea id='script-task' value={task} maxLength={1200} onChange={(event) => setTask(event.target.value)} />
            <div><Button type='button' variant='outline' disabled={!task.trim() || busy} onClick={() => void run(generate)}>根据需求生成脚本</Button></div>
          </Field>
          <Field><FieldLabel htmlFor='tool-id'>工具标识</FieldLabel>
            <Input id='tool-id' required pattern='[a-z][a-z0-9_]{0,27}' value={draft.id} readOnly={!!tool} onChange={(event) => change({ id: event.target.value })} />
          </Field>
          <Field><FieldLabel htmlFor='tool-name'>名称</FieldLabel>
            <Input id='tool-name' required maxLength={120} value={draft.name} onChange={(event) => change({ name: event.target.value })} />
          </Field>
          <Field><FieldLabel htmlFor='tool-description'>描述</FieldLabel>
            <Textarea id='tool-description' required maxLength={600} value={draft.description} onChange={(event) => change({ description: event.target.value })} />
          </Field>
          <Field><FieldLabel htmlFor='tool-url'>目标页面</FieldLabel>
            <Input id='tool-url' required type='url' value={draft.page_url} onChange={(event) => change({ page_url: event.target.value })} />
          </Field>
          <Field><FieldLabel htmlFor='script-entry'>脚本类型</FieldLabel>
            <Select value={draft.script} onValueChange={(script) => change({ script: script as Script, program: script === 'custom' ? sample : null })}>
              <SelectTrigger id='script-entry'><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(scriptLabels).map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          {draft.script === 'custom' && <>
            <Field><FieldLabel htmlFor='http-method'>请求方式</FieldLabel><Select value={program.method ?? 'GET'} onValueChange={(value) => updateProgram({ method: value as 'GET' | 'POST' })}>
              <SelectTrigger id='http-method'><SelectValue /></SelectTrigger><SelectContent><SelectItem value='GET'>GET</SelectItem><SelectItem value='POST'>POST</SelectItem></SelectContent></Select></Field>
            <Field><FieldLabel htmlFor='api-path'>接口路径</FieldLabel><Input id='api-path' placeholder='/api/assets' value={program.endpoint} onChange={(e) => updateProgram({ endpoint: e.target.value })} /></Field>
            <Field><FieldLabel htmlFor='page-selector'>页面元素选择器</FieldLabel><Input id='page-selector' placeholder='details.report' value={program.selector} onChange={(e) => updateProgram({ selector: e.target.value })} /></Field>
            <Field><FieldLabel>工具入参</FieldLabel>
              {entries.map(([name, description], i) => <div key={i} className='flex gap-2'>
                <Input aria-label='参数名' required pattern='[a-z][a-z0-9_]{0,27}' placeholder='参数名' value={name} onChange={(e) => updateParameter(i, e.target.value, description)} />
                <Input aria-label='参数说明' required placeholder='给智能体的说明' value={description} onChange={(e) => updateParameter(i, name, e.target.value)} />
                <Button type='button' size='sm' variant='outline' onClick={() => updateProgram({ parameters: Object.fromEntries(entries.filter((_, j) => j !== i)) })}>移除</Button>
              </div>)}
              <div><Button type='button' variant='outline' disabled={entries.length >= 16 || Object.prototype.hasOwnProperty.call(program.parameters, '')} onClick={() => updateProgram({ parameters: { ...program.parameters, '': '' } })}>添加参数</Button></div>
            </Field>
            <Field><FieldLabel htmlFor='script-source'>JavaScript</FieldLabel>
              <Textarea id='script-source' required maxLength={12000} rows={9} className='font-mono' value={program.source} onChange={(e) => updateProgram({ source: e.target.value })} />
              <p className='text-sm text-muted-foreground'>用 args 读取入参，api.get() 或 api.post() 查询接口。page.text() 读取文字，page.expand() 展开详情，page.scroll() 定位元素，page.activate() 切换页签。用 return 返回结果。</p>
            </Field>
            {entries.map(([name]) => <Field key={name}><FieldLabel htmlFor={'arg-' + name}>测试值 · {name}</FieldLabel>
              <Input id={'arg-' + name} value={testArgs[name] ?? ''} onChange={(e) => setTestArgs({ ...testArgs, [name]: e.target.value })} /></Field>)}
          </>}
          {draft.script === 'table_rows' && <Field><FieldLabel htmlFor='table-number'>测试表格序号</FieldLabel>
            <Input id='table-number' type='number' min={1} max={20} value={tableNumber} onChange={(event) => setTableNumber(Number(event.target.value))} />
          </Field>}
          <div><Button type='button' variant='outline' disabled={!draft.page_url || busy} onClick={() => void run(async () => setPreview(await previewTool(draft, tableNumber, Object.fromEntries(entries.map(([key]) => [key, testArgs[key] ?? ''])))))}>测试脚本</Button></div>
          {preview && <pre className='whitespace-pre-wrap break-all text-sm'>{preview}</pre>}
          {error && <Alert variant='destructive'><AlertDescription>{error}</AlertDescription></Alert>}
        </form>
      </ScrollArea>
      <SheetFooter className='border-t'><div className='flex justify-end'>
        <Button form='script-editor' type='submit' disabled={busy}>保存并发布</Button>
      </div></SheetFooter>
    </SheetContent>
  </Sheet>
}

function Studio() {
  const [catalog, setCatalog] = useState<Catalog>()
  const [modelOpen, setModelOpen] = useState(false)
  const [editing, setEditing] = useState<Tool | 'new'>()
  const [removing, setRemoving] = useState<Tool>()
  const [feedback, setFeedback] = useState<{ error?: boolean; text: string }>()
  const [busy, setBusy] = useState(false)

  async function refresh() {
    setBusy(true)
    setFeedback(undefined)
    try { setCatalog(await studioRequest<Catalog>('catalog')) }
    catch (reason) { setFeedback({ error: true, text: errorText(reason) }) }
    finally { setBusy(false) }
  }

  useEffect(() => { void refresh() }, [])

  async function save(tool: Tool) {
    if (!catalog) return
    if (editing === 'new' && catalog.tools.some((item) => item.id === tool.id)) throw new Error('工具标识已存在')
    const tools = editing === 'new' ? [...catalog.tools, tool] : catalog.tools.map((item) => item.id === tool.id ? tool : item)
    setCatalog(await studioRequest<Catalog>('publish', { account: catalog.account, revision: catalog.revision, tools }))
    setEditing(undefined)
    setFeedback({ text: '已发布脚本工具' })
  }

  async function remove(tool: Tool) {
    if (!catalog || busy) return
    setBusy(true)
    try {
      setCatalog(await studioRequest<Catalog>('publish', { account: catalog.account, revision: catalog.revision, tools: catalog.tools.filter((item) => item.id !== tool.id) }))
      setFeedback({ text: '已移除脚本工具' })
      setRemoving(undefined)
    } catch (reason) { setFeedback({ error: true, text: errorText(reason) }) }
    finally { setBusy(false) }
  }

  async function allow(tool: Tool) {
    try {
      const allowed = await grantSite(tool.page_url)
      setFeedback(allowed ? { text: '站点已授权。请在 Chrome 中打开对应业务页面。' } : { error: true, text: '站点尚未授权' })
    } catch (reason) { setFeedback({ error: true, text: errorText(reason) }) }
  }

  return <main className='mx-auto max-w-5xl space-y-4 p-6'>
    <header className='flex flex-wrap items-center justify-between gap-2'>
      <h1 className='text-lg font-semibold'>浏览器远程执行工具配置</h1>
      <div className='flex gap-2'>
        <Button variant='outline' disabled={busy} onClick={() => void refresh()}>刷新</Button>
        {catalog?.can_publish && <>
          <Button variant='outline' onClick={() => setModelOpen(true)}>模型设置</Button>
          <Button variant='outline' disabled={busy || !catalog.next_version} onClick={() => void packTools(catalog).catch((reason) => setFeedback({ error: true, text: errorText(reason) }))}>打包新版本</Button>
          <Button disabled={busy} onClick={() => setEditing('new')}>添加脚本工具</Button>
        </>}
      </div>
    </header>
    {feedback && <Alert variant={feedback.error ? 'destructive' : 'default'}><AlertDescription>{feedback.text}</AlertDescription></Alert>}
    {catalog && <Table>
      <TableHeader><TableRow><TableHead>工具</TableHead><TableHead>脚本</TableHead><TableHead>页面</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
      <TableBody>
        {catalog.tools.map((tool) => <TableRow key={tool.id}>
          <TableCell>{tool.name}</TableCell><TableCell>{scriptLabels[tool.script]}</TableCell>
          <TableCell className='max-w-xs truncate' title={tool.page_url}>{tool.page_url}</TableCell>
          <TableCell><div className='flex gap-2'>
            <Button size='sm' variant='outline' onClick={() => void allow(tool)}>授权站点</Button>
            {catalog.can_publish && <>
              <Button size='sm' variant='outline' disabled={busy} onClick={() => setEditing(tool)}>配置</Button>
              <Button size='sm' variant='destructive' disabled={busy} onClick={() => setRemoving(tool)}>删除</Button>
            </>}
          </div></TableCell>
        </TableRow>)}
        {!catalog.tools.length && <TableRow><TableCell colSpan={4}>暂无结果</TableCell></TableRow>}
      </TableBody>
    </Table>}
    <AlertDialog open={!!removing} onOpenChange={(open) => { if (!open && !busy) setRemoving(undefined) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除脚本工具</AlertDialogTitle>
          <AlertDialogDescription>删除后，当前租户的智能体将无法调用「{removing?.name}」。</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild><Button variant='outline' disabled={busy}>取消</Button></AlertDialogCancel>
          <Button variant='destructive' disabled={busy} onClick={() => { if (removing) void remove(removing) }}>删除</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {modelOpen && <ModelSettings close={() => setModelOpen(false)} />}
    {editing && <ToolEditor key={editing === 'new' ? 'new' : editing.id} tool={editing === 'new' ? undefined : editing} onSave={save} onClose={() => setEditing(undefined)} />}
  </main>
}

createRoot(document.getElementById('root')!).render(<Studio />)
