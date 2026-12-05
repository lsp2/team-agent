import { Check, Copy } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export function ChatMessageAction({ label, disabled, pressed, onClick, children }: {
  label: string
  disabled?: boolean
  pressed?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type='button' variant={pressed ? 'secondary' : 'ghost'} size='icon-sm' className='rounded-full'
          aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // Some intranet browsers expose the API but block its use.
    }
  }
  const focus = document.activeElement
  const field = document.createElement('textarea')
  field.value = text
  field.readOnly = true
  field.tabIndex = -1
  field.className = 'fixed top-0 left-0 opacity-0 pointer-events-none'
  document.body.appendChild(field)
  try {
    field.focus({ preventScroll: true })
    field.select()
    if (!document.execCommand('copy')) throw new Error('Clipboard unavailable')
  } finally {
    field.remove()
    if (focus instanceof HTMLElement) focus.focus({ preventScroll: true })
  }
}

export function CopyMessageAction({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  const reset = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(reset.current), [])

  async function copy() {
    try {
      await copyText(text)
      setCopied(true)
      window.clearTimeout(reset.current)
      reset.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error('复制失败，请选中文本后重试')
    }
  }

  return <ChatMessageAction label={copied ? '已复制' : label} onClick={() => void copy()}>
    {copied ? <Check aria-hidden='true' /> : <Copy aria-hidden='true' />}
  </ChatMessageAction>
}
