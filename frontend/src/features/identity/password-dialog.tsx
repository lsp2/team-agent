import { useId, useState, type FormEvent } from 'react'
import { RequiredMark } from '@/components/required-mark'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

type PasswordDialogProps = {
  close: () => void
  restoreFocus: () => void
} & (
  | { mode: 'self'; save: (currentPassword: string, newPassword: string) => Promise<void> }
  | { mode: 'reset'; username: string; save: (newPassword: string) => Promise<void> }
)

export function PasswordDialog(props: PasswordDialogProps) {
  const id = useId()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const self = props.mode === 'self'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const data = new FormData(event.currentTarget)
    const newPassword = String(data.get('new_password') ?? '')
    setPending(true)
    setError('')
    try {
      if (props.mode === 'self') await props.save(String(data.get('current_password') ?? ''), newPassword)
      else await props.save(newPassword)
      props.close()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存失败，请重试')
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) props.close() }}>
      <DialogContent showCloseButton={!pending} onCloseAutoFocus={(event) => {
        event.preventDefault()
        props.restoreFocus()
      }}>
        <DialogHeader>
          <DialogTitle>{self ? '修改密码' : '重置密码'}</DialogTitle>
          <DialogDescription>{props.mode === 'self'
            ? '修改后，当前设备保持登录，其他会话将退出。'
            : '重置 ' + props.username + ' 的密码后，该账号的现有会话将退出。'}</DialogDescription>
        </DialogHeader>
        <form id={id + '-form'} onSubmit={submit} aria-busy={pending}>
          <fieldset className='space-y-4' disabled={pending}>
            {self && <Field>
              <FieldLabel htmlFor={id + '-current'} className='gap-0'>原密码<RequiredMark /></FieldLabel>
              <Input id={id + '-current'} name='current_password' type='password'
                autoComplete='current-password' maxLength={256} required />
            </Field>}
            <Field>
              <FieldLabel htmlFor={id + '-new'} className='gap-0'>新密码<RequiredMark /></FieldLabel>
              <Input id={id + '-new'} name='new_password' type='password' autoComplete='new-password'
                minLength={8} maxLength={256} aria-describedby={id + '-hint'} required />
              <FieldDescription id={id + '-hint'}>至少 8 个字符</FieldDescription>
            </Field>
          </fieldset>
          {error && <p role='alert' className='mt-3 text-sm text-destructive'>{error}</p>}
        </form>
        <DialogFooter>
          <Button type='button' variant='outline' disabled={pending} onClick={props.close}>取消</Button>
          <Button type='submit' form={id + '-form'} disabled={pending}>{pending ? '保存中…' : '保存密码'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
