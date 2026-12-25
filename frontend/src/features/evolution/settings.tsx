import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { useId, useState } from 'react'
import { Plus } from 'lucide-react'
import { Panel } from '@/components/panel'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { DataTable } from './data-table'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { TableCell, TableRow } from '@/components/ui/table'
import { get, methods, type Direction, type Provider, type Settings } from './api'
import type { Mutate } from './experience-dialog'
import { Picker, TextField } from './fields'

type ModelProps = {
  config?: Settings
  providers: Provider[]
  canEdit: boolean
  busy: boolean
  mutate: Mutate
}

function ModelForm({ config, providers, canEdit, busy, mutate }: ModelProps) {
  const [vendor, setVendor] = useState(config ? config.provider_id ?? 'default' : '')
  const [model, setModel] = useState(config?.model ?? '')
  const [strategy, setStrategy] = useState<Settings['strategy'] | ''>(config?.strategy ?? '')
  const models = providers.find((item) => item.id === vendor)?.models ?? []
  const placeholder = config ? undefined : '加载中…'
  return <form aria-busy={!config} className='grid gap-4 lg:grid-cols-3' onSubmit={(event) => {
    event.preventDefault()
    if (!config || !strategy) return
    void mutate('/settings', { provider_id: vendor === 'default' ? null : vendor, model: vendor === 'default' ? null : model, strategy },
      '已保存设置', 'PUT')
  }}>
    <Picker label='模型供应商' placeholder={placeholder} value={vendor} set={(value) => { setVendor(value); setModel('') }} disabled={!config || !canEdit || busy}
      items={[{ id: 'default', name: '使用目标智能体默认模型' }, ...providers]} />
    <Picker label='模型' placeholder={placeholder} value={model} set={setModel} required={!!vendor && vendor !== 'default'} disabled={!config || vendor === 'default' || !canEdit || busy}
      items={models.map((item) => ({ id: item.name, name: item.display_name }))} />
    <Picker label='经验使用策略' placeholder={placeholder} value={strategy} set={(value) => setStrategy(value as Settings['strategy'])}
      disabled={!config || !canEdit || busy} items={[
        { id: 'compact', name: '精简 · 1 条 / 256 Token' }, { id: 'standard', name: '标准 · 3 条 / 768 Token' },
        { id: 'full', name: '充分 · 5 条 / 1,500 Token' },
      ]} />
    {canEdit && <Button className='justify-self-start' disabled={!config || busy || (vendor !== 'default' && !model)}>保存设置</Button>}
  </form>
}

export function SettingsPanel({ scope, config, providers, canEdit, busy, mutate }: ModelProps & { scope: string }) {
  const [addingDirection, setAddingDirection] = useState(false)
  const paging = useServerTablePage()
  const listing = useQuery({
    queryKey: ['evolution', scope, 'directions-page', paging.offset, paging.pageSize],
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) => get<{ items: Direction[]; total: number }>('/directions?limit=' + paging.pageSize + '&offset=' + paging.offset, signal),
  })
  const directions = listing.data?.items ?? []
  return <div className='grid min-w-0 grid-cols-1 gap-4'>
    <Panel title='学习模型与经验使用'>
      <ModelForm key={config ? JSON.stringify([config.provider_id, config.model, config.strategy]) : 'loading'}
        config={config} providers={providers} canEdit={canEdit} busy={busy} mutate={mutate} />
    </Panel>
    <Panel title='学习方向' action={canEdit && <Button size='sm' onClick={() => setAddingDirection(true)}>
      <Plus aria-hidden='true' />新增学习方向
    </Button>}>
      <div className='grid min-w-0 grid-cols-1 gap-4'>
        {listing.isError && <Alert variant='destructive'>
          <AlertDescription className='flex items-center gap-3'>
            学习方向加载失败
            <Button variant='outline' size='sm' onClick={() => void listing.refetch()}>重试</Button>
          </AlertDescription>
        </Alert>}
        {(!listing.isError || listing.data) && <DataTable label='学习方向' pending={listing.isFetching}
          columns={['名称', '所属业务', '改进方式', '说明']}>
          {directions.map(row => <TableRow key={row.id}>
            <TableCell className='min-w-32 max-w-64 font-medium [overflow-wrap:anywhere]'>{row.name}</TableCell>
            <TableCell className='min-w-24 max-w-48 [overflow-wrap:anywhere]'>{row.business || '通用'}</TableCell>
            <TableCell className='whitespace-nowrap'>{methods[row.method]}</TableCell>
            <TableCell className='min-w-48 whitespace-normal text-muted-foreground [overflow-wrap:anywhere]'>{row.description}</TableCell>
          </TableRow>)}
        </DataTable>}
        <TablePagination {...paging} pageCount={tablePageCount(listing.data?.total, paging.pageSize)} pending={listing.isFetching} />
      </div>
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
