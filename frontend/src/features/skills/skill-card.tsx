import { useRef, useState } from 'react'
import { Bot, Download, Hammer, Plus, Share2, Trash2 } from 'lucide-react'
import { formatTableDate } from '@/lib/table-date'
import { resourceCardVariants } from '@/components/card-grid'
import { UserDisplay } from '@/components/user-display'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ItemMedia } from '@/components/ui/item'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { LoadSkillAgents, SkillSummary, Skill } from './api'
import { SkillDetailDialog } from './skill-detail-dialog'

type SkillCardProps = {
  queryPrefix: readonly unknown[]
  skill: SkillSummary
  hub: boolean
  showAdded: boolean
  busy: boolean
  canAdd: boolean
  canShare: boolean
  canDelete: boolean
  onAdd: () => void
  onShare?: (button: HTMLButtonElement) => void
  addLabel?: string
  skillHubLabel?: string
  usageLabel?: string
  downloadUrl?: string
  loadAgents?: LoadSkillAgents
  loadDetail?: (id: string) => Promise<Skill>
  onRemove: () => void
}

export function SkillCard({ queryPrefix, skill, hub, showAdded, busy, canAdd, canShare, canDelete,
  onAdd, onShare, onRemove, addLabel = '添加到个人库', skillHubLabel = '来自 SkillHub',
  usageLabel = '绑定智能体', downloadUrl = '/api/v1/skills/' + encodeURIComponent(skill.id) + '/download', loadDetail, loadAgents }: SkillCardProps) {
  const [open, setOpen] = useState(false)
  const [initialTab, setInitialTab] = useState<'body' | 'agents'>('body')
  const usageRef = useRef<HTMLButtonElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  return (
    <Card ref={cardRef} role='listitem' tabIndex={0} aria-label={skill.name} aria-haspopup='dialog'
      onKeyDown={event => {
        if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
        event.preventDefault()
        setInitialTab('body')
        setOpen(true)
      }}
      className={resourceCardVariants({ interactive: true })}
      onClick={event => {
        const target = event.target as HTMLElement
        if (!event.currentTarget.contains(target) || target.closest('button, a, [role="button"], [role="img"]')) return
        setInitialTab('body')
        setOpen(true)
      }}>
      <CardHeader className='flex min-w-0 flex-row items-center gap-3 px-5'>
        <ItemMedia variant='icon' className='size-11 rounded-xl border-transparent bg-secondary text-secondary-foreground' aria-hidden='true'><Hammer className='size-5' /></ItemMedia>
        <div className='min-w-0 flex-1 space-y-1'>
          <CardTitle className='flex min-w-0 items-center gap-1.5 text-base leading-snug'>
            <span className='min-w-0 truncate' title={skill.name}>{skill.name}</span>
          </CardTitle>
          {((!hub && (skill.is_builtin || skill.from_skillhub || skill.from_share)) || (showAdded && skill.is_added)) && (
            <div className='flex min-w-0 items-center gap-1.5'>
              {!hub && skill.is_builtin && <Badge variant='secondary'>内置</Badge>}
              {!hub && skill.from_skillhub && <Badge variant='secondary'>{skillHubLabel}</Badge>}
              {!hub && skill.from_share && <Badge variant='secondary'>来自分享</Badge>}
              {showAdded && skill.is_added && <Badge variant='secondary'>已在库中</Badge>}
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent className='flex w-full min-w-0 flex-1 flex-col gap-3 px-5'>
        <CardDescription className='line-clamp-2 h-10 min-w-0 break-words leading-5 text-secondary-foreground' title={skill.description || undefined}>
          {skill.description?.trim() || '无描述'}
        </CardDescription>
        <div className='flex min-w-0 items-center gap-2 text-xs text-muted-foreground'>
          <div className='min-h-7 min-w-0 flex-1 [&>button]:w-full'>
            {!skill.is_builtin && <UserDisplay user={skill.creator} fallbackUsername={skill.creator_username} />}
          </div>
          <time dateTime={skill.created_at} className='shrink-0 whitespace-nowrap'>{formatTableDate(skill.created_at)}</time>
        </div>
        <div className='mt-auto flex min-w-0 items-center justify-between gap-2 border-t border-border/60 pt-3'>
          {skill.is_builtin && !skill.bound_agents ? (
            <span className='flex items-center gap-1.5 text-xs text-muted-foreground'><Bot className='size-4' />对话可直接使用</span>
          ) : (
            <Button ref={usageRef} size='xs' variant='ghost' className='-ms-2 min-w-0 shrink text-muted-foreground'
              aria-haspopup='dialog' onClick={() => { setInitialTab('agents'); setOpen(true) }}>
              <Bot aria-hidden='true' /><span className='truncate'>{usageLabel} {skill.bound_agents}</span>
            </Button>
          )}
          <div className='flex h-6 shrink-0 items-center gap-1'>
            {canAdd && <Tooltip>
              <TooltipTrigger asChild>
                <Button size='xs' variant='ghost' className='rounded-full' aria-label={addLabel}
                  disabled={busy} onClick={onAdd}><Plus /></Button>
              </TooltipTrigger>
              <TooltipContent>{addLabel}</TooltipContent>
            </Tooltip>}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button asChild size='xs' variant='ghost' className='rounded-full'>
                  <a href={downloadUrl} download aria-label={'下载 ' + skill.name}><Download /></a>
                </Button>
              </TooltipTrigger>
              <TooltipContent>下载技能包</TooltipContent>
            </Tooltip>
            {canShare && onShare && <Tooltip>
              <TooltipTrigger asChild>
                <Button size='xs' variant='ghost' className='rounded-full' aria-label={'共享 ' + skill.name}
                  disabled={busy} onClick={event => onShare(event.currentTarget)}><Share2 /></Button>
              </TooltipTrigger>
              <TooltipContent>共享到 SkillHub</TooltipContent>
            </Tooltip>}
            {canDelete && <Tooltip>
              <TooltipTrigger asChild>
                <Button size='xs' variant='ghost' className='rounded-full text-destructive hover:text-destructive' aria-label={'删除 ' + skill.name}
                  disabled={busy} onClick={onRemove}><Trash2 /></Button>
              </TooltipTrigger>
              <TooltipContent>删除</TooltipContent>
            </Tooltip>}
          </div>
        </div>
      </CardContent>
      <SkillDetailDialog queryPrefix={queryPrefix} skill={skill} open={open} onOpenChange={setOpen} loadDetail={loadDetail}
        usageLabel={usageLabel} loadAgents={loadAgents} initialTab={initialTab}
        restoreFocus={() => (initialTab === 'agents' ? usageRef : cardRef).current?.focus({ preventScroll: true })} />
    </Card>
  )
}
