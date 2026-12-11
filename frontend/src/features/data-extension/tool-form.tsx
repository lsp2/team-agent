import { endpointPath } from './platform-urls'
import { ChevronDown, Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Item, ItemActions, ItemContent, ItemGroup } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { DataTool, Platform } from './catalog'
import { FetchImport, InlineFeedback, errorText, useSetup, type Feedback } from './editor-controls'
import { extractQueryParameters } from './import-fetch'
import {
  extractBodyParameters, fieldRow, formId, identifierPattern, initToolDraft, maxRequestParameters, parameterNamePattern, queryRow, readToolDraft, toolDefinition,
  toolDraftKey, type FieldRow, type QueryRow, type ToolDraft,
} from './tool-draft'

const queryTypes = [
  { value: 'string', label: '文本' },
  { value: 'integer', label: '整数' },
  { value: 'number', label: '数字' },
  { value: 'boolean', label: '布尔值' },
] as const

const resultScriptExample = [
  '// 移除指定字段（使用时取消下面两行的注释）',
  '// const { debug, internalNote, ...rest } = data;',
  '// return rest;',
  '',
  '// 仅保留指定字段',
  'return { id: data.id, name: data.name };',
].join('\n')

const newRowKey = () => crypto.randomUUID()
const showValue = (value: string | null) => value === '' ? '空字符串' : '选填'

function QueryValue({ id, type, value, onChange, placeholder }: {
  id: string; type: QueryRow['type']; value: string | null; onChange: (value: string | null) => void; placeholder?: string
}) {
  if (type === 'boolean') {
    return (
      <Select value={value ?? 'unset'} onValueChange={(next) => onChange(next === 'unset' ? null : next)}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value='unset'>未设置</SelectItem>
          <SelectItem value='true'>是（true）</SelectItem>
          <SelectItem value='false'>否（false）</SelectItem>
        </SelectContent>
      </Select>
    )
  }
  return <Input id={id} value={value ?? ''} maxLength={500} placeholder={placeholder ?? showValue(value)}
    inputMode={type === 'integer' ? 'numeric' : type === 'number' ? 'decimal' : undefined}
    onChange={(event) => onChange(event.target.value || null)} />
}

function QueryItem({ row, index, isPost, onChange, onRemove }: {
  row: QueryRow; index: number; isPost: boolean; onChange: (values: Partial<QueryRow>) => void; onRemove: () => void
}) {
  const id = 'data-query-' + row.key
  return (
    <Item variant='outline' size='sm' role='listitem' className='items-start'>
      <ItemContent className='min-w-0 gap-3'>
        <div className='grid gap-3 sm:grid-cols-3'>
          <Field>
            <FieldLabel htmlFor={id + '-name'}>参数名</FieldLabel>
            <Input id={id + '-name'} value={row.name} required pattern={parameterNamePattern} maxLength={49} placeholder='例如 limit'
              onChange={(event) => onChange({ name: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor={id + '-type'}>类型</FieldLabel>
            <Select value={row.type} onValueChange={(type) => {
              const next = type as QueryRow['type']
              const validBoolean = (value: string | null) => value === 'true' || value === 'false' ? value : null
              onChange(next === 'boolean'
                ? { type: next, defaultValue: validBoolean(row.defaultValue), testValue: validBoolean(row.testValue) }
                : { type: next })
            }}>
              <SelectTrigger id={id + '-type'}><SelectValue /></SelectTrigger>
              <SelectContent>{queryTypes.map((type) => <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor={id + '-default'}>默认值</FieldLabel>
            <QueryValue id={id + '-default'} type={row.type} value={row.defaultValue} onChange={(defaultValue) => onChange({ defaultValue })} />
          </Field>
        </div>
        {(isPost || row.bodyPointer != null) && <div className='grid gap-3 sm:grid-cols-2'>
          <Field>
            <FieldLabel htmlFor={id + '-target'}>参数位置</FieldLabel>
            <Select value={row.bodyPointer == null ? 'query' : 'body'}
              onValueChange={(target) => onChange({ bodyPointer: target === 'query' ? null : '/' + row.name })}>
              <SelectTrigger id={id + '-target'}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value='query'>URL 查询参数</SelectItem>
                <SelectItem value='body' disabled={!isPost}>JSON 正文</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {row.bodyPointer != null && <Field>
            <FieldLabel htmlFor={id + '-pointer'}>JSON 路径</FieldLabel>
            <Input id={id + '-pointer'} required value={row.bodyPointer} maxLength={160}
              placeholder='/filters/status' onChange={(event) => onChange({ bodyPointer: event.target.value })} />
          </Field>}
        </div>}
        <div className='flex flex-wrap items-end gap-3'>
          <Field className='min-w-36 flex-1'>
            <FieldLabel htmlFor={id + '-description'}>参数说明</FieldLabel>
            <Input id={id + '-description'} maxLength={240} value={row.description} placeholder='例如最多返回多少条结果'
              onChange={(event) => onChange({ description: event.target.value })} />
          </Field>
          <Field orientation='horizontal' className='w-auto py-2'>
            <Checkbox id={id + '-required'} checked={row.required} onCheckedChange={(required) => onChange({ required: required === true })} />
            <FieldLabel htmlFor={id + '-required'}>必填</FieldLabel>
          </Field>
        </div>
      </ItemContent>
      <ItemActions>
        <Button type='button' size='icon-sm' variant='destructive' aria-label={'移除请求参数 ' + (row.name || (index + 1))}
          onClick={onRemove}><Trash2 /></Button>
      </ItemActions>
    </Item>
  )
}

function OutputItem({ row, index, onChange, onRemove }: {
  row: FieldRow; index: number; onChange: (values: Partial<FieldRow>) => void; onRemove: () => void
}) {
  const id = 'data-return-' + row.key
  return (
    <Item variant='outline' size='sm' role='listitem' className='items-end'>
      <ItemContent className='grid min-w-0 gap-3 sm:grid-cols-2'>
        <Field>
          <FieldLabel htmlFor={id + '-path'}>JSON 路径</FieldLabel>
          <Input id={id + '-path'} required maxLength={160} value={row.pointer} placeholder='/data/items'
            onChange={(event) => onChange({ pointer: event.target.value })} />
        </Field>
        <Field>
          <FieldLabel htmlFor={id + '-name'}>输出名称</FieldLabel>
          <Input id={id + '-name'} maxLength={80} value={row.name} placeholder='选填'
            onChange={(event) => onChange({ name: event.target.value })} />
        </Field>
      </ItemContent>
      <ItemActions>
        <Button type='button' size='icon-sm' variant='destructive' aria-label={'移除返回字段 ' + (row.pointer || (index + 1))}
          onClick={onRemove}><Trash2 /></Button>
      </ItemActions>
    </Item>
  )
}

export function ToolForm({ platform, tool, onSave }: {
  platform: Platform; tool?: DataTool; onSave: (value: DataTool) => void
}) {
  const storageKey = toolDraftKey(platform.id, tool?.id)
  const [initial] = useState(() => initToolDraft(platform.id, tool))
  const [draft, setDraft] = useState(() => readToolDraft(localStorage, storageKey, initial))
  const [feedback, setFeedback] = useState<Feedback>()
  const [draftSaved, setDraftSaved] = useState(draft !== initial)
  const [storageError, setStorageError] = useState(false)
  const [importGeneration, resetImport] = useState(0)
  const [testSettings, setTestSettings] = useState(false)
  const test = useSetup()

  function change(values: Partial<ToolDraft>) {
    const next = { ...draft, ...values }
    setDraft(next)
    setFeedback(undefined)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      setDraftSaved(true)
      setStorageError(false)
    } catch { setStorageError(true) }
  }

  function changeParameter(key: string, values: Partial<QueryRow>) {
    change({ parameters: draft.parameters.map((row) => row.key === key ? { ...row, ...values } : row) })
  }

  function reset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try {
      localStorage.removeItem(storageKey)
      setDraft(initial)
      setDraftSaved(false)
      setStorageError(false)
      setFeedback(undefined)
      test.clear()
      setTestSettings(false)
      resetImport((value) => value + 1)
    } catch { setStorageError(true) }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try { onSave(toolDefinition({ ...draft, url: endpointPath(draft.url) }, platform)) }
    catch (error) { setFeedback({ error: true, message: errorText(error) }); return }
    try { localStorage.removeItem(storageKey) }
    catch { /* The saved definition is already in the platform catalog. */ }
  }

  function runTest(transform: boolean) {
    setFeedback(undefined)
    try {
      const value = toolDefinition({ ...draft, url: endpointPath(draft.url) }, platform, true)
      void test.run(platform, { ...value, id: value.id || 'preview', name: value.name || '接口测试',
        description: value.description || '测试业务接口' }, transform)
    } catch (error) {
      if (draft.parameters.length) setTestSettings(true)
      setFeedback({ error: true, message: errorText(error) })
    }
  }

  const selectedPaths = new Set(draft.fields.map((row) => row.pointer.trim()))
  const candidates = (test.result?.fields ?? []).filter((path) => !selectedPaths.has(path))

  function addField(path?: string) {
    change({ fields: [...draft.fields, fieldRow(newRowKey(), path)] })
  }

  return (
    <form id={formId} className='grid gap-5' onSubmit={save} onReset={reset}>
      {storageError ? <InlineFeedback feedback={{ error: true, message: '浏览器暂时无法写入草稿，请保持当前抽屉打开。' }} /> :
        draftSaved && <p role='status' className='text-sm text-muted-foreground'>草稿已自动保存到当前浏览器</p>}
      <div className='grid gap-4 sm:grid-cols-2'>
        <Field>
          <FieldLabel htmlFor='data-tool-name'>工具名称</FieldLabel>
          <Input id='data-tool-name' required maxLength={120} value={draft.name} onChange={(event) => change({ name: event.target.value })} />
        </Field>
        <Field>
          <FieldLabel htmlFor='data-tool-id'>工具标识</FieldLabel>
          <Input id='data-tool-id' required readOnly={!!tool} value={draft.id} pattern={identifierPattern}
            onChange={(event) => change({ id: event.target.value })} />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor='data-tool-desc'>工具描述</FieldLabel>
        <Textarea id='data-tool-desc' required maxLength={600} value={draft.description}
          onChange={(event) => change({ description: event.target.value })} />
      </Field>
      <FetchImport key={importGeneration} onImport={(value) => {
        if (value.kind === 'sign-in') throw new Error('这是平台的登录提交。请在「平台接入」中打开登录页。')
        const query = extractQueryParameters(value.url)
        const rows = new Map(draft.parameters.filter((row) => row.name && row.bodyPointer == null).map((row) => [row.name, row]))
        const imported = query.parameters.map((parameter) => {
          const row = rows.get(parameter.name)
          if (!row) return queryRow(newRowKey(), parameter)
          const defaultValue = String(parameter.default ?? '')
          const type = row.type === 'boolean' && !['true', 'false'].includes(defaultValue) ? 'string' : row.type
          return { ...row, type, defaultValue }
        })
        const names = new Set(imported.map((row) => row.name))
        const existing = [...imported, ...draft.parameters.filter((row) => row.bodyPointer == null && !names.has(row.name))]
        const body = value.body ? extractBodyParameters(value.body, existing) : null
        const previousBody = new Map(draft.parameters.filter((row) => row.bodyPointer).map((row) => [row.bodyPointer, row]))
        const used = new Set([...existing.map(({ name }) => name), ...(body?.parameters ?? []).map(({ name }) => name)])
        const bodyRows = (body?.parameters ?? []).map((parameter) => {
          const previous = previousBody.get(parameter.body_pointer)
          if (!previous || previous.name !== parameter.name && used.has(previous.name)) {
            used.add(parameter.name)
            return queryRow(newRowKey(), parameter)
          }
          used.add(previous.name)
          return { ...previous, type: parameter.type, defaultValue: String(parameter.default ?? ''), testValue: null }
        })
        const parameters = [...existing, ...bodyRows]
        if (parameters.length > maxRequestParameters) throw new Error('请求参数最多支持 ' + maxRequestParameters + ' 项。')
        test.clear()
        change({
          url: endpointPath(query.url), method: value.method, dynamic_headers: value.dynamic_headers,
          headerText: JSON.stringify(value.headers, null, 2),
          bodyText: body ? JSON.stringify(body.template) : '',
          parameters,
        })
        return ('已导入请求，URL 参数 ' + imported.length + ' 项，正文参数 ' + bodyRows.length + ' 项。') +
          (value.dropped.some((header) => header.toLowerCase() === 'authorization')
            ? ' 原请求带有 Authorization。此扩展发送浏览器随同源请求提供的 Cookie。仅支持请求头授权的接口需要平台提供的数据接入方式。'
            : value.dropped.length ? ' 已跳过凭据与浏览器专用请求字段。' : '')
      }} />
      <div className='grid gap-4 sm:grid-cols-[9rem_minmax(0,1fr)]'>
        <Field>
          <FieldLabel htmlFor='data-tool-method'>请求方式</FieldLabel>
          <Select value={draft.method} onValueChange={(value) => change({ method: value as DataTool['method'] })}>
            <SelectTrigger id='data-tool-method'><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value='GET'>GET</SelectItem><SelectItem value='POST'>POST</SelectItem></SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor='data-tool-url'>接口路径</FieldLabel>
          <Input id='data-tool-url' required maxLength={2048} placeholder='/api/items' value={endpointPath(draft.url)} onChange={(event) => change({ url: event.target.value })} />
        </Field>
      </div>
      <div className='grid gap-4 sm:grid-cols-2'>
        <Field>
          <FieldLabel htmlFor='data-tool-headers'>固定请求头</FieldLabel>
          <Textarea id='data-tool-headers' className='font-mono' maxLength={4000} value={draft.headerText} spellCheck={false}
            onChange={(event) => change({ headerText: event.target.value })} />
        </Field>
      </div>
      <Field orientation='horizontal'>
        <Checkbox id='data-generate-client' checked={draft.dynamic_headers.includes('x-client')}
          onCheckedChange={(checked) => change({ dynamic_headers: checked ? ['x-client'] : [] })} />
        <FieldLabel htmlFor='data-generate-client'>由浏览器为每次请求生成 x-client</FieldLabel>
      </Field>
      <FieldSet>
        <FieldLegend>请求参数</FieldLegend>
        <FieldDescription>导入 POST 请求会生成正文参数。智能体按名称、类型和说明传参，未传入的可选项使用默认值。</FieldDescription>
        {draft.parameters.length > 0 && <ItemGroup className='gap-2' aria-label='请求参数'>
          {draft.parameters.map((row, index) => <QueryItem key={row.key} row={row} index={index} isPost={draft.method === 'POST'}
            onChange={(values) => changeParameter(row.key, values)}
            onRemove={() => change({ parameters: draft.parameters.filter((item) => item.key !== row.key) })} />)}
        </ItemGroup>}
        <div><Button type='button' size='sm' variant='outline' disabled={draft.parameters.length >= maxRequestParameters}
          onClick={() => change({ parameters: [...draft.parameters, queryRow(newRowKey())] })}><Plus />添加参数</Button></div>
      </FieldSet>
      <Field>
        <FieldLabel htmlFor='data-tool-script'>返回值处理脚本</FieldLabel>
        <Textarea id='data-tool-script' className='font-mono' rows={6} maxLength={8000} spellCheck={false} value={draft.script}
          onChange={(event) => change({ script: event.target.value })} placeholder={resultScriptExample} />
        <FieldDescription>选填。脚本收到 JSON 变量 data，须返回 JSON。任选一种示例即可。</FieldDescription>
      </Field>
      {draft.parameters.length > 0 && <Collapsible open={testSettings} onOpenChange={setTestSettings}>
        <CollapsibleTrigger asChild><Button type='button' variant='outline' size='sm'><ChevronDown />测试参数</Button></CollapsibleTrigger>
        <CollapsibleContent className='mt-3 grid gap-3'>
          <FieldDescription>测试值仅用于预览，不随工具发布。留空时使用该参数的默认值。</FieldDescription>
          <div className='grid gap-3 sm:grid-cols-2'>
            {draft.parameters.map((row, index) => <Field key={row.key}>
              <FieldLabel htmlFor={'data-test-' + row.key}>{row.name || '参数 ' + (index + 1)}{row.required ? '（必填）' : ''}</FieldLabel>
              <QueryValue id={'data-test-' + row.key} type={row.type} value={row.testValue}
                placeholder={row.defaultValue === null ? undefined : '默认 ' + row.defaultValue}
                onChange={(testValue) => changeParameter(row.key, { testValue })} />
            </Field>)}
          </div>
        </CollapsibleContent>
      </Collapsible>}
      <div className='flex flex-wrap gap-2'>
        <Button type='button' variant='outline' disabled={!draft.url || test.testing} onClick={() => runTest(false)}>测试接口</Button>
        <Button type='button' variant='outline' disabled={!draft.url || !draft.script.trim() || test.testing}
          onClick={() => runTest(true)}>测试处理脚本</Button>
        {test.result?.login && <Button type='button' variant='outline' onClick={() => void test.run(platform)}>打开登录页</Button>}
      </div>
      {test.testing && <p role='status' className='text-sm text-muted-foreground'>正在请求平台…</p>}
      <InlineFeedback feedback={feedback ?? test.feedback} />
      {test.result?.preview && <ScrollArea viewportClassName='max-h-48'>
        <pre className='whitespace-pre-wrap break-all text-sm'>{test.result.preview}</pre>
      </ScrollArea>}
      <FieldSet>
        <FieldLegend>返回给智能体的字段</FieldLegend>
        <FieldDescription>JSON 路径定位返回内容，输出名称可选。填写后智能体会用该名称接收字段。</FieldDescription>
        {draft.fields.length > 0 && <ItemGroup className='gap-2' aria-label='返回字段'>
          {draft.fields.map((row, index) => <OutputItem key={row.key} row={row} index={index}
            onChange={(values) => change({ fields: draft.fields.map((item) => item.key === row.key ? { ...item, ...values } : item) })}
            onRemove={() => change({ fields: draft.fields.filter((item) => item.key !== row.key) })} />)}
        </ItemGroup>}
        <div className='flex flex-wrap gap-2'>
          <Button type='button' size='sm' variant='outline' disabled={draft.fields.length >= 24}
            onClick={() => addField()}><Plus />添加字段</Button>
          {!!candidates.length && <Select value='' onValueChange={addField} disabled={draft.fields.length >= 24}>
            <SelectTrigger size='sm' aria-label='从测试结果添加返回字段'><SelectValue placeholder='从测试结果添加' /></SelectTrigger>
            <SelectContent>{candidates.map((path) => <SelectItem key={path} value={path}>{path}</SelectItem>)}</SelectContent>
          </Select>}
        </div>
      </FieldSet>
    </form>
  )
}
