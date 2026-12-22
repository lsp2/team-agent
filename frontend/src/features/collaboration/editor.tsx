import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { FileText, Settings2, SlidersHorizontal } from 'lucide-react'
import { toast } from 'sonner'
import { ConfigurationStepper } from '@/components/configuration-stepper'
import { RequiredMark } from '@/components/required-mark'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NumberInput } from '@/components/ui/number-input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { AgentMemberPicker } from '@/features/agents/member-picker'
import { collaborationApi, type Board, type Definition } from './api'

const steps = [
  { id: 'general', title: '基本设置', icon: Settings2 },
  { id: 'context', title: '共享上下文', icon: FileText },
  { id: 'rules', title: '调度规则', icon: SlidersHorizontal },
] as const
type Step = (typeof steps)[number]['id']
type MemberSource = 'agents' | 'team'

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

export function CollaborationEditor({ scope, board, close, onSaved }: {
  scope: string; board?: Board; close: () => void; onSaved: (board: Board) => void
}) {
  const id = useId()
  const [input, setInput] = useState(() => initial(board))
  const [source, setSource] = useState<MemberSource>(board?.definition.team_id ? 'team' : 'agents')
  const [step, setStep] = useState<Step>('general')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const options = useQuery({ queryKey: ['collaboration', scope, 'options'], queryFn: collaborationApi.options })
  const agents = options.data?.agents ?? []
  const teams = options.data?.teams ?? []
  const memberIds = source === 'agents' ? input.agent_ids : teams.find((team) => team.id === input.team_id)?.members ?? []
  const members = agents.filter((agent) => memberIds.includes(agent.id))
  const validParallel = Number.isInteger(input.max_parallel) && input.max_parallel >= 1 &&
    input.max_parallel <= (options.data?.max_parallel ?? 0)

  function change<K extends keyof Definition>(key: K, value: Definition[K]) {
    setInput((current) => ({ ...current, [key]: value }))
  }

  function setMembers(nextSource: MemberSource, ids: string[], teamId: string | null) {
    const available = nextSource === 'team' ? teams.find((team) => team.id === teamId)?.members ?? [] : ids
    setInput((current) => ({
      ...current, agent_ids: ids, team_id: teamId,
      coordinator_id: available.includes(current.coordinator_id) ? current.coordinator_id : '',
      executor_id: available.includes(current.executor_id) ? current.executor_id : '',
    }))
  }

  function changeSource(next: string) {
    const nextSource = next === 'team' ? 'team' : 'agents'
    setSource(nextSource)
    setMembers(nextSource, input.agent_ids, input.team_id)
  }

  function invalid(target: Step, message: string) {
    setStep(target)
    setError(message)
  }

  async function save() {
    if (saving || options.isPending || options.isError) return
    setError('')
    if (!input.name.trim() || !validParallel) {
      invalid('general', !input.name.trim() ? '请输入协作名称' : '请设置有效的最大同时运行任务数')
      return
    }
    if (!memberIds.length || members.length !== memberIds.length) {
      invalid('general', '请选择当前可用的候选智能体或专家团')
      return
    }
    if (!members.some((agent) => agent.id === input.coordinator_id) || !members.some((agent) => agent.id === input.executor_id)) {
      invalid('general', '请选择编排 Profile 和默认执行者')
      return
    }
    if (!input.goal.trim() || !input.acceptance.trim()) {
      invalid('context', !input.goal.trim() ? '请填写任务目标' : '请填写验收标准')
      return
    }
    setSaving(true)
    try {
      const payload = {
        ...input, name: input.name.trim(),
        agent_ids: source === 'agents' ? input.agent_ids : [],
        team_id: source === 'team' ? input.team_id : null,
      }
      const next = board ? await collaborationApi.restart(payload, board) : await collaborationApi.create(payload)
      toast.success(board ? '协作任务已重建' : '协作任务已保存')
      onSaved(next)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : board ? '无法重建协作任务' : '无法保存协作任务')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet open onOpenChange={(open) => { if (!open && !saving) close() }}>
      <SheetContent side='right' className='w-full gap-0 overflow-hidden sm:max-w-3xl' showCloseButton={!saving}>
        <SheetHeader className='shrink-0 border-b pe-12'>
          <SheetTitle>{board ? '配置协作任务' : '新建协作任务'}</SheetTitle>
          <SheetDescription>{board
            ? '重建会结束旧执行并清除旧计划与结果，随后按当前表单配置开始。'
            : '设置参与成员、共享上下文与调度规则。'}</SheetDescription>
        </SheetHeader>
        <form id={id} noValidate className='flex min-h-0 flex-1 flex-col'
          onSubmit={(event) => { event.preventDefault(); void save() }}>
          <ConfigurationStepper id={id} label='协作任务配置步骤' steps={steps} step={step} disabled={saving}
            onChange={(next) => { setStep(next); setError('') }} />
          <section className='flex min-h-0 flex-1' aria-labelledby={id + '-step-' + step}>
            <ScrollArea className='min-h-0 flex-1 px-4 pb-4 pr-5' viewportClassName='p-1.5'>
              {step === 'general' && (
                <fieldset disabled={saving} className='mt-3 space-y-4'>
                  <div className='grid min-w-0 gap-4 sm:grid-cols-2'>
                    <Field className='min-w-0 gap-1.5'>
                      <FieldLabel htmlFor={id + '-name'} className='gap-0'>协作名称<RequiredMark /></FieldLabel>
                      <Input id={id + '-name'} required maxLength={128} value={input.name}
                        onChange={(event) => change('name', event.target.value)} />
                    </Field>
                    <Field className='min-w-0 gap-1.5'>
                      <FieldLabel htmlFor={id + '-parallel'} className='gap-0'>最大同时运行任务数<RequiredMark /></FieldLabel>
                      <NumberInput id={id + '-parallel'} name='max_parallel' min={1} max={options.data?.max_parallel}
                        step={1} smallStep={1} snapOnStep format={{ maximumFractionDigits: 0 }} required
                        value={input.max_parallel || null} disabled={saving || options.isPending}
                        onValueChange={(value) => change('max_parallel', value ?? 0)} />
                    </Field>
                  </div>
                  <Tabs value={source} onValueChange={changeSource}>
                    <FieldLabel>成员来源</FieldLabel>
                    <TabsList aria-label='成员来源'>
                      <TabsTrigger value='agents' disabled={saving}>手动选择智能体</TabsTrigger>
                      <TabsTrigger value='team' disabled={saving}>选择专家团</TabsTrigger>
                    </TabsList>
                    <TabsContent value='agents'>
                      <AgentMemberPicker id={id + '-members'} label='候选智能体' agents={agents} eligible={agents}
                        value={input.agent_ids} onChange={(ids) => setMembers('agents', ids, input.team_id)}
                        disabled={saving} loading={options.isPending} fallbackNames={board?.definition.member_names} />
                    </TabsContent>
                    <TabsContent value='team'>
                      <Field className='min-w-0 gap-1.5'>
                        <FieldLabel htmlFor={id + '-team'} className='gap-0'>专家团<RequiredMark /></FieldLabel>
                        <Select value={input.team_id ?? ''} disabled={saving || options.isPending}
                          onValueChange={(value) => setMembers('team', input.agent_ids, value)}>
                          <SelectTrigger id={id + '-team'} aria-required><SelectValue placeholder='选择专家团' /></SelectTrigger>
                          <SelectContent>
                            {teams.map((team) => <SelectItem key={team.id} value={team.id}>{team.name}</SelectItem>)}
                            {!teams.length && <SelectItem value='unavailable' disabled>暂无可选专家团</SelectItem>}
                          </SelectContent>
                        </Select>
                        {members.length > 0 && <FieldDescription>{members.map((agent) => agent.name).join('、')}</FieldDescription>}
                      </Field>
                    </TabsContent>
                  </Tabs>
                  <div className='grid min-w-0 gap-4 sm:grid-cols-2'>
                    {(['coordinator_id', 'executor_id'] as const).map((key) => (
                      <Field key={key} className='min-w-0 gap-1.5'>
                        <FieldLabel htmlFor={id + '-' + key} className='gap-0'>
                          {key === 'coordinator_id' ? '编排 Profile' : '默认执行者'}<RequiredMark />
                        </FieldLabel>
                        <Select value={input[key]} onValueChange={(value) => change(key, value)} disabled={saving || !members.length}>
                          <SelectTrigger id={id + '-' + key} aria-required><SelectValue placeholder='从候选成员中选择' /></SelectTrigger>
                          <SelectContent>
                            {members.map((agent) => <SelectItem key={agent.id} value={agent.id}>{agent.name}</SelectItem>)}
                          </SelectContent>
                        </Select>
                        <FieldDescription>{key === 'coordinator_id'
                          ? '负责首次规划和分配步骤。'
                          : '直接执行任务，或接手计划中未指定执行者的步骤。'}</FieldDescription>
                      </Field>
                    ))}
                  </div>
                </fieldset>
              )}
              {step === 'context' && (
                <fieldset disabled={saving} className='mt-3 grid min-w-0 gap-4'>
                  {contextFields.map(({ key, label, required }) => (
                    <Field key={key} className='min-w-0 gap-1.5'>
                      <FieldLabel htmlFor={id + '-' + key} className='gap-0'>{label}{required && <RequiredMark />}</FieldLabel>
                      <Textarea id={id + '-' + key} rows={4} required={required} maxLength={6000} value={input[key]}
                        onChange={(event) => change(key, event.target.value)} />
                    </Field>
                  ))}
                </fieldset>
              )}
              {step === 'rules' && (
                <fieldset disabled={saving} className='mt-3'>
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
                </fieldset>
              )}
            </ScrollArea>
          </section>
          {options.isError && <Alert variant='destructive' className='mx-4 mb-3 w-auto shrink-0'>
            <AlertDescription className='flex flex-wrap items-center gap-2'>
              {options.error.message}
              <Button type='button' variant='outline' size='sm' onClick={() => void options.refetch()}>重试</Button>
            </AlertDescription>
          </Alert>}
          {error && <Alert variant='destructive' className='mx-4 mb-3 w-auto shrink-0'><AlertDescription>{error}</AlertDescription></Alert>}
        </form>
        <SheetFooter className='shrink-0 flex-row flex-wrap justify-end border-t'>
          <Button type='button' variant='outline' onClick={close} disabled={saving}>取消</Button>
          <Button type='submit' form={id} disabled={saving || options.isPending || options.isError}>{board ? (saving ? '重建中…' : '重建') : (saving ? '正在保存…' : '保存')}</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
