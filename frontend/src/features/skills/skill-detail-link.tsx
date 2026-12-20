import { useQuery } from '@tanstack/react-query'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { formatTableDate } from '@/lib/table-date'
import { skillsApi, type SkillSummary } from './api'
import { SkillSourceBadge, systemSkillCreator } from './skill-source-badge'

export function SkillDetailLink({ scope, skill, open, onOpenChange }: {
  scope: string
  skill: Pick<SkillSummary, 'id' | 'name' | 'description' | 'created_at' | 'is_builtin'>
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogTrigger asChild>
      <Button variant='link' size='sm' title={skill.name} className='h-auto min-w-0 max-w-full justify-start p-0 text-start text-sm font-semibold text-foreground'>
        <span className='truncate'>{skill.name}</span>
      </Button>
    </DialogTrigger>
    <DialogContent className='max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)] overflow-hidden sm:max-w-3xl'>
      <DialogHeader className='pe-6'>
        <div className='flex items-center gap-2'>
          <DialogTitle className='break-words'>{skill.name}</DialogTitle>
          {skill.is_builtin && <SkillSourceBadge isBuiltin />}
        </div>
        {skill.is_builtin && <p className='text-xs text-muted-foreground'>创建者 {systemSkillCreator}</p>}
        <p className='text-xs text-muted-foreground'>创建时间 <time dateTime={skill.created_at}>{formatTableDate(skill.created_at)}</time></p>
      </DialogHeader>
      <ScrollArea type='auto' className='min-h-0 min-w-0' viewportClassName='p-1.5 [&>div]:!block'>
        <div className='space-y-3'>
          <DialogDescription className='whitespace-pre-wrap [overflow-wrap:anywhere]'>{skill.description || '技能正文'}</DialogDescription>
          <SkillBody scope={scope} id={skill.id} />
        </div>
      </ScrollArea>
    </DialogContent>
  </Dialog>
}

function SkillBody({ scope, id }: { scope: string; id: string }) {
  const detail = useQuery({
    queryKey: ['skill-detail', scope, id],
    queryFn: () => skillsApi.detail(id),
  })

  if (detail.isPending) return <p role='status' className='text-sm text-muted-foreground'>正在加载技能正文…</p>
  if (detail.isError) return <Alert variant='destructive'><AlertDescription>{detail.error.message}</AlertDescription></Alert>
  return <pre className='whitespace-pre-wrap rounded-md bg-muted p-4 text-xs leading-5 [overflow-wrap:anywhere]' tabIndex={0}>
    {detail.data.content}
  </pre>
}
