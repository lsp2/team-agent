import { CircleAlert, CircleStop, FileText, Loader2, MessageCircleDashed, RefreshCcw } from 'lucide-react'
import { Fragment } from 'react'
import { Streamdown } from 'streamdown'
import { code } from '@streamdown/code'
import { Attachment, AttachmentContent, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from '@/components/ui/attachment'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Message, MessageContent, MessageFooter } from '@/components/ui/message'
import {
  MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem,
  MessageScrollerProvider, MessageScrollerViewport,
} from '@/components/ui/message-scroller'
import { type ChatFile, type Feedback, type FeedbackRating, type QuestionAnswer, type Turn } from './api'
import { RunTrace } from './run-trace'
import { ChatQuestionnaire } from './questionnaire'
import { ChatMessageAction, CopyMessageAction } from './message-actions'
import { ReplyFeedback } from './reply-feedback'

const markdownComponents = { img: ({ alt }: { alt?: string }) => <span>{alt || '图片链接'}</span> }

const markdownPlugins = { code }

type Props = {
  turns: Turn[]
  agentName?: string
  description?: string
  loading: boolean
  loadingOlder: boolean
  canLoadOlder: boolean
  retryDisabled: boolean
  onLoadOlder: () => void
  onRetry: (turn: Turn) => void
  onContinue: (turn: Turn) => void
  onFeedback?: (turnId: string, rating: FeedbackRating, reason: string) => Promise<Feedback>
  onPreview: (turnId: string, file: ChatFile) => void
  onAnswer: (turnId: string, questionId: string, answer: QuestionAnswer) => Promise<void>
}

export function ChatTranscript({ turns, agentName, description, loading, loadingOlder, canLoadOlder, retryDisabled, onLoadOlder, onRetry, onContinue, onFeedback, onPreview, onAnswer }: Props) {
  return (
    <div className='min-h-0 flex-1'>
      {loading ? (
        <div role='status' aria-label='正在加载会话' className='grid h-full place-content-center'>
          <Loader2 className='size-5 animate-spin text-muted-foreground' />
        </div>
      ) : !turns.length ? (
        <Empty className='h-full border-0'>
          <EmptyHeader>
            <EmptyMedia variant='icon'><MessageCircleDashed /></EmptyMedia>
            <EmptyTitle>{agentName || '开始新对话'}</EmptyTitle>
            <EmptyDescription>{description || (agentName ? '发送一条消息开始对话。' : '选择智能体开始对话。')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <MessageScrollerProvider autoScroll>
          <MessageScroller aria-label='会话消息'>
            <MessageScrollerViewport>
              <MessageScrollerContent className='mx-auto w-full max-w-3xl gap-6 px-4 py-6'>
                {canLoadOlder && (
                  <Button size='sm' variant='ghost' disabled={loadingOlder} onClick={onLoadOlder} className='self-center'>
                    {loadingOlder ? '正在加载' : '加载更早的消息'}
                  </Button>
                )}
                {turns.map((turn) => (
                  <Fragment key={turn.root_id ?? turn.id}>
                    <MessageScrollerItem messageId={(turn.root_id ?? turn.id) + '-user'} scrollAnchor>
                      <Message align='end'>
                        <MessageContent>
                          <Bubble align='end' variant='muted'>
                            <BubbleContent>
                              {(turn.skills.length > 0 || Boolean(turn.libraries?.length)) && (
                                <div className='mb-2 flex flex-wrap gap-1.5'>
                                  {turn.skills.map((skill) => <Badge key={skill.id} variant='outline'>{skill.name}</Badge>)}
                                  {turn.libraries?.map((library) => <Badge key={library.id} variant='outline'>{library.name}</Badge>)}
                                </div>
                              )}
                              {turn.text && <p className='whitespace-pre-wrap break-words'>{turn.text}</p>}
                              <MessageFiles files={turn.files.filter((file) => file.origin !== 'generated')}
                                onPreview={(file) => onPreview(turn.id, file)} />
                            </BubbleContent>
                          </Bubble>
                          {turn.text.trim() && <MessageFooter className='px-0'>
                            <CopyMessageAction text={turn.text} label='复制消息' />
                          </MessageFooter>}
                        </MessageContent>
                      </Message>
                    </MessageScrollerItem>
                    {turn.supplements?.map((item) => (
                      <MessageScrollerItem key={item.id} messageId={item.id} scrollAnchor>
                        <Message align='end'>
                          <MessageContent>
                            <Bubble align='end' variant='muted'>
                              <BubbleContent>
                                <p className='text-xs text-muted-foreground'>本轮补充</p>
                                <p className='whitespace-pre-wrap break-words'>{item.text}</p>
                              </BubbleContent>
                            </Bubble>
                            <MessageFooter className='px-0'><CopyMessageAction text={item.text} label='复制消息' /></MessageFooter>
                          </MessageContent>
                        </Message>
                      </MessageScrollerItem>
                    ))}
                    <MessageScrollerItem messageId={turn.id + '-assistant'}>
                      <Message>
                        <MessageContent>
                          <RunTrace steps={turn.trace ?? []} />
                          <AssistantReply turn={turn} onAnswer={onAnswer} />
                          <MessageFiles files={turn.files.filter((file) => file.origin === 'generated')}
                            onPreview={(file) => onPreview(turn.id, file)} />
                          {turn.status === 'running' && !turn.answer && !turn.trace?.some((step) => step.status === 'running') && <span role='status' className='text-muted-foreground'>{turn.queued ? '正在排队…' : '正在生成…'}</span>}
                          <TurnStatusAlert turn={turn} />
                          {(turn.status === 'failed' || turn.status === 'interrupted') &&
                            <Button size='sm' variant='outline' className='self-start' disabled={retryDisabled}
                              onClick={() => onContinue(turn)}>继续执行</Button>}
                          {turn.status !== 'running' && <MessageFooter className='gap-1 px-0'>
                            {turn.answer.trim() && <CopyMessageAction text={turn.answer} label='复制回复' />}
                            {onFeedback && turn.status === 'completed' && turn.answer.trim() && (
                              <ReplyFeedback key={turn.id} feedback={turn.feedback}
                                submit={(rating, reason) => onFeedback(turn.id, rating, reason)} />
                            )}
                            <ChatMessageAction label='重新执行' disabled={retryDisabled} onClick={() => onRetry(turn)}>
                              <RefreshCcw aria-hidden='true' />
                            </ChatMessageAction>
                          </MessageFooter>}
                        </MessageContent>
                      </Message>
                    </MessageScrollerItem>
                  </Fragment>
                ))}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton className='rounded-full border' aria-label='滚动到最新消息' />
          </MessageScroller>
        </MessageScrollerProvider>
      )}
    </div>
  )
}

function TurnStatusAlert({ turn }: { turn: Turn }) {
  if (turn.status === 'interrupted' && turn.stopped_by_user) {
    return <Alert role='status'>
      <CircleStop aria-hidden='true' />
      <AlertTitle>已停止生成</AlertTitle>
      <AlertDescription>可通过下方操作重新执行。</AlertDescription>
    </Alert>
  }
  if (turn.status !== 'failed' && turn.status !== 'interrupted' && !turn.failure_message) return null

  return <Alert variant='destructive'>
    <CircleAlert aria-hidden='true' />
    <AlertTitle>{turn.status === 'interrupted' ? '本轮执行中断' : '回复未完成'}</AlertTitle>
    <AlertDescription>{turn.failure_message ?? '可通过下方操作重新执行。'}</AlertDescription>
  </Alert>
}

function AssistantReply({ turn, onAnswer }: { turn: Turn; onAnswer: Props['onAnswer'] }) {
  let previous = 0
  const parts = (turn.questions ?? []).map((question) => {
    const offset = Math.max(previous, Math.min(question.answer_offset ?? turn.answer.length, turn.answer.length))
    const text = turn.answer.slice(previous, offset)
    previous = offset
    return { question, text }
  })
  const running = turn.status === 'running'

  return (
    <>
      {parts.map(({ question, text }) => (
        <Fragment key={question.id}>
          <ReplyMarkdown text={text} />
          <ChatQuestionnaire question={question} active={running}
            onAnswer={(answer) => onAnswer(turn.id, question.id, answer)} />
        </Fragment>
      ))}
      <ReplyMarkdown text={turn.answer.slice(previous)} streaming={running} />
    </>
  )
}

function ReplyMarkdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  if (!text.trim()) return null
  return (
    <Streamdown isAnimating={streaming} components={markdownComponents}
      plugins={markdownPlugins} codeBlockMaxHeight={360} lineNumbers>{text}</Streamdown>
  )
}

function MessageFiles({ files, onPreview }: { files: ChatFile[]; onPreview: (file: ChatFile) => void }) {
  if (!files.length) return null
  return (
    <div className='mt-2 flex flex-wrap gap-2'>
      {files.map((file) => (
        <Attachment key={file.id} size='sm'>
          <AttachmentMedia><FileText /></AttachmentMedia>
          <AttachmentContent><AttachmentTitle>{file.name}</AttachmentTitle></AttachmentContent>
          <AttachmentTrigger aria-label={'预览 ' + file.name} onClick={() => onPreview(file)} />
        </Attachment>
      ))}
    </div>
  )
}
