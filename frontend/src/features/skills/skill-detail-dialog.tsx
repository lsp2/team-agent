import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Bot, LayoutTemplate } from 'lucide-react'
import { isTemplate } from '@/features/agents/api'
import { visibilityGroup } from '@/features/agents/list-filters'
import { LoadingIndicator } from '@/components/loading-indicator'
import { ScopeBadge } from '@/components/scope-badge'
import { TABLE_PAGE_SIZE, TablePagination, tablePageCount, useServerTablePage } from '@/components/table-pagination'
import { FileTree, FileTreeFile, FileTreeFolder } from '@/components/ai-elements/file-tree'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Empty, EmptyHeader, EmptyMedia, EmptyDescription } from '@/components/ui/empty'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { formatTableDate } from '@/lib/table-date'
import { skillsApi, type LoadSkillAgents, type SkillAgent, type SkillSummary, type SkillPackageFile, type Skill } from './api'

type SkillTabsProps = {
  queryPrefix: readonly unknown[]
  skill: SkillSummary
  usageLabel: string
  initialTab: 'body' | 'agents'
  loadDetail?: (id: string) => Promise<Skill>
  loadAgents?: LoadSkillAgents
}

export function SkillDetailDialog({ open, onOpenChange, restoreFocus, ...props }: SkillTabsProps & {
  open: boolean
  onOpenChange: (open: boolean) => void
  restoreFocus: () => void
}) {
  const { skill } = props
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent expandable className='h-[75dvh] grid-rows-[auto_minmax(0,1fr)] overflow-hidden sm:max-w-3xl'
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus() }}>
      <DialogHeader className='min-w-0 pe-14'>
        <div className='flex min-w-0 items-center gap-2'>
          <DialogTitle className='truncate' title={skill.name}>{skill.name}</DialogTitle>
          {skill.is_builtin && <Badge variant='secondary'>内置</Badge>}
        </div>
        <DialogDescription className='text-xs'>创建时间 <time dateTime={skill.created_at}>{formatTableDate(skill.created_at)}</time></DialogDescription>
      </DialogHeader>
      <SkillTabs {...props} />
    </DialogContent>
  </Dialog>
}

function SkillTabs({ skill, queryPrefix, usageLabel, initialTab, loadDetail = skillsApi.detail, loadAgents = skillsApi.agents }: SkillTabsProps) {
  const [tab, setTab] = useState<string>(initialTab)
  const paging = useServerTablePage(skill.id)
  const detail = useQuery({
    queryKey: [...queryPrefix, 'detail', skill.id],
    queryFn: () => loadDetail(skill.id),
    enabled: tab !== 'agents',
  })
  const agents = useQuery({
    queryKey: [...queryPrefix, 'agents', skill.id, skill.bound_agents, paging.offset, paging.pageSize],
    queryFn: () => loadAgents(skill.id, paging.offset, paging.pageSize),
    enabled: tab === 'agents',
  })
  const total = agents.data?.total ?? skill.bound_agents
  return <Tabs value={tab} onValueChange={setTab} className='min-h-0 min-w-0 gap-4'>
    <TabsList variant='line' className='max-w-full shrink-0'>
      <TabsTrigger value='body'><span><span className='hidden sm:inline'>技能</span>正文</span></TabsTrigger>
      <TabsTrigger value='files'><span><span className='hidden sm:inline'>技能包</span>文件</span></TabsTrigger>
      <TabsTrigger value='agents'>{usageLabel}<span className='text-xs tabular-nums text-muted-foreground'>{total}</span></TabsTrigger>
    </TabsList>
    {['body', 'files'].map(section => (
      <TabsContent key={section} value={section} className='min-h-0'>
        <ScrollArea className='h-full' viewportClassName='p-1.5 [&>div]:!block'>
          {detail.isPending ? <LoadingIndicator label='正在加载技能' /> : detail.isError
            ? <Alert variant='destructive'><AlertDescription>{detail.error.message}</AlertDescription></Alert>
            : section === 'files' ? <SkillPackageTree files={detail.data.files ?? [{ path: 'SKILL.md', size: 0 }]} />
            : <div className='space-y-3'>
              {skill.description && <p className='whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]'>{skill.description}</p>}
              <pre className='whitespace-pre-wrap rounded-md bg-muted p-4 text-xs leading-5 [overflow-wrap:anywhere]' tabIndex={0}>
                {detail.data.content}
              </pre>
            </div>}
        </ScrollArea>
      </TabsContent>
    ))}
    <TabsContent value='agents' className='min-h-0'>
      <div className='flex h-full flex-col gap-4'>
        {agents.isPending ? <LoadingIndicator label={'正在加载' + usageLabel} /> : agents.isError
          ? <Alert variant='destructive'><AlertDescription>{agents.error.message}</AlertDescription></Alert>
          : agents.data.items.length ? <AgentList agents={agents.data.items} label={usageLabel} />
          : <Empty><EmptyHeader>
            <EmptyMedia variant='icon'><Bot /></EmptyMedia>
            <EmptyDescription>{skill.is_builtin ? '内置技能可在对话中直接使用，无需绑定。' : '暂无可见的' + usageLabel}</EmptyDescription>
          </EmptyHeader></Empty>}
        {(total > TABLE_PAGE_SIZE || paging.page > 0) && <TablePagination {...paging} pageCount={tablePageCount(total, paging.pageSize)} pending={agents.isFetching} />}
      </div>
    </TabsContent>
  </Tabs>
}

function AgentList({ agents, label }: { agents: SkillAgent[]; label: string }) {
  return <ScrollArea className='min-h-0 flex-1' viewportClassName='p-1.5 [&>div]:!block'>
    <ItemGroup className='gap-2' aria-label={label}>
      {agents.map(agent => {
        const scope = agent.visibility === 'group' ? 'group' : visibilityGroup(agent.visibility)
        const draft = agent.visibility !== 'group' && isTemplate(agent.visibility)
        const Icon = draft ? LayoutTemplate : Bot
        return <Item key={agent.id} role='listitem' size='sm' variant='outline'>
          <ItemMedia variant='icon' aria-hidden='true'><Icon /></ItemMedia>
          <ItemContent className='min-w-0'>
            <ItemTitle className='block w-full truncate' title={agent.name}>{agent.name}</ItemTitle>
            {agent.description && <ItemDescription className='break-words' title={agent.description}>{agent.description}</ItemDescription>}
          </ItemContent>
          <ScopeBadge scope={scope} />
          {draft && <Badge variant='outline'>草稿</Badge>}
        </Item>
      })}
    </ItemGroup>
  </ScrollArea>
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
