import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { memoryApi, type MemorySetting, type MemorySource } from './api'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'

const sources: {id: MemorySource; label: string; description: string}[] = [
  {id: 'explicit', label: '主动记忆', description: '用户明确要求长期记住的规则与偏好。'},
  {id: 'feedback', label: '用户反馈', description: '对智能体回答的好评、差评及改进原因。'},
  {id: 'task', label: '任务经验', description: '群任务执行、协作反馈与自我纠正产生的经验。'},
  {id: 'correction', label: '人工纠正', description: '在进化中心手动记录的纠正经验。'},
  {id: 'learning', label: '学习资料', description: '在进化中心指定资料进行学习。'},
]

export function PlatformMemory({ scope, canWrite }: { scope: string; canWrite: boolean }) {
  const client = useQueryClient()
  const id = useId()
  const [draft, setDraft] = useState<MemorySetting>()
  const serviceKey = ['platform', scope, 'memory'] as const
  const service = useQuery({ queryKey: serviceKey, queryFn: memoryApi.service })

  const updateService = useMutation({
    mutationFn: memoryApi.updateService,
    onSuccess: (value) => { client.setQueryData(serviceKey, value); setDraft(undefined); toast.success('记忆服务配置已保存') },
    onError: (error) => { toast.error(error.message); void service.refetch() },
  })
  const current = draft ?? service.data
  const disabled = !canWrite || !current || updateService.isPending
  return <form aria-label='长期记忆' className='space-y-4' onSubmit={event => {
    event.preventDefault()
    if (!disabled && draft) updateService.mutate(draft)
  }}>
    <Item variant='outline'>
      <ItemContent>
        <ItemTitle>平台智能体记忆服务</ItemTitle>
        <ItemDescription>开启后，仅为已开启长期记忆的智能体读取和记录记忆。关闭后保留已有经验及智能体开关设置。</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Switch aria-label='平台智能体记忆服务' checked={current?.enabled ?? false}
          disabled={disabled}
          onCheckedChange={(enabled) => { if (current) setDraft({ ...current, enabled }) }} />
      </ItemActions>
    </Item>
    <Item variant='outline' className='items-start'>
      <ItemContent className='min-w-0'>
        <FieldSet disabled={disabled || !current?.enabled}>
          <FieldLegend variant='label'>记忆来源</FieldLegend>
          <FieldDescription>控制新的经验从哪些来源产生。已保存经验仍由经验库中的启用状态管理。</FieldDescription>
          <FieldGroup data-slot='checkbox-group'>
            {sources.map(source => <Field key={source.id} orientation='horizontal' data-disabled={disabled || !current?.enabled}>
              <Checkbox id={id + source.id} checked={current?.sources.includes(source.id) ?? false}
                disabled={disabled || !current?.enabled}
                onCheckedChange={checked => {
                  if (!current) return
                  const selected = checked === true
                    ? [...current.sources, source.id] : current.sources.filter(item => item !== source.id)
                  setDraft({ ...current, sources: selected })
                }} />
              <div className='min-w-0 space-y-1'>
                <FieldLabel htmlFor={id + source.id}>{source.label}</FieldLabel>
                <FieldDescription>{source.description}</FieldDescription>
              </div>
            </Field>)}
          </FieldGroup>
        </FieldSet>
      </ItemContent>
    </Item>
    {service.isError && <Alert variant='destructive'><AlertDescription>无法加载平台智能体记忆服务设置。</AlertDescription></Alert>}
    {canWrite && <div className='flex justify-end gap-2'>
      {updateService.isError && <Button type='button' variant='outline' disabled={service.isFetching}
        onClick={() => { updateService.reset(); setDraft(undefined); void service.refetch() }}>放弃更改并重新加载</Button>}
      <Button type='submit' disabled={disabled || !draft}>{updateService.isPending ? '保存中…' : '保存配置'}</Button>
    </div>}
  </form>
}
