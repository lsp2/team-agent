import { useQuery } from '@tanstack/react-query'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { formatTableDate } from '@/lib/table-date'
import { skillsApi, type SkillSummary } from './api'

export function SkillDetailLink({ scope, skill }: { scope: string; skill: Pick<SkillSummary, 'id' | 'name' | 'description' | 'created_at'> }) {
  return <Dialog>
    <DialogTrigger asChild>
      <Button variant='link' size='sm' className='h-auto max-w-full whitespace-normal p-0 text-start text-foreground'>
        {skill.name}
      </Button>
    </DialogTrigger>
    <DialogContent expandable
      className='flex max-h-[85dvh] flex-col overflow-hidden duration-100 sm:max-w-3xl'
      overlayClassName='bg-black/10 duration-100 supports-[backdrop-filter:blur(2px)]:backdrop-blur-[2px]'>
      <DialogHeader className='shrink-0 pe-14'>
        <DialogTitle className='break-words'>{skill.name}</DialogTitle>
        <p className='text-xs text-muted-foreground'>创建时间 <time dateTime={skill.created_at}>{formatTableDate(skill.created_at)}</time></p>
      </DialogHeader>
      <ScrollArea type='auto' className='flex min-h-0 min-w-0 flex-auto overflow-hidden'
        viewportClassName='!h-auto min-w-0 p-1.5 [&>div]:!block'>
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
  return <pre tabIndex={0} className='whitespace-pre-wrap rounded-md bg-muted p-4 text-xs leading-5 [overflow-wrap:anywhere]'>
    {detail.data.content}
  </pre>
}
