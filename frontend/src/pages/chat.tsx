import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, PanelRight, Plus, Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { chatApi, type ChatFile, type ChatSession, type SendInput, type Turn } from '@/features/chat/api'
import { ChatComposer } from '@/features/chat/composer'
import { ConversationList } from '@/features/chat/conversation-list'
import { ChatTranscript } from '@/features/chat/transcript'
import { directoryTab, emptyDock, fileTab, guideTab, openTab, PreviewDock, type DockState } from '@/features/chat/preview-dock'
import { ChatWorkspace } from '@/features/chat/workspace'

type Props = { scope: string; canUpload: boolean; canReadFiles: boolean }

export function ChatPage({ scope, canUpload, canReadFiles }: Props) {
  const client = useQueryClient()
  const [search, setSearch] = useState('')
  const [term, setTerm] = useState('')
  const storageKey = 'chat:last-session:' + scope
  const [selected, setSelected] = useState<ChatSession | null>(null)
  const [sessionId, setSessionId] = useState<string | undefined>(() => {
    try {
      const saved = localStorage.getItem(storageKey)
      if (saved && /^[a-f0-9]{32}$/.test(saved)) return saved
    } catch {
      // The current session can still be selected when storage is unavailable.
    }
    return undefined
  })
  const [newAgentId, setNewAgentId] = useState('')
  const [draftKey, setDraftKey] = useState(0)
  const [liveTurns, setLiveTurns] = useState(() => new Map<string, Turn>())
  const [runningIds, setRunningIds] = useState<ReadonlySet<string>>(() => new Set())
  const [creating, setCreating] = useState(false)
  const [visible, setVisible] = useState(() => !document.hidden)
  const [older, setOlder] = useState<Turn[]>([])
  const [cursor, setCursor] = useState<string | null>()
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [previewDocks, setPreviewDocks] = useState<Record<string, DockState>>({})
  const dockKey = sessionId ?? 'new-conversation'
  const dock = previewDocks[dockKey] ?? emptyDock
  const runs = useRef(new Map<string, AbortController>())
  const newSessionRequest = useRef<AbortController | null>(null)
  const olderRequest = useRef<AbortController | null>(null)
  const previewToggle = useRef<HTMLButtonElement>(null)
  const agentList = useQuery({
    queryKey: ['chat', scope, 'agents'], queryFn: ({ signal }) => chatApi.agents(signal), refetchInterval: 15_000,
  })
  const agents = agentList.data?.items ?? []
  const busy = creating || Boolean(sessionId && runningIds.has(sessionId))
  const listKey = ['chat', scope, 'sessions', term]
  const sessions = useInfiniteQuery({
    queryKey: listKey,
    queryFn: ({ pageParam, signal }) => chatApi.sessions(term, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (page) => page.next_offset ?? undefined,
    refetchInterval: (query) => query.state.data?.pages.some((page) => page.items.some((row) => row.running)) ? 2500 : 15000,
  })
  const rows = [...new Map(sessions.data?.pages.flatMap((page) => page.items.map((row) => [row.id, row] as const))).values()]
  const listedUnreadId = rows.find((row) => row.id === sessionId)?.unread_turn_id
  const historyKey = ['chat', scope, 'history', sessionId]
  const history = useQuery({
    queryKey: historyKey,
    queryFn: ({ signal }) => chatApi.history(sessionId!, signal),
    enabled: Boolean(sessionId),
  })
  const session = history.data ?? selected
  const agentId = session?.agent_id ?? (sessionId ? '' : agents.some((item) => item.id === newAgentId) ? newAgentId : agents[0]?.id ?? '')
  const agent = agents.find((item) => item.id === agentId)
  const agentOptions = useQuery({
    queryKey: ['chat', scope, 'options', agentId],
    queryFn: ({ signal }) => chatApi.options(agentId, signal),
    enabled: Boolean(agentId && agent),
    refetchInterval: 15_000,
  })
  const localTurn = sessionId ? liveTurns.get(sessionId) : undefined
  const persistedRun = history.data?.turns.find((turn) => turn.status === 'running')
  const progress = useQuery({
    queryKey: ['chat', scope, 'turn', sessionId, persistedRun?.id],
    queryFn: ({ signal }) => chatApi.turnState(sessionId!, persistedRun!.id, signal),
    enabled: Boolean(sessionId && persistedRun && !busy),
    refetchInterval: (query) => !query.state.data || query.state.data.status === 'running' ? 1200 : false,
  })
  const live = localTurn ?? (persistedRun && progress.data?.id === persistedRun.id ? progress.data : undefined)
  const unreadId = history.data?.unread_turn_id
  const viewingLatestResult = Boolean(unreadId && history.data?.turns.some((turn) => turn.id === unreadId && turn.status === 'completed'))
  const messages = [...new Map([...older, ...(history.data?.turns ?? [])].map((turn) => [turn.id, turn])).values()]
  const turns = live ? [...messages.filter((turn) => turn.id !== live.id), live] : messages
  const runningTurn = turns.find((turn) => turn.status === 'running')
  const waiting = !busy && Boolean(runningTurn)
  const [stoppingTurn, setStoppingTurn] = useState<string>()
  const before = cursor === undefined ? history.data?.before : cursor

  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim()), 180)
    return () => window.clearTimeout(timer)
  }, [search])

  useEffect(() => {
    const controllers = runs.current
    return () => {
      newSessionRequest.current?.abort()
      for (const controller of controllers.values()) controller.abort()
      olderRequest.current?.abort()
    }
  }, [])

  useEffect(() => {
    const onVisibilityChange = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [])

  useEffect(() => {
    if (!persistedRun || !progress.data || progress.data.status === 'running') return
    void client.invalidateQueries({ queryKey: ['chat', scope, 'history', sessionId] })
    void client.invalidateQueries({ queryKey: ['chat', scope, 'sessions'] })
  }, [client, scope, sessionId, persistedRun, progress.data])

  useEffect(() => {
    if (sessionId && listedUnreadId) {
      void client.invalidateQueries({ queryKey: ['chat', scope, 'history', sessionId] })
    }
  }, [client, scope, sessionId, listedUnreadId])

  useEffect(() => {
    if (!visible || !viewingLatestResult || !sessionId || !unreadId) return
    const controller = new AbortController()
    void chatApi.markRead(sessionId, unreadId, controller.signal).then(() => {
      client.setQueryData<typeof history.data>(['chat', scope, 'history', sessionId], (cached) =>
        cached?.unread_turn_id === unreadId ? { ...cached, unread_turn_id: null } : cached)
      return client.invalidateQueries({ queryKey: ['chat', scope, 'sessions'] })
    }).catch((error: Error) => {
      if (!controller.signal.aborted) toast.error(error.message)
    })
    return () => controller.abort()
  }, [client, scope, sessionId, unreadId, visible, viewingLatestResult])

  useEffect(() => {
    const error = history.error ?? agentList.error ?? agentOptions.error ?? sessions.error
    if (error) toast.error(error.message)
  }, [history.error, agentList.error, agentOptions.error, sessions.error])

  useEffect(() => {
    if (canReadFiles) return
    client.removeQueries({ queryKey: ['protected-file-preview'] })
    setPreviewDocks((current) => Object.fromEntries(Object.entries(current).map(([key, state]) => {
      const tabs = state.tabs.filter((tab) => tab.kind !== 'file' || tab.file.libraryId)
      const active = tabs.some((tab) => tab.id === state.active) ? state.active : tabs[0]?.id
      return [key, { ...state, tabs, active, open: state.open && Boolean(active) }]
    })))
  }, [canReadFiles, client])

  function selectSession(next: ChatSession | null) {
    setSelected(next)
    setSessionId(next?.id)
    try {
      if (next) localStorage.setItem(storageKey, next.id)
      else localStorage.removeItem(storageKey)
    } catch {
      // The runtime does not depend on browser storage.
    }
  }

  function changeSession(next: ChatSession | null, nextAgent?: string) {
    if (newSessionRequest.current || (next && next.id === sessionId)) return
    olderRequest.current?.abort()
    setLoadingOlder(false)
    setOlder([])
    setCursor(undefined)
    selectSession(next)
    if (nextAgent !== undefined) setNewAgentId(nextAgent)
    setDraftKey((current) => current + 1)
  }

  async function loadOlder() {
    if (!sessionId || !before || loadingOlder) return
    const controller = new AbortController()
    olderRequest.current = controller
    setLoadingOlder(true)
    try {
      const batch = await chatApi.history(sessionId, controller.signal, before)
      if (controller.signal.aborted) return
      setOlder((current) => [...batch.turns, ...current])
      setCursor(batch.before)
    } catch (error) {
      if (!controller.signal.aborted) toast.error(error instanceof Error ? error.message : '无法加载更早的消息')
    } finally {
      if (olderRequest.current === controller) {
        olderRequest.current = null
        setLoadingOlder(false)
      }
    }
  }

  function updateLive(id: string, update: (turn: Turn | undefined) => Turn | undefined) {
    setLiveTurns((current) => {
      const next = new Map(current)
      const turn = update(current.get(id))
      if (turn) next.set(id, turn)
      else next.delete(id)
      return next
    })
  }

  async function send(input: SendInput, accepted: () => void) {
    if (!agentId || newSessionRequest.current || (sessionId && (waiting || runs.current.has(sessionId)))) return
    const abort = new AbortController()
    let current = session
    if (!current) {
      newSessionRequest.current = abort
      setCreating(true)
      try {
        current = await chatApi.create(agentId, abort.signal)
        if (abort.signal.aborted) return
        selectSession(current)
      } catch (error) {
        if (!abort.signal.aborted) toast.error(error instanceof Error ? error.message : '无法创建会话')
        return
      } finally {
        newSessionRequest.current = null
        setCreating(false)
      }
    }

    const id = current.id
    runs.current.set(id, abort)
    setRunningIds(new Set(runs.current.keys()))
    let subscribed = false
    try {
      await chatApi.stream(id, input, abort.signal, (event) => {
        if (event.type === 'start') {
          subscribed = true
          updateLive(id, () => event.turn)
          accepted()
          void client.invalidateQueries({ queryKey: ['chat', scope, 'sessions'] })
        } else if (event.type === 'delta') {
          updateLive(id, (turn) => turn ? { ...turn, answer: turn.answer + event.text } : turn)
        } else if (event.type === 'trace') {
          updateLive(id, (turn) => {
            if (!turn) return turn
            const steps = new Map((turn.trace ?? []).map((step) => [step.id, step]))
            steps.set(event.step.id, event.step)
            return { ...turn, trace: [...steps.values()] }
          })
        } else if (event.type === 'file') {
          updateLive(id, (turn) => turn && !turn.files.some((file) => file.id === event.file.id) ?
            { ...turn, files: [...turn.files, event.file] } : turn)
        } else if (event.type === 'question') {
          updateLive(id, (turn) => {
            if (!turn) return turn
            const questions = new Map((turn.questions ?? []).map((item) => [item.id, item]))
            questions.set(event.question.id, event.question)
            return { ...turn, questions: [...questions.values()] }
          })
        } else if (event.type === 'error') {
          updateLive(id, (turn) => turn ? { ...turn, status: 'failed' } : turn)
          toast.error(event.message)
        } else {
          const status = event.type === 'stopped' ? 'interrupted' : 'completed'
          updateLive(id, (turn) => turn ? { ...turn, status } : turn)
        }
      })
    } catch (error) {
      if (!abort.signal.aborted) {
        if (subscribed) toast.info('实时连接已断开，正在恢复会话进度')
        else toast.error(error instanceof Error ? error.message : '消息发送失败')
        void client.invalidateQueries({ queryKey: ['chat', scope, 'options', agentId] })
      }
    } finally {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['chat', scope, 'history', id] }),
        client.invalidateQueries({ queryKey: ['chat', scope, 'sessions'] }),
      ])
      updateLive(id, () => undefined)
      runs.current.delete(id)
      setRunningIds(new Set(runs.current.keys()))
    }
  }

  async function stop() {
    if (!sessionId || !runningTurn || stoppingTurn === runningTurn.id) return
    const id = runningTurn.id
    setStoppingTurn(id)
    try {
      await chatApi.stopTurn(sessionId, id)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '停止失败，请重试')
    } finally {
      setStoppingTurn((current) => current === id ? undefined : current)
    }
  }

  async function answer(turnId: string, questionId: string, choice: number) {
    if (!sessionId) throw new Error('会话不可用')
    await chatApi.answerQuestion(sessionId, turnId, questionId, choice)
    void client.invalidateQueries({ queryKey: ['chat', scope, 'turn', sessionId, turnId] })
  }

  const sessionFiles = sessionId && canReadFiles ? [...new Map(turns.flatMap((turn) => turn.files.map((file) => [
    file.id, { ...file, turn_id: turn.id },
  ] as const))).values()].reverse() : []
  const previewFiles = dock.open && dock.active === directoryTab.id && sessionId ? sessionFiles.map((file) => ({
    ...file, url: chatApi.fileUrl(sessionId, file.turn_id, file.id),
  })) : []

  function updateDock(update: (current: DockState) => DockState) {
    setPreviewDocks((current) => ({ ...current, [dockKey]: update(current[dockKey] ?? emptyDock) }))
  }

  function showFile(turnId: string, file: ChatFile) {
    if (!sessionId || !canReadFiles) {
      toast.error('当前角色无查看附件的权限')
      return
    }
    const tab = fileTab({ ...file, url: chatApi.fileUrl(sessionId, turnId, file.id) })
    updateDock((current) => openTab(current, tab))
  }

  return (
    <ChatWorkspace
      preview={dock.open ? <PreviewDock dock={dock} files={previewFiles} canReadFiles={canReadFiles}
        scope={scope} libraries={agentOptions.isError ? [] : agentOptions.data?.libraries ?? []}
        librariesLoading={agentOptions.isFetching && !agentOptions.data}
        canLoadOlder={Boolean(before)} loadingOlder={loadingOlder} onLoadOlder={() => void loadOlder()} onChange={updateDock} onReturnFocus={() => previewToggle.current?.focus()} /> : undefined}
      sidebar={
        <section aria-label='会话列表' className='flex h-full min-h-0 min-w-0 flex-col'>
          <div className='space-y-3 p-3'>
            <Button className='w-full justify-start' size='sm' variant='outline' disabled={creating}
              onClick={() => changeSession(null, agentId)}><Plus />新会话</Button>
            <div className='relative'>
              <Search aria-hidden='true' className='pointer-events-none absolute start-2.5 top-2.5 size-4 text-muted-foreground' />
              <Input className='h-9 ps-8' type='search' value={search} maxLength={128}
                aria-label='搜索会话' placeholder='搜索会话' onChange={(event) => setSearch(event.target.value)} />
            </div>
          </div>
          <ScrollArea className='min-h-0 min-w-0 flex-1' viewportClassName='[&>div]:!block [&>div]:min-w-0'>
            <div className='space-y-1 px-2 pb-2'>
              <ConversationList sessions={rows} selectedId={sessionId} runningIds={runningIds}
                disabled={creating} onSelect={changeSession} />
              {sessions.data?.pages[0]?.items.length === 0 && (
                <p className='px-2 py-3 text-xs text-muted-foreground'>{term ? '没有匹配的会话' : '暂无会话'}</p>
              )}
              {sessions.isError && <Button size='sm' variant='ghost' onClick={() => void sessions.refetch()}>重新加载</Button>}
              {sessions.hasNextPage && <Button size='sm' variant='ghost' className='w-full' disabled={sessions.isFetchingNextPage}
                onClick={() => void sessions.fetchNextPage()}>加载更多</Button>}
            </div>
          </ScrollArea>
        </section>
      }
    >
      <section aria-label='智能体对话' className='flex h-full min-h-0 min-w-0 flex-col'>
        <div className='flex min-h-14 shrink-0 items-center justify-between gap-3 border-b px-4 py-2'>
          <div className='flex min-w-0 items-center gap-2'>
            <Bot className='size-5 shrink-0 text-primary' />
            <Select value={agentId || undefined} disabled={creating || !agents.length}
              onValueChange={(id) => changeSession(null, id)}>
              <SelectTrigger aria-label='选择智能体' className='h-9 min-w-0 max-w-56 border-0 px-2 font-medium shadow-none'>
                <SelectValue placeholder={agentList.isPending ? '正在加载智能体' : '选择智能体'} />
              </SelectTrigger>
              <SelectContent>
                {session && !agent && <SelectItem value={session.agent_id} disabled>{session.agent_name}（不可用）</SelectItem>}
                {agents.map((item) => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <Button ref={previewToggle} size='icon' variant='ghost' className='size-9' aria-label={dock.open ? '收起右侧面板' : '打开右侧面板'} title='右侧面板'
            aria-expanded={dock.open} aria-controls={dock.open ? 'chat-call-preview' : undefined}
            onClick={() => updateDock((current) => current.open ? { ...current, open: false } :
              current.tabs.length ? { ...current, open: true } : openTab(current, guideTab))}><PanelRight /></Button>
        </div>
        {history.isError && (
          <Button size='sm' variant='ghost' className='mt-2 self-center' onClick={() => void history.refetch()}>重新加载会话</Button>
        )}
        {agentList.isError && (
          <Button size='sm' variant='ghost' className='mt-2 self-center' onClick={() => void agentList.refetch()}>重新加载智能体</Button>
        )}
        <ChatTranscript turns={turns} agentName={agent?.name ?? session?.agent_name}
          description={agent?.description || (agentList.isSuccess && !agents.length && !session ? '发布一个智能体后，即可在这里开始对话。' : undefined)}
          loading={Boolean(sessionId && history.isPending && !live)} loadingOlder={loadingOlder}
          canLoadOlder={Boolean(before)} onLoadOlder={() => void loadOlder()} onPreview={showFile} onAnswer={answer} />
        <ChatComposer key={draftKey} options={agentOptions.data} sessionFiles={sessionFiles}
          canLoadOlderFiles={canReadFiles && Boolean(before)} loadingOlderFiles={loadingOlder}
          onLoadOlderFiles={() => void loadOlder()} disabled={!agent || history.isError || agentOptions.isError} busy={busy} waiting={waiting}
          canUpload={canUpload} canStop={Boolean(runningTurn && stoppingTurn !== runningTurn.id)}
          onStop={() => void stop()} onSend={send} />
      </section>
    </ChatWorkspace>
  )
}
