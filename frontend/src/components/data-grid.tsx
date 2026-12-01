import Handsontable from 'handsontable/dist/handsontable.full.min.js'
import { useEffect, useRef } from 'react'
import 'handsontable/dist/handsontable.full.min.css'

type DataGridProps = {
  columns: string[]
  rows: string[][]
  label: string
  onRowSelect?: (row: number) => void
}

export function DataGrid({ columns, rows, label, onRowSelect }: DataGridProps) {
  const host = useRef<HTMLDivElement>(null)
  const selection = useRef(onRowSelect)
  useEffect(() => { selection.current = onRowSelect }, [onRowSelect])
  const signature = JSON.stringify([columns, rows])

  useEffect(() => {
    const element = host.current
    if (!element) return

    const grid = new Handsontable(element, {
      data: rows.map((row) => [...row]),
      colHeaders: [...columns],
      columns: columns.map((_, index) => ({ data: index, type: 'text' })),
      readOnly: true,
      rowHeaders: false,
      minRows: 0,
      minSpareRows: 0,
      rowHeights: 38,
      columnHeaderHeight: 36,
      height: rows.length ? Math.min(420, 52 + rows.length * 38) : 40,
      stretchH: 'all',
      colWidths: 105,
      fillHandle: false,
      contextMenu: false,
      ...(selection.current && {
        selectionMode: 'single',
        currentRowClassName: 'current-user-row',
        afterSelectionEnd: (row: number) => selection.current?.(row),
      }),
    })

    return () => grid.destroy()
    // signature 覆盖列与行的实际内容，避免每次渲染重建实例
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])

  return <div ref={host} className='workspace-grid relative isolate z-0 min-w-0 overflow-hidden' role='region' aria-label={label} />
}
