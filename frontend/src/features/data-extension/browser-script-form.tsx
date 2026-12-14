import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { BrowserScriptId, DataTool, Platform, QueryParameter } from './catalog'
import { errorText, InlineFeedback, type Feedback, useSetup } from './editor-controls'
import { endpointPath, platformURL } from './platform-urls'
import { formId, identifierPattern, newTool } from './tool-draft'
import { draftBrowserScript } from './studio-api'

const scripts = {
  page_headings: { label: '页面标题与章节', outputs: ['title', 'headings'] },
  table_rows: { label: '读取可见表格', outputs: ['columns', 'rows', 'truncated'] },
} as const

export function BrowserScriptForm({ platform, tool, scopeKey, onSave }: {
  platform: Platform; tool?: DataTool; scopeKey?: string; onSave: (value: DataTool) => void
}) {
  const [scriptId, setScriptId] = useState<BrowserScriptId>(tool?.browser_script ?? 'page_headings')
  const [id, setId] = useState(tool?.id ?? '')
  const [name, setName] = useState(tool?.name ?? '')
  const [description, setDescription] = useState(tool?.description ?? '')
  const [path, setPath] = useState(tool ? endpointPath(tool.url) : '')
  const [tableNumber, setTableNumber] = useState('1')
  const [feedback, setFeedback] = useState<Feedback>()
  const [task, setTask] = useState('')
  const [generating, setGenerating] = useState(false)
  const test = useSetup()

  function definition(preview: boolean): DataTool {
    const address = platformURL(new URL(platform.login_url).origin, path.trim(), true)
    const parameters: QueryParameter[] = scriptId === 'table_rows' ? [{
      name: 'table_number', type: 'integer', description: '页面上可见表格的序号，1 至 20，从 1 开始。',
      required: true, ...(preview ? { default: Number(tableNumber) } : {}),
    }] : []
    return {
      ...newTool, id: preview ? 'preview' : id.trim(), platform_id: platform.id,
      name: name.trim() || (preview ? '脚本预览' : ''), description: description.trim(), url: address,
      browser_script: scriptId, parameters, fields: scripts[scriptId].outputs.map((key) => ({ pointer: '/' + key, name: key })),
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try { onSave(definition(false)) }
    catch (error) { setFeedback({ error: true, message: errorText(error) }) }
  }

  function preview() {
    setFeedback(undefined)
    try { void test.run(platform, definition(true), false, '脚本测试通过') }
    catch (error) { setFeedback({ error: true, message: errorText(error) }) }
  }

  async function generate() {
    if (generating || !task.trim()) return
    setGenerating(true)
    setFeedback(undefined)
    try {
      const draft = await draftBrowserScript(scopeKey, task.trim())
      if (!tool) setId(draft.id)
      setName(draft.name)
      setDescription(draft.description)
      setScriptId(draft.browser_script)
      test.clear()
    } catch (error) {
      setFeedback({ error: true, message: errorText(error) })
    } finally {
      setGenerating(false)
    }
  }

  return (
    <form id={formId} className='grid gap-4' onSubmit={save}>
      {!tool && <Field>
        <FieldLabel htmlFor='script-tool-task'>工具用途</FieldLabel>
        <Textarea id='script-tool-task' value={task} maxLength={1200} placeholder='例如从资产页面读取可见资产表格' onChange={(event) => setTask(event.target.value)} />
        <div><Button type='button' variant='outline' disabled={generating || !task.trim()} onClick={() => void generate()}>
          {generating ? '正在生成…' : '生成工具草稿'}
        </Button></div>
      </Field>}
      <div className='grid gap-4 sm:grid-cols-2'>
        <Field>
          <FieldLabel htmlFor='script-tool-name'>工具名称</FieldLabel>
          <Input id='script-tool-name' value={name} required maxLength={120} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor='script-tool-id'>工具标识</FieldLabel>
          <Input id='script-tool-id' value={id} required readOnly={!!tool} pattern={identifierPattern} onChange={(event) => setId(event.target.value)} />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor='script-tool-description'>工具描述</FieldLabel>
        <Textarea id='script-tool-description' value={description} required maxLength={600} onChange={(event) => setDescription(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor='script-tool-page'>目标页面路径</FieldLabel>
        <Input id='script-tool-page' value={path} required maxLength={2048} placeholder='/assets 或 /#/assets' onChange={(event) => { setPath(event.target.value); test.clear() }} />
        <FieldDescription>与平台地址拼接后，须与 Chrome 中已打开的目标页一致。</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor='script-tool-entry'>脚本</FieldLabel>
        <Select value={scriptId} onValueChange={(value) => { setScriptId(value as BrowserScriptId); test.clear() }}>
          <SelectTrigger id='script-tool-entry'><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(scripts).map(([key, script]) => <SelectItem key={key} value={key}>{script.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <FieldDescription>返回字段为 {scripts[scriptId].outputs.join('、')}。</FieldDescription>
      </Field>
      {scriptId === 'table_rows' && <Field>
        <FieldLabel htmlFor='script-tool-test-index'>测试表格序号</FieldLabel>
        <Input id='script-tool-test-index' type='number' min={1} max={20} value={tableNumber} onChange={(event) => setTableNumber(event.target.value)} />
      </Field>}
      <div>
        <Button type='button' variant='outline' disabled={!path || test.testing} onClick={preview}>{test.testing ? '正在测试…' : '测试脚本'}</Button>
      </div>
      <InlineFeedback feedback={feedback ?? test.feedback} />
      {test.result?.preview && <ScrollArea viewportClassName='max-h-48'>
        <pre className='whitespace-pre-wrap break-all text-sm'>{test.result.preview}</pre>
      </ScrollArea>}
    </form>
  )
}
