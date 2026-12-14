import { useState } from 'react'
import { Button } from '@/components/ui/button'

type TablePaginationProps = {
  page: number
  pageCount?: number
  hasNext?: boolean
  pending?: boolean
  onPageChange: (page: number) => void
}

export function TablePagination({ page, pageCount, hasNext, pending = false, onPageChange }: TablePaginationProps) {
  const canNext = hasNext ?? (pageCount !== undefined && page + 1 < pageCount)
  if (page === 0 && !canNext) return null

  return <nav aria-label='表格分页' className='flex items-center justify-end gap-2 py-4'>
    <span className='me-2 text-sm text-muted-foreground' aria-live='polite'>
      第 {page + 1} 页{pageCount !== undefined && ' / ' + pageCount}
    </span>
    <Button variant='outline' size='sm' type='button' disabled={pending || page === 0} onClick={() => onPageChange(page - 1)}>上一页</Button>
    <Button variant='outline' size='sm' type='button' disabled={pending || !canNext} onClick={() => onPageChange(page + 1)}>下一页</Button>
  </nav>
}

export const TABLE_PAGE_SIZE = 20

export function tablePageCount(total = 0) {
  return Math.max(1, Math.ceil(total / TABLE_PAGE_SIZE))
}

export function useLocalTablePage<T>(rows: readonly T[], resetKey = '', pageSize = TABLE_PAGE_SIZE) {
  const [selection, setSelection] = useState({ resetKey, page: 0 })
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const page = selection.resetKey === resetKey ? Math.min(selection.page, pageCount - 1) : 0
  return {
    rows: rows.slice(page * pageSize, (page + 1) * pageSize),
    pagination: { page, pageCount, onPageChange: (next: number) => setSelection({ resetKey, page: next }) },
  }
}

export function useServerTablePage(resetKey = '', pageSize = TABLE_PAGE_SIZE) {
  const [selection, setSelection] = useState({ resetKey, page: 0 })
  const page = selection.resetKey === resetKey ? selection.page : 0
  return { page, offset: page * pageSize, onPageChange: (next: number) => setSelection({ resetKey, page: next }) }
}
