import { Badge } from '@/components/ui/badge'
import { useQuery } from '@tanstack/react-query'
import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { Check, Plus, Server, X } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { CapabilityCard } from './capability-card'
import { Input } from '@/components/ui/input'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { SheetFooter } from '@/components/ui/sheet'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { ResourcePicker } from './resource-picker'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { LEGACY_DELIVERY_ID, TOOLSETS } from './toolsets'
import { agentApi, AgentRequestError, type AgentDetail, type AgentInput, type Profiles, type Visibility } from './api'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export const visibilityLabels: Record<Visibility, string> = { private: '私有', team: '团队', template: '模板' }

const profileLabels: Record<keyof Profiles, string> = {
  soul: 'SOUL 性格', user: 'USER 用户级', memory: 'MEMORY 长期记忆', agents: 'AGENTS 系统级',
}
const emptyModel = { provider_id: null, provider: '', name: '', url: null, multimodal: false, long_term_memory: false }
const emptyCapabilities = { tools: [], skills: [], mcp: [], knowledge_bases: [] }
const knownToolsetIds = new Set([...TOOLSETS.map((toolset) => toolset.id), LEGACY_DELIVERY_ID])
const emptyProfiles = { soul: '', user: '', memory: '', agents: '' }
const fieldStyle = 'border-input bg-background rounded-md border px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring'

function initialInput(detail?: AgentDetail, visibility?: Visibility, copying?: boolean): AgentInput {
  return {
    name: copying ? (detail?.name ?? '').slice(0, 120) + ' 副本' : detail?.name ?? '',
    description: detail?.description ?? '',
    visibility: visibility ?? detail?.visibility ?? 'private',
    runtime: detail?.runtime ?? 'agent',
    tags: detail?.tags ?? [],
    status: visibility === 'template' || detail?.visibility === 'template' && !copying ? undefined :
      !copying && detail?.status === 'draft' ? 'draft' : 'published',
    model: detail ? {
      provider_id: detail.model.provider_id, provider: detail.model.provider, name: detail.model.name, url: detail.model.url,
      multimodal: detail.model.multimodal, long_term_memory: detail.model.long_term_memory,
    } : emptyModel,
    capabilities: detail?.capabilities ?? emptyCapabilities,
    profiles: detail?.profiles ?? emptyProfiles,
  }
}

function parseReferences(value: string) {
  return [...new Set(value.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean))]
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className='flex min-w-0 flex-col gap-1.5 text-sm font-medium'>{label}{children}</label>
}

function McpDialog({disabled, onAdd}:{disabled:boolean;onAdd:(id:string)=>void}) {
  const formId = useId()
  const [id,setId]=useState('')
  const [open,setOpen]=useState(false)
  const add=()=>{const value=id.trim(); if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)){toast.error('请输入合法 MCP 标识（字母、数字、点、下划线、冒号或连字符）');return} onAdd(value);setId('');setOpen(false);toast.success('已添加 MCP 标识')}
  return <><Dialog open={open} onOpenChange={setOpen}><DialogTrigger asChild><Button type='button' variant='outline' disabled={disabled}><Plus className='mr-1 size-4'/>添加 MCP</Button></DialogTrigger><DialogContent><DialogHeader><DialogTitle>添加 MCP 标识</DialogTitle><DialogDescription>填写已存在的 MCP 标识，本操作只保存配置。</DialogDescription></DialogHeader><form id={formId} className='grid gap-4' onSubmit={event => { event.preventDefault(); add() }}><Input autoFocus value={id} disabled={disabled} onChange={e=>setId(e.target.value)} placeholder='例如 mcp-server-name' maxLength={128} required /></form><DialogFooter><Button type='button' variant='outline' onClick={()=>setOpen(false)}>取消</Button><Button type='submit' form={formId} disabled={disabled}>添加</Button></DialogFooter></DialogContent></Dialog></>
}

export function AgentEditor({ detail, newVisibility, copying, sharing, canShare, canCreateTemplate, readOnly, busy, error, onCancel, onSave, onReload, formId }: {
  detail?: AgentDetail
  newVisibility?: Visibility
  copying?: boolean
  sharing?: boolean
  canShare: boolean
  canCreateTemplate: boolean
  readOnly?: boolean
  busy: boolean
  error: Error | null
  onCancel: () => void
  onSave: (input: AgentInput) => void
  onReload: () => void
  formId: string
}) {
  const [input, setInput] = useState(() => initialInput(detail, newVisibility, copying))
  const [tab, setTab] = useState('general')
  const providers = useQuery({
    queryKey: ['agent-model-providers'], queryFn: agentApi.modelProviders, enabled: tab === 'model', staleTime: 0,
  })
  const providerOptions = providers.data?.items ?? []
  const provider = providerOptions.find((item) => item.id === input.model.provider_id)

  const [toolsTab, setToolsTab] = useState('tools')
  const [selectedTools, setSelectedTools] = useState(() => [...new Set(input.capabilities.tools)])
  const [tags, setTags] = useState(() => input.tags.join('，'))
  const [references, setReferences] = useState(() => ({
    skills: input.capabilities.skills.join('\n'),
    mcp: input.capabilities.mcp.join('\n'), knowledge_bases: input.capabilities.knowledge_bases.join('\n'),
  }))
  const [invalid, setInvalid] = useState('')
  const conflict = error instanceof AgentRequestError && error.status === 409
  const unknownTools = [...new Set(input.capabilities.tools.filter((tool) => !knownToolsetIds.has(tool)))]

  function update<K extends keyof AgentInput>(field: K, value: AgentInput[K]) {
    setInput((current) => ({ ...current, [field]: value }))
  }

  function model<K extends keyof AgentInput['model']>(field: K, value: AgentInput['model'][K]) {
    setInput((current) => ({ ...current, model: { ...current.model, [field]: value } }))
  }

  function save(saveTemplate = false) {
    setInvalid('')
    if (!input.name.trim()) {
      setTab('general')
      setInvalid('请输入名称')
      return
    }
    const visibility = saveTemplate ? 'template' : input.visibility
    const capabilities = {
      tools: selectedTools, skills: parseReferences(references.skills),
      mcp: parseReferences(references.mcp), knowledge_bases: parseReferences(references.knowledge_bases),
    }
    onSave({
      ...input,
      visibility,
      status: visibility === 'template' || copying ? undefined : input.status,
      name: input.name.trim(),
      tags: parseReferences(tags),
      capabilities,
      model: input.model,
    })
  }

  return (
    <>
    <form id={formId} className='flex min-h-0 flex-1 flex-col' onSubmit={(event: FormEvent) => { event.preventDefault(); save() }}>
      <Tabs value={tab} onValueChange={setTab} className='flex min-h-0 flex-1 flex-col'>
        <TabsList className='mx-4 mt-4 flex h-auto shrink-0 flex-wrap justify-start self-start'>
          <TabsTrigger value='general'>基本设置</TabsTrigger>
          <TabsTrigger value='model'>模型</TabsTrigger>
          <TabsTrigger value='capabilities'>能力配置</TabsTrigger>
          <TabsTrigger value='profiles'>画像文件</TabsTrigger>
        </TabsList>

        <TabsContent value='general' className='min-h-0 data-[state=active]:flex'>
          <ScrollArea className='min-h-0 flex-1 px-4 pb-4 pr-5'>
            <fieldset disabled={readOnly || busy} className='mt-3 grid min-w-0 gap-4 sm:grid-cols-2'>
              <Field label='名称'><Input value={input.name} maxLength={128} onChange={(event) => update('name', event.target.value)} /></Field>
              <Field label='标签'><Input value={tags} onChange={(event) => setTags(event.target.value)} placeholder='用逗号分隔' /></Field>
              <div className='sm:col-span-2'>
                <Field label='描述'><textarea className={fieldStyle} rows={3} maxLength={4096} value={input.description} onChange={(event) => update('description', event.target.value)} /></Field>
              </div>
              {input.visibility === 'template' ? <Field label='可见性'><Badge variant='outline'>模板</Badge></Field> : (
                <Field label='可见性'>
                  <Select disabled={readOnly || busy || sharing || Boolean(detail && !copying && detail.visibility === 'team')}
                    value={input.status === 'draft' ? 'draft' : input.visibility}
                    onValueChange={(value) => setInput((current) => ({
                      ...current, visibility: value === 'team' ? 'team' : 'private',
                      status: value === 'draft' ? 'draft' : 'published',
                    }))}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {!copying && !sharing && (!detail || detail.status === 'draft' || detail.status === 'published' && detail.visibility === 'private') &&
                        <SelectItem value='draft'>草稿</SelectItem>}
                      <SelectItem value='private'>私有</SelectItem>
                      {(canShare && (!detail || copying || detail.status === 'draft') || input.visibility === 'team') && <SelectItem value='team'>团队</SelectItem>}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              <Field label='默认运行时'>
                <Select disabled={readOnly || busy} value={input.runtime} onValueChange={(value) => update('runtime', value as AgentInput['runtime'])}><SelectTrigger className={fieldStyle}><SelectValue/></SelectTrigger><SelectContent>
                  <SelectItem value='agent'>智能体运行时</SelectItem><SelectItem value='user'>用户运行时</SelectItem>
                </SelectContent></Select>
              </Field>
            </fieldset>
          </ScrollArea>
        </TabsContent>

        <TabsContent value='model' className='min-h-0 data-[state=active]:flex'>
          <ScrollArea className='min-h-0 flex-1 px-4 pb-4 pr-5'>
            <fieldset disabled={readOnly || busy} className='mt-3 grid min-w-0 gap-4'>
              <section aria-labelledby={formId + '-model-provider'} className='space-y-2'>
                <h3 id={formId + '-model-provider'} className='text-sm font-medium'>模型供应商</h3>
                {providers.isPending && <p role='status' className='text-sm text-muted-foreground'>正在加载供应商…</p>}
                {providers.isError && <Button variant='outline' size='sm' type='button'
                  onClick={() => void providers.refetch()}>重试加载供应商</Button>}
                {providers.isSuccess && !providerOptions.length &&
                  <p className='text-sm text-muted-foreground'>请先在平台配置的模型管理中添加供应商。</p>}
                {readOnly && <p className='text-sm text-muted-foreground'>当前为只读详情，无法更改供应商。</p>}
                {providerOptions.length > 0 && (
                  <ItemGroup aria-label='模型供应商列表' className='gap-2'>
                    {providerOptions.map((item) => {
                      const selected = item.id === input.model.provider_id
                      return (
                        <div key={item.id} role='listitem'>
                          <Item asChild size='sm' variant='outline' className='w-full flex-nowrap text-left hover:bg-accent/50 data-[selected=true]:border-primary data-[selected=true]:bg-accent disabled:cursor-default disabled:hover:bg-transparent'>
                            <button type='button' aria-pressed={selected} data-selected={selected} disabled={readOnly || busy}
                              onClick={() => update('model', { ...emptyModel, provider_id: item.id, long_term_memory: input.model.long_term_memory })}>
                              <ItemMedia variant='icon' aria-hidden='true'><Server className='size-4' /></ItemMedia>
                              <ItemContent className='min-w-0'>
                                <ItemTitle className='max-w-full break-words'>{item.display_name}</ItemTitle>
                                <ItemDescription className='break-words'>
                                  {item.default_model ? '默认 LLM · ' + item.default_model : '未设置默认 LLM'}
                                </ItemDescription>
                              </ItemContent>
                              <ItemActions className='w-4 shrink-0'>
                                {selected && <Check className='size-4 text-primary' aria-hidden='true' />}
                              </ItemActions>
                            </button>
                          </Item>
                        </div>
                      )
                    })}
                  </ItemGroup>
                )}
                {provider && !readOnly && <p role='status' className='text-xs text-muted-foreground'>已选 {provider.display_name}，保存后生效。</p>}
                {providers.isSuccess && input.model.provider_id && !provider &&
                  <p className='text-sm text-muted-foreground'>原供应商已不可用，请从列表中重新选择。</p>}
                {!input.model.provider_id && input.model.provider &&
                  <p className='text-sm text-muted-foreground'>原配置：{input.model.provider}。请选择平台供应商完成绑定。</p>}
              </section>
              <label className='flex items-center gap-2 text-sm'>
                <Switch checked={input.model.long_term_memory} disabled={readOnly || busy}
                  onCheckedChange={(value) => model('long_term_memory', value)} />长期记忆
              </label>
            </fieldset>
          </ScrollArea>
        </TabsContent>

        <TabsContent value='capabilities' className='min-h-0 data-[state=active]:flex'>
          <Tabs orientation='vertical' value={toolsTab} onValueChange={setToolsTab}
            className='mt-3 grid min-h-0 min-w-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-3 px-4 sm:grid-cols-[7rem_minmax(0,1fr)] sm:grid-rows-[minmax(0,1fr)] sm:gap-4'>
            <TabsList aria-label='能力类别' onKeyDown={(event) => event.stopPropagation()}
              className='flex h-auto w-full flex-wrap items-stretch justify-start gap-1 rounded-none border-b bg-transparent p-0 pb-2 sm:flex-col sm:self-start sm:border-b-0 sm:border-r sm:pb-0 sm:pr-2'>
              {[
                ['tools', '工具集'], ['skills', '技能'], ['mcp', 'MCP'], ['knowledge_bases', '知识库'],
              ].map(([value, label]) => (
                <TabsTrigger key={value} value={value}
                  className='justify-start rounded-md px-2.5 py-1.5 shadow-none data-[state=active]:bg-accent data-[state=active]:text-accent-foreground data-[state=active]:shadow-none sm:w-full'>
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
            <ScrollArea className='min-h-0 min-w-0 pb-4 pr-2'>
            <TabsContent value='tools' className='mt-0 space-y-3'>
              <p className='text-xs text-muted-foreground'>按智能体选择可用工具组。开启 Office 工具集后，可读取有权限的对话附件。</p>
              <div className='grid min-w-0 gap-3 sm:grid-cols-2'>
                {TOOLSETS.map((toolset) => (
                  <CapabilityCard key={toolset.id} title={toolset.name} description={toolset.description}
                    checked={selectedTools.includes(toolset.id)} disabled={readOnly || busy}
                    onCheckedChange={(checked) => setSelectedTools((current) => checked
                      ? [...new Set([...current, toolset.id])]
                      : current.filter((id) => id !== toolset.id))}>
                    <ul className='space-y-0.5 break-all font-mono text-xs text-muted-foreground'>
                      {toolset.capabilities.map((id) => <li key={id}>{id}</li>)}
                    </ul>
                  </CapabilityCard>
                ))}
              </div>
              {selectedTools.includes(LEGACY_DELIVERY_ID) && <div className='flex items-center justify-between rounded-md border border-dashed p-3 text-sm'>
                <span><span className='font-medium'>旧配置：成果交付</span><code className='ml-2 font-mono text-xs text-muted-foreground'>{LEGACY_DELIVERY_ID}</code></span>
                <Button type='button' variant='ghost' size='sm' disabled={readOnly || busy} onClick={() => setSelectedTools(current => current.filter(id => id !== LEGACY_DELIVERY_ID))}><X className='mr-1 size-4'/>移除</Button>
              </div>}
              {unknownTools.filter(id => id !== LEGACY_DELIVERY_ID).length > 0 && <div className='space-y-2 rounded-md border border-dashed p-3 text-sm'>
                <p className='font-medium'>旧 / 不可见工具</p>{unknownTools.filter(id => id !== LEGACY_DELIVERY_ID).map(id => <div key={id} className='flex justify-between gap-2'><code className='break-all'>{id}</code><Button type='button' size='sm' variant='ghost' disabled={readOnly || busy} onClick={() => setSelectedTools(current => current.filter(value => value !== id))}>移除</Button></div>)}
              </div>}
            </TabsContent>
            <TabsContent value='skills' className='mt-0'>
              <ResourcePicker kind='skills' selected={parseReferences(references.skills)} disabled={!!readOnly || busy}
                onToggle={(id, checked) => setReferences(current => ({...current, skills: (checked ? [...parseReferences(current.skills), id] : parseReferences(current.skills).filter(value => value !== id)).join('\n')}))} />
            </TabsContent>
            <TabsContent value='knowledge_bases' className='mt-0'>
              <ResourcePicker kind='knowledge_bases' selected={parseReferences(references.knowledge_bases)} disabled={!!readOnly || busy}
                onToggle={(id, checked) => setReferences(current => ({...current, knowledge_bases: (checked ? [...parseReferences(current.knowledge_bases), id] : parseReferences(current.knowledge_bases).filter(value => value !== id)).join('\n')}))} />
            </TabsContent>
            <TabsContent value='mcp' className='mt-0 space-y-3'>
              <p className='text-xs text-muted-foreground'>只保存 MCP 标识；不会创建或连接服务。</p>
              <McpDialog disabled={!!readOnly || busy} onAdd={id => setReferences(current => ({...current, mcp: [...new Set([...parseReferences(current.mcp), id])].join('\n')}))} />
              <div className='space-y-2'>{parseReferences(references.mcp).map(id => <div key={id} className='flex items-center justify-between gap-2 rounded-md border p-3 text-sm'><code className='break-all'>{id}</code><Button type='button' size='sm' variant='ghost' disabled={readOnly || busy} onClick={() => setReferences(current => ({...current, mcp: parseReferences(current.mcp).filter(value => value !== id).join('\n')}))}><X className='mr-1 size-4'/>移除</Button></div>)}{!references.mcp.trim()&&<p className='text-sm text-muted-foreground'>尚未配置 MCP 标识</p>}</div>
            </TabsContent>
            </ScrollArea>
          </Tabs>
        </TabsContent>

        <TabsContent value='profiles' className='min-h-0 data-[state=active]:flex'>
          <ScrollArea className='min-h-0 flex-1 px-4 pb-4 pr-5'>
            <fieldset disabled={readOnly || busy} className='mt-3 grid min-w-0 gap-4 sm:grid-cols-2'>
              {(Object.keys(profileLabels) as (keyof Profiles)[]).map((field) => (
                <Field key={field} label={profileLabels[field]}>
                  <textarea className={fieldStyle + ' font-mono'} rows={5} maxLength={100000} value={input.profiles[field]}
                    onChange={(event) => update('profiles', { ...input.profiles, [field]: event.target.value })} />
                </Field>
              ))}
            </fieldset>
          </ScrollArea>
        </TabsContent>
      </Tabs>

      {(error || invalid) && (
        <Alert variant='destructive' className='mx-4 mb-3 w-auto shrink-0'><AlertDescription>{invalid || error?.message}</AlertDescription></Alert>
      )}
    </form>
    <SheetFooter className='shrink-0 flex-row flex-wrap justify-end border-t'>
      {conflict && <Button type='button' variant='outline' onClick={onReload}>放弃更改并重新加载</Button>}
      <Button type='button' variant='outline' disabled={busy} onClick={onCancel}>{readOnly ? '关闭' : '取消'}</Button>
      {!readOnly && canCreateTemplate && !copying && !sharing && input.visibility !== 'template' &&
        <Button type='button' onClick={() => save(true)} variant='outline' disabled={busy || conflict}>保存为模板</Button>}
      {!readOnly && <Button type='submit' form={formId} disabled={busy || conflict}>
        {busy ? '正在保存…' : copying || sharing || input.visibility === 'team' && detail?.status !== 'published' ||
          (detail?.status === 'pending' || detail?.status === 'rejected') && input.visibility !== 'template' ? '提交申请' : '保存'}
      </Button>}
    </SheetFooter>
    </>
  )
}
