import { useId, useState } from 'react'
import { Field, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  Pagination, PaginationContent, PaginationEllipsis, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious,
} from '@/components/ui/pagination'

type TablePaginationProps = {
  page: number
  pageCount?: number
  pageSize: number
  onPageSizeChange: (size: number) => void
  hasNext?: boolean
  pending?: boolean
  onPageChange: (page: number) => void
}

export function TablePagination({ page, pageCount, pageSize, onPageSizeChange, hasNext, pending = false, onPageChange }: TablePaginationProps) {
  const sizeId = useId()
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

  return <div className='flex flex-wrap items-center justify-center gap-3'>
    <Field orientation='horizontal' className='w-auto'>
      <FieldLabel htmlFor={sizeId}>每页条数</FieldLabel>
      <Select value={String(pageSize)} onValueChange={(value) => onPageSizeChange(Number(value))}>
        <SelectTrigger id={sizeId} size='sm'><SelectValue /></SelectTrigger>
        <SelectContent>
          {PAGE_SIZES.map((size) => <SelectItem key={size} value={String(size)}>{size}</SelectItem>)}
        </SelectContent>
      </Select>
    </Field>
    <div>
      <Pagination aria-label='表格分页'>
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
    </div>
  </div>
}

const PAGE_SIZES = [12, 24, 36, 48, 60] as const
export const TABLE_PAGE_SIZE = PAGE_SIZES[0]

export function tablePageCount(total = 0, pageSize: number = TABLE_PAGE_SIZE) {
  return Math.max(1, Math.ceil(total / pageSize))
}

export function useLocalTablePage<T>(rows: readonly T[], resetKey = '') {
  const paging = useServerTablePage(resetKey)
  const count = tablePageCount(rows.length, paging.pageSize)
  const page = Math.min(paging.page, count - 1)
  const start = page * paging.pageSize
  return {
    rows: rows.slice(start, start + paging.pageSize),
    pagination: { ...paging, page, pageCount: count },
  }
}

export function useServerTablePage(resetKey = '') {
  const [pageSize, setPageSize] = useState<number>(TABLE_PAGE_SIZE)
  const [selection, setSelection] = useState({ resetKey, page: 0 })
  const page = selection.resetKey === resetKey ? selection.page : 0
  const onPageChange = (next: number) => setSelection({ resetKey, page: next })
  return {
    page, pageSize, offset: page * pageSize, onPageChange,
    onPageSizeChange: (size: number) => {
      setPageSize(size)
      onPageChange(0)
    },
  }
}
