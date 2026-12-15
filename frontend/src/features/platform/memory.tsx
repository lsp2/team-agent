import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { EmptyView } from '@/components/empty-view'
import { ScopeBadge } from '@/components/scope-badge'
import { TableFilter, TableRefresh } from '@/components/table-filter'
import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Input } from '@/components/ui/input'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { memoryApi, type MemoryAgent } from './api'

export function PlatformMemory({ scope, canWrite }: { scope: string; canWrite: boolean }) {
  const client = useQueryClient()
  const [search, setSearch] = useState('')
  const [visibility, setVisibility] = useState('all')
  const [status, setStatus] = useState('all')
  const paging = useServerTablePage(JSON.stringify([search, visibility, status]))
  const serviceKey = ['platform', scope, 'memory'] as const
  const listKey = ['platform', scope, 'memory-agents'] as const
  const params = new URLSearchParams({ q: search, offset: String(paging.offset), limit: String(paging.pageSize) })
  if (visibility !== 'all') params.set('visibility', visibility)
  if (status !== 'all') params.set('enabled', status)
  const service = useQuery({ queryKey: serviceKey, queryFn: memoryApi.service })
  const agents = useQuery({ queryKey: [...listKey, params.toString()], queryFn: () => memoryApi.agents(params) })

  const updateService = useMutation({
    mutationFn: memoryApi.updateService,
    onSuccess: (value) => { client.setQueryData(serviceKey, value); toast.success(value.enabled ? '租户记忆服务已开启' : '租户记忆服务已关闭') },
    onError: (error) => { toast.error(error.message); void service.refetch() },
  })
  const updateAgent = useMutation({
    mutationFn: ({ agent, enabled }: { agent: MemoryAgent; enabled: boolean }) =>
      memoryApi.updateAgent(agent.id, { enabled, version: agent.version }),
    onSuccess: async (value) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: listKey }),
        client.invalidateQueries({ queryKey: ['agents', scope] }),
      ])
      toast.success(value.enabled ? '智能体长期记忆已开启' : '智能体长期记忆已关闭')
    },
    onError: (error) => { toast.error(error.message); void agents.refetch() },
  })

  const current = service.data
  const items = agents.data?.items ?? []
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
    <div className='flex flex-wrap items-center gap-2'>
      <Input value={search} maxLength={128} aria-label='筛选智能体' placeholder='搜索智能体名称' className='h-8 w-64'
        onChange={(event) => setSearch(event.target.value)} />
      <TableFilter label='可见性' allLabel='全部可见性' options={{ private: '个人', team: '团队' }}
        value={visibility} onChange={setVisibility} />
      <TableFilter label='长期记忆' allLabel='全部状态' options={{ true: '已开启', false: '已关闭' }}
        value={status} onChange={setStatus} />
      <TableRefresh busy={agents.isFetching || service.isFetching} refresh={() => { void agents.refetch(); void service.refetch() }} />
    </div>
    {agents.isError ? <Alert variant='destructive'><AlertDescription>无法加载智能体列表。</AlertDescription></Alert>
      : agents.isPending ? <p role='status' className='text-sm text-muted-foreground'>正在加载智能体…</p>
        : !items.length ? <EmptyView text='暂无结果' /> : <Table aria-label='智能体长期记忆'>
          <TableHeader><TableRow><TableHead>智能体</TableHead><TableHead>可见性</TableHead>
            <TableHead className='text-right'>长期记忆</TableHead></TableRow></TableHeader>
          <TableBody>{items.map((agent) => <TableRow key={agent.id}>
            <TableCell><div className='font-medium'>{agent.name}</div>
              {agent.description && <p className='line-clamp-1 text-xs text-muted-foreground'>{agent.description}</p>}</TableCell>
            <TableCell><ScopeBadge scope={agent.visibility} /></TableCell>
            <TableCell className='text-right'><Switch aria-label={agent.name + '的长期记忆'} checked={agent.enabled}
              disabled={!canWrite || !current?.enabled || !agent.editable || updateService.isPending || updateAgent.isPending}
              onCheckedChange={(enabled) => updateAgent.mutate({ agent, enabled })} /></TableCell>
          </TableRow>)}</TableBody>
        </Table>}
    <TablePagination {...paging} pageCount={tablePageCount(agents.data?.total, paging.pageSize)} pending={agents.isFetching} />
  </div>
}
