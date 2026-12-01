import { SlidersHorizontal, Workflow } from 'lucide-react'
import { useState } from 'react'
import { ModuleTabs } from '@/components/module-tabs'
import { Button } from '@/components/ui/button'

export function WorkflowPage() {
  const [inspect, setInspect] = useState(false)
  const [selected, setSelected] = useState('输入')

  return (
    <div className='flex min-w-0 flex-col'>
      <div className='flex items-center justify-between gap-3 border-b pb-2'>
        <h2 className='text-sm font-semibold'>编排画布</h2>
        <Button variant='outline' size='sm' aria-expanded={inspect} onClick={() => setInspect(!inspect)}>
          <SlidersHorizontal />
          运行面板
        </Button>
      </div>
      <div className={`grid ${inspect ? 'lg:grid-cols-[minmax(0,1fr)_260px]' : ''}`}>
        <div className='grid min-h-[420px] place-items-center rounded-lg border border-dashed bg-muted/30 bg-[radial-gradient(#cbd2df_1px,transparent_1px)] p-5 [background-size:16px_16px]'>
          <div className='rounded-lg border bg-background px-6 py-5 text-center'>
            <Workflow className='mx-auto mb-2 size-6 text-primary' />
            <p className='text-sm font-medium'>尚未载入工作流</p>
            <p className='mt-1 text-xs text-muted-foreground'>节点编排服务尚未接入</p>
          </div>
        </div>
        {inspect && (
          <section className='border-t lg:border-t-0 lg:border-l lg:pl-4'>
            <ModuleTabs labels={['输入', '输出']} value={selected} onChange={setSelected} />
            <p className='pt-4 text-sm text-muted-foreground'>
              {selected === '输入' ? '选定工作流后可查看输入参数。' : '执行后可查看输出 JSON。'}
            </p>
          </section>
        )}
      </div>
    </div>
  )
}
