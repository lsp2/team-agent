import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Questionnaire, QuestionnaireActions, QuestionnaireChoice, QuestionnaireChoices, QuestionnaireDescription,
  QuestionnaireError, QuestionnaireInput, QuestionnaireItem, QuestionnaireNext, QuestionnairePrevious,
  QuestionnaireProgress, QuestionnaireSubmit, QuestionnaireTitle,
} from '@/components/ui/questionnaire'
import type { ChatQuestion, QuestionAnswer, QuestionnaireAnswers } from './api'

function storedAnswer(question: ChatQuestion): QuestionAnswer | undefined {
  return question.answer ?? (question.selected == null ? undefined : { choices: [question.selected] })
}

function answerHint(question: ChatQuestion) {
  const choiceHint = question.multiple ? '可选择多项' : '请选择一项'
  const textHint = question.multiple ? '，也可补充自己的回答' : '或自填'
  return question.options.length
    ? choiceHint + (question.allow_text ? textHint : '') + '。'
    : '请输入你的回答。'
}

export function ChatQuestionnaire({ questions, active, onAnswer }: {
  questions: ChatQuestion[]
  active: boolean
  onAnswer: (answers: QuestionnaireAnswers) => Promise<void>
}) {
  const [submitted, setSubmitted] = useState<QuestionnaireAnswers>()
  const [busy, setBusy] = useState(false)
  const answers = questions.map(question => storedAnswer(question) ?? submitted?.[question.id])
  const completed = answers.every(Boolean)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || submitted) return
    const checked = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement>(
      'input[data-slot="questionnaire-choice-input"]:checked',
    ))
    const textInputs = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement>(
      'input[data-slot="questionnaire-input"]',
    ))
    const response: QuestionnaireAnswers = {}
    for (const question of questions) {
      const choices = checked.filter(input => input.name === question.id).map(input => Number(input.value))
      const text = textInputs.find(input => input.name === question.id)?.value.trim()
      if (!choices.length && !text) return
      response[question.id] = text ? { choices, text } : { choices }
    }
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

  if (completed || !active) {
    return <Card className='w-full min-w-0'>
      {questions.map((question, index) => {
        const answer = answers[index]
        const selected = answer?.choices.map(choice => question.options[choice]).join('、')
        return <CardHeader key={question.id}>
          <CardTitle className='leading-relaxed'>{question.prompt}</CardTitle>
          <CardDescription className='leading-relaxed'>
            {!answer && '未作答'}
            {selected && <span className='block'>已选择 {selected}</span>}
            {answer?.text && <span className='block whitespace-pre-wrap break-words'>{answer.text}</span>}
          </CardDescription>
        </CardHeader>
      })}
    </Card>
  }

  const items = questions.map(question => ({
    name: question.id, required: true, prompt: question.prompt,
    choices: question.options.map((label, value) => ({ label, value: String(value) })),
  }))

  return (
    <Questionnaire items={items} shortcuts='letters' aria-busy={busy} onSubmit={(event) => void submit(event)}>
      <Card className='pb-0'>
        {questions.map((question, index) => (
          <QuestionnaireItem key={question.id} name={question.id} multiple={question.multiple} required>
            <CardHeader>
              <QuestionnaireTitle render={<CardTitle className='leading-relaxed' />}>{question.prompt}</QuestionnaireTitle>
              <QuestionnaireDescription render={<CardDescription />}>{answerHint(question)}</QuestionnaireDescription>
            </CardHeader>
            <CardContent>
              {questions.length > 1 && <QuestionnaireProgress className='mb-3' render={(props, state) =>
                <div {...props} aria-label='问卷进度' aria-valuetext={state.current + ' / ' + state.total}>第 {state.current} / {state.total} 题</div>} />}
              <QuestionnaireChoices>
                {items[index].choices.map(({ value, label }) => (
                  <QuestionnaireChoice key={value} value={value} disabled={busy}>{label}</QuestionnaireChoice>
                ))}
                {question.allow_text && (
                  <QuestionnaireInput aria-label='自填回答' placeholder='输入你的回答' maxLength={2000} disabled={busy} />
                )}
              </QuestionnaireChoices>
              <QuestionnaireError>{answerHint(question)}</QuestionnaireError>
            </CardContent>
          </QuestionnaireItem>
        ))}
        <CardFooter className='rounded-b-xl border-t bg-muted/50 py-4'>
          <QuestionnaireActions>
            <QuestionnairePrevious size='sm' disabled={busy}>上一题</QuestionnairePrevious>
            <QuestionnaireNext size='sm' disabled={busy}>下一题</QuestionnaireNext>
            <QuestionnaireSubmit size='sm' disabled={busy}>
              {busy ? '提交中…' : '提交并继续'}
            </QuestionnaireSubmit>
          </QuestionnaireActions>
        </CardFooter>
      </Card>
    </Questionnaire>
  )
}
