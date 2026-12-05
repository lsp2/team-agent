import { useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Questionnaire, QuestionnaireActions, QuestionnaireChoice, QuestionnaireChoices, QuestionnaireDescription,
  QuestionnaireError, QuestionnaireInput, QuestionnaireItem, QuestionnaireSubmit, QuestionnaireTitle,
} from '@/components/ui/questionnaire'
import type { ChatQuestion, QuestionAnswer } from './api'

export function ChatQuestionnaire({ question, active, onAnswer }: {
  question: ChatQuestion
  active: boolean
  onAnswer: (answer: QuestionAnswer) => Promise<void>
}) {
  const [submitted, setSubmitted] = useState<QuestionAnswer>()
  const [busy, setBusy] = useState(false)
  const textInput = useRef<HTMLInputElement>(null)
  const answer = question.answer ?? (question.selected == null ? submitted : { choices: [question.selected] })
  const choiceHint = question.multiple ? '可选择多项' : '请选择一项'
  const textHint = question.multiple ? '，也可补充自己的回答' : '或自填'
  const hint = question.options.length
    ? choiceHint + (question.allow_text ? textHint : '') + '。'
    : '请输入你的回答。'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || submitted !== undefined) return
    // The official component uses the same form field name for choices and custom text.
    const choices = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement>(
      'input[data-slot="questionnaire-choice-input"]:checked',
    ), (input) => Number(input.value))
    const text = textInput.current?.name === question.id ? textInput.current.value.trim() : ''
    if (!choices.length && !text) return
    const response = text ? { choices, text } : { choices }
    setBusy(true)
    try {
      await onAnswer(response)
      setSubmitted(response)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '提交回答失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  if (answer || !active) {
    const selected = answer?.choices.map((index) => question.options[index]).join('、')
    return (
      <Card className='w-full min-w-0'>
        <CardHeader>
          <CardTitle className='leading-relaxed'>{question.prompt}</CardTitle>
          <CardDescription className='leading-relaxed'>
            {!answer && '未作答'}
            {selected && <span className='block'>已选择 {selected}</span>}
            {answer?.text && <span className='block whitespace-pre-wrap break-words'>{answer.text}</span>}
          </CardDescription>
        </CardHeader>
      </Card>
    )
  }

  const items = [{
    name: question.id, required: true, prompt: question.prompt,
    choices: question.options.map((label, value) => ({ label, value: String(value), disabled: busy })),
  }]

  return (
    <Questionnaire items={items} shortcuts='letters' onSubmit={(event) => void submit(event)}>
      <Card className='pb-0'>
        <QuestionnaireItem name={question.id} multiple={question.multiple} required>
          <CardHeader>
            <QuestionnaireTitle render={<CardTitle className='leading-relaxed' />}>{question.prompt}</QuestionnaireTitle>
            <QuestionnaireDescription render={<CardDescription />}>{hint}</QuestionnaireDescription>
          </CardHeader>
          <CardContent>
            <QuestionnaireChoices>
              {items[0].choices.map(({ value, label }) => (
                <QuestionnaireChoice key={value} value={value} disabled={busy}>{label}</QuestionnaireChoice>
              ))}
              {question.allow_text && (
                <QuestionnaireInput ref={textInput} aria-label='自填回答' placeholder='输入你的回答' maxLength={2000} disabled={busy} />
              )}
            </QuestionnaireChoices>
            <QuestionnaireError>{hint}</QuestionnaireError>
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
