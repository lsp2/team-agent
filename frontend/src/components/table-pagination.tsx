import { useState } from 'react'
import {
  Pagination, PaginationContent, PaginationEllipsis, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious,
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
  const lastPage = Math.max(page, (pageCount ?? page + 1) - 1)
  const firstVisible = pageCount === undefined ? page : Math.max(0, Math.min(page - 1, lastPage - 2))
  const lastVisible = pageCount === undefined ? page : Math.min(lastPage, firstVisible + 2)

  const navigation = (target: number, enabled: boolean) => ({
    href: enabled ? window.location.href : undefined,
    className: enabled ? 'cursor-pointer' : 'aria-disabled:pointer-events-none aria-disabled:opacity-50',
    'aria-disabled': !enabled || undefined,
    onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault()
      if (enabled) onPageChange(target)
    },
  })

  return <Pagination aria-label='表格分页'>
    <PaginationContent>
      <PaginationItem>
        <PaginationPrevious {...navigation(page - 1, !pending && page > 0)} aria-label='上一页' />
      </PaginationItem>
      {firstVisible > 0 && <PaginationItem><PaginationEllipsis /></PaginationItem>}
      {Array.from({ length: lastVisible - firstVisible + 1 }, (_, index) => {
        const target = firstVisible + index
        const active = target === page
        return <PaginationItem key={target}>
          <PaginationLink {...(!active && navigation(target, !pending))} isActive={active} aria-label={`第 ${target + 1} 页`}>
            {target + 1}
          </PaginationLink>
        </PaginationItem>
      })}
      {lastVisible < lastPage && <PaginationItem><PaginationEllipsis /></PaginationItem>}
      <PaginationItem>
        <PaginationNext {...navigation(page + 1, !pending && canNext)} aria-label='下一页' />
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
