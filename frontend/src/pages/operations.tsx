const lanes = ['待分解', '待执行', '执行中', '已完成']

export function OperationsPage() {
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
