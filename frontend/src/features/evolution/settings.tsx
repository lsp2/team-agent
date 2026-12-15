import { useQuery } from '@tanstack/react-query'
import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { useId, useState } from 'react'
import { Plus } from 'lucide-react'
import { Panel } from '@/components/panel'
import { TableEmptyState } from '@/components/table-empty-state'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { get, methods, type Direction, type Provider, type Settings } from './api'
import type { Mutate } from './experience-dialog'
import { Picker, TextField } from './fields'

export function SettingsPanel({ scope, config, providers, canEdit, busy, mutate }: {
  scope: string
  config: Settings; providers: Provider[]
  canEdit: boolean; busy: boolean; mutate: Mutate
}) {
  const [vendor, setVendor] = useState(config.provider_id ?? 'default')
  const [model, setModel] = useState(config.model ?? '')
  const [strategy, setStrategy] = useState(config.strategy)
  const [addingDirection, setAddingDirection] = useState(false)
  const paging = useServerTablePage()
  const listing = useQuery({
    queryKey: ['evolution', scope, 'directions-page', paging.offset, paging.pageSize],
    queryFn: ({ signal }) => get<{ items: Direction[]; total: number }>('/directions?limit=' + paging.pageSize + '&offset=' + paging.offset, signal),
  })
  const directions = listing.data?.items ?? []
  const models = providers.find((item) => item.id === vendor)?.models ?? []
  return <div className='grid gap-4'>
    <Panel title='学习模型与经验使用'>
      <form className='grid gap-4 lg:grid-cols-3' onSubmit={(event) => {
        event.preventDefault()
        void mutate('/settings', { provider_id: vendor === 'default' ? null : vendor, model: vendor === 'default' ? null : model, strategy },
          '已保存设置', 'PUT')
      }}>
        <Picker label='模型供应商' value={vendor} set={(value) => { setVendor(value); setModel('') }} disabled={!canEdit || busy}
          items={[{ id: 'default', name: '使用目标智能体默认模型' }, ...providers]} />
        <Picker label='模型' value={model} set={setModel} required={vendor !== 'default'} disabled={vendor === 'default' || !canEdit || busy}
          items={models.map((item) => ({ id: item.name, name: item.display_name }))} />
        <Picker label='经验使用策略' value={strategy} set={(value) => setStrategy(value as Settings['strategy'])}
          disabled={!canEdit || busy} items={[
            { id: 'compact', name: '精简 · 1 条 / 256 Token' }, { id: 'standard', name: '标准 · 3 条 / 768 Token' },
            { id: 'full', name: '充分 · 5 条 / 1,500 Token' },
          ]} />
        {canEdit && <Button className='justify-self-start' disabled={busy || (vendor !== 'default' && !model)}>保存设置</Button>}
      </form>
    </Panel>
    <Panel title='学习方向' action={canEdit && <Button size='sm' onClick={() => setAddingDirection(true)}>
      <Plus aria-hidden='true' />新增学习方向
    </Button>}>
      {directions.length ? <Table aria-label='学习方向'>
        <TableHeader><TableRow><TableHead>名称</TableHead><TableHead>所属业务</TableHead><TableHead>改进方式</TableHead><TableHead>说明</TableHead></TableRow></TableHeader>
        <TableBody>{directions.map((row) => <TableRow key={row.id}>
          <TableCell>{row.name}</TableCell><TableCell>{row.business || '通用'}</TableCell>
          <TableCell>{methods[row.method]}</TableCell><TableCell className='whitespace-normal'>{row.description}</TableCell>
        </TableRow>)}</TableBody>
      </Table> : listing.isFetching ? <p role='status' className='text-sm text-muted-foreground'>正在加载学习方向…</p> : <TableEmptyState />}
      <TablePagination {...paging} pageCount={tablePageCount(listing.data?.total, paging.pageSize)} pending={listing.isFetching} />
    </Panel>
    {addingDirection && <DirectionDialog busy={busy} mutate={mutate} close={() => setAddingDirection(false)} />}
  </div>
}

function DirectionDialog({ busy, mutate, close }: { busy: boolean; mutate: Mutate; close: () => void }) {
  const id = useId()
  const [name, setName] = useState('')
  const [business, setBusiness] = useState('')
  const [description, setDescription] = useState('')
  const [method, setMethod] = useState('criteria')
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}>
    <DialogContent>
      <DialogHeader><DialogTitle>新增学习方向</DialogTitle></DialogHeader>
      <form id={id} className='grid gap-4' onSubmit={async (event) => {
        event.preventDefault()
        if (await mutate('/directions', { name, business, description, method }, '已新建学习方向')) close()
      }}>
        <TextField label='所属业务（留空为通用）' value={business} set={setBusiness} max={128} disabled={busy} />
        <TextField label='学习方向名称' value={name} set={setName} max={128} required disabled={busy} />
        <TextField label='学习方向说明' value={description} set={setDescription} max={2000} required multiline disabled={busy} />
        <Picker label='主要改进方式' value={method} set={setMethod} disabled={busy}
          items={Object.entries(methods).map(([id, name]) => ({ id, name }))} />
      </form>
      <DialogFooter>
        <Button type='button' variant='outline' disabled={busy} onClick={close}>取消</Button>
        <Button type='submit' form={id} disabled={busy}>保存</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
