import { useState } from 'react'
import {
  Pagination, PaginationContent, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious,
} from '@/components/ui/pagination'

type TablePaginationProps = {
  page: number
  pageCount?: number
  hasNext?: boolean
  pending?: boolean
  onPageChange: (page: number) => void
}

export function TablePagination({ page, pageCount, hasNext, pending = false, onPageChange }: TablePaginationProps) {
  const canNext = hasNext ?? (pageCount !== undefined && page + 1 < pageCount)

  const navigation = (target: number, enabled: boolean) => ({
    href: enabled ? window.location.href : undefined,
    'aria-disabled': !enabled || undefined,
    className: 'aria-disabled:pointer-events-none aria-disabled:opacity-50',
    onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault()
      if (enabled) onPageChange(target)
    },
  })

  return <Pagination aria-label='表格分页'>
    <PaginationContent>
      <PaginationItem>
        <PaginationPrevious {...navigation(page - 1, !pending && page > 0)} aria-label='上一页' text='上一页' />
      </PaginationItem>
      <PaginationItem aria-live='polite'>
        <PaginationLink isActive aria-label={pageCount === undefined ? `第 ${page + 1} 页` : `第 ${page + 1} 页，共 ${pageCount} 页`}>
          {page + 1}
        </PaginationLink>
      </PaginationItem>
      <PaginationItem>
        <PaginationNext {...navigation(page + 1, !pending && canNext)} aria-label='下一页' text='下一页' />
      </PaginationItem>
    </PaginationContent>
  </Pagination>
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
