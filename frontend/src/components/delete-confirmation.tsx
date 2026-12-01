import * as AlertDialog from '@radix-ui/react-alert-dialog'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'

export function DeleteConfirmation({ title, name, consequence, close, remove, restoreFocus }: {
  title: string
  name: string
  consequence?: string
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
      setError(failure instanceof Error ? failure.message : '删除失败，请重试')
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  return (
    <AlertDialog.Root open onOpenChange={(open) => { if (!open && !submitting.current) close() }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className='fixed inset-0 z-50 bg-black/50' />
        <AlertDialog.Content className='fixed left-1/2 top-1/2 z-50 grid max-h-[88vh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-lg border bg-background p-6 shadow-lg'
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
            else restoreFocus?.()
          }}>
          <AlertDialog.Title className='text-lg font-semibold'>{title}</AlertDialog.Title>
          <AlertDialog.Description className='break-words text-sm text-muted-foreground'>
            确认删除「{name}」？{consequence}
          </AlertDialog.Description>
          {error && <p role='alert' className='text-sm text-destructive'>{error}</p>}
          <div className='flex justify-end gap-2'>
            <AlertDialog.Cancel asChild><Button variant='outline' disabled={pending}>取消</Button></AlertDialog.Cancel>
            <Button variant='destructive' disabled={pending} onClick={() => void confirm()}>
              {pending ? '正在删除…' : '确认删除'}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
