import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Card, CardContent } from '@/components/ui/card'
import {
  Questionnaire, QuestionnaireActions, QuestionnaireChoice, QuestionnaireChoices, QuestionnaireDescription,
  QuestionnaireError, QuestionnaireItem, QuestionnaireSubmit, QuestionnaireTitle,
} from '@/components/ui/questionnaire'
import type { ChatQuestion } from './api'

export function ChatQuestionnaire({ question, active, onAnswer }: {
  question: ChatQuestion
  active: boolean
  onAnswer: (choice: number) => Promise<void>
}) {
  const [submitted, setSubmitted] = useState<number>()
  const [busy, setBusy] = useState(false)
  const choice = question.selected ?? submitted

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || submitted !== undefined) return
    const answer = new FormData(event.currentTarget).get(question.id)
    if (typeof answer !== 'string' || !/^[0-5]$/.test(answer)) return
    setBusy(true)
    try {
      await onAnswer(Number(answer))
      setSubmitted(Number(answer))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '提交选择失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  if (choice !== undefined || !active) {
    return (
      <Card>
        <CardContent className='space-y-1 p-4'>
          <p className='font-medium'>{question.prompt}</p>
          <p className='text-sm text-muted-foreground'>{choice === undefined ? '未作答' : '已选择 ' + question.options[choice]}</p>
        </CardContent>
      </Card>
    )
  }

  const items = [{
    name: question.id, required: true, prompt: question.prompt,
    choices: question.options.map((label, value) => ({ label, value: String(value) })),
  }]

  return (
    <Card>
      <CardContent className='p-4'>
        <Questionnaire items={items} onSubmit={(event) => void submit(event)}>
          <QuestionnaireItem name={question.id} required>
            <QuestionnaireTitle>{question.prompt}</QuestionnaireTitle>
            <QuestionnaireDescription>选择一项，提交后智能体继续执行。</QuestionnaireDescription>
            <QuestionnaireChoices>
              {items[0].choices.map(({ value, label }) => (
                <QuestionnaireChoice key={value} value={value} disabled={busy}>{label}</QuestionnaireChoice>
              ))}
            </QuestionnaireChoices>
            <QuestionnaireError>请先选择一项。</QuestionnaireError>
          </QuestionnaireItem>
          <QuestionnaireActions>
            <QuestionnaireSubmit disabled={busy}>{busy ? '提交中…' : '提交并继续'}</QuestionnaireSubmit>
          </QuestionnaireActions>
        </Questionnaire>
      </CardContent>
    </Card>
  )
}
