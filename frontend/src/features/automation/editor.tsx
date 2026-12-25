import { useQuery } from '@tanstack/react-query'
import { BookOpen, Check } from 'lucide-react'
import { useId, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { RequiredMark } from '@/components/required-mark'
import { ResourceCreator } from '@/components/username-avatar'
import { SkillSourceBadge, systemSkillCreator } from '@/features/skills/skill-source-badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { formatTableDate } from '@/lib/table-date'
import { chatApi } from '@/features/chat/api'
import { automationApi, type AutomationAgent, type Schedule, type Task } from './api'
import { frequencyLabels, periodLabels, unitLabels, weekdayLabels } from './schedule'

const periodic: Schedule = { kind: 'periodic', period: 'day', time: '09:00' }
const oneTo = (last: number) => Array.from({ length: last }, (_, index) => index + 1)
const weekdays = weekdayLabels.map((label, index) => [String(index + 1), label] as const)
const months = oneTo(12).map((month) => [String(month), month + ' 月'] as const)

function SelectField({ id, label, value, options, onChange, disabled }: {
  id: string
  label: string
  value: string
  options: readonly (readonly [string, string])[]
  onChange: (value: string) => void
  disabled?: boolean
}) {
  return (
    <Field className='gap-2'>
      <FieldLabel htmlFor={id} className='gap-0'>{label}<RequiredMark /></FieldLabel>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id} aria-required className='w-full'><SelectValue /></SelectTrigger>
        <SelectContent>{options.map(([key, text]) => <SelectItem key={key} value={key}>{text}</SelectItem>)}</SelectContent>
      </Select>
    </Field>
  )
}

function ScheduleFields({ value, onChange }: { value: Schedule; onChange: (schedule: Schedule) => void }) {
  const id = useId()
  return (
    <FieldGroup className='gap-4'>
      <SelectField id={id + '-frequency'} label='执行频率' value={value.kind} options={Object.entries(frequencyLabels)}
        onChange={(kind) => onChange(kind === 'periodic' ? periodic
          : kind === 'interval' ? { kind, every: 5, unit: 'minute', weekdays: [] }
            : { kind: 'once', date: '', time: '09:00' })} />
      {value.kind === 'interval' ? (
        <>
          <div className='grid grid-cols-2 gap-3'>
            <Field className='gap-2'>
              <FieldLabel htmlFor={id + '-every'} className='gap-0'>间隔<RequiredMark /></FieldLabel>
              <Input id={id + '-every'} type='number' min={1} step={1} required value={value.every || ''}
                onChange={(event) => onChange({ ...value, every: Number(event.target.value) })} />
            </Field>
            <SelectField id={id + '-unit'} label='单位' value={value.unit} options={Object.entries(unitLabels)}
              onChange={(unit) => onChange({ ...value, unit: unit as typeof value.unit })} />
          </div>
          <FieldSet className='gap-2'>
            <FieldLegend variant='label' className='mb-0'>执行星期</FieldLegend>
            <div className='grid grid-cols-2 gap-2 sm:grid-cols-4'>
              {weekdays.map(([day, label]) => {
                const selected = value.weekdays.includes(Number(day))
                return <Field key={day} orientation='horizontal' className='gap-2'>
                  <Checkbox id={id + '-weekday-' + day} checked={selected}
                    onCheckedChange={(checked) => onChange({ ...value, weekdays: checked
                      ? [...value.weekdays, Number(day)] : value.weekdays.filter((item) => item !== Number(day)) })} />
                  <FieldLabel htmlFor={id + '-weekday-' + day}>{label}</FieldLabel>
                </Field>
              })}
            </div>
            <FieldDescription>留空时每天均可运行。</FieldDescription>
          </FieldSet>
        </>
      ) : (
        <>
          {value.kind === 'periodic' ? (
            <>
              <SelectField id={id + '-period'} label='周期' value={value.period}
                options={Object.entries(periodLabels).map(([key, label]) => [key, '每' + label] as const)}
                onChange={(period) => onChange({ kind: 'periodic', period: period as typeof value.period, time: value.time,
                  ...(period === 'week' ? { weekday: 1 } : {}),
                  ...(period === 'month' || period === 'year' ? { day: 1 } : {}),
                  ...(period === 'year' ? { month: 1 } : {}) })} />
              {value.period === 'week' && <SelectField id={id + '-day-of-week'} label='执行星期'
                value={String(value.weekday)} options={weekdays} onChange={(weekday) => onChange({ ...value, weekday: Number(weekday) })} />}
              {value.period === 'year' && <SelectField id={id + '-month'} label='月份' value={String(value.month)}
                options={months} onChange={(month) => {
                  const nextMonth = Number(month)
                  const lastDay = new Date(Date.UTC(2000, nextMonth, 0)).getUTCDate()
                  onChange({ ...value, month: nextMonth, day: Math.min(value.day ?? 1, lastDay) })
                }} />}
              {(value.period === 'year' || value.period === 'month') && <SelectField id={id + '-day'} label='日期'
                value={String(value.day)}
                options={oneTo(value.month ? new Date(Date.UTC(2000, value.month, 0)).getUTCDate() : 31)
                  .map((day) => [String(day), day + ' 日'] as const)}
                onChange={(day) => onChange({ ...value, day: Number(day) })} />}
            </>
          ) : (
            <Field className='gap-2'>
              <FieldLabel htmlFor={id + '-date'} className='gap-0'>执行日期<RequiredMark /></FieldLabel>
              <Input id={id + '-date'} required type='date' value={value.date} onChange={(event) => onChange({ ...value, date: event.target.value })} />
            </Field>
          )}
          <Field className='gap-2'>
            <FieldLabel htmlFor={id + '-time'} className='gap-0'>执行时间<RequiredMark /></FieldLabel>
            <Input id={id + '-time'} type='time' required value={value.time} onChange={(event) => onChange({ ...value, time: event.target.value })} />
          </Field>
        </>
      )}
    </FieldGroup>
  )
}

export function TaskEditor({ task, agent, timezone, close, onSave }: {
  task?: Task
  agent?: AutomationAgent
  timezone: string
  close: () => void
  onSave: (task: Task) => void
}) {
  const formId = useId()
  const candidates = useQuery({ queryKey: ['automation', 'agent-candidates'], enabled: !task,
    queryFn: ({ signal }) => automationApi.agents(signal, true) })
  const agents = task ? (agent ? [agent] : []) : candidates.data?.items ?? []
  const [selectedAgentId, setAgentId] = useState<string>()
  const agentId = task?.agent_id ?? agents.find((item) => item.id === (selectedAgentId ?? agent?.id))?.id ?? agents[0]?.id ?? ''
  const [name, setName] = useState(task?.name ?? '')
  const [description, setDescription] = useState(task?.description ?? '')
  const [schedule, setSchedule] = useState<Schedule>(task?.schedule ?? periodic)
  const [skillIds, setSkillIds] = useState<string[]>(task?.skill_ids ?? [])
  const [saving, setSaving] = useState(false)
  const options = useQuery({ queryKey: ['automation-skill-options', agentId],
    queryFn: ({ signal }) => chatApi.options(agentId, signal, false), enabled: Boolean(agentId), staleTime: 0 })
  const skills = options.data?.skills ?? []
  const visibleSkills = skillIds.filter((id) => skills.some((skill) => skill.id === id))

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || !options.data || options.isError || !agentId || !name.trim() || !description.trim()) return
    setSaving(true)
    try {
      const saved = await automationApi.save(agentId, {
        name: name.trim(), description: description.trim(), skill_ids: visibleSkills, schedule,
      }, task?.id)
      toast.success(task ? '任务已更新' : '任务已创建')
      onSave(saved)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存任务失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet open onOpenChange={(open) => { if (!open && !saving) close() }}>
      <SheetContent className='w-full sm:max-w-lg'>
        <SheetHeader>
          <SheetTitle>{task ? '编辑任务' : '新建任务'}</SheetTitle>
          <SheetDescription>执行时区 {task?.timezone ?? (timezone || candidates.data?.timezone)}</SheetDescription>
        </SheetHeader>
        <ScrollArea className='min-h-0 flex-1' viewportClassName='p-1.5'>
          <form id={formId} className='px-2 pb-2' onSubmit={(event) => void submit(event)}>
            <FieldGroup className='gap-5'>
              <SelectField id={formId + '-agent'} label='智能体' value={agentId} disabled={Boolean(task) || !agents.length}
                options={agents.map((agent) => [agent.id, agent.name] as const)}
                onChange={(id) => { setAgentId(id); setSkillIds([]) }} />
              {!task && candidates.isPending && <FieldDescription>正在加载智能体…</FieldDescription>}
              {!task && candidates.isError && <Button type='button' variant='outline' size='sm'
                onClick={() => void candidates.refetch()}>重新加载智能体</Button>}
              {!task && candidates.isSuccess && !agents.length && <FieldDescription>暂无可绑定的智能体。</FieldDescription>}
              <Field className='gap-2'>
                <FieldLabel htmlFor={formId + '-name'} className='gap-0'>任务名<RequiredMark /></FieldLabel>
                <Input id={formId + '-name'} required maxLength={128} value={name} onChange={(event) => setName(event.target.value)} />
              </Field>
              <Field className='gap-2'>
                <FieldLabel htmlFor={formId + '-description'} className='gap-0'>描述<RequiredMark /></FieldLabel>
                <Textarea id={formId + '-description'} required maxLength={24000} rows={4} value={description}
                  placeholder='描述每次运行要完成的工作' onChange={(event) => setDescription(event.target.value)} />
              </Field>
              <ScheduleFields value={schedule} onChange={setSchedule} />
              <FieldSet className='gap-2'>
                <FieldLegend variant='label' className='mb-0'>附带技能</FieldLegend>
                {agentId && options.isPending && <FieldDescription>正在加载技能…</FieldDescription>}
                {options.isError && <Button type='button' variant='outline' size='sm' onClick={() => void options.refetch()}>重新加载技能</Button>}
                {options.isSuccess && !skills.length && <FieldDescription>该智能体暂无已绑定技能。</FieldDescription>}
                {options.isSuccess && visibleSkills.length !== skillIds.length &&
                  <FieldDescription>已解绑的技能会在保存时移除。</FieldDescription>}
                {skills.length > 0 && <ItemGroup className='gap-2' aria-label='已绑定技能'>
                  {skills.map((skill) => {
                    const checked = visibleSkills.includes(skill.id)
                    return (
                      <div key={skill.id} role='listitem'>
                        <Item asChild size='sm' variant={checked ? 'muted' : 'outline'}
                          className='w-full flex-nowrap text-left transition-[background-color,box-shadow] duration-150 motion-reduce:transition-none enabled:aria-[pressed=false]:hover:bg-muted enabled:active:shadow-pressed aria-pressed:border-primary disabled:opacity-50'>
                          <button type='button' aria-pressed={checked}
                            disabled={saving || (visibleSkills.length >= 8 && !checked)}
                            onClick={() => setSkillIds((ids) => checked
                              ? ids.filter((id) => id !== skill.id) : [...ids, skill.id])}>
                            <ItemMedia variant='icon' aria-hidden='true'><BookOpen /></ItemMedia>
                            <ItemContent className='min-w-0'>
                              <ItemTitle className='block w-full break-words'>{skill.name}</ItemTitle>
                              {skill.description && <ItemDescription className='break-words' title={skill.description}>{skill.description}</ItemDescription>}
                              <div className='flex flex-wrap items-center gap-2'>
                                <SkillSourceBadge isBuiltin={skill.is_builtin} source={skill.source ?? undefined} />
                                <ResourceCreator username={skill.is_builtin ? systemSkillCreator : skill.creator_username} />
                                {skill.created_at && <span className='text-xs text-muted-foreground'>创建时间 <time dateTime={skill.created_at}>{formatTableDate(skill.created_at)}</time></span>}
                              </div>
                            </ItemContent>
                            <ItemActions className='w-4 shrink-0' aria-hidden='true'>
                              {checked && <Check className='size-4 text-primary' />}
                            </ItemActions>
                          </button>
                        </Item>
                      </div>
                    )
                  })}
                </ItemGroup>}
              </FieldSet>
            </FieldGroup>
          </form>
        </ScrollArea>
        <SheetFooter className='border-t sm:flex-row sm:justify-end'>
          <SheetClose asChild><Button variant='outline' disabled={saving}>取消</Button></SheetClose>
          <Button type='submit' form={formId} disabled={saving || !options.data || options.isError}>{saving ? '保存中…' : '保存'}</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}
