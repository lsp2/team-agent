import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import { RequiredMark } from '@/components/required-mark'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { collaborationApi, type Board, type Definition } from './api'

const contextFields = [
  { key: 'background', label: '任务背景', required: false },
  { key: 'goal', label: '任务目标', required: true },
  { key: 'constraints', label: '约束', required: false },
  { key: 'acceptance', label: '验收标准', required: true },
] as const

const rules = [
  { key: 'auto_triage', label: '自动分解 Triage 任务', description: '启用调度后，由编排 Profile 生成任务计划。' },
  { key: 'auto_advance', label: '父任务完成后自动推进子任务', description: '父任务的结果将提供给子任务。关闭时可从看板手动推进。' },
  { key: 'auto_dispatch', label: '启用自动调度', description: '按任务依赖分配候选智能体，并遵循并发上限。' },
] as const

function initial(board?: Board): Definition {
  if (board) {
    const { member_names: _members, team_name: _team, ...definition } = board.definition
    return definition
  }
  return {
    name: '', max_parallel: 1, agent_ids: [], team_id: null, coordinator_id: '', executor_id: '',
    background: '', goal: '', constraints: '', acceptance: '', auto_triage: false, auto_advance: false, auto_dispatch: false,
  }
}

export function CollaborationEditor({ scope, board, restart, close, onSaved }: {
  scope: string; board?: Board; restart?: boolean; close: () => void; onSaved: (board: Board) => void
}) {
  const id = useId()
  const [input, setInput] = useState(() => initial(board))
  const [source, setSource] = useState<'agents' | 'team'>(board?.definition.team_id ? 'team' : 'agents')
  const [search, setSearch] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const options = useQuery({ queryKey: ['collaboration', scope, 'options'], queryFn: collaborationApi.options })
  const agents = options.data?.agents ?? []
  const teams = options.data?.teams ?? []
  const memberIds = source === 'agents' ? input.agent_ids : teams.find((team) => team.id === input.team_id)?.members ?? []
  const members = agents.filter((agent) => memberIds.includes(agent.id))
  const filtered = agents.filter((agent) => (agent.name + ' ' + agent.description).toLowerCase().includes(search.trim().toLowerCase()))
  const valid = Boolean(input.name.trim() && input.goal.trim() && input.acceptance.trim() &&
    members.some((agent) => agent.id === input.coordinator_id) && members.some((agent) => agent.id === input.executor_id) &&
    input.max_parallel >= 1 && input.max_parallel <= (options.data?.max_parallel ?? 0))

  function change<K extends keyof Definition>(key: K, value: Definition[K]) {
    setInput((current) => ({ ...current, [key]: value }))
  }

  function setMembers(ids: string[], teamId: string | null) {
    const available = teamId ? teams.find((team) => team.id === teamId)?.members ?? [] : ids
    setInput((current) => ({
      ...current, agent_ids: ids, team_id: teamId,
      coordinator_id: available.includes(current.coordinator_id) ? current.coordinator_id : '',
      executor_id: available.includes(current.executor_id) ? current.executor_id : '',
    }))
  }

  async function save() {
    if (!valid || saving) return
    setSaving(true)
    setError('')
    try {
      const next = restart && board ? await collaborationApi.restart(input, board) : await collaborationApi.save(input, board)
      toast.success(restart ? '协作任务已重开' : '协作任务已保存')
      onSaved(next)
    } catch (failure) {
      setConfirm(false)
      setError(failure instanceof Error ? failure.message : '无法保存协作任务')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet open onOpenChange={(open) => { if (!open && !saving) close() }}>
      <SheetContent className='sm:max-w-xl'>
        <SheetHeader>
          <SheetTitle>{restart ? '修改配置并重开' : board ? '配置协作任务' : '新建协作任务'}</SheetTitle>
          <SheetDescription>设置参与成员、共享上下文与调度规则。</SheetDescription>
        </SheetHeader>
        <ScrollArea className='min-h-0 flex-1 px-4' viewportClassName='p-1.5'>
          <form id={id} onSubmit={(event) => {
            event.preventDefault()
            if (!valid || saving) return
            if (restart) setConfirm(true)
            else void save()
          }}>
            <FieldGroup>
              {error && <Alert variant='destructive'><AlertDescription>{error}</AlertDescription></Alert>}
              <Field>
                <FieldLabel htmlFor={id + '-name'}>协作名称<RequiredMark /></FieldLabel>
                <Input id={id + '-name'} required maxLength={128} value={input.name}
                  onChange={(event) => change('name', event.target.value)} disabled={saving} />
              </Field>
              <Field>
                <FieldLabel htmlFor={id + '-parallel'}>最大同时运行任务数<RequiredMark /></FieldLabel>
                <Input id={id + '-parallel'} required type='number' min={1} max={options.data?.max_parallel}
                  step={1} value={input.max_parallel || ''} onChange={(event) => change('max_parallel', Number(event.target.value))}
                  disabled={saving} />
              </Field>
              <Field>
                <FieldLabel htmlFor={id + '-source'}>成员来源</FieldLabel>
                <Select value={source} disabled={saving} onValueChange={(value) => {
                  setSource(value === 'team' ? 'team' : 'agents')
                  setMembers([], null)
                  setSearch('')
                }}>
                  <SelectTrigger id={id + '-source'}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value='agents'>手动选择智能体</SelectItem>
                    <SelectItem value='team'>选择专家团</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              {options.isError && <Alert variant='destructive'>
                <AlertDescription>
                  {options.error.message}
                  <Button type='button' variant='outline' size='sm' onClick={() => void options.refetch()}>重试</Button>
                </AlertDescription>
              </Alert>}
              {source === 'team' ? (
                <Field>
                  <FieldLabel htmlFor={id + '-team'}>专家团<RequiredMark /></FieldLabel>
                  <Select value={input.team_id ?? ''} disabled={saving || options.isPending} onValueChange={(value) => setMembers([], value)}>
                    <SelectTrigger id={id + '-team'} aria-required><SelectValue placeholder='选择专家团' /></SelectTrigger>
                    <SelectContent>
                      {teams.map((team) => <SelectItem key={team.id} value={team.id}>{team.name}</SelectItem>)}
                      {!teams.length && <SelectItem value='unavailable' disabled>暂无可选专家团</SelectItem>}
                    </SelectContent>
                  </Select>
                  {members.length > 0 && <FieldDescription>{members.map((agent) => agent.name).join('、')}</FieldDescription>}
                </Field>
              ) : (
                <FieldSet disabled={saving}>
                  <FieldLegend variant='label'>候选智能体<RequiredMark /></FieldLegend>
                  <Input aria-label='搜索候选智能体' placeholder='搜索名称或描述' value={search} onChange={(event) => setSearch(event.target.value)} />
                  <FieldDescription>已选 {input.agent_ids.length} 位</FieldDescription>
                  {filtered.length > 0 ? <ScrollArea className='max-h-48' viewportClassName='max-h-48 p-1.5'>
                    <FieldGroup>
                      {filtered.map((agent) => {
                        const checked = input.agent_ids.includes(agent.id)
                        const checkboxId = id + '-' + agent.id
                        return <Field key={agent.id} orientation='horizontal'>
                          <Checkbox id={checkboxId} checked={checked} onCheckedChange={(next) => setMembers(
                            next === true ? [...input.agent_ids, agent.id] : input.agent_ids.filter((item) => item !== agent.id), null,
                          )} />
                          <FieldContent>
                            <FieldLabel htmlFor={checkboxId}>{agent.name}</FieldLabel>
                            {agent.description && <FieldDescription>{agent.description}</FieldDescription>}
                          </FieldContent>
                        </Field>
                      })}
                    </FieldGroup>
                  </ScrollArea> : <FieldDescription>{options.isPending ? '正在加载智能体…' : '暂无结果'}</FieldDescription>}
                </FieldSet>
              )}
              {(['coordinator_id', 'executor_id'] as const).map((key) => (
                <Field key={key}>
                  <FieldLabel htmlFor={id + '-' + key}>
                    {key === 'coordinator_id' ? '编排 Profile' : '默认执行者'}<RequiredMark />
                  </FieldLabel>
                  <Select value={input[key]} onValueChange={(value) => change(key, value)} disabled={saving || !members.length}>
                    <SelectTrigger id={id + '-' + key} aria-required><SelectValue placeholder='从候选成员中选择' /></SelectTrigger>
                    <SelectContent>
                      {members.map((agent) => <SelectItem key={agent.id} value={agent.id}>{agent.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </Field>
              ))}
              <FieldSet disabled={saving}>
                <FieldLegend>共享上下文</FieldLegend>
                <FieldGroup>
                  {contextFields.map(({ key, label, required }) => (
                    <Field key={key}>
                      <FieldLabel htmlFor={id + '-' + key}>{label}{required && <RequiredMark />}</FieldLabel>
                      <Textarea id={id + '-' + key} rows={3} required={required} maxLength={6000} value={input[key]}
                        onChange={(event) => change(key, event.target.value)} />
                    </Field>
                  ))}
                </FieldGroup>
              </FieldSet>
              <FieldSet disabled={saving}>
                <FieldLegend>调度规则</FieldLegend>
                <FieldGroup>
                  {rules.map(({ key, label, description }) => (
                    <Field key={key} orientation='horizontal'>
                      <FieldContent>
                        <FieldLabel htmlFor={id + '-' + key}>{label}</FieldLabel>
                        <FieldDescription>{description}</FieldDescription>
                      </FieldContent>
                      <Switch id={id + '-' + key} checked={input[key]} onCheckedChange={(checked) => change(key, checked)} disabled={saving} />
                    </Field>
                  ))}
                </FieldGroup>
              </FieldSet>
            </FieldGroup>
          </form>
        </ScrollArea>
        <SheetFooter>
          <Button type='button' variant='outline' onClick={close} disabled={saving}>取消</Button>
          <Button type='submit' form={id} disabled={!valid || saving}>{saving ? '正在保存…' : restart ? '保存并重开' : '保存'}</Button>
        </SheetFooter>
        <AlertDialog open={confirm} onOpenChange={(open) => { if (!saving) setConfirm(open) }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>重开协作任务</AlertDialogTitle>
              <AlertDialogDescription>旧执行将停止，现有计划与步骤结果将丢弃。{input.auto_triage
                ? '编排 Profile 将重新规划步骤。' : '默认执行者将按新配置执行。'}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={saving}>取消</AlertDialogCancel>
              <AlertDialogAction disabled={saving} onClick={(event) => {
                event.preventDefault()
                void save()
              }}>{saving ? '正在重开…' : '确认重开'}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  )
}
