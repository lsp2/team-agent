import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatTableDate } from '@/lib/table-date'
import { emptyContent, get, type Direction, type Experience, type Version } from './api'
import { ContentDetails, ContentFields, Detail, DetailList, Picker, TextField, type Choice } from './fields'

export type Operation =
  | { type: 'correct' }
  | { type: 'detail' | 'review' | 'revise' | 'release'; row: Experience }

const titles = { correct: '记录人工纠正', detail: '查看经验', review: '审核经验', revise: '提交新版本', release: '发布团队版' }

export type Mutate = (path: string, body: unknown, label: string, method?: string) => Promise<boolean>

export function ExperienceDialog({ operation, agents, teamAgents, agentVisibilities, directions, mutate, busy, close }: {
  operation: Operation; agents: Choice[]; teamAgents: Choice[]; agentVisibilities: ReadonlyMap<string, 'private' | 'team' | 'group'>; directions: Direction[]
  mutate: Mutate; busy: boolean; close: () => void
}) {
  const form = useId()
  const row = 'row' in operation ? operation.row : undefined
  const release = operation.type === 'release'
  const detail = operation.type === 'detail'
  const review = operation.type === 'review'
  const [content, setContent] = useState(row ? { ...row.content, evidence: release ? '' : row.content.evidence } : emptyContent)
  const [agentId, setAgentId] = useState(row && (!release || teamAgents.some((item) => item.id === row.agent_id)) ? row.agent_id : '')
  const [direction, setDirection] = useState(row?.direction_id ?? 'none')
  const [note, setNote] = useState('')
  const [action, setAction] = useState('approve')
  const [versionNumber, setVersionNumber] = useState('')
  const versions = useQuery({
    queryKey: ['evolution', 'versions', row?.id],
    queryFn: ({ signal }) => get<{ items: Version[] }>('/experiences/' + row?.id + '/versions', signal),
    enabled: detail && Boolean(row?.version),
  })
  const selected = versions.data?.items.find((version) => version.version === Number(versionNumber)) ??
    versions.data?.items.find((version) => version.active)
  const source = selected?.source ?? row?.source
  const base = '/experiences/' + row?.id
  const target = { agent_id: agentId, direction_id: direction === 'none' ? null : direction }

  async function submit() {
    let ok = false
    if (operation.type === 'correct') ok = await mutate('/corrections', { ...target, content }, '已提交审核')
    if (review) ok = await mutate(base + '/review', { action, content: action === 'approve' ? content : null, note }, '已保存审核结果')
    if (release) ok = await mutate(base + '/team', { ...target, content, source_note: note }, '已提交团队发布申请')
    if (operation.type === 'revise') {
      const directlyPublished = row?.scope === 'private' && agentVisibilities.get(row.agent_id) === 'private'
      ok = await mutate(base + '/candidate', content, directlyPublished ? '已更新版本' : '已提交候选版本', 'PUT')
    }
    if (ok) close()
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) close() }}>
    <DialogContent className='sm:max-w-xl' showCloseButton={!busy}>
      <DialogHeader>
        <DialogTitle>{titles[operation.type]}</DialogTitle>
        <DialogDescription>{release ? '请核对可共享的正文和证据，团队审核员将看到此表单内容。'
          : row?.content.title ?? '记录一个能在后续任务中复用的改进点。'}</DialogDescription>
      </DialogHeader>
      <ScrollArea viewportClassName='!h-auto max-h-[58vh] p-1.5'>
        {detail ? <div className='grid gap-4'>
          {row?.version ? <Select value={String(selected?.version ?? row.version)} onValueChange={setVersionNumber}>
            <SelectTrigger aria-label='经验版本' className='w-full'><SelectValue placeholder={'版本 ' + row.version} /></SelectTrigger>
            <SelectContent>{versions.data?.items.map((version) => <SelectItem key={version.version} value={String(version.version)}>
              版本 {version.version}{version.active ? ' · 当前版本' : ''} · {formatTableDate(version.created_at)}
            </SelectItem>)}</SelectContent>
          </Select> : null}
          <DetailList>
            {source && <Detail label='经验来源'>{source.name}{source.note ? '\n' + source.note : ''}</Detail>}
            {source?.reason && <Detail label='用户反馈'>{source.reason}</Detail>}
            {row?.decision && <Detail label='审核意见'>{row.decision}</Detail>}
            <ContentDetails content={selected?.content ?? content} />
          </DetailList>
        </div> : <form id={form} className='grid gap-4' onSubmit={(event) => { event.preventDefault(); void submit() }}>
          {(operation.type === 'correct' || release) && <>
            <Picker label={release ? '团队智能体' : '目标智能体'} value={agentId} set={setAgentId}
              items={release ? teamAgents : agents} required disabled={busy} />
            <Picker label='学习方向' value={direction} set={setDirection}
              items={[{ id: 'none', name: '未指定' }, ...directions.map((item) => ({
                id: item.id, name: item.business ? item.business + ' · ' + item.name : item.name,
              }))]} disabled={busy} />
          </>}
          {review && <>
            <Detail label='经验来源'>{row?.source.name}{row?.source.note ? '\n' + row.source.note : ''}</Detail>
            {row?.source.reason && <Detail label='用户反馈'>{row.source.reason}</Detail>}
            <Picker label='审核结论' value={action} set={setAction} disabled={busy}
              items={[{ id: 'approve', name: '通过' }, { id: 'return', name: '退回补充' }, { id: 'reject', name: '驳回' }]} />
          </>}
          {(!review || action === 'approve') && <ContentFields value={content} set={setContent} disabled={busy} />}
          {((review && action !== 'approve') || release) &&
            <TextField label={release ? '可共享的来源说明' : '审核意见'} multiline required
              value={note} set={setNote} max={release ? 500 : 600} disabled={busy} />}
        </form>}
      </ScrollArea>
      <DialogFooter>
        <Button type='button' variant='outline' onClick={close} disabled={busy}>{detail ? '关闭' : '取消'}</Button>
        {!detail && <Button type='submit' form={form} disabled={busy || ((operation.type === 'correct' || release) && !agentId)}>提交</Button>}
        {detail && row?.editable && selected && !selected.active && <Button disabled={busy} onClick={async () => {
          if (await mutate(base + '/versions/' + selected.version + '/restore', {}, '已恢复为版本 ' + selected.version)) close()
        }}>恢复此版本</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
