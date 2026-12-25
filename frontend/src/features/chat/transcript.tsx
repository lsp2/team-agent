import { HiveMark } from '@/components/hive-mark'
import { LoadingIndicator } from '@/components/loading-indicator'
import { CircleAlert, CircleStop, FileText, GitFork, Loader2, RefreshCcw } from 'lucide-react'
import { Fragment, useRef, useState } from 'react'
import { Streamdown } from 'streamdown'
import { code } from '@streamdown/code'
import { Attachment, AttachmentContent, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from '@/components/ui/attachment'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Message, MessageContent, MessageFooter } from '@/components/ui/message'
import {
  MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem,
  MessageScrollerProvider, MessageScrollerViewport,
} from '@/components/ui/message-scroller'
import { type ChatFile, type Feedback, type FeedbackRating, type QuestionnaireAnswers, type Turn } from './api'
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceLine, TraceTitle } from '@/components/ui/trace'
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
  olderStatus: 'idle' | 'loading' | 'error'
  canLoadOlder: boolean
  retryDisabled: boolean
  branchDisabled: boolean
  onBranch: (turn: Turn) => void
  onLoadOlder: () => void
  onRetry: (turn: Turn) => void
  onContinue: (turn: Turn) => void
  onFeedback?: (turnId: string, rating: FeedbackRating, reason: string) => Promise<Feedback>
  onPreview: (turnId: string, file: ChatFile) => void
  onAnswer: (turnId: string, batchId: string, answers: QuestionnaireAnswers) => Promise<void>
}

export function ChatTranscript({ turns, agentName, description, loading, olderStatus, canLoadOlder, retryDisabled, branchDisabled, onBranch, onLoadOlder, onRetry, onContinue, onFeedback, onPreview, onAnswer }: Props) {
  const previousTop = useRef(0)
  function loadAtTop(top: number) {
    if (canLoadOlder && olderStatus === 'idle' && top <= 24) onLoadOlder()
  }

  return (
    <div className='min-h-0 flex-1'>
      {loading ? (
        <div className='relative mx-auto flex h-full w-full max-w-3xl flex-col gap-5 px-5 py-6'>
          <Message align='end' aria-hidden='true'>
            <MessageContent>
              <Bubble align='end' variant='tinted'>
                <BubbleContent className='h-9 w-48 rounded-2xl' />
              </Bubble>
            </MessageContent>
          </Message>
          <Message aria-hidden='true'><MessageContent><div className='space-y-2'>
            <Skeleton className='h-4 w-3/4' /><Skeleton className='h-4 w-2/3' /><Skeleton className='h-4 w-1/2' />
          </div></MessageContent></Message>
          <LoadingIndicator label='正在加载会话' className='pointer-events-none absolute inset-0 min-h-0' />
        </div>
      ) : !turns.length ? (
        <Empty className='conversation-intro mx-auto w-full max-w-3xl border-0 px-4 py-5 md:px-4 md:py-5'>
          <EmptyHeader className='w-full max-w-none gap-2.5'>
            <div className='flex max-w-full items-center justify-center gap-3'>
              <HiveMark />
              <EmptyTitle className='min-w-0 text-[26px] font-semibold leading-tight tracking-tight [overflow-wrap:anywhere] sm:text-[32px]'>
                {agentName ? <>你好，我是<wbr />{agentName}</> : '开始新对话'}
              </EmptyTitle>
            </div>
            {(description?.trim() || !agentName) && (
              <EmptyDescription className='line-clamp-2 w-full max-w-lg text-[15px] leading-6 [overflow-wrap:anywhere]' title={description}>
                {description?.trim() || '选择智能体开始对话。'}
              </EmptyDescription>
            )}
          </EmptyHeader>
        </Empty>
      ) : (
        <MessageScrollerProvider autoScroll>
          <MessageScroller aria-label='会话消息'>
            <MessageScrollerViewport
              preserveScrollOnPrepend
              onScroll={({ currentTarget }) => {
                const top = currentTarget.scrollTop
                if (top < previousTop.current) loadAtTop(top)
                previousTop.current = top
              }}
              onWheel={({ currentTarget, deltaY }) => {
                // A short page may already be at the top and emit no scroll event.
                if (deltaY < 0 && currentTarget.scrollTop === 0) loadAtTop(0)
              }}
            >
              <MessageScrollerContent className='mx-auto w-full max-w-3xl gap-5 px-5 py-6'>
                {canLoadOlder && (
                  <Button size='xs' variant='ghost' disabled={olderStatus === 'loading'} onClick={onLoadOlder}
                    className={olderStatus === 'error' ? 'self-center' : 'sr-only focus:not-sr-only focus:self-center'}>
                    {olderStatus === 'error' ? '重新加载历史消息' : '加载更早的消息'}
                  </Button>
                )}
                {turns.map((turn) => (
                  <Fragment key={turn.root_id ?? turn.id}>
                    <MessageScrollerItem messageId={(turn.root_id ?? turn.id) + '-user'} scrollAnchor>
                      <Message align='end'>
                        <MessageContent>
                          <Bubble align='end' variant='tinted'>
                            <BubbleContent className='rounded-2xl px-4 py-2.5 text-[15px] leading-[26px]'>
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
                    <TurnTimeline turn={turn} onAnswer={onAnswer} />
                    <MessageScrollerItem messageId={turn.id + '-assistant'}>
                      <Message>
                        <MessageContent>
                          <MessageFiles files={turn.files.filter((file) => file.origin === 'generated')}
                            onPreview={(file) => onPreview(turn.id, file)} />
                          {turn.status === 'running' && !turn.answer && !turn.trace?.some((step) => step.status === 'running') && <span role='status' className='text-muted-foreground'>{turn.queued ? '正在排队…' : '正在生成…'}</span>}
                          <TurnStatusAlert turn={turn} />
                          {!turn.inherited && (turn.status === 'failed' || turn.status === 'interrupted') &&
                            <Button size='sm' variant='outline' className='self-start' disabled={retryDisabled}
                              onClick={() => onContinue(turn)}>继续执行</Button>}
                          {turn.status !== 'running' && <MessageFooter className='gap-1 px-0'>
                            {turn.answer.trim() && <CopyMessageAction text={turn.answer} label='复制回复' />}
                            {!turn.inherited && onFeedback && turn.status === 'completed' && turn.answer.trim() && (
                              <ReplyFeedback key={turn.id} feedback={turn.feedback}
                                submit={(rating, reason) => onFeedback(turn.id, rating, reason)} />
                            )}
                            {!turn.inherited && <ChatMessageAction label='重新执行' disabled={retryDisabled} onClick={() => onRetry(turn)}>
                              <RefreshCcw aria-hidden='true' />
                            </ChatMessageAction>}
                            <ChatMessageAction label='从此处创建分支' disabled={branchDisabled} onClick={() => onBranch(turn)}>
                              <GitFork aria-hidden='true' />
                            </ChatMessageAction>
                          </MessageFooter>}
                        </MessageContent>
                      </Message>
                    </MessageScrollerItem>
                  </Fragment>
                ))}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            {olderStatus === 'loading' && (
              <div className='pointer-events-none absolute inset-x-0 top-1 flex justify-center'>
                <Loader2 className='size-4 animate-spin text-muted-foreground motion-reduce:animate-none'
                  role='status' aria-label='正在加载历史消息' />
              </div>
            )}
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
      <AlertDescription>{turn.inherited ? '此回复已停止。' : '可通过下方操作重新执行。'}</AlertDescription>
    </Alert>
  }
  if (turn.status !== 'failed' && turn.status !== 'interrupted' && !turn.failure_message) return null

  return <Alert variant='destructive'>
    <CircleAlert aria-hidden='true' />
    <AlertTitle>{turn.status === 'interrupted' ? '本轮执行中断' : '回复未完成'}</AlertTitle>
    <AlertDescription>{turn.failure_message ?? (turn.inherited ? '原回复未完成。' : '可通过下方操作重新执行。')}</AlertDescription>
  </Alert>
}

type Marker =
  | { type: 'trace'; offset: number; at: number; step: Turn['trace'][number] }
  | { type: 'question'; offset: number; at: number; batchId: string; questions: Turn['questions'] }
  | { type: 'user'; offset: number; at: number; item: NonNullable<Turn['supplements']>[number] }

function ProcessHistory({ steps, running }: { steps: Turn['trace']; running: boolean }) {
  const [expanded, setExpanded] = useState<boolean>()
  if (!steps.length) return null
  const times = steps.flatMap((step) => [step.started_ms, step.ended_ms]).filter((n): n is number => n !== undefined)
  const seconds = Math.max(0, Math.round((Math.max(...times) - Math.min(...times)) / 1000))
  const duration = times.length ? `用时 ${Math.floor(seconds / 60)} m ${seconds % 60} s` : '执行过程'
  return (
    <Trace>
      <TraceCollapsible open={expanded ?? running} onOpenChange={setExpanded}>
        <TraceCollapsibleTrigger>
          <TraceLine status={running ? 'running' : undefined}><TraceTitle>{running ? '执行中' : duration}</TraceTitle></TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent><RunTrace steps={steps} /></TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}

function TurnTimeline({ turn, onAnswer }: { turn: Turn; onAnswer: Props['onAnswer'] }) {
  const running = turn.status === 'running'
  const batches = new Map<string, Turn['questions']>()
  for (const question of turn.questions ?? []) {
    const batchId = question.batch_id ?? question.id
    const group = batches.get(batchId) ?? []
    group.push(question)
    batches.set(batchId, group)
  }
  const markers: Marker[] = [
    ...(turn.trace ?? []).map((step): Marker => ({ type: 'trace', step, offset: step.answer_offset ?? 0, at: step.started_ms ?? 0 })),
    ...Array.from(batches, ([batchId, questions]): Marker => ({ type: 'question', batchId, questions,
      offset: questions[0].answer_offset ?? turn.answer.length, at: questions[0].sent_ms ?? 0 })),
    ...(turn.supplements ?? []).map((item): Marker => ({ type: 'user', item, offset: item.answer_offset ?? 0, at: item.sent_ms ?? 0 })),
  ]
  markers.sort((a, b) => a.offset - b.offset || a.at - b.at)
  const nodes: React.ReactNode[] = []
  let cursor = 0
  let process: Turn['trace'] = []
  const flush = (active: boolean) => {
    if (process.length && running) {
      const steps = process
      nodes.push(<MessageScrollerItem key={steps[0].id} messageId={turn.id + '-' + steps[0].id}>
        <ProcessHistory steps={steps} running={active} />
      </MessageScrollerItem>)
    }
    process = []
  }
  function replyTo(end: number) {
    const text = turn.answer.slice(cursor, end)
    const start = cursor
    cursor = end
    if (!text.trim()) return
    flush(false)
    nodes.push(<MessageScrollerItem key={'reply-' + start} messageId={turn.id + '-reply-' + start}>
      <Message><MessageContent><ReplyMarkdown text={text} streaming={running && end === turn.answer.length} /></MessageContent></Message>
    </MessageScrollerItem>)
  }
  for (const marker of markers) {
    replyTo(Math.min(marker.offset, turn.answer.length))
    if (marker.type === 'trace') {
      process.push(marker.step)
      continue
    }
    flush(false)
    if (marker.type === 'question') {
      nodes.push(<MessageScrollerItem key={marker.batchId} messageId={marker.batchId}>
        <Message><MessageContent><ChatQuestionnaire questions={marker.questions} active={running}
          onAnswer={(answers) => onAnswer(turn.id, marker.batchId, answers)} /></MessageContent></Message>
      </MessageScrollerItem>)
    } else {
      nodes.push(<MessageScrollerItem key={marker.item.id} messageId={marker.item.id} scrollAnchor>
        <Message align='end'><MessageContent>
          <Bubble align='end' variant='tinted'><BubbleContent className='rounded-2xl px-4 py-2.5 text-[15px] leading-[26px]'>
            <p className='whitespace-pre-wrap break-words'>{marker.item.text}</p>
          </BubbleContent></Bubble>
          <MessageFooter className='px-0'><CopyMessageAction text={marker.item.text} label='复制消息' /></MessageFooter>
        </MessageContent></Message>
      </MessageScrollerItem>)
    }
  }
  replyTo(turn.answer.length)
  flush(running)
  return <>
    {!running && turn.trace?.length > 0 && <MessageScrollerItem messageId={turn.id + '-process-history'}>
      <ProcessHistory steps={turn.trace} running={false} />
    </MessageScrollerItem>}
    {nodes}
  </>
}

function ReplyMarkdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  if (!text.trim()) return null
  return (
    <Streamdown className='text-[15px] leading-[26px]' isAnimating={streaming} components={markdownComponents}
      plugins={markdownPlugins} codeBlockMaxHeight={360} lineNumbers>{text}</Streamdown>
  )
}

function MessageFiles({ files, onPreview }: { files: ChatFile[]; onPreview: (file: ChatFile) => void }) {
  if (!files.length) return null
  return (
    <div className='mt-2 flex flex-wrap gap-2'>
      {files.map((file) => (
        <Attachment key={file.id} size='sm' variant='message'>
          <AttachmentMedia><FileText /></AttachmentMedia>
          <AttachmentContent><AttachmentTitle>{file.name}</AttachmentTitle></AttachmentContent>
          <AttachmentTrigger aria-label={'预览 ' + file.name} onClick={() => onPreview(file)} />
        </Attachment>
      ))}
    </div>
  )
}
