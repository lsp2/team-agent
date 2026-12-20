import { useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Check, FileText, Layers3, Server, Settings2, X } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { RequiredMark } from '@/components/required-mark'
import { CapabilityCard } from './capability-card'
import { Input } from '@/components/ui/input'
import { Field, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { SheetFooter } from '@/components/ui/sheet'
import { ResourcePicker } from './resource-picker'
import { AgentTagPicker } from './tag-picker'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { LEGACY_DELIVERY_ID, TOOLSETS } from './toolsets'
import { agentApi, AgentRequestError, isTemplate, type AgentDetail, type AgentInput, type Visibility } from './api'

const emptyModel = { provider_id: null, provider: '', name: '', url: null, multimodal: false, long_term_memory: false }
const emptyCapabilities = { tools: [], skills: [], mcp: [], knowledge_bases: [] }
const legacyBrowserToolset = 'browser.control'
const legacyDocumentToolset = 'documents.process'
const browserConnectorId = 'local.browser'
const knownToolsetIds = new Set([...TOOLSETS.map((toolset) => toolset.id), LEGACY_DELIVERY_ID, legacyBrowserToolset, legacyDocumentToolset])
const emptyProfiles = { agents: '' }
const agentMaxTags = 5
const agentMaxTagLength = 16
const editorSteps = [
  { id: 'general', title: '基本设置', icon: Settings2 },
  { id: 'model', title: '模型', icon: Server },
  { id: 'capabilities', title: '能力配置', icon: Layers3 },
  { id: 'profiles', title: '上下文记忆', icon: FileText },
] as const
type EditorStep = (typeof editorSteps)[number]['id']

function initialInput(detail?: AgentDetail, visibility?: Visibility, copying?: boolean): AgentInput {
  return {
    name: copying ? (detail?.name ?? '').slice(0, 120) + ' 副本' : detail?.name ?? '',
    description: detail?.description ?? '',
    visibility: visibility ?? detail?.visibility ?? 'private',
    runtime: detail?.runtime ?? 'agent',
    tags: detail?.tags ?? [],
    status: 'published',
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

export function AgentEditor({ scope, detail, newVisibility, copying, requireProvider, tagOptions, submitLabel, readOnly, busy, error, onCancel, onSave, onReload, formId }: {
  scope: string
  detail?: AgentDetail
  newVisibility?: Visibility
  copying?: boolean
  requireProvider: boolean
  tagOptions: string[]
  submitLabel?: string
  readOnly?: boolean
  busy: boolean
  error: Error | null
  onCancel: () => void
  onSave: (input: AgentInput) => void
  onReload: () => void
  formId: string
}) {
  const [input, setInput] = useState(() => initialInput(detail, newVisibility, copying))
  const [step, setStep] = useState<EditorStep>('general')
  const stepIndex = editorSteps.findIndex((item) => item.id === step)
  const providers = useQuery({
    queryKey: ['agent-model-providers'], queryFn: agentApi.modelProviders, enabled: step === 'model', staleTime: 0,
  })
  const providerOptions = providers.data?.items ?? []
  const provider = providerOptions.find((item) => item.id === input.model.provider_id)

  const [toolsTab, setToolsTab] = useState('tools')
  const [selectedTools, setSelectedTools] = useState(() => [...new Set(input.capabilities.tools
    .filter((id) => id !== legacyBrowserToolset)
    .map((id) => id === legacyDocumentToolset ? 'platform.files' : id))])
  const [selectedConnectors, setSelectedConnectors] = useState(() => [...new Set([
    ...input.capabilities.mcp,
    ...(input.capabilities.tools.includes(legacyBrowserToolset) ? [browserConnectorId] : []),
  ])])
  const localConnectors = useQuery({
    queryKey: ['agent-local-connectors', scope],
    queryFn: agentApi.localConnectors,
    enabled: step === 'capabilities' && toolsTab === 'mcp',
  })
  const [references, setReferences] = useState(() => ({
    skills: input.capabilities.skills.join('\n'),
    knowledge_bases: input.capabilities.knowledge_bases.join('\n'),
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

  function save() {
    setInvalid('')
    if (!input.name.trim()) {
      setStep('general')
      setInvalid('请输入名称')
      return
    }
    if (newVisibility && (input.tags.length > agentMaxTags || input.tags.some((tag) => Array.from(tag).length > agentMaxTagLength))) {
      setStep('general')
      setInvalid('最多选择 ' + agentMaxTags + ' 个标签，单个标签最多 ' + agentMaxTagLength + ' 个字符')
      return
    }
    if (requireProvider && !input.model.provider_id) {
      setStep('model')
      setInvalid('请选择模型供应商')
      return
    }
    const capabilities = {
      tools: selectedTools, skills: parseReferences(references.skills),
      mcp: selectedConnectors, knowledge_bases: parseReferences(references.knowledge_bases),
    }
    onSave({
      ...input,
      status: isTemplate(input.visibility) || copying ? undefined : input.status,
      name: input.name.trim(),
      capabilities,
      model: input.model,
    })
  }

  const personalScope = (value?: Visibility) => value === 'private' || value === 'private_template'
  const skillScope: Visibility = personalScope(detail?.visibility) || personalScope(input.visibility) ? 'private' : 'team'

  return (
    <>
    <form id={formId} noValidate className='flex min-h-0 flex-1 flex-col' onSubmit={(event: FormEvent) => { event.preventDefault(); save() }}>
      <nav aria-label='智能体配置步骤' className='shrink-0 px-4 pt-4 pb-2'>
        <ol className='grid grid-cols-4 gap-2'>
          {editorSteps.map((item, index) => {
            const active = step === item.id
            const labelId = formId + '-step-' + item.id
            return (
              <li key={item.id} className='relative flex min-w-0 flex-col items-center gap-2 text-center'>
                <Button type='button' variant={index <= stepIndex ? 'default' : 'outline'} size='icon'
                  className={cn('relative z-10 rounded-full', active && 'ring-2 ring-ring ring-offset-2 ring-offset-background')}
                  aria-current={active ? 'step' : undefined} aria-labelledby={labelId} onClick={() => setStep(item.id)}>
                  <item.icon aria-hidden='true' />
                </Button>
                {index < editorSteps.length - 1 && (
                  <Separator className={cn('absolute left-[calc(50%+1.25rem)] right-[calc(-50%+0.75rem)] top-[1.0625rem] rounded-full data-[orientation=horizontal]:h-0.5 data-[orientation=horizontal]:w-auto',
                    index < stepIndex ? 'bg-primary' : 'bg-muted')} />
                )}
                <span id={labelId} className={cn('text-sm font-semibold', !active && 'text-muted-foreground')}>
                  {item.title}
                </span>
              </li>
            )
          })}
        </ol>
      </nav>

      <section className='flex min-h-0 flex-1' aria-labelledby={formId + '-step-' + step}>
        {step === 'general' && (
          <ScrollArea className='min-h-0 flex-1 px-4 pb-4 pr-5' viewportClassName='p-1.5'>
            <fieldset disabled={readOnly || busy} className='mt-3 grid min-w-0 gap-4 sm:grid-cols-2'>
              <Field className='min-w-0 gap-1.5'>
                <FieldLabel htmlFor={formId + '-name'} className='gap-0'>名称<RequiredMark /></FieldLabel>
                <Input id={formId + '-name'} required value={input.name} maxLength={128}
                  onChange={(event) => update('name', event.target.value)} />
              </Field>
              <AgentTagPicker id={formId + '-tags'} options={tagOptions} value={input.tags}
                maxTags={agentMaxTags} maxTagLength={agentMaxTagLength}
                onChange={(tags) => update('tags', tags)} disabled={!!readOnly || busy} />
              <Field className='min-w-0 gap-1.5 sm:col-span-2'>
                <FieldLabel htmlFor={formId + '-description'}>描述</FieldLabel>
                <Textarea id={formId + '-description'} rows={3} maxLength={4096} value={input.description}
                  onChange={(event) => update('description', event.target.value)} />
              </Field>
            </fieldset>
          </ScrollArea>
        )}

        {step === 'model' && (
          <ScrollArea className='min-h-0 flex-1 px-4 pb-4 pr-5' viewportClassName='p-1.5'>
            <fieldset disabled={readOnly || busy} className='mt-3 grid min-w-0 gap-4'>
              <FieldSet className='min-w-0 gap-2'>
                <FieldLegend variant='label' className='mb-2'>模型供应商{requireProvider && <><RequiredMark /><span className='sr-only'>（必选）</span></>}</FieldLegend>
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
                              onClick={() => {
                                update('model', { ...emptyModel, provider_id: item.id, long_term_memory: input.model.long_term_memory })
                                setInvalid('')
                              }}>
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
              </FieldSet>
            </fieldset>
          </ScrollArea>
        )}

        {step === 'capabilities' && (
          <Tabs orientation='vertical' value={toolsTab} onValueChange={setToolsTab}
            className='mt-3 grid min-h-0 min-w-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-3 px-4 sm:grid-cols-[7rem_minmax(0,1fr)] sm:grid-rows-[minmax(0,1fr)] sm:gap-4'>
            <TabsList aria-label='能力类别' onKeyDown={(event) => event.stopPropagation()}
              className='flex h-auto w-full flex-wrap items-stretch justify-start gap-1 rounded-none border-b bg-transparent p-0 pb-2 sm:flex-col sm:self-start sm:border-b-0 sm:border-r sm:pb-0 sm:pr-2'>
              {[
                ['tools', '工具集'], ['skills', '技能'], ['mcp', '连接器'], ['knowledge_bases', '知识库'],
              ].map(([value, label]) => (
                <TabsTrigger key={value} value={value}
                  className='justify-start rounded-md px-2.5 py-1.5 shadow-none data-[state=active]:bg-accent data-[state=active]:text-accent-foreground data-[state=active]:shadow-none sm:w-full'>
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
            <ScrollArea className='min-h-0 min-w-0 pb-4 pr-2' viewportClassName='p-1.5'>
            <TabsContent value='tools' className='mt-0 space-y-3'>
              <p className='text-xs text-muted-foreground'>按智能体选择可用工具组。Office 工具集可读取和编辑有权限的对话附件。</p>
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
              <ResourcePicker kind='skills' visibility={skillScope} selected={parseReferences(references.skills)} disabled={!!readOnly || busy}
                onToggle={(id, checked) => setReferences(current => ({...current, skills: (checked ? [...parseReferences(current.skills), id] : parseReferences(current.skills).filter(value => value !== id)).join('\n')}))} />
            </TabsContent>
            <TabsContent value='knowledge_bases' className='mt-0'>
              <ResourcePicker kind='knowledge_bases' selected={parseReferences(references.knowledge_bases)} disabled={!!readOnly || busy}
                onToggle={(id, checked) => setReferences(current => ({...current, knowledge_bases: (checked ? [...parseReferences(current.knowledge_bases), id] : parseReferences(current.knowledge_bases).filter(value => value !== id)).join('\n')}))} />
            </TabsContent>
            <TabsContent value='mcp' className='mt-0 space-y-3'>
              <p className='text-xs text-muted-foreground'>启用连接器后，智能体可使用当前连接提供的工具。</p>
              {localConnectors.isPending && <p role='status' className='text-sm text-muted-foreground'>正在加载连接器…</p>}
              {localConnectors.isError && (
                <Button type='button' variant='outline' size='sm' onClick={() => void localConnectors.refetch()}>重新加载连接器</Button>
              )}
              {localConnectors.isSuccess && (
                <>
                  <div className='grid min-w-0 gap-3 sm:grid-cols-2'>
                    {localConnectors.data.items.map((connector) => (
                      <CapabilityCard key={connector.id} title={connector.name} description={connector.description}
                        checked={selectedConnectors.includes(connector.id)} disabled={readOnly || busy}
                        onCheckedChange={(checked) => setSelectedConnectors((current) => checked
                          ? [...new Set([...current, connector.id])]
                          : current.filter((id) => id !== connector.id))} />
                    ))}
                  </div>
                  {selectedConnectors.filter((id) => !localConnectors.data.items.some((item) => item.id === id)).map((id) => (
                    <div key={id} className='flex items-center justify-between gap-2 rounded-md border border-dashed p-2 text-sm'>
                      <span className='min-w-0'><Badge variant='outline'>未接入</Badge> <code className='break-all'>{id}</code></span>
                      <Button type='button' variant='ghost' size='sm' disabled={readOnly || busy}
                        onClick={() => setSelectedConnectors((current) => current.filter((value) => value !== id))}>移除</Button>
                    </div>
                  ))}
                </>
              )}
            </TabsContent>
            </ScrollArea>
          </Tabs>
        )}

        {step === 'profiles' && (
          <ScrollArea className='min-h-0 flex-1 px-4 pb-4 pr-5' viewportClassName='p-1.5'>
            <div className='mt-3 grid min-w-0 gap-4'>
              <Item variant='outline'>
                <ItemContent>
                  <ItemTitle id={formId + '-memory-label'}>长期记忆</ItemTitle>
                  <ItemDescription id={formId + '-memory-description'}>读取和记录可在后续会话中使用的经验。</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Switch aria-labelledby={formId + '-memory-label'} aria-describedby={formId + '-memory-description'}
                    checked={input.model.long_term_memory} disabled={readOnly || busy}
                    onCheckedChange={(value) => model('long_term_memory', value)} />
                </ItemActions>
              </Item>
              <Separator />
              <Field className='min-w-0 gap-1.5'>
                <FieldLabel htmlFor={formId + '-profile-agent'}>自定义画像</FieldLabel>
                <Textarea id={formId + '-profile-agent'} className='font-mono' rows={12} maxLength={100000}
                  placeholder='在此处写下该智能体必须遵守的原则、工作指导'
                  value={input.profiles.agents} disabled={readOnly || busy}
                  onChange={(event) => update('profiles', { agents: event.target.value })} />
              </Field>
            </div>
          </ScrollArea>
        )}
      </section>

      {(error || invalid) && (
        <Alert variant='destructive' className='mx-4 mb-3 w-auto shrink-0'><AlertDescription>{invalid || error?.message}</AlertDescription></Alert>
      )}
    </form>
    <SheetFooter className='shrink-0 flex-row flex-wrap justify-end border-t'>
      {conflict && <Button type='button' variant='outline' onClick={onReload}>放弃更改并重新加载</Button>}
      <Button type='button' variant='outline' disabled={busy} onClick={onCancel}>{readOnly ? '关闭' : '取消'}</Button>
      {!readOnly && <Button type='submit' form={formId} disabled={busy || conflict}>
        {busy ? '正在保存…' : submitLabel ?? (input.visibility === 'team' && detail?.status !== 'published' ||
          detail?.status === 'pending' || detail?.visibility === 'template' && detail.status === 'rejected' ? '提交申请' : '保存')}
      </Button>}
    </SheetFooter>
    </>
  )
}
