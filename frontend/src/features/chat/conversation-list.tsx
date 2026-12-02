import { LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ChatSession } from './api'

const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })

function groupSessions(sessions: ChatSession[]) {
  const now = new Date()
  const today = dateFormat.format(now)
  now.setDate(now.getDate() - 1)
  const yesterday = dateFormat.format(now)
  const groups = new Map<string, ChatSession[]>()
  for (const session of sessions) {
    const date = dateFormat.format(new Date(session.updated_at))
    const label = date === today ? '今天' : date === yesterday ? '昨天' : date
    const rows = groups.get(label) ?? []
    rows.push(session)
    groups.set(label, rows)
  }
  return Array.from(groups)
}

type Props = {
  sessions: ChatSession[]
  selectedId?: string
  runningIds: ReadonlySet<string>
  disabled: boolean
  onSelect: (session: ChatSession) => void
}

export function ConversationList({ sessions, selectedId, runningIds, disabled, onSelect }: Props) {
  return groupSessions(sessions).map(([date, rows]) => (
    <section key={date} aria-label={date} className='min-w-0 space-y-1'>
      <h3 className='px-2 pt-2 text-xs font-medium text-muted-foreground'>{date}</h3>
      <ul className='space-y-0.5'>
        {rows.map((row) => {
          const running = row.running || runningIds.has(row.id)
          const unread = !running && Boolean(row.unread_turn_id)
          const label = [row.title, row.agent_name, running ? '执行中' : unread ? '查看未读结果' : ''].filter(Boolean).join('，')
          return (
            <li key={row.id} className='min-w-0'>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant={row.id === selectedId ? 'secondary' : 'ghost'} size='sm'
                    aria-current={row.id === selectedId ? 'true' : undefined}
                    aria-label={label} className='w-full min-w-0 max-w-full justify-start overflow-hidden px-2 text-start'
                    disabled={disabled} onClick={() => onSelect(row)}>
                    {running && <LoaderCircle aria-hidden='true' className='size-3.5 animate-spin text-primary motion-reduce:animate-none' />}
                    {unread && <span aria-hidden='true' className='size-2 shrink-0 rounded-full bg-primary' />}
                    <span className='min-w-0 flex-1 truncate'>{row.title}</span>
                    <span className='min-w-0 max-w-[40%] shrink-0 truncate text-xs font-normal text-muted-foreground'>{row.agent_name}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side='right' className='max-w-64 [overflow-wrap:anywhere]'>{label}</TooltipContent>
              </Tooltip>
            </li>
          )
        })}
      </ul>
    </section>
  ))
}
