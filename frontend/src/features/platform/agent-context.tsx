import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { contextDefaultsKey, loadContextDefaults, saveSoulContext, saveUserContext } from './api'

const contexts = [
  { key: 'soul', title: 'SOUL', label: '全局 SOUL' },
  { key: 'user', title: 'USER', label: '个人 USER' },
] as const

type ContextKey = (typeof contexts)[number]['key']
type ContextDraft = { text: string; version: number }

export function PlatformAgentContext({ scope, canWrite }: { scope: string; canWrite: boolean }) {
  const client = useQueryClient()
  const queryKey = contextDefaultsKey(scope)
  const saved = useQuery({ queryKey, queryFn: loadContextDefaults })
  const [drafts, setDrafts] = useState<Partial<Record<ContextKey, ContextDraft>>>({})
  const [tab, setTab] = useState<ContextKey>('soul')
  const canEdit = tab === 'user' || canWrite
  const id = useId()
  const update = useMutation({
    mutationFn: ({ key, text, version }: ContextDraft & { key: ContextKey }) => key === 'soul'
      ? saveSoulContext({ soul: text, version })
      : saveUserContext({ user: text, version }),
    onSuccess: (value, { key }) => {
      client.setQueryData(queryKey, value)
      clearDraft(key)
      toast.success(key === 'soul' ? '全局 SOUL 已保存' : '个人 USER 已保存')
    },
    onError: (error) => toast.error('保存失败', { description: error.message }),
  })

  function clearDraft(key: ContextKey) {
    setDrafts((current) => ({ ...current, [key]: undefined }))
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const draft = drafts[tab]
    if (canEdit && draft && !update.isPending) update.mutate({ key: tab, ...draft })
  }

  async function reload() {
    const result = await saved.refetch()
    if (result.isSuccess) {
      clearDraft(tab)
      update.reset()
    }
  }

  if (saved.isPending) return <Skeleton className='h-full min-h-32 w-full' aria-label='正在加载上下文' />
  if (!saved.data) return <Button type='button' variant='outline' onClick={() => void reload()}>重试加载上下文</Button>

  const context = saved.data

  return (
    <form onSubmit={save} className='flex h-full min-h-0 min-w-0 flex-col gap-3'>
      <Tabs orientation='vertical' value={tab} onValueChange={(value) => setTab(value as typeof tab)}
        className='grid min-h-0 min-w-0 flex-1 grid-cols-[5rem_minmax(0,1fr)] gap-3 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4'>
        <TabsList aria-label='上下文类别' className='flex h-auto flex-col items-stretch self-start border-r bg-transparent p-0 pr-2'>
          {contexts.map(({ key, title }) => (
            <TabsTrigger key={key} value={key}
              className='justify-start rounded-md px-2 py-1.5 shadow-none data-[state=active]:bg-accent data-[state=active]:text-accent-foreground data-[state=active]:shadow-none'>
              {title}
            </TabsTrigger>
          ))}
        </TabsList>
        <div className='relative min-h-0 min-w-0'>
          {contexts.map(({ key, label }) => {
            const disabled = (key === 'soul' && !canWrite) || update.isPending
            return (
              <TabsContent key={key} value={key} className='h-full min-h-0 min-w-0'>
                <Textarea id={id + '-' + key} aria-label={label}
                  value={key === 'soul' && !canWrite ? context.soul : drafts[key]?.text ?? context[key]}
                  disabled={disabled} maxLength={100000} spellCheck={false}
                  placeholder={key === 'user' ? '输入个人 USER 内容' : undefined}
                  className='h-full resize-none font-mono'
                  onChange={(event) => {
                    const text = event.target.value
                    const version = key === 'soul' ? context.soul_version : context.version
                    setDrafts((current) => ({ ...current, [key]: { text, version: current[key]?.version ?? version } }))
                  }} />
              </TabsContent>
            )
          })}
        </div>
      </Tabs>
      {canEdit && <div className='flex shrink-0 flex-wrap justify-end gap-2 border-t pt-3'>
        {update.isError && update.variables?.key === tab && <Button type='button' variant='outline' disabled={saved.isFetching}
          onClick={() => void reload()}>放弃更改并重新加载</Button>}
        <Button type='submit' disabled={!drafts[tab] || update.isPending}>
          {update.isPending ? '保存中…' : tab === 'soul' ? '保存 SOUL' : '保存 USER'}
        </Button>
      </div>}
    </form>
  )
}
