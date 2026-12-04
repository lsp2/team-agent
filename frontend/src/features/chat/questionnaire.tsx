import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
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
      <Card className='mx-auto w-full max-w-md'>
        <CardHeader>
          <CardTitle>{question.prompt}</CardTitle>
          <CardDescription>{choice === undefined ? '未作答' : '已选择 ' + question.options[choice]}</CardDescription>
        </CardHeader>
      </Card>
    )
  }

  const items = [{
    name: question.id, required: true, prompt: question.prompt,
    choices: question.options.map((label, value) => ({ label, value: String(value) })),
  }]

  return (
    <Questionnaire className='mx-auto max-w-md' items={items} shortcuts='letters' onSubmit={(event) => void submit(event)}>
      <Card className='pb-0'>
        <QuestionnaireItem name={question.id} required>
          <CardHeader>
            <QuestionnaireTitle render={<CardTitle />}>{question.prompt}</QuestionnaireTitle>
            <QuestionnaireDescription render={<CardDescription />}>选择一项，提交后智能体继续执行。</QuestionnaireDescription>
          </CardHeader>
          <CardContent>
            <QuestionnaireChoices>
              {items[0].choices.map(({ value, label }) => (
                <QuestionnaireChoice key={value} value={value} disabled={busy}>{label}</QuestionnaireChoice>
              ))}
            </QuestionnaireChoices>
            <QuestionnaireError>请先选择一项。</QuestionnaireError>
          </CardContent>
        </QuestionnaireItem>
        <CardFooter className='rounded-b-xl border-t bg-muted/50 py-4'>
          <QuestionnaireActions>
            <QuestionnaireSubmit size='sm' disabled={busy}>
              {busy ? '提交中…' : '提交并继续'}
            </QuestionnaireSubmit>
          </QuestionnaireActions>
        </CardFooter>
      </Card>
    </Questionnaire>
  )
}
