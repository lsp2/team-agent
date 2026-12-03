import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'

export function TableEmptyState() {
  return (
    <Empty className='border' role='status'>
      <EmptyHeader>
        <EmptyTitle className='text-sm'>暂无结果</EmptyTitle>
      </EmptyHeader>
    </Empty>
  )
}
