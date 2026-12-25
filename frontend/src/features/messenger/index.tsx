import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { Bot, Hammer, ListTodo, FolderOpen, Check, Download, File, FolderInput, ContactRound, Loader2, MessageCircle, MessagesSquare, Plus, Send, Share2 } from 'lucide-react'
import { toast } from 'sonner'

import { readPrivateDataCatalog } from '@/features/data-extension/api'
import { FloatingChat } from '@/components/floating-chat'
import { UsernameAvatar } from '@/components/username-avatar'
import { Badge } from '@/components/ui/badge'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { MessengerFilePreview } from './file-preview-dialog'
import { Button } from '@/components/ui/button'
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from '@/components/ui/alert-dialog'
import { Card, CardContent, CardFooter, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import { Message, MessageAvatar, MessageContent, MessageGroup, MessageHeader } from '@/components/ui/message'
import { ScrollArea } from '@/components/ui/scroll-area'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import { EmptyView } from '@/components/empty-view'
import { createRequestId } from '@/features/uploads/upload-api'
import { ChatMessageAction } from '@/features/chat/message-actions'
import { formatTableDate } from '@/lib/table-date'
import { GroupMembers, ResourceIcon, SaveFileDialog, SharePicker, UserPicker } from './dialogs'
import { GroupSkillManagement, GroupAgentPicker, GroupTasks, GroupFiles, useGroupAgents } from './group-agents'
import { canAcknowledge, previewText, visibleUnread } from './conversation-list'
import { messengerApi, type ChatMessage, type GroupQuestion, type MessagePage, type Conversation, type ConversationList, type ResourceKind, type ShareSelection } from './api'

type Props = {
  scope: string
  userId: string
  canReadAgents: boolean
  canWriteAgents: boolean
  canReadFiles: boolean
  canWriteFiles: boolean
  browserClientId?: string
  dataClientId?: string
  localFileClientId?: string
  customClientId?: string
}

function liveRefresh(client: QueryClient) {
  const pending = new Map<string, { queued: boolean }>()
  let stopped = false

  async function refresh(queryKey: string[]) {
    const key = JSON.stringify(queryKey)
    const running = pending.get(key)
    if (running) {
      running.queued = true
      return
    }
    const state = { queued: true }
    pending.set(key, state)
    try {
      while (state.queued && !stopped) {
        const requests = client.getQueryCache().findAll({ queryKey, fetchStatus: 'fetching' })
        await Promise.allSettled(requests.map(query => query.promise))
        if (stopped) return
        state.queued = false
        await client.invalidateQueries({ queryKey }, { cancelRefetch: false })
      }
    } finally {
      pending.delete(key)
    }
  }

  return { refresh, stop: () => { stopped = true } }
}

function mergeMessage(page: MessagePage | undefined, row: ChatMessage) {
  if (!page) return page
  const index = page.items.findIndex(item => item.id === row.id)
  const items = [...page.items]
  if (index === -1) {
    items.push(row)
    if (items.length > 1 && items[items.length - 2].id > row.id) items.sort((a, b) => a.id - b.id)
  } else {
    items[index] = row
  }
  return { ...page, items }
}

async function refreshMessages(conversationId: string, previous?: MessagePage): Promise<MessagePage> {
  let page = await messengerApi.messages(conversationId)
  const lastSeen = previous?.items[previous.items.length - 1]?.id
  if (!lastSeen || !previous) return page

  const merged = new Map(previous.items.map(message => [message.id, message]))
  while (true) {
    page.items.forEach(message => merged.set(message.id, message))
    if (!page.before || page.before <= lastSeen) break
    page = await messengerApi.messages(conversationId, page.before)
  }
  return { items: [...merged.values()].sort((a, b) => a.id - b.id), before: previous.before }
}

export function Messenger(props: Props) {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState('')
  const [visible, setVisible] = useState(() => !document.hidden)
  const [following, setFollowing] = useState(true)
  useEffect(() => {
    const update = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  const [live, setLive] = useState(false)
  const client = useQueryClient()
  useEffect(() => {
    if (typeof EventSource === 'undefined') return
    const source = new EventSource('/api/v1/messenger/events')
    const { refresh, stop } = liveRefresh(client)
    source.onmessage = event => {
      try {
        const update: { kind: string; conversation_id?: string; message?: ChatMessage } = JSON.parse(event.data)
        if (update.kind === 'disconnected') { setLive(false); return }
        if (update.kind === 'ready') setLive(true)
        const id = update.conversation_id
        const row = update.message
        const listKey = ['messenger', 'conversations', props.scope]
        const messageKey = ['messenger', 'messages', props.scope, ...(id ? [id] : [])]
        if (id && row) {
          // Never put group content in a cache belonging to a previous membership.
          const conversation = client.getQueryData<ConversationList>(listKey)?.items.find(item => item.id === id)
          if (conversation) {
            const key = [...messageKey, conversation.joined_at ?? 'direct']
            const state = client.getQueryState<MessagePage>(key)
            if (state?.data) client.setQueryData<MessagePage>(key, page => mergeMessage(page, row))
            if (state?.fetchStatus === 'fetching') void refresh(key)
          }
          if (update.kind === 'question') void client.invalidateQueries({ queryKey: ['messenger-group', id, 'task'] })
          if (update.kind === 'progress' || update.kind === 'question') return
        } else if (['ready', 'resync', 'membership', 'message'].includes(update.kind)) {
          void refresh(messageKey)
        }
        void refresh(listKey)
        if (['membership', 'ready', 'resync'].includes(update.kind)) {
          void refresh(['messenger', 'members', props.scope, ...(update.conversation_id ? [update.conversation_id] : [])])
        }
      } catch {
        setLive(false)
      }
    }
    source.onerror = () => setLive(false)
    return () => { stop(); source.close() }
  }, [client, props.scope])
  const key = ['messenger', 'conversations', props.scope]
  const conversations = useQuery({
    queryKey: key, queryFn: ({ signal }) => messengerApi.conversations(signal),
    refetchInterval: live ? false : open ? 4000 : 30000, refetchOnWindowFocus: true, staleTime: 1000,
  })
  const items = conversations.data?.items ?? []
  const active = items.find(row => row.id === selected) ?? items[0]
  useLayoutEffect(() => setFollowing(true), [active?.id, active?.joined_at, open])
  const readingId = open && visible && following ? active?.id : undefined
  const count = items.reduce((sum, row) => sum + visibleUnread(row, readingId), 0)
  async function selectDirect(id: string) {
    await client.invalidateQueries({ queryKey: key }, { cancelRefetch: false })
    setSelected(id)
  }
  return <FloatingChat title='智能群聊' count={count} width={960} height={640}
    open={open} onOpenChange={setOpen} scrollable={false} clickThrough bodyClassName="-mx-3 -mb-3 -mt-2">
    {open && <MessengerWorkspace {...props} readingId={readingId} setFollowing={setFollowing} live={live} items={items} active={active} error={conversations.error?.message}
      loading={conversations.isPending} select={setSelected} onDirect={selectDirect} />}
  </FloatingChat>
}

function ConversationRow({ row, active, select, userId, unread }: {
  row: Conversation; active: boolean; select: () => void; userId: string; unread: number
}) {
  const preview = previewText(row.last, userId)
  return <Button type='button' size='sm' variant={active ? 'secondary' : 'ghost'}
    className='h-auto w-full min-w-0 max-w-full items-start justify-start gap-2 overflow-hidden px-2 py-2 text-start'
    onClick={select} title={row.name}>
    {row.kind === 'group' ? <span className='flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground'><MessagesSquare /></span>
      : <span className='flex size-8 shrink-0 items-center justify-center'><UsernameAvatar username={row.name} /></span>}
    <span className='min-w-0 flex-1 overflow-hidden'>
      <span className='flex h-5 min-w-0 items-center justify-between gap-2'>
        <span className='min-w-0 truncate text-sm font-medium'>{row.name}</span>
        {row.last && <time dateTime={row.last.created_at} title={formatTableDate(row.last.created_at)}
          className='shrink-0 whitespace-nowrap text-xs font-normal text-muted-foreground tabular-nums'>
          {conversationTimeLabel(row.last.created_at)}
        </time>}
      </span>
      <span className='flex h-6 min-w-0 items-center justify-between gap-2'>
        <span className='min-w-0 flex-1 truncate text-xs font-normal leading-4 text-muted-foreground' title={preview || undefined}>
          {preview}
        </span>
        {unread > 0 && <Badge variant='destructive'>{unread > 99 ? '99+' : unread}</Badge>}
      </span>
    </span>
  </Button>
}

type ReadingState = { readingId?: string; setFollowing: (value: boolean) => void }

function MessengerWorkspace({ items, active, error, loading, select, onDirect, ...props }: Props & ReadingState & {
  items: Conversation[]; active?: Conversation; error?: string; loading: boolean; live: boolean;
  select: (id: string) => void; onDirect: (id: string) => Promise<void>
}) {
  const [search, setSearch] = useState('')
  const [starting, setStarting] = useState(false)
  const direct = useMutation({
    mutationFn: messengerApi.direct,
    onSuccess: async data => { await onDirect(data.id); setStarting(false) },
    onError: err => toast.error(err.message),
  })
  const term = search.trim().toLowerCase()
  const match = (row: Conversation) => row.name.toLowerCase().includes(term)
  return <div className='h-full min-h-0 min-w-0 overflow-hidden'>
    <ResizablePanelGroup orientation='horizontal' className='min-h-0 min-w-0'>
      <ResizablePanel id='messenger-list' defaultSize='28%' minSize='18%' maxSize='48%' className='min-h-0 min-w-0'>
        <aside className='flex h-full min-h-0 min-w-0 max-w-full flex-col overflow-hidden'>
          <div className='flex h-12 shrink-0 items-center gap-2 px-2'>
            <Input value={search} onChange={event => setSearch(event.target.value)} placeholder='搜索会话' aria-label='搜索会话' className='h-8 min-w-0' />
            <Button variant='outline' size='icon-sm' aria-label='新建私聊' title='新建私聊' onClick={() => setStarting(true)}><Plus /></Button>
          </div>
          <ScrollArea className='min-h-0 min-w-0 max-w-full flex-1' viewportClassName='p-2 [&>div]:!block'>
            {error ? <p className='text-sm text-destructive'>{error}</p>
              : loading ? <p className='text-sm text-muted-foreground'>正在加载…</p>
              : !items.filter(match).length ? <EmptyView text='暂无结果' />
              : <div className='min-w-0 space-y-1'>
                {items.filter(match).map(row => <ConversationRow key={row.id} row={row} userId={props.userId} unread={visibleUnread(row, props.readingId)} active={active?.id === row.id} select={() => select(row.id)} />)}
              </div>}
          </ScrollArea>
        </aside>
      </ResizablePanel>
      <ResizableHandle aria-label='调整会话列表宽度' className='shrink-0 hover:bg-primary/40 focus-visible:bg-primary/40' />
      <ResizablePanel id='messenger-content' minSize='52%' className='min-h-0 min-w-0'>
        {active ? <ConversationPanel key={active.id + (active.joined_at ?? "")} {...props} conversation={active} onDirect={onDirect} />
          : <Empty><EmptyHeader><EmptyMedia variant='icon'><MessageCircle /></EmptyMedia><EmptyTitle>暂无会话</EmptyTitle></EmptyHeader></Empty>}
      </ResizablePanel>
    </ResizablePanelGroup>
    {starting && <UserPicker scope={props.scope} title='新建私聊' pending={direct.isPending}
      close={() => setStarting(false)} onSelect={user => direct.mutate(user.id)} />}
  </div>
}

function ConversationPanel({ scope, userId, readingId, setFollowing, canReadAgents, canWriteAgents, canReadFiles, canWriteFiles, browserClientId, dataClientId, localFileClientId, customClientId, conversation, onDirect, live }: Props & ReadingState & {
  conversation: Conversation; onDirect: (id: string) => Promise<void>; live: boolean
}) {
  const client = useQueryClient()
  const [text, setText] = useState('')
  const [showMembers, setShowMembers] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [groupPanel, setGroupPanel] = useState<'agents' | 'tasks' | 'files' | null>(null)
  const [reply, setReply] = useState<GroupQuestion | null>(null)
  const [ending, setEnding] = useState<GroupQuestion | null>(null)
  const [selectedAgents, setSelectedAgents] = useState<string[]>([])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [previewFile, setPreviewFile] = useState<ChatMessage | null>(null)
  const groupAgents = useGroupAgents(conversation.id, conversation.kind === 'group')
  function closePicker() {
    setPickerOpen(false)
    setMention(null)
  }

  function handleTextChange(value: string, cursor: number) {
    setText(value)
    if (conversation.kind !== 'group' || reply) return
    if (value[cursor - 1] === '@' && value.length > text.length) {
      setMention({ start: cursor - 1, end: cursor, query: '' })
      setPickerOpen(true)
      if (!groupAgents.isFetching && groupAgents.isStale) void groupAgents.refetch()
      return
    }
    if (mention && value[mention.start] === '@' && cursor > mention.start) {
      const query = value.slice(mention.start + 1, cursor)
      if (!/[@\r\n]/.test(query)) {
        setMention({ ...mention, end: cursor, query })
        return
      }
    }
    closePicker()
  }

  function chooseAgents(ids: string[]) {
    setSelectedAgents(ids)
    if (mention && ids.some(id => !selectedAgents.includes(id))) {
      const { start, end } = mention
      setText(value => value.slice(0, start) + value.slice(end))
      setMention(null)
      requestAnimationFrame(() => {
        textareaRef.current?.focus()
        textareaRef.current?.setSelectionRange(start, start)
      })
    }
  }
  const [savingFile, setSavingFile] = useState<ChatMessage | null>(null)
  const [recentlySaved, setRecentlySaved] = useState(new Set<number>())
  const savedTimers = useRef(new Map<number, number>())
  const pendingSave = useRef<{ key: string; id: string } | null>(null)
  useEffect(() => {
    const timers = savedTimers.current
    return () => { timers.forEach(timer => window.clearTimeout(timer)); timers.clear() }
  }, [])
  const [history, setHistory] = useState<ChatMessage[]>([])
  const [before, setBefore] = useState<number | null | undefined>(undefined)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const olderRequest = useRef(false)
  const scrollRoot = useRef<HTMLDivElement>(null)
  const requestedRead = useRef(0)
  const followLatest = useRef(true)
  const pendingRequest = useRef<{ id: string; text: string; shareKey: string } | null>(null)
  const prevScroll = useRef<{ top: number; height: number } | null>(null)
  const queryKey = ['messenger', 'messages', scope, conversation.id, conversation.joined_at ?? 'direct']
  const messages = useQuery({
    // Preserve the in-flight request for this conversation across StrictMode remounts and rapid switches.
    queryKey, queryFn: () => refreshMessages(conversation.id, client.getQueryData<MessagePage>(queryKey)),
    staleTime: 1000,
    refetchInterval: live ? false : 3000, refetchOnWindowFocus: true,
  })
  const items = useMemo(() => {
    const merged = new Map(history.map(row => [row.id, row]))
    messages.data?.items.forEach(row => merged.set(row.id, row))
    return [...merged.values()].sort((a, b) => a.id - b.id)
  }, [history, messages.data])
  const latest = items[items.length - 1]?.id ?? 0
  useEffect(() => {
    if (conversation.last_id > latest && !messages.isFetching) {
      void client.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false })
    }
  }, [conversation.last_id, latest])
  const nextBefore = before === undefined ? messages.data?.before : before
  const kinds: ResourceKind[] = [...(canReadAgents ? ['agent', 'skill'] as const : []), ...(canReadFiles && conversation.kind === 'direct' ? ['file'] as const : [])]

  useEffect(() => {
    if (!messages.data?.items.length) return
    setHistory(previous => {
      const merged = new Map(previous.map(row => [row.id, row]))
      messages.data?.items.forEach(row => merged.set(row.id, row))
      return [...merged.values()]
    })
  }, [messages.data])

  useLayoutEffect(() => {
    const viewport = scrollRoot.current?.querySelector<HTMLElement>('[data-slot=scroll-area-viewport]')
    if (!viewport) return
    if (prevScroll.current) {
      viewport.scrollTop = prevScroll.current.top + viewport.scrollHeight - prevScroll.current.height
      prevScroll.current = null
    } else if (latest && followLatest.current) {
      viewport.scrollTop = viewport.scrollHeight
    }
  }, [latest, history.length, items[items.length - 1]?.text])

  const { mutate: markRead } = useMutation({
    mutationFn: (messageId: number) => messengerApi.read(conversation.id, messageId),
    retry: 2,
    onSuccess: (_, messageId) => {
      const listKey = ['messenger', 'conversations', scope]
      client.setQueryData<ConversationList>(listKey, current => {
        const row = current?.items.find(item => item.id === conversation.id && item.joined_at === conversation.joined_at)
        if (!current || !row?.unread || row.last_id > messageId) return current
        return {
          items: current.items.map(item => item === row ? { ...item, unread: 0 } : item),
          unread: current.unread - row.unread,
        }
      })
      // Live read events reconcile all tabs after any in-flight list request finishes.
      if (!live) void client.invalidateQueries({ queryKey: listKey, exact: true }, { cancelRefetch: false })
    },
    onError: (_, messageId) => {
      if (requestedRead.current === messageId) requestedRead.current = 0
    },
  })

  useEffect(() => {
    const delivered = messages.data?.items
    const through = delivered?.[delivered.length - 1]?.id ?? 0
    if (!canAcknowledge(conversation, readingId, through, requestedRead.current)) return
    requestedRead.current = through
    markRead(through)
  }, [conversation, readingId, markRead, messages.data, messages.dataUpdatedAt])

  async function loadOlder() {
    if (!nextBefore || olderRequest.current) return
    olderRequest.current = true
    setLoadingOlder(true)
    const started = performance.now()
    const viewport = scrollRoot.current?.querySelector<HTMLElement>('[data-slot=scroll-area-viewport]')
    try {
      const page = await messengerApi.messages(conversation.id, nextBefore)
      await new Promise(resolve => window.setTimeout(resolve, Math.max(0, 200 - (performance.now() - started))))
      if (viewport) prevScroll.current = { top: viewport.scrollTop, height: viewport.scrollHeight }
      setHistory(previous => [...page.items, ...previous])
      setBefore(page.before)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '读取历史消息失败')
    } finally {
      olderRequest.current = false
      setLoadingOlder(false)
    }
  }

  // Short message pages may not overflow the viewport at first.
  useEffect(() => {
    const viewport = scrollRoot.current?.querySelector<HTMLElement>('[data-slot=scroll-area-viewport]')
    if (nextBefore && viewport && viewport.scrollHeight <= viewport.clientHeight + 1) void loadOlder()
  }, [nextBefore, items.length])

  function beginReply(question: GroupQuestion) {
    setGroupPanel(null)
    closePicker()
    setSelectedAgents([])
    setReply(question)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  const endQuestion = useMutation({
    mutationFn: (question: GroupQuestion) => messengerApi.endQuestion(conversation.id, question),
    onSuccess: (_, question) => {
      if (reply?.message_id === question.message_id) setReply(null)
      void client.invalidateQueries({ queryKey: ['messenger-group', conversation.id] })
      void client.invalidateQueries({ queryKey })
    },
    onError: error => toast.error(error.message),
  })

  const send = useMutation({
    mutationFn: async (share?: ShareSelection) => {
      const targets = reply ? [reply.agent_id] : selectedAgents
      const shareKey = JSON.stringify([share, targets, reply?.task_id, reply?.message_id])
      if (!pendingRequest.current || pendingRequest.current.text !== text || pendingRequest.current.shareKey !== shareKey) {
        pendingRequest.current = { id: createRequestId(), text, shareKey }
      }
      const use = targets.length > 0 && !!text.trim()
      const privateCatalog = use && dataClientId ? await readPrivateDataCatalog(client).catch(() => undefined) : undefined
      return messengerApi.send(conversation.id, { client_id: pendingRequest.current.id, text, share, agent_ids: use ? targets : [],
        reply_task_id: reply?.task_id, reply_to: reply?.message_id,
        browser_client_id: use ? browserClientId : undefined,
        data_client_id: use ? dataClientId : undefined,
        local_file_client_id: use ? localFileClientId : undefined,
        custom_client_id: use ? customClientId : undefined,
        private_data_catalog: privateCatalog,
      })
    },
    onSuccess: row => {
      const sentText = pendingRequest.current?.text
      setText(current => current === sentText ? '' : current)
      pendingRequest.current = null
      followLatest.current = true
      setFollowing(true)
      setSharing(false)
      setReply(null)
      setSelectedAgents([])
      closePicker()
      client.setQueryData<MessagePage>(queryKey, page => mergeMessage(page, row))
      if (!live || reply || !messages.data) void client.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false })
      void client.invalidateQueries({ queryKey: ['messenger', 'conversations', scope] }, { cancelRefetch: false })
    },
    onError: error => toast.error(error.message),
  })
  const save = useMutation({
    mutationFn: ({ message, folder }: { message: ChatMessage; folder?: { folder_id: string | null; new_folder?: string } }) => {
      const key = JSON.stringify([message.id, folder ?? {}])
      if (pendingSave.current?.key !== key) pendingSave.current = { key, id: createRequestId() }
      return messengerApi.save(message.id, { ...folder, request_id: pendingSave.current.id })
    },
    onSuccess: (result, variables) => {
      setSavingFile(null)
      pendingSave.current = null
      const id = variables.message.id
      setRecentlySaved(previous => new Set([...previous, id]))
      window.clearTimeout(savedTimers.current.get(id))
      savedTimers.current.set(id, window.setTimeout(() => {
        setRecentlySaved(previous => {
          const next = new Set(previous)
          next.delete(id)
          return next
        })
        savedTimers.current.delete(id)
      }, 3000))
      const kind = variables.message.share?.kind
      if (kind === 'agent') {
        void client.invalidateQueries({ queryKey: ['agents'] })
        void client.invalidateQueries({ queryKey: ['knowledge'] })
      }
      if (kind !== 'file') void client.invalidateQueries({ queryKey: ['skills'] })
      else void client.invalidateQueries({ queryKey: ['personal-files'] })
      toast.success(result.skipped_knowledge_bases ? '已保存，未获授权的知识库未绑定' : '已保存')
    },
    onError: error => toast.error(error.message),
  })
  const canSend = conversation.kind === 'group' || conversation.active !== false
  return <section className='flex h-full min-h-0 min-w-0 flex-col'>
    <header className='flex h-12 min-w-0 shrink-0 items-center justify-between gap-2 border-b px-4'>
      <div className='min-w-0 truncate font-medium' title={conversation.name}>{conversation.name}</div>
      {conversation.kind === 'group' && <div className='flex shrink-0 items-center gap-1'>
        <Button variant='ghost' size='icon-sm' title='群技能' aria-label='群技能' onClick={() => setGroupPanel('agents')}><Hammer /></Button>
        <Button variant='ghost' size='icon-sm' title='群任务' aria-label='群任务' onClick={() => setGroupPanel('tasks')}><ListTodo /></Button>
        <Button variant='ghost' size='icon-sm' title='群文件' aria-label='群文件' onClick={() => setGroupPanel('files')}><FolderOpen /></Button>
        <Button variant='ghost' size='icon-sm' title='群成员' aria-label='群成员' onClick={() => setShowMembers(true)}><ContactRound /></Button>
      </div>}
    </header>
    <div ref={scrollRoot} className='min-h-0 min-w-0 flex-1' onScrollCapture={event => {
      const target = event.target as HTMLElement
      if (target.getAttribute('data-slot') === 'scroll-area-viewport') {
        followLatest.current = target.scrollHeight - target.scrollTop - target.clientHeight < 80
        setFollowing(followLatest.current)
        if (target.scrollTop <= 24 && !followLatest.current) void loadOlder()
      }
    }}>
      <ScrollArea className='h-full min-h-0 min-w-0' viewportClassName='px-4 py-3 [overflow-anchor:none]'>
        {messages.isError && <p className='text-sm text-destructive'>{messages.error.message}</p>}
        {(nextBefore || loadingOlder) && <div className='flex h-7 items-center justify-center'>
          {loadingOlder ? <Loader2 className='size-4 animate-spin text-muted-foreground' role='status' aria-label='正在加载历史消息' />
            : <Button variant='ghost' size='sm' className='sr-only focus:not-sr-only' onClick={() => void loadOlder()}>加载历史消息</Button>}
        </div>}
        {messages.isPending && <div className='flex justify-center py-4'><Loader2 className='size-5 animate-spin text-muted-foreground' role='status' aria-label='正在加载消息' /></div>}
        {!messages.isPending && !items.length && !messages.isError && <p className='py-10 text-center text-sm text-muted-foreground'>暂无消息</p>}
        <MessageGroup>
          {items.map((row, index) => <Fragment key={row.id}>
            {showMessageTime(row, items[index - 1]) && <time dateTime={row.created_at} className='my-2 block text-center text-xs text-muted-foreground'>
              {messageTimeLabel(row.created_at)}
            </time>}
            <ChatMessageRow row={row} onReply={beginReply} onEnd={setEnding} mine={row.sender_id === userId} showSender={conversation.kind === 'group'}
              canSave={row.share?.kind === 'file' ? canReadFiles && canWriteFiles : canReadAgents && canWriteAgents}
              busy={save.isPending || send.isPending || endQuestion.isPending} recentlySaved={recentlySaved.has(row.id)} onPreview={() => setPreviewFile(row)} onSave={() => {
                if (row.share?.kind === 'file') setSavingFile(row)
                else save.mutate({ message: row })
              }} />
          </Fragment>)}
        </MessageGroup>
      </ScrollArea>
    </div>
    <div className='p-3'>
      <GroupAgentPicker agents={groupAgents.data?.items ?? []} selected={selectedAgents} onSelect={chooseAgents}
        open={pickerOpen && canSend && !send.isPending} onOpenChange={open => {if (!open) closePicker()}} query={mention?.query ?? ''}>
      <InputGroup>
        <InputGroupTextarea ref={textareaRef} value={text} onChange={event => handleTextChange(event.target.value, event.target.selectionStart)} placeholder={!canSend ? '对方账号已停用' : conversation.kind === 'group' ? '输入消息或@智能体' : '输入消息…'}
          className='min-h-16 resize-none' disabled={!canSend} maxLength={12000}
          onKeyDown={event => {
            if (event.key === 'Escape' && pickerOpen) {
              event.preventDefault()
              event.stopPropagation()
              closePicker()
              return
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              if (text.trim() && !send.isPending) send.mutate(undefined)
            }
          }} />
        <InputGroupAddon align='block-end' className='justify-between px-1.5 pt-0.5 pb-1.5'>
          <div className='flex min-w-0 items-center gap-1'>
          <InputGroupButton variant='ghost' size='icon-sm' title='分享资源' aria-label='分享资源' disabled={!canSend || !kinds.length || send.isPending || !!reply}
            onClick={() => setSharing(true)}><Share2 /></InputGroupButton>
          {reply && <Badge variant='secondary' asChild>
            <button type='button' title='取消回复' disabled={send.isPending} onClick={() => setReply(null)}>
              <span className='truncate'>回复 @{reply.agent_name}</span> ×
            </button>
          </Badge>}
          {selectedAgents.length > 0 && <div className='flex min-w-0 flex-wrap gap-1'>{selectedAgents.map(id => <Badge key={id} variant='secondary' asChild><button type='button' title='取消选择' onClick={() => setSelectedAgents(ids => ids.filter(value => value !== id))}>@{groupAgents.data?.items.find(a => a.id === id)?.name ?? id}</button></Badge>)}</div>}
          </div>
          <InputGroupButton variant='default' size='sm' disabled={!canSend || !text.trim() || send.isPending} onClick={() => send.mutate(undefined)}><Send />发送</InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      </GroupAgentPicker>
    </div>
    {previewFile?.share && <MessengerFilePreview source={{name: previewFile.share.name, size: previewFile.share.size ?? 0, url: messengerApi.fileUrl(previewFile.id)}} close={() => setPreviewFile(null)} />}
    {groupPanel === 'agents' && <GroupSkillManagement groupId={conversation.id} scope={scope} close={() => setGroupPanel(null)} />}
    <AlertDialog open={!!ending} onOpenChange={open => { if (!open) setEnding(null) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>结束本次任务？</AlertDialogTitle>
          <AlertDialogDescription>这会停止本次协作中所有未完成的步骤，已完成的操作和文件将保留。</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button variant='outline' disabled={endQuestion.isPending}>取消</Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button variant='destructive' disabled={endQuestion.isPending} onClick={() => ending && endQuestion.mutate(ending)}>
              结束任务
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {groupPanel === 'tasks' && <GroupTasks onReply={beginReply} groupId={conversation.id} close={() => setGroupPanel(null)} />}
    {groupPanel === 'files' && <GroupFiles groupId={conversation.id} scope={scope} canReadFiles={canReadFiles} canWriteFiles={canWriteFiles} close={() => setGroupPanel(null)} />}
    {showMembers && <GroupMembers scope={scope} conversationId={conversation.id} userId={userId}
      close={() => setShowMembers(false)} onDirect={id => { void onDirect(id) }} />}
    {sharing && <SharePicker scope={scope} kinds={kinds} onSend={share => send.mutate(share)}
      pending={send.isPending} close={() => setSharing(false)} />}
    {savingFile && <SaveFileDialog scope={scope} name={savingFile.share?.name || ''} pending={save.isPending}
      close={() => setSavingFile(null)} onSave={folder => save.mutate({ message: savingFile, folder })} />}
  </section>
}

const TIME_GROUP_GAP = 5 * 60 * 1000

function showMessageTime(row: ChatMessage, previous?: ChatMessage) {
  if (!previous) return true
  const current = new Date(row.created_at)
  const before = new Date(previous.created_at)
  return current.toDateString() !== before.toDateString() || current.getTime() - before.getTime() >= TIME_GROUP_GAP
}

function conversationTimeLabel(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const today = new Date()
  const calendarDay = (day: Date) => Date.UTC(day.getFullYear(), day.getMonth(), day.getDate())
  const daysAgo = (calendarDay(today) - calendarDay(date)) / 86_400_000
  const formatted = formatTableDate(value)
  if (daysAgo === 0) return formatted.slice(-5)
  if (daysAgo === 1) return '昨天'
  if (daysAgo > 1 && daysAgo < 7) return '星期' + '日一二三四五六'[date.getDay()]
  if (date.getFullYear() === today.getFullYear()) return formatted.slice(5, 10)
  return formatted.slice(0, 10)
}

function messageTimeLabel(value: string) {
  const date = new Date(value)
  const today = new Date()
  const formatted = formatTableDate(value)
  if (date.toDateString() === today.toDateString()) return formatted.slice(-5)
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return '昨天 ' + formatted.slice(-5)
  return formatted
}

function ChatMessageRow({ row, onReply, onEnd, mine, showSender, canSave, busy, recentlySaved, onPreview, onSave }: {
  onReply: (question: GroupQuestion) => void; onEnd: (question: GroupQuestion) => void
  row: ChatMessage; mine: boolean; showSender: boolean; canSave: boolean; busy: boolean; recentlySaved: boolean; onPreview: () => void; onSave: () => void
}) {
  const share = row.share
  const Icon = share ? ResourceIcon[share.kind] : File
  return <Message align={mine ? 'end' : 'start'}>
    <MessageAvatar className='self-start'>
      {row.sender_is_agent ? <Avatar className='size-7'><AvatarFallback><Bot className='size-4' /></AvatarFallback></Avatar> : <UsernameAvatar username={row.sender_name} />}
    </MessageAvatar>
    <MessageContent>
      {showSender && <MessageHeader className='gap-1 px-0'>{row.sender_name}{row.sender_is_agent && <Badge variant='outline'>智能体</Badge>}</MessageHeader>}
      {row.text && <div data-slot='message-bubble' className={'w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-sm ' + (mine ? 'bg-primary text-primary-foreground' : 'bg-muted')}>{row.text}</div>}
      {row.question && <div className='flex items-center gap-1'>
        <Button size='xs' variant='outline' disabled={busy} onClick={() => row.question && onReply(row.question)}>
          {row.question.timed_out ? '回复并恢复' : '回复'}
        </Button>
        <Button size='xs' variant='ghost' disabled={busy} onClick={() => row.question && onEnd(row.question)}>结束任务</Button>
      </div>}
      {share && <Card className={'w-64 max-w-full gap-2 py-3' + (share.kind === 'file' ? ' cursor-pointer' : '')} onClick={share.kind === 'file' ? onPreview : undefined}>
        <CardHeader className='flex flex-row items-start gap-2 px-3'>
          <Icon className='mt-0.5 size-5 shrink-0 text-muted-foreground' />
          <div className='min-w-0'><CardTitle className='break-words text-sm'>{share.kind === 'file' ? <button type='button' className='cursor-pointer text-left hover:underline' onClick={event => {event.stopPropagation(); onPreview()}}>{share.name}</button> : share.name}</CardTitle>
            <CardDescription>{share.kind === 'agent' ? '智能体' : share.kind === 'skill' ? '技能' : '文件'}</CardDescription></div>
        </CardHeader>
        {share.description && <CardContent className='px-3'>
          <p className='line-clamp-2 text-xs text-muted-foreground'>{share.description}</p>
        </CardContent>}
        {!mine && canSave && <CardFooter className='justify-end px-3' onClick={event => event.stopPropagation()}>
          <ChatMessageAction label={recentlySaved ? '已保存' : share.kind === 'file' ? '保存到个人网盘' : '保存到个人库'}
            disabled={busy || recentlySaved} onClick={onSave}>
            {recentlySaved ? <Check aria-hidden='true' /> : share.kind === 'file' ? <FolderInput aria-hidden='true' /> : <Download aria-hidden='true' />}
          </ChatMessageAction>
        </CardFooter>}
      </Card>}
    </MessageContent>
  </Message>
}
