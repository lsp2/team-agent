import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { DeleteConfirmation } from '@/components/delete-confirmation'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { platformRequest } from './api'

type Model = {
  name: string
  display_name: string
  kind: 'llm' | 'embedding'
  context_window: number | null
  multimodal: boolean
  enabled_by_default: boolean
}
type ProviderInput = { provider: string; display_name: string; url: string; models: Model[]; api_key?: string | null }
type Provider = Omit<ProviderInput, 'api_key'> & {
  id: string
  version: number
  api_key_configured: boolean
  changes: { action: 'created' | 'edited' | 'synced'; actor: string; at: string }[]
  agents: { id: string; name: string }[]
}
type Editor = { kind: 'provider'; provider?: Provider } |
  { kind: 'model'; provider: Provider; modelKind: Model['kind']; index?: number }
type Removal = { provider: Provider; index?: number }
type Operation =
  | { action: 'save'; provider?: Provider; input: ProviderInput }
  | { action: 'remove' | 'sync' | 'test'; provider: Provider }

const path = '/platform/providers'
const modelKinds = { llm: 'LLM', embedding: 'Embedding' } as const
const changeLabels = { created: '创建', edited: '编辑', synced: '同步' }

function providerInput(provider: Provider): ProviderInput {
  return { provider: provider.provider, display_name: provider.display_name, url: provider.url, models: provider.models }
}

export function ModelProviders({ scope, canWrite }: { scope: string; canWrite: boolean }) {
  const client = useQueryClient()
  const key = ['platform-providers', scope]
  const listing = useQuery({ queryKey: key, queryFn: () => platformRequest<{ items: Provider[] }>(path) })
  const [active, setActive] = useState<string>()
  const [tab, setTab] = useState<Model['kind']>('llm')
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
    setTab('llm')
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
    setTab(model.kind)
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
                <Button variant='ghost' size='sm' className='text-destructive' disabled={busy} onClick={() => setRemoval({ provider: selected })}>删除供应商</Button>
              </div>}
            </div>
            <dl className='grid gap-3 rounded-md border px-3 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]'>
              <div className='min-w-0'><dt className='text-xs text-muted-foreground'>供应商标识</dt><dd className='mt-1 break-all'>{selected.provider}</dd></div>
              <div className='min-w-0'><dt className='text-xs text-muted-foreground'>服务 URL</dt><dd className='mt-1 break-all'>{selected.url}</dd></div>
              <div><dt className='text-xs text-muted-foreground'>API Key</dt><dd className='mt-1'><Badge variant='outline'>{selected.api_key_configured ? '已配置' : '未配置'}</Badge></dd></div>
            </dl>
            <Tabs value={tab} onValueChange={(value) => setTab(value as Model['kind'])}>
              <div className='flex flex-wrap justify-between gap-2'>
                <TabsList aria-label='模型类型'>
                  <TabsTrigger value='llm'>LLM</TabsTrigger>
                  <TabsTrigger value='embedding'>Embedding</TabsTrigger>
                </TabsList>
                {canWrite && <div className='flex flex-wrap gap-2'>
                  <Button variant='outline' size='sm' disabled={busy} onClick={() => void runProviderAction('sync', selected)}>
                    {busy && mutation.variables?.action === 'sync' ? '正在同步…' : '读取并同步'}
                  </Button>
                  <Button size='sm' disabled={busy} onClick={() => setEditor({ kind: 'model', provider: selected, modelKind: tab })}>
                    <Plus aria-hidden='true' />新增模型
                  </Button>
                </div>}
              </div>
              {(['llm', 'embedding'] as const).map((kind) => (
                <TabsContent key={kind} value={kind} className='mt-3'>
                  <ModelTable models={selected.models} kind={kind} editable={canWrite} busy={busy}
                    edit={(index) => setEditor({ kind: 'model', provider: selected, modelKind: kind, index })}
                    remove={(index) => setRemoval({ provider: selected, index })} />
                </TabsContent>
              ))}
            </Tabs>
            <div className='grid gap-4 border-t pt-4 sm:grid-cols-2'>
              <section className='min-w-0'>
                <h3 className='text-sm font-semibold'>引用智能体</h3>
                <p className='mt-2 break-words text-sm text-muted-foreground'>{selected.agents.map((agent) => agent.name).join('、') || '暂无引用'}</p>
              </section>
              <section className='min-w-0'>
                <h3 className='text-sm font-semibold'>最近变更</h3>
                <ul className='mt-2 space-y-1 text-sm text-muted-foreground'>
                  {selected.changes.map((change, index) => (
                    <li key={change.at + '-' + index}>{changeLabels[change.action]} · {change.actor} · {new Date(change.at).toLocaleString()}</li>
                  ))}
                </ul>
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

function ModelTable({ models, kind, editable, busy, edit, remove }: {
  models: Model[]; kind: Model['kind']; editable: boolean; busy: boolean
  edit: (index: number) => void; remove: (index: number) => void
}) {
  const rows = models.map((model, index) => ({ model, index })).filter(({ model }) => model.kind === kind)
  if (!rows.length) return <p className='rounded-md border px-3 py-6 text-center text-sm text-muted-foreground'>暂无{modelKinds[kind]}模型</p>
  return (
    <Table aria-label={modelKinds[kind] + '模型'}>
      <TableHeader><TableRow>
        <TableHead>显示名称</TableHead><TableHead>模型标识</TableHead><TableHead>上下文窗口</TableHead><TableHead>配置</TableHead>
        {editable && <TableHead className='text-right'>操作</TableHead>}
      </TableRow></TableHeader>
      <TableBody>{rows.map(({ model, index }) => (
        <TableRow key={model.name}>
          <TableCell className='min-w-24 break-all font-medium'>{model.display_name}</TableCell>
          <TableCell className='min-w-24 break-all'>{model.name}</TableCell>
          <TableCell>{model.context_window?.toLocaleString() ?? '—'}</TableCell>
          <TableCell><div className='flex flex-wrap gap-1'>
            {model.multimodal && <Badge variant='outline'>多模态</Badge>}
            {model.enabled_by_default && <Badge variant='secondary'>默认启用</Badge>}
            {!model.multimodal && !model.enabled_by_default && '—'}
          </div></TableCell>
          {editable && <TableCell className='text-right'><div className='flex justify-end gap-1'>
            <Button size='sm' variant='ghost' disabled={busy} aria-label={'编辑 ' + model.display_name} onClick={() => edit(index)}>编辑</Button>
            <Button size='sm' variant='ghost' disabled={busy} className='text-destructive' aria-label={'删除 ' + model.display_name} onClick={() => remove(index)}>删除</Button>
          </div></TableCell>}
        </TableRow>
      ))}</TableBody>
    </Table>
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
  const [kind, setKind] = useState<Model['kind']>(existing?.kind ?? editor.modelKind)
  const [multimodal, setMultimodal] = useState(existing?.multimodal ?? false)
  const [enabled, setEnabled] = useState(existing?.enabled_by_default ?? false)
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
        }, editor.provider, editor.index)
      }}>
      <div className='grid gap-1.5'><Label htmlFor={id + '-kind'}>模型类型</Label>
        <Select value={kind} onValueChange={(value) => setKind(value as Model['kind'])}>
          <SelectTrigger id={id + '-kind'}><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value='llm'>大模型</SelectItem><SelectItem value='embedding'>Embedding</SelectItem></SelectContent>
        </Select>
      </div>
      <div className='grid gap-1.5'><Label htmlFor={id + '-name'}>模型标识</Label>
        <Input id={id + '-name'} name='name' defaultValue={existing?.name} maxLength={128} required /></div>
      <div className='grid gap-1.5'><Label htmlFor={id + '-display'}>显示名称</Label>
        <Input id={id + '-display'} name='display_name' defaultValue={existing?.display_name} maxLength={128} required /></div>
      <div className='grid gap-1.5'><Label htmlFor={id + '-context'}>上下文窗口</Label>
        <Input id={id + '-context'} name='context' type='number' min={1} max={100000000} defaultValue={existing?.context_window ?? undefined} /></div>
      <div className='flex flex-wrap gap-4'>
        <Label className='flex items-center gap-2'><Switch checked={multimodal} onCheckedChange={setMultimodal} />多模态</Label>
        <Label className='flex items-center gap-2'><Switch checked={enabled} onCheckedChange={setEnabled} />默认启用</Label>
      </div>
    </EditorDialog>
  )
}
