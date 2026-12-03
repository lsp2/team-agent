import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { contextDefaultsKey, loadContextDefaults, saveUserContext, type ContextDefaults, type UserContextInput } from './api'

const contexts = [
  { key: 'soul', title: 'SOUL', label: '全局 SOUL 模板（只读）' },
  { key: 'user', title: 'USER', label: '个人 USER 模板' },
] as const

export function PlatformAgentContext({ scope }: { scope: string }) {
  const client = useQueryClient()
  const queryKey = contextDefaultsKey(scope)
  const saved = useQuery({ queryKey, queryFn: loadContextDefaults })
  const [draft, setDraft] = useState<UserContextInput>()
  const [tab, setTab] = useState<keyof Omit<ContextDefaults, 'version'>>('soul')
  const id = useId()
  const update = useMutation({
    mutationFn: saveUserContext,
    onSuccess: (value) => {
      client.setQueryData(queryKey, value)
      setDraft(undefined)
      toast.success('个人 USER 模板已保存')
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
  if (!saved.data) return <Button type='button' variant='outline' onClick={() => void reload()}>重试加载上下文</Button>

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
          {contexts.map(({ key, label }) => (
            <TabsContent key={key} value={key} className='h-full min-h-0 min-w-0'>
              <Textarea id={id + '-' + key} aria-label={label}
                value={key === 'soul' ? saved.data?.soul ?? '' : draft?.user ?? saved.data?.user ?? ''}
                readOnly={key === 'soul'} disabled={key === 'user' && update.isPending} maxLength={100000} spellCheck={false}
                placeholder={key === 'user' ? '输入新建智能体时默认填充的 USER 内容' : undefined}
                className='h-full resize-none font-mono'
                onChange={key === 'user' ? (event) => setDraft({
                  user: event.target.value, version: draft?.version ?? saved.data?.version ?? 0,
                }) : undefined} />
            </TabsContent>
          ))}
        </div>
      </Tabs>
      {tab === 'user' && <div className='flex shrink-0 flex-wrap justify-end gap-2 border-t pt-3'>
        {update.isError && <Button type='button' variant='outline' disabled={saved.isFetching}
          onClick={() => void reload()}>放弃更改并重新加载</Button>}
        <Button type='submit' disabled={!draft || update.isPending}>
          {update.isPending ? '保存中…' : '保存 USER 模板'}
        </Button>
      </div>}
    </form>
  )
}
