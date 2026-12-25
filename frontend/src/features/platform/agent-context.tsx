import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, UserRound } from 'lucide-react'
import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { LoadingIndicator } from '@/components/loading-indicator'
import { ConfigurationTabs } from '@/components/configuration-tabs'
import { TabsContent } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { contextDefaultsKey, loadContextDefaults, saveSoulContext, saveUserContext } from './api'

const contexts = [
  { key: 'soul', title: '平台级', icon: Building2 },
  { key: 'user', title: '用户级', icon: UserRound },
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
      toast.success(key === 'soul' ? '平台级提示词已保存' : '用户级提示词已保存')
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

  if (!saved.isPending && !saved.data) return <Button type='button' variant='outline' onClick={() => void reload()}>重试加载上下文</Button>

  const context = saved.data

  return (
    <form onSubmit={save} className='flex h-full min-h-0 min-w-0 flex-col gap-3'>
      <ConfigurationTabs label='上下文类别' items={contexts} value={tab}
        onValueChange={(value) => setTab(value as ContextKey)}>
        <div className='relative min-h-0 min-w-0'>
          {!context ? <LoadingIndicator label='正在加载上下文' className='h-full' /> : contexts.map(({ key, title }) => {
            const disabled = (key === 'soul' && !canWrite) || update.isPending
            return (
              <TabsContent key={key} value={key} className='h-full min-h-0 min-w-0'>
                <Textarea id={id + '-' + key} aria-label={title}
                  value={key === 'soul' && !canWrite ? context.soul : drafts[key]?.text ?? context[key]}
                  disabled={disabled} maxLength={100000} spellCheck={false}
                  placeholder={key === 'user' ? '输入用户级提示词' : undefined}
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
      </ConfigurationTabs>
      {canEdit && <div className='flex shrink-0 flex-wrap justify-end gap-2 border-t pt-3'>
        {update.isError && update.variables?.key === tab && <Button type='button' variant='outline' disabled={saved.isFetching}
          onClick={() => void reload()}>放弃更改并重新加载</Button>}
        <Button type='submit' disabled={!drafts[tab] || update.isPending}>
          {update.isPending ? '保存中…' : tab === 'soul' ? '保存平台级' : '保存用户级'}
        </Button>
      </div>}
    </form>
  )
}
