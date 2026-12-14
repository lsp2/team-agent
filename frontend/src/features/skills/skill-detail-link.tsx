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
    <DialogContent className='flex max-h-[85vh] flex-col sm:max-w-3xl'>
      <DialogHeader>
        <DialogTitle>{skill.name}</DialogTitle>
        <DialogDescription>{skill.description || '技能正文'}</DialogDescription>
      </DialogHeader>
      <p className='shrink-0 text-xs text-muted-foreground'>创建时间 <time dateTime={skill.created_at}>{formatTableDate(skill.created_at)}</time></p>
      <SkillBody scope={scope} id={skill.id} />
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
  return <ScrollArea className='min-h-0 pr-3' viewportClassName='!h-auto max-h-[calc(85vh-8rem)]'>
    <pre className='whitespace-pre-wrap break-words rounded-md bg-muted p-4 text-xs leading-5'>{detail.data.content}</pre>
  </ScrollArea>
}
