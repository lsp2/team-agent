import { useId, type ReactNode } from 'react'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { type Content } from './api'

export type Choice = { id: string; name: string; visibility?: 'private' | 'team' }

export function Picker({ label, value, set, items, required, disabled, placeholder }: {
  label: string; value: string; set: (value: string) => void; items: Choice[]
  required?: boolean; disabled?: boolean; placeholder?: string
}) {
  const id = useId()
  return <Field className='gap-2'>
    <FieldLabel htmlFor={id}>{label}{required && <span className='text-destructive'>*</span>}</FieldLabel>
    <Select value={value} onValueChange={set} required={required} disabled={disabled}>
      <SelectTrigger id={id} className='w-full'><SelectValue placeholder={placeholder ?? '请选择'} /></SelectTrigger>
      <SelectContent>{items.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}</SelectContent>
    </Select>
  </Field>
}

export function TextField({ label, value, set, max, required, multiline, disabled }: {
  label: string; value: string; set: (value: string) => void; max: number; required?: boolean; multiline?: boolean; disabled?: boolean
}) {
  const id = useId()
  const props = { id, value, maxLength: max, required, disabled,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set(event.target.value) }
  return <Field className='gap-2'>
    <FieldLabel htmlFor={id}>{label}{required && <span className='text-destructive'>*</span>}</FieldLabel>
    {multiline ? <Textarea {...props} /> : <Input {...props} />}
  </Field>
}

const fields = [
  ['title', '经验名称', 128], ['trigger', '适用条件', 320], ['guidance', '操作建议', 2000],
  ['exceptions', '例外情况', 480], ['verification', '验证方式', 480], ['evidence', '来源证据', 1000],
] as const

export function ContentFields({ value, set, disabled }: {
  value: Content; set: (value: Content) => void; disabled?: boolean
}) {
  return <>{fields.map(([name, label, max], index) => <TextField key={name} label={label} value={value[name]}
    max={max} required={index < 3} multiline={index > 0} disabled={disabled}
    set={(text) => set({ ...value, [name]: text })} />)}</>
}

export function DetailList({ children }: { children: ReactNode }) {
  return <dl className='grid gap-4 text-sm'>{children}</dl>
}

export function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <div className='space-y-1'>
    <dt className='font-medium'>{label}</dt>
    <dd className='whitespace-pre-wrap break-words text-muted-foreground'>{children || '—'}</dd>
  </div>
}

export function ContentDetails({ content }: { content: Content }) {
  return <>{fields.map(([name, label]) => <Detail key={name} label={label}>{content[name]}</Detail>)}</>
}
