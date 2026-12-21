import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FileTree, FileTreeFile, FileTreeFolder } from '@/components/ai-elements/file-tree'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { formatTableDate } from '@/lib/table-date'
import { skillsApi, type SkillSummary, type SkillPackageFile } from './api'
import { SkillSourceBadge, systemSkillCreator } from './skill-source-badge'

export function SkillDetailDialog({ scope, skill, open, onOpenChange, restoreFocus }: {
  scope: string
  skill: Pick<SkillSummary, 'id' | 'name' | 'description' | 'created_at' | 'is_builtin'>
  open: boolean
  onOpenChange: (open: boolean) => void
  restoreFocus: () => void
}) {
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className='max-h-[85dvh] grid-rows-[auto_minmax(0,1fr)] overflow-hidden sm:max-w-3xl'
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus() }}>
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
  return <div className='space-y-4'>
    <pre className='whitespace-pre-wrap rounded-md bg-muted p-4 text-xs leading-5 [overflow-wrap:anywhere]' tabIndex={0}>
      {detail.data.content}
    </pre>
    <div className='space-y-2'>
      <h3 className='text-sm font-medium'>技能包文件</h3>
      <SkillPackageTree files={detail.data.files ?? [{ path: 'SKILL.md', size: 0 }]} />
    </div>
  </div>
}

type PackageNode = { name: string; path: string; children?: Map<string, PackageNode> }

function SkillPackageTree({ files }: { files: SkillPackageFile[] }) {
  const root = new Map<string, PackageNode>()
  const expanded = new Set<string>()
  for (const file of files) {
    let children = root
    const parts = file.path.split('/')
    parts.forEach((name, index) => {
      const path = parts.slice(0, index + 1).join('/')
      if (index === parts.length - 1) {
        children.set(name, { name, path })
      } else {
        let folder = children.get(name)
        if (!folder?.children) {
          folder = { name, path, children: new Map() }
          children.set(name, folder)
        }
        expanded.add(path)
        children = folder.children!
      }
    })
  }
  function render(nodes: Map<string, PackageNode>): ReactNode {
    return Array.from(nodes.values()).map(node => node.children
      ? <FileTreeFolder key={node.path} path={node.path} name={node.name}>{render(node.children)}</FileTreeFolder>
      : <FileTreeFile key={node.path} path={node.path} name={node.name} />)
  }
  return <FileTree defaultExpanded={expanded} aria-label='技能包文件目录'>{render(root)}</FileTree>
}
