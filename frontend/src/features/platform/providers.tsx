import { TablePagination, useLocalTablePage } from '@/components/table-pagination'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { StatusBadge } from '@/components/status-badge'
import { ScopeBadge } from '@/components/scope-badge'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, LayoutTemplate, Plus } from 'lucide-react'
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { ResourceCreator } from '@/components/username-avatar'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Item, ItemContent, ItemDescription, ItemFooter, ItemGroup, ItemHeader, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { isTemplate, publicationLabels, publicationTones, type AgentSummary } from '@/features/agents/api'
import { visibilityGroup } from '@/features/agents/list-filters'
import { platformRequest } from './api'

type Model = {
  name: string
  display_name: string
  kind: 'llm' | 'embedding'
  context_window: number | null
  multimodal: boolean
  enabled_by_default: boolean
  reasoning_display: 'auto' | 'full' | 'summary'
}
type ProviderInput = { provider: string; display_name: string; url: string; models: Model[]; api_key?: string | null }
type Provider = Omit<ProviderInput, 'api_key'> & {
  id: string
  version: number
  api_key_configured: boolean
  changes: { action: 'created' | 'edited' | 'synced'; actor: string; at: string }[]
  agents: Pick<AgentSummary, 'id' | 'name' | 'description' | 'visibility' | 'status' | 'runtime' | 'tags' | 'creator' | 'creator_username'>[]
}
type Editor = { kind: 'provider'; provider?: Provider } |
  { kind: 'model'; provider: Provider; index?: number }
type Removal = { provider: Provider; index?: number }
type Operation =
  | { action: 'save'; provider?: Provider; input: ProviderInput }
  | { action: 'remove' | 'sync' | 'test'; provider: Provider }

const path = '/platform/providers'
const changeLabels = { created: '创建', edited: '编辑', synced: '同步' }

function providerInput(provider: Provider): ProviderInput {
  return { provider: provider.provider, display_name: provider.display_name, url: provider.url, models: provider.models }
}

export function ModelProviders({ scope, canWrite }: { scope: string; canWrite: boolean }) {
  const client = useQueryClient()
  const key = ['platform-providers', scope]
  const listing = useQuery({ queryKey: key, queryFn: () => platformRequest<{ items: Provider[] }>(path) })
  const [active, setActive] = useState<string>()
  const [editor, setEditor] = useState<Editor>()
  const [removal, setRemoval] = useState<Removal>()
  const providers = listing.data?.items ?? []
  const selected = providers.find((item) => item.id === active) ?? providers[0]

  const mutation = useMutation({
    gcTime: 0,
    mutationFn: async (operation: Operation) => {
      const { action, provider } = operation
      if (action === 'save') {
        if (!provider) return platformRequest<Provider>(path, 'POST', operation.input)
        return platformRequest<Provider>(path + '/' + provider.id, 'PUT', { ...operation.input, version: provider.version })
      }
      const target = path + '/' + operation.provider.id
      if (action === 'remove') return platformRequest<undefined>(target + '?version=' + operation.provider.version, 'DELETE')
      if (action === 'test') {
        await platformRequest<{ status: 'ok' }>(target + '/test', 'POST')
        return
      }
      return platformRequest<Provider>(target + '/sync', 'POST')
    },
    onSuccess: (result, operation) => {
      if (operation.action === 'test') return
      if (result) {
        setActive(result.id)
        client.setQueryData<{ items: Provider[] }>(key, (previous) => {
          const items = previous?.items ?? []
          return { items: items.some((item) => item.id === result.id)
            ? items.map((item) => item.id === result.id ? result : item)
            : [...items, result] }
        })
      }
      if (operation.action === 'remove') {
        client.setQueryData<{ items: Provider[] }>(key, (previous) => ({
          items: (previous?.items ?? []).filter((item) => item.id !== operation.provider.id),
        }))
      }
      void client.invalidateQueries({ queryKey: key })
      void client.invalidateQueries({ queryKey: ['agent-model-providers'] })
    },
  })

  function choose(provider: Provider) {
    setActive(provider.id)
  }

  async function runProviderAction(action: 'test' | 'sync', provider: Provider) {
    try {
      await mutation.mutateAsync({ action, provider })
      toast.success(action === 'test' ? '连接测试通过' : '模型列表已同步')
    } catch (error) {
      toast.error(action === 'test' ? '连接测试失败' : '模型同步失败', {
        description: error instanceof Error ? error.message : undefined,
      })
    }
  }

  async function saveProvider(input: ProviderInput, provider?: Provider) {
    await mutation.mutateAsync({ action: 'save', provider, input })
    setEditor(undefined)
    toast.success(provider ? '供应商配置已保存' : '已新增供应商')
  }

  async function saveModel(model: Model, provider: Provider, index?: number) {
    const current = model.kind === 'llm' && model.enabled_by_default
      ? provider.models.map((item) => item.kind === 'llm' && item.enabled_by_default ? { ...item, enabled_by_default: false } : item)
      : provider.models
    const models = index === undefined ? [...current, model]
      : current.map((item, position) => position === index ? model : item)
    await mutation.mutateAsync({ action: 'save', provider, input: { ...providerInput(provider), models } })
    setEditor(undefined)
    toast.success(index === undefined ? '已新增模型' : '模型配置已保存')
  }

  async function remove({ provider, index }: Removal) {
    if (index === undefined) {
      await mutation.mutateAsync({ action: 'remove', provider })
    } else {
      const models = provider.models.filter((_, position) => position !== index)
      await mutation.mutateAsync({ action: 'save', provider, input: { ...providerInput(provider), models } })
    }
    toast.success(index === undefined ? '已删除供应商' : '已删除模型')
  }

  const busy = mutation.isPending

  return (
    <section aria-label='模型管理' className='grid min-w-0 grid-cols-[minmax(0,1fr)] divide-y rounded-lg border bg-background md:grid-cols-[13rem_minmax(0,1fr)] md:divide-x md:divide-y-0 lg:grid-cols-[15rem_minmax(0,1fr)]'>
      <aside aria-labelledby='providers-title' className='min-w-0 p-3'>
        <div className='mb-3 flex items-center justify-between gap-2 px-1'>
          <h2 id='providers-title' className='text-sm font-semibold'>供应商</h2>
          {canWrite && <Button variant='outline' size='sm' disabled={busy} onClick={() => setEditor({ kind: 'provider' })}>
            <Plus aria-hidden='true' />新增
          </Button>}
        </div>
        {listing.isPending && <p role='status' className='px-1 text-sm text-muted-foreground'>正在加载供应商…</p>}
        {listing.isError && <Button variant='outline' size='sm' onClick={() => void listing.refetch()}>重试加载供应商</Button>}
        <ScrollArea viewportClassName='!h-auto max-h-[55vh]'>
          <ul className='space-y-1' aria-label='供应商列表'>
            {providers.map((provider) => (
              <li key={provider.id}>
                <Button variant={selected?.id === provider.id ? 'secondary' : 'ghost'} aria-pressed={selected?.id === provider.id}
                  className='h-auto min-h-10 w-full justify-start px-3 py-2 text-left' disabled={busy} onClick={() => choose(provider)}>
                  <span className='grid min-w-0 gap-0.5'>
                    <span className='truncate'>{provider.display_name}</span>
                    <span className='truncate text-xs font-normal text-muted-foreground'>{provider.provider}</span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </ScrollArea>
        {listing.isSuccess && !providers.length && <p className='px-1 text-sm text-muted-foreground'>暂无供应商</p>}
      </aside>
      <div className='min-w-0 p-4 sm:p-5'>
        {selected ? (
          <div className='space-y-5'>
            <div className='flex flex-wrap items-center justify-between gap-3'>
              <h2 className='min-w-0 break-words text-lg font-semibold'>{selected.display_name}</h2>
              {canWrite && <div className='flex flex-wrap gap-2'>
                <Button variant='outline' size='sm' disabled={busy} onClick={() => void runProviderAction('test', selected)}>
                  {busy && mutation.variables?.action === 'test' ? '正在测试…' : '测试连接'}
                </Button>
                <Button variant='outline' size='sm' disabled={busy} onClick={() => setEditor({ kind: 'provider', provider: selected })}>编辑供应商</Button>
                <Button variant='destructive' size='sm' disabled={busy} onClick={() => setRemoval({ provider: selected })}>删除供应商</Button>
              </div>}
            </div>
            <dl className='grid gap-3 rounded-md border px-3 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]'>
              <div className='min-w-0'><dt className='text-xs text-muted-foreground'>供应商标识</dt><dd className='mt-1 break-all'>{selected.provider}</dd></div>
              <div className='min-w-0'><dt className='text-xs text-muted-foreground'>服务 URL</dt><dd className='mt-1 break-all'>{selected.url}</dd></div>
              <div><dt className='text-xs text-muted-foreground'>API Key</dt><dd className='mt-1'><Badge variant='outline'>{selected.api_key_configured ? '已配置' : '未配置'}</Badge></dd></div>
            </dl>
            <section className='space-y-3'>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <h3 className='text-sm font-semibold'>LLM 模型</h3>
                {canWrite && <div className='flex flex-wrap gap-2'>
                  <Button variant='outline' size='sm' disabled={busy} onClick={() => void runProviderAction('sync', selected)}>
                    {busy && mutation.variables?.action === 'sync' ? '正在同步…' : '读取并同步'}
                  </Button>
                  <Button size='sm' disabled={busy} onClick={() => setEditor({ kind: 'model', provider: selected })}>
                    <Plus aria-hidden='true' />新增模型
                  </Button>
                </div>}
              </div>
              <ModelTable key={selected.id} models={selected.models} editable={canWrite} busy={busy} refreshing={listing.isFetching}
                refresh={() => void listing.refetch()}
                edit={(index) => setEditor({ kind: 'model', provider: selected, index })}
                remove={(index) => setRemoval({ provider: selected, index })} />
            </section>
            <div className='grid gap-4 border-t pt-4 sm:grid-cols-2'>
              <section className='min-w-0'>
                <h3 className='text-sm font-semibold'>接入情况</h3>
                {selected.agents.length ? (
                  <ScrollArea className='-mx-1.5 mt-0.5' viewportClassName='!h-auto max-h-80 p-1.5 [&>div]:!block'>
                    <ItemGroup className='gap-2' aria-label='接入情况'>
                      {selected.agents.map((agent) => {
                        const template = isTemplate(agent.visibility)
                        const Icon = template ? LayoutTemplate : Bot
                        return <Item key={agent.id} role='listitem' size='sm' variant='outline' className='gap-2 px-3 py-2'>
                          <ItemHeader className='min-w-0'>
                            <ItemMedia variant='icon' aria-hidden='true'><Icon /></ItemMedia>
                            <ItemContent className='min-w-0 gap-0.5'>
                              <ItemTitle className='block w-full break-words'>{agent.name}</ItemTitle>
                              {agent.description && <ItemDescription className='break-words leading-snug' title={agent.description}>{agent.description}</ItemDescription>}
                            </ItemContent>
                          </ItemHeader>
                          <ItemFooter className='min-w-0 flex-col items-start gap-1'>
                            <div className='flex flex-wrap items-center gap-x-2 gap-y-1'>
                              <ScopeBadge scope={visibilityGroup(agent.visibility)} />
                              {template && <Badge variant='outline'>模板</Badge>}
                              {agent.status && <StatusBadge tone={publicationTones[agent.status]}>{publicationLabels[agent.status]}</StatusBadge>}
                              <ResourceCreator user={agent.creator} username={agent.creator_username} />
                            </div>
                            {agent.tags.length > 0 && <div className='flex flex-wrap items-center gap-1'>
                              {agent.tags.slice(0, 3).map((tag) => <Badge key={tag} variant='outline' className='max-w-full truncate'>{tag}</Badge>)}
                              {agent.tags.length > 3 && <span className='text-xs text-muted-foreground' title={agent.tags.slice(3).join('、')}>+{agent.tags.length - 3}</span>}
                            </div>}
                          </ItemFooter>
                        </Item>
                      })}
                    </ItemGroup>
                  </ScrollArea>
                ) : <p className='mt-2 text-sm text-muted-foreground'>暂无接入记录</p>}
              </section>
              <section className='min-w-0'>
                <h3 className='text-sm font-semibold'>最近变更</h3>
                <ScrollArea className='-mx-1.5 mt-0.5' viewportClassName='!h-auto max-h-80 p-1.5 [&>div]:!block'>
                  <ul className='space-y-1 text-sm leading-snug text-muted-foreground'>
                    {selected.changes.map((change, index) => (
                      <li key={change.at + '-' + index} className='break-words'>{changeLabels[change.action]} · {change.actor} · {new Date(change.at).toLocaleString()}</li>
                    ))}
                  </ul>
                </ScrollArea>
              </section>
            </div>
          </div>
        ) : (
          <p className='py-8 text-center text-sm text-muted-foreground'>
            {listing.isPending ? '正在加载详情…' : listing.isError ? '暂时无法读取供应商详情' : '添加供应商后可在此配置服务和模型'}
          </p>
        )}
      </div>
      {editor?.kind === 'provider' && <ProviderEditor provider={editor.provider}
        close={() => setEditor(undefined)} save={saveProvider} />}
      {editor?.kind === 'model' && <ModelEditor editor={editor}
        close={() => setEditor(undefined)} save={saveModel} />}
      {removal && <DeleteConfirmation title={removal.index === undefined ? '删除供应商' : '删除模型'}
        name={removal.index === undefined ? removal.provider.display_name : removal.provider.models[removal.index].display_name}
        consequence={removal.index === undefined ? '该供应商的模型配置也将删除。' : undefined}
        close={() => setRemoval(undefined)} remove={() => remove(removal)} />}
    </section>
  )
}

function ModelTable({ models, editable, busy, refreshing, refresh, edit, remove }: {
  models: Model[]; editable: boolean; busy: boolean; refreshing: boolean
  refresh: () => void
  edit: (index: number) => void; remove: (index: number) => void
}) {
  const [modality, setModality] = useState('all')
  const [defaultEnabled, setDefaultEnabled] = useState('all')
  const rows = models.map((model, index) => ({ model, index })).filter(({ model }) =>
    model.kind === 'llm' &&
    (modality === 'all' || model.multimodal === (modality === 'multi')) &&
    (defaultEnabled === 'all' || model.enabled_by_default === (defaultEnabled === 'enabled'))
  )
  const page = useLocalTablePage(rows, modality + ':' + defaultEnabled)
  return (
    <div className='grid gap-3'>
      <div className='flex flex-wrap items-center gap-2'>
        <TableFilter label='模型能力' allLabel='全部能力' options={{ multi: '多模态', text: '文本' }} value={modality} onChange={setModality} />
        <TableFilter label='模型默认状态' allLabel='全部默认状态' options={{ enabled: '默认启用', disabled: '未默认启用' }} value={defaultEnabled} onChange={setDefaultEnabled} />
        <TableRefresh busy={refreshing || busy} refresh={refresh} />
      </div>
      {rows.length ? <Table aria-label='LLM 模型'>
      <TableHeader><TableRow>
        <TableHead>显示名称</TableHead><TableHead>模型标识</TableHead><TableHead>上下文窗口</TableHead><TableHead>配置</TableHead>
        {editable && <TableHead className='text-right'>操作</TableHead>}
      </TableRow></TableHeader>
      <TableBody>{page.rows.map(({ model, index }) => (
        <TableRow key={model.name}>
          <TableCell className='min-w-24 break-all font-medium'>{model.display_name}</TableCell>
          <TableCell className='min-w-24 break-all'>{model.name}</TableCell>
          <TableCell>{model.context_window?.toLocaleString() ?? '—'}</TableCell>
          <TableCell><div className='flex flex-wrap gap-1'>
            {model.multimodal && <Badge variant='outline'>多模态</Badge>}
            {model.enabled_by_default && <StatusBadge tone='success'>默认启用</StatusBadge>}
            {!model.multimodal && !model.enabled_by_default && '—'}
          </div></TableCell>
          {editable && <TableCell className='text-right'><div className='flex justify-end gap-1'>
            <Button size='sm' variant='outline' disabled={busy} aria-label={'编辑 ' + model.display_name} onClick={() => edit(index)}>编辑</Button>
            <Button size='sm' variant='destructive' disabled={busy} aria-label={'删除 ' + model.display_name} onClick={() => remove(index)}>删除</Button>
          </div></TableCell>}
        </TableRow>
      ))}</TableBody>
    </Table> : <p className='rounded-md border px-3 py-6 text-center text-sm text-muted-foreground'>当前筛选下暂无 LLM 模型</p>}
      <TablePagination {...page.pagination} />
    </div>
  )
}

function EditorDialog({ title, description, close, submit, test, children }: {
  title: string; description: string; close: () => void
  submit: (data: FormData) => Promise<void>; test?: (data: FormData) => Promise<unknown>; children: ReactNode
}) {
  const id = useId()
  const form = useRef<HTMLFormElement>(null)
  const [pending, setPending] = useState<'save' | 'test'>()
  const [error, setError] = useState('')
  const busy = Boolean(pending)

  async function testConnection() {
    if (!test || !form.current || busy) return
    const data = new FormData(form.current)
    setPending('test')
    try {
      await test(data)
      toast.success('模型连通性测试通过')
    } catch (failure) {
      toast.error('模型连通性测试失败', { description: failure instanceof Error ? failure.message : undefined })
    } finally {
      setPending(undefined)
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    if (busy) return
    setPending('save')
    setError('')
    try {
      await submit(data)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存失败，请重试')
    } finally {
      setPending(undefined)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
        <form id={id} ref={form} onSubmit={(event) => void save(event)}>
          <fieldset className='grid gap-3' disabled={busy}>{children}</fieldset>
        </form>
        {error && <Alert variant='destructive'><AlertDescription>{error}</AlertDescription></Alert>}
        <DialogFooter>
          {test && <Button type='button' variant='outline' className='sm:me-auto' disabled={busy}
            onClick={() => void testConnection()}>{pending === 'test' ? '测试中…' : '测试连通性'}</Button>}
          <Button type='button' variant='outline' disabled={busy} onClick={close}>取消</Button>
          <Button type='submit' form={id} disabled={busy}>{pending === 'save' ? '保存中…' : '保存'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ProviderEditor({ provider, close, save }: {
  provider?: Provider; close: () => void; save: (input: ProviderInput, provider?: Provider) => Promise<void>
}) {
  const [clear, setClear] = useState(false)
  const id = useId()
  return (
    <EditorDialog title={provider ? '编辑供应商' : '新增供应商'} description='配置模型供应商的服务地址和访问凭证。' close={close}
      submit={(data) => {
        const secret = String(data.get('api_key') ?? '')
        const url = String(data.get('url') ?? '').trim()
        if (/\/(?:chat\/completions|embeddings)\/*$/u.test(new URL(url).pathname)) {
          return Promise.reject(new Error('请填写 API 基础 URL，去掉 /chat/completions 或 /embeddings'))
        }
        return save({
          provider: String(data.get('provider') ?? '').trim(), display_name: String(data.get('display_name') ?? '').trim(),
          url, models: provider?.models ?? [],
          ...(clear ? { api_key: null } : secret ? { api_key: secret } : {}),
        }, provider)
      }}>
      <div className='grid gap-1.5'><Label htmlFor={id + '-provider'}>供应商标识</Label>
        <Input id={id + '-provider'} name='provider' defaultValue={provider?.provider} maxLength={128} required /></div>
      <div className='grid gap-1.5'><Label htmlFor={id + '-name'}>显示名称</Label>
        <Input id={id + '-name'} name='display_name' defaultValue={provider?.display_name} maxLength={128} required /></div>
      <div className='grid gap-1.5'><Label htmlFor={id + '-url'}>API 基础 URL</Label>
        <Input id={id + '-url'} name='url' type='url' defaultValue={provider?.url} placeholder='https://api.example.com/v1'
          aria-describedby={id + '-url-help'} required />
        <p id={id + '-url-help'} className='text-xs text-muted-foreground'>填写供应商给出的基础地址，例如 /v1，省略 /chat/completions。</p></div>
      <div className='grid gap-1.5'><Label htmlFor={id + '-key'}>API Key</Label>
        <Input id={id + '-key'} name='api_key' type='password' autoComplete='new-password' maxLength={4096}
          disabled={clear} placeholder={provider?.api_key_configured ? '已配置，留空保留' : undefined} /></div>
      {provider?.api_key_configured && <Label className='flex items-center gap-2'><Switch checked={clear} onCheckedChange={setClear} />清除已有密钥</Label>}
    </EditorDialog>
  )
}

function ModelEditor({ editor, close, save }: {
  editor: Extract<Editor, { kind: 'model' }>; close: () => void
  save: (model: Model, provider: Provider, index?: number) => Promise<void>
}) {
  const id = useId()
  const existing = editor.index === undefined ? undefined : editor.provider.models[editor.index]
  const kind = 'llm' as const
  const [multimodal, setMultimodal] = useState(existing?.multimodal ?? false)
  const [enabled, setEnabled] = useState(existing?.enabled_by_default ?? false)
  const [reasoningDisplay, setReasoningDisplay] = useState<Model['reasoning_display']>(existing?.reasoning_display ?? 'auto')
  return (
    <EditorDialog title={existing ? '编辑模型' : '新增模型'} description={'供应商：' + editor.provider.display_name} close={close}
      test={async (data) => {
        const name = String(data.get('name') ?? '').trim()
        if (!name) throw new Error('请先填写模型标识')
        await platformRequest(path + '/' + editor.provider.id + '/models/test', 'POST', { name, kind })
      }}
      submit={(data) => {
        const context = String(data.get('context') ?? '')
        return save({
          name: String(data.get('name') ?? '').trim(), display_name: String(data.get('display_name') ?? '').trim(),
          kind, context_window: context ? Number(context) : null, multimodal, enabled_by_default: enabled,
          reasoning_display: reasoningDisplay,
        }, editor.provider, editor.index)
      }}>
      <div className='grid gap-1.5'><Label htmlFor={id + '-name'}>模型标识</Label>
        <Input id={id + '-name'} name='name' defaultValue={existing?.name} maxLength={128} required /></div>
      <div className='grid gap-1.5'><Label htmlFor={id + '-display'}>显示名称</Label>
        <Input id={id + '-display'} name='display_name' defaultValue={existing?.display_name} maxLength={128} required /></div>
      <div className='grid gap-1.5'><Label htmlFor={id + '-context'}>上下文窗口</Label>
        <Input id={id + '-context'} name='context' type='number' min={1} max={100000000} defaultValue={existing?.context_window ?? undefined} /></div>
      <div className='grid gap-1.5'>
        <Label htmlFor={id + '-reasoning'}>思考过程展示</Label>
        <Select value={reasoningDisplay} onValueChange={(value: Model['reasoning_display']) => setReasoningDisplay(value)}>
          <SelectTrigger id={id + '-reasoning'} aria-describedby={id + '-reasoning-help'}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value='auto'>自动</SelectItem>
            <SelectItem value='full'>摘要或推理正文</SelectItem>
            <SelectItem value='summary'>仅摘要</SelectItem>
          </SelectContent>
        </Select>
        <p id={id + '-reasoning-help'} className='text-xs text-muted-foreground'>
          自动模式仅对 DeepSeek 官方接口展示推理正文。选择「摘要或推理正文」后，供应商未返回摘要时会在会话中保存并展示其返回的推理正文。
        </p>
      </div>
      <div className='flex flex-wrap gap-4'>
        <Label className='flex items-center gap-2'><Switch checked={multimodal} onCheckedChange={setMultimodal} />多模态</Label>
        <Label className='flex items-center gap-2'><Switch checked={enabled} onCheckedChange={setEnabled} />默认启用</Label>
      </div>
    </EditorDialog>
  )
}
