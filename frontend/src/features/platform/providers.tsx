import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { platformRequest } from './api'

type Model = { name: string; display_name: string; kind: 'llm' | 'embedding'; context_window: number | null; multimodal: boolean; enabled_by_default: boolean }
type Input = { provider: string; display_name: string; url: string; models: Model[]; api_key?: string | null }
type Provider = Omit<Input, 'api_key'> & {
  id: string
  version: number
  api_key_configured: boolean
  changes: { action: 'created' | 'edited' | 'synced'; actor: string; at: string }[]
  agents: { id: string; name: string }[]
}
const path = '/platform/providers'
const blank: Input = { provider: '', display_name: '', url: '', models: [] }
const blankModel: Model = { name: '', display_name: '', kind: 'llm', context_window: null, multimodal: false, enabled_by_default: false }
const changes = { created: '创建', edited: '编辑', synced: '同步' }

export function ModelProviders({ scope, canWrite }: { scope: string; canWrite: boolean }) {
  const client = useQueryClient()
  const key = ['platform-providers', scope]
  const listing = useQuery({ queryKey: key, queryFn: () => platformRequest<{ items: Provider[] }>(path) })
  const [active, setActive] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [notice, setNotice] = useState('')
  const selected = listing.data?.items.find((item) => item.id === active) ?? listing.data?.items[0]
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: async ({ action, provider, input }: { action: 'save' | 'remove' | 'sync' | 'test'; provider?: Provider; input?: Input }) => {
      if (action === 'save') {
        if (!provider) return platformRequest<Provider>(path, 'POST', input)
        return platformRequest<Provider>(path + '/' + provider.id, 'PUT', { ...input, version: provider.version })
      }
      if (!provider) throw new Error('请选择供应商')
      const target = path + '/' + provider.id
      if (action === 'remove') return platformRequest<undefined>(target + '?version=' + provider.version, 'DELETE')
      if (action === 'test') {
        await platformRequest(target + '/test', 'POST')
        return undefined
      }
      return platformRequest<Provider>(target + '/sync', 'POST')
    },
    onSuccess: (result, { action }) => {
      if (result) setActive(result.id)
      setEditing(false)
      setRemoving(false)
      setNotice(action === 'test' ? '连接成功' : action === 'sync' ? '模型已同步' : '')
      if (action !== 'test') void client.invalidateQueries({ queryKey: key })
      mutation.reset()
    },
  })
  const [snapshot, setSnapshot] = useState<Provider>()
  function edit(provider?: Provider) {
    setSnapshot(provider)
    setEditing(true)
    setNotice('')
    mutation.reset()
  }
  function close() {
    if (mutation.isPending) return
    setEditing(false)
    setRemoving(false)
    mutation.reset()
  }
  return (
    <section className='grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]'>
      <div className='rounded-xl border bg-card p-3'>
        <div className='flex flex-wrap items-center justify-between gap-2 px-1 pb-2'>
          <h2 className='font-semibold'>模型供应商</h2>
          {canWrite && <Button size='sm' onClick={() => edit()}>新增</Button>}
        </div>
        {listing.isPending && <p role='status'>正在加载…</p>}
        {listing.isError && <Alert variant='destructive'><AlertDescription>{listing.error.message}
          <Button variant='outline' size='sm' onClick={() => void listing.refetch()}>重新加载</Button>
        </AlertDescription></Alert>}
        <ul className='flex flex-col gap-1'>
          {listing.data?.items.map((provider) => <li key={provider.id}>
            <Button variant={selected?.id === provider.id ? 'secondary' : 'ghost'} aria-pressed={selected?.id === provider.id}
              className='w-full justify-start' onClick={() => { setActive(provider.id); setNotice(''); mutation.reset() }}>
              <span className='truncate'>{provider.display_name}</span>
            </Button>
          </li>)}
        </ul>
        {listing.isSuccess && listing.data.items.length === 0 && <p className='px-1 text-sm text-muted-foreground'>暂无供应商</p>}
      </div>
      {selected && (
        <div className='flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4'>
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <div className='min-w-0'>
              <h2 className='break-words font-semibold'>{selected.display_name}</h2>
              <p className='break-all text-sm text-muted-foreground'>{selected.provider} · {selected.url}</p>
            </div>
            {canWrite && <div className='flex flex-wrap gap-2'>
              <Button size='sm' variant='outline' disabled={mutation.isPending} onClick={() => { setNotice(''); mutation.mutate({ action: 'test', provider: selected }) }}>测试连接</Button>
              <Button size='sm' variant='outline' disabled={mutation.isPending} onClick={() => { setNotice(''); mutation.mutate({ action: 'sync', provider: selected }) }}>读取并同步模型</Button>
              <Button size='sm' variant='outline' disabled={mutation.isPending} onClick={() => edit(selected)}>编辑</Button>
              <Button size='sm' variant='ghost' disabled={mutation.isPending} onClick={() => { mutation.reset(); setRemoving(true) }}>删除</Button>
            </div>}
          </div>
          {notice && <p role='status' className='text-sm text-primary'>{notice}</p>}
          {mutation.isPending && !editing && !removing && <p role='status' className='text-sm text-muted-foreground'>正在连接供应商…</p>}
          {mutation.error && !editing && !removing && <Alert variant='destructive'><AlertDescription>{mutation.error.message}</AlertDescription></Alert>}
          <Badge variant='outline' className='w-fit'>API Key {selected.api_key_configured ? '已配置' : '未配置'}</Badge>
          {(['llm', 'embedding'] as const).map((kind) => (
            <div key={kind}>
              <h3 className='text-sm font-semibold'>{kind === 'llm' ? 'LLM' : 'Embedding'}</h3>
              <ul className='mt-1 divide-y'>
                {selected.models.filter((model) => model.kind === kind).map((model) => <li key={model.name} className='flex flex-wrap items-center gap-2 py-2 text-sm'>
                  <span className='break-all'>{model.display_name}</span>
                  <span className='break-all text-muted-foreground'>{model.name}</span>
                  {model.context_window && <Badge variant='outline'>{model.context_window.toLocaleString()} 上下文</Badge>}
                  {model.multimodal && <Badge variant='outline'>多模态</Badge>}
                  {model.enabled_by_default && <Badge variant='secondary'>默认启用</Badge>}
                </li>)}
              </ul>
              {!selected.models.some((model) => model.kind === kind) && <p className='mt-1 text-sm text-muted-foreground'>暂无模型</p>}
            </div>
          ))}
          <div className='grid gap-4 border-t pt-4 sm:grid-cols-2'>
            <div>
              <h3 className='text-sm font-semibold'>引用智能体</h3>
              <p className='mt-2 break-words text-sm text-muted-foreground'>{selected.agents.map((agent) => agent.name).join('、') || '暂无引用'}</p>
            </div>
            <div>
              <h3 className='text-sm font-semibold'>最近变更</h3>
              <ul className='mt-2 space-y-1 text-sm text-muted-foreground'>{selected.changes.map((change) =>
                <li key={change.at}>{changes[change.action]} · {change.actor} · {new Date(change.at).toLocaleString()}</li>)}</ul>
            </div>
          </div>
        </div>
      )}
      {editing && (
        <Dialog open onOpenChange={(open) => { if (!open) close() }}>
          <DialogContent className='max-h-[88vh] overflow-y-auto sm:max-w-3xl' showCloseButton={!mutation.isPending}>
            <DialogTitle>{snapshot ? '编辑供应商' : '新增供应商'}</DialogTitle>
            <DialogDescription>填写服务地址，也可手动添加 LLM 或 Embedding。</DialogDescription>
            <ProviderForm provider={snapshot} busy={mutation.isPending} error={mutation.error} onClose={close}
              onSave={(input) => mutation.mutate({ action: 'save', provider: snapshot, input })} />
          </DialogContent>
        </Dialog>
      )}
      {removing && selected && (
        <Dialog open onOpenChange={(open) => { if (!open) close() }}>
          <DialogContent showCloseButton={!mutation.isPending}>
            <DialogTitle>删除供应商</DialogTitle>
            <DialogDescription>确认删除「{selected.display_name}」及其模型配置？</DialogDescription>
            {mutation.error && <Alert variant='destructive'><AlertDescription>{mutation.error.message}</AlertDescription></Alert>}
            <DialogFooter>
              <Button variant='outline' disabled={mutation.isPending} onClick={close}>取消</Button>
              <Button variant='destructive' disabled={mutation.isPending} onClick={() => mutation.mutate({ action: 'remove', provider: selected })}>删除</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  )
}

function ProviderForm({ provider, busy, error, onClose, onSave }: {
  provider?: Provider; busy: boolean; error: Error | null; onClose: () => void; onSave: (input: Input) => void
}) {
  const [input, setInput] = useState<Input>(() => provider ?
    { provider: provider.provider, display_name: provider.display_name, url: provider.url, models: provider.models } : blank)
  const [secret, setSecret] = useState('')
  const [clearKey, setClearKey] = useState(false)

  function model(index: number, changes: Partial<Model>) {
    setInput((current) => ({ ...current, models: current.models.map((item, i) => i === index ? { ...item, ...changes } : item) }))
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    onSave({ ...input, ...(clearKey ? { api_key: null } : secret ? { api_key: secret } : {}) })
  }

  return (
    <form className='flex flex-col gap-4' onSubmit={submit}>
      <fieldset disabled={busy} className='grid min-w-0 gap-3 sm:grid-cols-2'>
        <label className='space-y-1 text-sm'>供应商<Input required maxLength={128} value={input.provider} onChange={(event) => setInput({ ...input, provider: event.target.value })} /></label>
        <label className='space-y-1 text-sm'>显示名称<Input required maxLength={128} value={input.display_name} onChange={(event) => setInput({ ...input, display_name: event.target.value })} /></label>
        <label className='space-y-1 text-sm sm:col-span-2'>服务 URL<Input required type='url' value={input.url} onChange={(event) => setInput({ ...input, url: event.target.value })} /></label>
        <label className='space-y-1 text-sm sm:col-span-2'>API Key<Input type='password' autoComplete='new-password' maxLength={4096}
          value={secret} disabled={clearKey} placeholder={provider?.api_key_configured ? '已配置，留空保留' : '未配置'} onChange={(event) => setSecret(event.target.value)} /></label>
        {provider?.api_key_configured && <label className='flex items-center gap-2 text-sm sm:col-span-2'>
          <input type='checkbox' checked={clearKey} onChange={(event) => setClearKey(event.target.checked)} />保存时清除密钥
        </label>}
        <div className='flex flex-wrap items-center justify-between gap-2 border-t pt-3 sm:col-span-2'>
          <h3 className='text-sm font-semibold'>模型配置</h3>
          <Button type='button' size='sm' variant='outline' onClick={() => setInput({ ...input, models: [...input.models, blankModel] })}>手动添加模型</Button>
        </div>
        {input.models.map((entry, index) => (
          <fieldset key={index} className='grid min-w-0 gap-2 rounded-lg border p-3 sm:col-span-2 sm:grid-cols-2'>
            <legend className='px-1 text-sm'>{entry.name || '新模型'}</legend>
            <label className='space-y-1 text-sm'>模型名<Input required maxLength={128} value={entry.name} onChange={(event) => model(index, { name: event.target.value })} /></label>
            <label className='space-y-1 text-sm'>显示名<Input required maxLength={128} value={entry.display_name} onChange={(event) => model(index, { display_name: event.target.value })} /></label>
            <label className='flex flex-col gap-1 text-sm'>模型类型<select className='h-9 rounded-md border bg-background px-2' value={entry.kind} onChange={(event) => model(index, { kind: event.target.value as Model['kind'] })}>
              <option value='llm'>大模型</option><option value='embedding'>Embedding</option>
            </select></label>
            <label className='space-y-1 text-sm'>上下文窗口<Input type='number' min={1} max={100000000} value={entry.context_window ?? ''} onChange={(event) => model(index, { context_window: event.target.value ? Number(event.target.value) : null })} /></label>
            <label className='flex items-center gap-2 text-sm'><input type='checkbox' checked={entry.multimodal} onChange={(event) => model(index, { multimodal: event.target.checked })} />多模态</label>
            <label className='flex items-center gap-2 text-sm'><input type='checkbox' checked={entry.enabled_by_default} onChange={(event) => model(index, { enabled_by_default: event.target.checked })} />默认启用</label>
            <Button type='button' size='sm' variant='ghost' className='w-fit' onClick={() => setInput({ ...input, models: input.models.filter((_, i) => i !== index) })}>移除此模型</Button>
          </fieldset>
        ))}
      </fieldset>
      {error && <Alert variant='destructive'><AlertDescription>{error.message}</AlertDescription></Alert>}
      <DialogFooter>
        <Button type='button' variant='outline' disabled={busy} onClick={onClose}>取消</Button>
        <Button disabled={busy}>{busy ? '保存中…' : '保存'}</Button>
      </DialogFooter>
    </form>
  )
}
