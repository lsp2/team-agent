import { Settings2, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { Board } from './api'

export function BoardActions({ board, busy, onConfigure, onDelete }: {
  board: Board; busy: boolean; onConfigure: (board: Board) => void; onDelete: (board: Board) => void
}) {
  const canDelete = !board.busy && board.state !== 'queued' && board.state !== 'running'
  return <div className='ms-auto flex justify-end gap-2'>
    <Button type='button' variant='ghost' size='icon-sm' aria-label='配置' title='配置'
      disabled={busy} onClick={() => onConfigure(board)}><Settings2 aria-hidden='true' /></Button>
    <Button type='button' variant='destructive' size='icon-sm' aria-label='删除' title='删除'
      disabled={busy || !canDelete} onClick={() => onDelete(board)}><Trash2 aria-hidden='true' /></Button>
  </div>
}
