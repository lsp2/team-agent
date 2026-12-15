import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { auditPolicyApi, type AuditPolicyInput } from './api'

function AuditOptions({ label, options, selected, disabled, onChange }: {
  label: string
  options: string[]
  selected: string[]
  disabled: boolean
  onChange: (value: string[]) => void
}) {
  const id = useId()
  return <Card>
    <CardContent>
      <FieldSet disabled={disabled}>
        <FieldLegend>{label}</FieldLegend>
        <FieldGroup data-slot='checkbox-group'>
          {options.map((option, index) => <Field key={option} orientation='horizontal' data-disabled={disabled}>
            <Checkbox id={id + '-' + index} checked={selected.includes(option)} disabled={disabled}
              onCheckedChange={(checked) => onChange(checked === true
                ? [...selected, option] : selected.filter((item) => item !== option))} />
            <FieldLabel htmlFor={id + '-' + index}>{option}</FieldLabel>
          </Field>)}
        </FieldGroup>
      </FieldSet>
    </CardContent>
  </Card>
}

export function PlatformAuditPolicy({ scope, canWrite }: { scope: string; canWrite: boolean }) {
  const client = useQueryClient()
  const queryKey = ['platform', scope, 'audit-policy'] as const
  const policy = useQuery({ queryKey, queryFn: auditPolicyApi.read })
  const [draft, setDraft] = useState<AuditPolicyInput>()
  const save = useMutation({
    mutationFn: auditPolicyApi.save,
    onSuccess: (value) => {
      client.setQueryData(queryKey, value)
      setDraft(undefined)
      toast.success('审计记录配置已保存')
    },
    onError: (error) => toast.error('保存失败', { description: error.message }),
  })
  if (policy.isPending) return <Skeleton className='h-24 w-full' aria-label='正在加载审计配置' />
  if (!policy.data) return <Alert variant='destructive'><AlertDescription>
    <p>{policy.error?.message ?? '无法加载审计配置'}</p>
    <Button type='button' variant='outline' size='sm' onClick={() => void policy.refetch()}>重新加载</Button>
  </AlertDescription></Alert>

  const { available_kinds: kinds, available_domains: domains, ...stored } = policy.data
  const current = draft ?? stored
  const disabled = !canWrite || save.isPending

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (draft && !disabled) save.mutate(draft)
  }

  async function reload() {
    const result = await policy.refetch()
    if (result.isSuccess) {
      setDraft(undefined)
      save.reset()
    }
  }

  return <form aria-label='配置审计' onSubmit={submit} className='space-y-4'>
    <Item variant='outline'>
      <ItemContent>
        <ItemTitle>启用审计记录</ItemTitle>
        <ItemDescription>只记录当前租户符合所选类型和操作域的后续操作。历史记录保留，审计配置的修改始终留痕。</ItemDescription>
      </ItemContent>
      <ItemActions><Switch aria-label='启用审计记录' checked={current.enabled} disabled={disabled}
        onCheckedChange={(enabled) => setDraft({ ...current, enabled })} /></ItemActions>
    </Item>
    <div className='grid gap-4 md:grid-cols-2'>
      <AuditOptions label='类型' options={kinds} selected={current.kinds} disabled={disabled || !current.enabled}
        onChange={(value) => setDraft({ ...current, kinds: value })} />
      <AuditOptions label='操作域' options={domains} selected={current.domains} disabled={disabled || !current.enabled}
        onChange={(value) => setDraft({ ...current, domains: value })} />
    </div>
    {canWrite && <div className='flex justify-end gap-2'>
      {save.isError && <Button type='button' variant='outline' disabled={policy.isFetching}
        onClick={() => void reload()}>放弃更改并重新加载</Button>}
      <Button type='submit' disabled={disabled || !draft}>{save.isPending ? '保存中…' : '保存配置'}</Button>
    </div>}
  </form>
}
