import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import type { Profiles } from '@/features/agents/api'
import { platformRequest } from './api'

const contexts = [
  { key: 'soul', title: 'SOUL' },
  { key: 'user', title: 'USER' },
  { key: 'memory', title: 'MEMORY' },
  { key: 'agents', title: 'AGENTS' },
] as const
const path = '/platform/contexts/defaults'
type Context = Profiles & { version: number }

export function PlatformAgentContext({ scope, canWrite }: { scope: string; canWrite: boolean }) {
  const client = useQueryClient()
  const queryKey = ['platform', scope, 'agent-context']
  const saved = useQuery({ queryKey, queryFn: () => platformRequest<Context>(path) })
  const [draft, setDraft] = useState<Context>()
  const [tab, setTab] = useState<keyof Profiles>('soul')
  const id = useId()
  const form = draft ?? saved.data
  const update = useMutation({
    mutationFn: (value: Context) => platformRequest<Context>(path, 'PUT', value),
    onSuccess: (value) => {
      client.setQueryData(queryKey, value)
      setDraft(undefined)
      toast.success('平台智能体上下文已保存')
    },
    onError: (error) => toast.error('保存失败', { description: error.message }),
  })

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (draft) update.mutate(draft)
  }

  async function reload() {
    const result = await saved.refetch()
    if (result.isSuccess) {
      setDraft(undefined)
      update.reset()
    }
  }

  if (saved.isPending) return <Skeleton className='h-full min-h-32 w-full' aria-label='正在加载上下文' />
  if (!form) return <Button type='button' variant='outline' onClick={() => void reload()}>重试加载上下文</Button>

  return (
    <form onSubmit={save} className='flex h-full min-h-0 min-w-0 flex-col gap-3'>
      <Tabs orientation='vertical' value={tab} onValueChange={(value) => setTab(value as keyof Profiles)}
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
          {contexts.map(({ key, title }) => (
            <TabsContent key={key} value={key} className='h-full min-h-0 min-w-0'>
              <Textarea id={id + '-' + key} aria-label={'平台级 ' + title + ' 上下文'} value={form[key]}
                readOnly={!canWrite} disabled={update.isPending} maxLength={100000} spellCheck={false}
                placeholder={'输入平台级 ' + title + ' 内容'}
                className='h-full resize-none font-mono'
                onChange={(event) => setDraft({ ...form, [key]: event.target.value })} />
            </TabsContent>
          ))}
        </div>
      </Tabs>
      {canWrite && <div className='flex shrink-0 flex-wrap justify-end gap-2 border-t pt-3'>
        {update.isError && <Button type='button' variant='outline' disabled={saved.isFetching}
          onClick={() => void reload()}>放弃更改并重新加载</Button>}
        <Button type='submit' disabled={!draft || update.isPending}>
          {update.isPending ? '保存中…' : '保存上下文'}
        </Button>
      </div>}
    </form>
  )
}
