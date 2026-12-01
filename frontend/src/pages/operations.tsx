import { EmptyView } from '@/components/empty-view'

const lanes = ['待分解', '待执行', '执行中', '已完成']
const columns = ['智能体', '定时任务', '任务详情']
const hints = ['智能体列表尚未接入', '选择智能体后查看任务', '选择任务后查看最近运行日志']

export function OperationsPage({ board }: { board: boolean }) {
  if (board) {
    return (
      <section aria-label='协作看板' className='flex min-w-0 flex-col gap-3'>
        <p className='text-xs text-muted-foreground'>协作任务尚未接入</p>
        <div className='grid gap-3 sm:grid-cols-2 xl:grid-cols-4'>
          {lanes.map((lane) => (
            <div key={lane} className='min-h-36 rounded-lg border border-dashed bg-muted/30 p-3 xl:min-h-60'>
              <h2 className='border-b pb-2 text-xs font-semibold'>{lane}</h2>
            </div>
          ))}
        </div>
      </section>
    )
  }

  return (
    <div className='grid min-w-0 md:grid-cols-[minmax(110px,0.7fr)_minmax(130px,1fr)_minmax(170px,1.4fr)]'>
      {columns.map((part, index) => (
        <section
          key={part}
          className={`min-w-0 border-b md:border-b-0 ${index ? 'md:border-l md:pl-4' : ''} ${index < 2 ? 'md:pr-4' : ''}`}
        >
          <h2 className='border-b pb-2 text-xs font-semibold'>{part}</h2>
          <EmptyView text={hints[index]} />
        </section>
      ))}
    </div>
  )
}
