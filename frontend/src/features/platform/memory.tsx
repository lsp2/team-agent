import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { Switch } from '@/components/ui/switch'
import { memoryApi } from './api'

export function PlatformMemory({ scope, canWrite }: { scope: string; canWrite: boolean }) {
  const client = useQueryClient()
  const serviceKey = ['platform', scope, 'memory'] as const
  const service = useQuery({ queryKey: serviceKey, queryFn: memoryApi.service })

  const updateService = useMutation({
    mutationFn: memoryApi.updateService,
    onSuccess: (value) => { client.setQueryData(serviceKey, value); toast.success(value.enabled ? '租户记忆服务已开启' : '租户记忆服务已关闭') },
    onError: (error) => { toast.error(error.message); void service.refetch() },
  })
  const current = service.data
  return <div className='space-y-4'>
    <Item variant='outline'>
      <ItemContent>
        <ItemTitle>租户记忆服务</ItemTitle>
        <ItemDescription>开启后，仅为已开启长期记忆的智能体读取和记录记忆。关闭后保留已有经验及智能体开关设置。</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Switch aria-label='租户记忆服务' checked={current?.enabled ?? false}
          disabled={!canWrite || !current || updateService.isPending}
          onCheckedChange={(enabled) => { if (current) updateService.mutate({ enabled, version: current.version }) }} />
      </ItemActions>
    </Item>
    {service.isError && <Alert variant='destructive'><AlertDescription>无法加载租户记忆服务设置。</AlertDescription></Alert>}
  </div>
}
