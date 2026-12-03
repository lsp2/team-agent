import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

export function DeleteConfirmation({ title, name, consequence, close, remove, restoreFocus, action = '删除' }: {
  title: string
  name: string
  consequence?: string
  action?: string
  close: () => void
  remove: () => Promise<void>
  restoreFocus?: () => void
}) {
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [trigger] = useState(() => document.activeElement)
  const submitting = useRef(false)

  async function confirm() {
    if (submitting.current) return
    submitting.current = true
    setPending(true)
    setError('')
    try {
      await remove()
      close()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : action + '失败，请重试')
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !submitting.current) close() }}>
      <AlertDialogContent onCloseAutoFocus={(event) => {
        event.preventDefault()
        if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
        else restoreFocus?.()
      }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className='break-words'>确认{action}「{name}」？{consequence}</AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role='alert' className='text-sm text-destructive'>{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel asChild><Button variant='outline' disabled={pending}>取消</Button></AlertDialogCancel>
          <Button variant='destructive' disabled={pending} onClick={() => void confirm()}>
            {pending ? '正在' + action + '…' : '确认' + action}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
