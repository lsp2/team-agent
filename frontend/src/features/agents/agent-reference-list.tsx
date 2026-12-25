import type { ReactNode } from 'react'
import { Bot, LayoutTemplate } from 'lucide-react'
import { ScopeBadge } from '@/components/scope-badge'
import { StatusBadge } from '@/components/status-badge'
import { ResourceCreator } from '@/components/username-avatar'
import { Badge } from '@/components/ui/badge'
import {
  Item, ItemActions, ItemContent, ItemGroup, ItemMedia, ItemTitle,
} from '@/components/ui/item'
import { isTemplate, publicationLabels, publicationTones, type AgentReference } from './api'
import { visibilityGroup } from './list-filters'

export function AgentReferenceList({ agents, label }: { agents: readonly AgentReference[]; label: string }) {
  return <ItemGroup className='gap-2' aria-label={label}>
    {agents.map(agent => <AgentReferenceItem key={agent.id} agent={agent} />)}
  </ItemGroup>
}

type AgentReferenceItemProps = {
  agent: AgentReference
  compact?: boolean
  notice?: ReactNode
  actions?: ReactNode
}

export function AgentReferenceItem({ agent, compact = false, notice, actions }: AgentReferenceItemProps) {
  const scope = agent.visibility === 'group' ? 'group' : visibilityGroup(agent.visibility)
  const draft = agent.visibility !== 'group' && isTemplate(agent.visibility)
  const Icon = draft ? LayoutTemplate : Bot
  const status = agent.status
  const showStatus = status && !(draft && status === 'draft') && !(compact && status === 'published')
  return (
    <Item role='listitem' size='sm' variant={compact ? 'default' : 'outline'}
      className={compact ? 'min-w-0 flex-nowrap gap-2 rounded-none px-2 py-2.5' : 'min-w-0 flex-nowrap gap-2 px-3 py-2'}>
      {!compact && <ItemMedia variant='icon' aria-hidden='true'><Icon /></ItemMedia>}
      <ItemContent className='min-w-0'>
        <ItemTitle className='block w-full truncate' title={agent.name}>{agent.name}</ItemTitle>
        <div className='flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1'>
          <ScopeBadge scope={scope} />
          {draft && <Badge variant='outline'>草稿</Badge>}
          {showStatus && <StatusBadge tone={publicationTones[status]}>{publicationLabels[status]}</StatusBadge>}
          {notice}
          {scope === 'group'
            ? agent.group_name && <span className='min-w-0 truncate text-sm' title={agent.group_name}>{agent.group_name}</span>
            : <ResourceCreator user={agent.creator} username={agent.creator_username} />}
        </div>
      </ItemContent>
      {actions && <ItemActions>{actions}</ItemActions>}
    </Item>
  )
}
