import { ThumbsDown, ThumbsUp } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import type { Feedback, FeedbackRating } from './api'
import { ChatMessageAction } from './message-actions'

const actions = [
  { rating: 'good', label: '好的回答', Icon: ThumbsUp, prompt: '哪些地方做得好？' },
  { rating: 'bad', label: '坏的回答', Icon: ThumbsDown, prompt: '哪里有问题，应该怎么改？' },
] as const

export function ReplyFeedback({ feedback, submit }: {
  feedback?: Feedback | null
  submit: (rating: FeedbackRating, reason: string) => Promise<Feedback>
}) {
  const id = useId()
  const [selected, setSelected] = useState<FeedbackRating>()
  const [reason, setReason] = useState('')
  const [pending, setPending] = useState(false)
  const [saved, setSaved] = useState<FeedbackRating>()
  const submitted = feedback?.rating ?? saved
  const action = actions.find((item) => item.rating === selected)

  async function send() {
    if (!selected || !reason.trim() || pending) return
    setPending(true)
    try {
      const result = await submit(selected, reason.trim())
      setSaved(result.rating)
      setSelected(undefined)
      toast.success(result.job_id ? '已提交反馈，正在提炼经验' : '已提交反馈')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '反馈提交失败，请重试')
    } finally {
      setPending(false)
    }
  }

  return <>
    {actions.map(({ rating, label, Icon }) => (
      <ChatMessageAction key={rating} label={submitted === rating ? label + '（已提交）' : label}
        pressed={submitted === rating} disabled={pending || Boolean(submitted)}
        onClick={() => { setReason(''); setSelected(rating) }}>
        <Icon aria-hidden='true' />
      </ChatMessageAction>
    ))}
    {action && <Dialog open onOpenChange={(open) => { if (!open && !pending) setSelected(undefined) }}>
      <DialogContent showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>{action.label}</DialogTitle>
          <DialogDescription>启用用户反馈记忆来源时，系统将从本轮问答中提炼经验。</DialogDescription>
        </DialogHeader>
        <form id={id} onSubmit={(event) => { event.preventDefault(); void send() }}>
          <Field>
            <FieldLabel htmlFor={id + '-reason'}>反馈原因 <span className='text-destructive'>*</span></FieldLabel>
            <Textarea id={id + '-reason'} value={reason} onChange={(event) => setReason(event.target.value)}
              placeholder={action.prompt} maxLength={1500} required disabled={pending} />
          </Field>
        </form>
        <DialogFooter>
          <Button type='button' variant='outline' disabled={pending} onClick={() => setSelected(undefined)}>取消</Button>
          <Button type='submit' form={id} disabled={pending || !reason.trim()}>{pending ? '正在提交…' : '提交反馈'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </>
}
