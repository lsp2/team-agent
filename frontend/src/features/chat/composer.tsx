import { useQuery } from '@tanstack/react-query'
import { personalFiles } from '@/features/personal-files/api'
import { personalUploadAccept } from '@/lib/file-formats'
import { ArrowUp, BookOpen, ChevronDown, FileText, Plus, RotateCw, Sparkles, Square, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle } from '@/components/ui/attachment'
import { FileTypeIcon } from '@/components/file-type-icon'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { createRequestId } from '@/features/uploads/upload-api'
import type { ChatModel, Options, RunDifficulty, SendInput } from './api'
import { matchNames, referenceTerm, slashTerm } from './skill-match'
import { emptyChatDraft, type ChatDraft, type ChatDraftChoice } from './chat-drafts'
import type { useChatAttachments } from './use-chat-attachments'

function resizePromptTextarea(element: HTMLTextAreaElement) {
  element.style.height = 'auto'
  element.style.height = element.scrollHeight + 'px'
}

type Props = {
  options?: Options
  activeModel?: ChatModel
  draft: ChatDraft
  onDraftChange: (patch: Partial<ChatDraft>) => void
  attachments: ReturnType<typeof useChatAttachments>
  canReadFiles: boolean
  disabled: boolean
  busy: boolean
  waiting: boolean
  canUpload: boolean
  canStop: boolean
  onOpenOptions: () => void
  onStop: () => void
  onSupplement?: (text: string, requestId: string) => Promise<void>
  onSend: (message: SendInput, accepted: () => void) => Promise<void>
}

type Choice = ChatDraftChoice

const executionLevels = {
  quick: { label: '快速', description: '简单问答、单步操作' },
  medium: { label: '中等', description: '资料整理、多步操作' },
  complex: { label: '复杂', description: '跨网页、跨文件任务' },
  unlimited: { label: '不限', description: '由模型决定步数' },
} as const

const choicesLabel = { skill: '可用技能', library: '知识库', file: '个人文件' }
const choiceKey = (item: Choice) => item.kind + ':' + item.id

export function ChatComposer({ options, activeModel, draft, onDraftChange, attachments, canReadFiles, disabled, busy, waiting, canUpload, canStop, onOpenOptions, onStop, onSupplement, onSend }: Props) {
  const { text, selected, model, difficulty } = draft
  const [caret, setCaret] = useState(0)
  const [closed, setClosed] = useState(false)
  const [activeId, setActiveId] = useState('')
  const [supplementing, setSupplementing] = useState(false)
  const pendingSupplement = useRef<{ text: string; id: string } | undefined>(undefined)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const restoreCaret = useRef<number | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const listId = useId()

  const mention = referenceTerm(text, caret)
  const slash = slashTerm(text, caret)
  const isReference = Boolean(mention && (!slash || mention.from > slash.from))
  const term = isReference ? mention : slash
  const open = Boolean(term && !closed && !disabled && !busy && !waiting)
  useEffect(() => {
    if (open) onOpenOptions()
  }, [onOpenOptions, open])

  const fileTerm = isReference ? (term?.query ?? '').trim().slice(0, 255) : ''
  const [searchTerm, setSearchTerm] = useState('')
  useEffect(() => {
    if (fileTerm === searchTerm) return
    const timer = window.setTimeout(() => setSearchTerm(fileTerm), 160)
    return () => window.clearTimeout(timer)
  }, [fileTerm, searchTerm])
  const searchingFiles = open && isReference && canReadFiles
  const search = useQuery({
    queryKey: ['personal-files', 'mentions', searchTerm],
    queryFn: ({ signal }) => personalFiles.mentions(searchTerm, signal),
    enabled: searchingFiles && fileTerm === searchTerm,
    staleTime: 0,
  })
  const hasChoice = (kind: Choice['kind'], id: string) =>
    selected.some((choice) => choice.kind === kind && choice.id === id)
  const fileMatches = searchingFiles && fileTerm === searchTerm
    ? (search.data?.items ?? []).filter((item) => !hasChoice('file', item.id)) : []
  const libraryMatches = matchNames((options?.libraries ?? []).filter((item) => !hasChoice('library', item.id)), term?.query ?? '')
    .slice(0, Math.max(5, 10 - fileMatches.length))
  const matched: { kind: Choice['kind']; items: Choice[] }[] = isReference ? [
    { kind: 'library', items: libraryMatches.map((item) => ({ ...item, kind: 'library' })) },
    { kind: 'file', items: fileMatches.slice(0, 10 - libraryMatches.length).map((item) => ({ ...item, kind: 'file' })) },
  ] : [{
    kind: 'skill',
    items: matchNames((options?.skills ?? []).filter((item) => !hasChoice('skill', item.id)), term?.query ?? '')
      .map((item) => ({ ...item, kind: 'skill' })),
  }]
  const choices = matched.flatMap((group) => group.items)
  const active = choices.find((item) => choiceKey(item) === activeId) ?? choices[0]
  const modelOverride = activeModel?.name === model ? model : null
  const modelLabel = activeModel?.display_name
  const filesReady = attachments.files.every((item) => item.status === 'ready')
  const hasLibrary = selected.some((item) => item.kind === 'library')
  const referencedFiles = selected.filter((item) => item.kind === 'file')
  const canSend = !disabled && !busy && !waiting && !supplementing && filesReady && Boolean(
    text.trim() || (!hasLibrary && (attachments.files.length || referencedFiles.length)),
  )

  const canSupplement = Boolean(onSupplement && !supplementing && text.trim() && text.trim().length <= 6000)

  useLayoutEffect(() => {
    const element = textarea.current
    if (element && !CSS.supports('field-sizing', 'content')) resizePromptTextarea(element)
  }, [text])

  useLayoutEffect(() => {
    const element = textarea.current
    if (!element || CSS.supports('field-sizing', 'content')) return
    let width = element.clientWidth
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return
      width = element.clientWidth
      resizePromptTextarea(element)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (restoreCaret.current === null) return
    textarea.current?.focus()
    textarea.current?.setSelectionRange(restoreCaret.current, restoreCaret.current)
    restoreCaret.current = null
  }, [text])

  useLayoutEffect(() => {
    if (open && active) menu.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  function choose(item: Choice) {
    if (!term) return
    const count = selected.filter((picked) => picked.kind === item.kind).length
    if (item.kind === 'library' ? count >= 4 : count + (item.kind === 'file' ? attachments.files.length : 0) >= 8) {
      toast.error(item.kind === 'library' ? '每条消息最多引用 4 个知识库' :
        item.kind === 'file' ? '每条消息最多使用 8 个文件' : '每条消息最多选用 8 项技能')
      return
    }
    restoreCaret.current = term.from
    onDraftChange({ text: text.slice(0, term.from) + text.slice(term.to), selected: [...selected, item] })
    setCaret(term.from)
    setClosed(true)
  }

  function keyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (open && event.key === 'Escape') {
      event.preventDefault()
      setClosed(true)
    } else if (open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      if (!active) return
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setActiveId(choiceKey(choices[(choices.indexOf(active) + delta + choices.length) % choices.length]))
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if (open) {
        if (active) choose(active)
      } else if (canSend || canSupplement) {
        event.currentTarget.form?.requestSubmit()
      }
    }
  }

  async function submit() {
    if (onSupplement) {
      if (!canSupplement || supplementing) return
      const content = text.trim()
      const entry = pendingSupplement.current?.text === content ? pendingSupplement.current
        : { text: content, id: createRequestId() }
      pendingSupplement.current = entry
      setSupplementing(true)
      try {
        await onSupplement(content, entry.id)
        pendingSupplement.current = undefined
        onDraftChange({ text: '' })
        setCaret(0)
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '补充消息发送失败')
      } finally {
        setSupplementing(false)
      }
      return
    }
    if (!canSend) return
    if (attachments.files.length + referencedFiles.length > 8) {
      toast.error('每条消息最多使用 8 个文件')
      return
    }
    if (selected.some((item) => {
      if (item.kind === 'file') return false
      const available = item.kind === 'skill' ? options?.skills : options?.libraries
      return !available?.some((current) => current.id === item.id)
    })) {
      toast.error('有选中的技能或引用已不可用，请移除后重试')
      return
    }
    await onSend({
      request_id: createRequestId(), text: text.trim(), model: modelOverride, difficulty,
      skill_ids: selected.filter((item) => item.kind === 'skill').map((item) => item.id),
      library_ids: selected.filter((item) => item.kind === 'library').map((item) => item.id),
      file_references: referencedFiles.flatMap((file) => file.turn_id ? [{ turn_id: file.turn_id, file_id: file.id }] : []),
      personal_file_ids: referencedFiles.filter((file) => !file.turn_id).map((file) => file.id),
      upload_ids: attachments.files.flatMap((file) => file.record.uploadId ? [file.record.uploadId] : []),
    }, () => {
      onDraftChange({ ...emptyChatDraft, model, difficulty })
      setCaret(0)
      setClosed(false)
      attachments.clear()
    })
  }

  return (
    <div className='mx-auto w-full max-w-3xl px-4 pb-4 pt-2'>
      <input ref={picker} type='file' accept={personalUploadAccept} multiple className='hidden' onChange={(event) => {
        attachments.add(Array.from(event.target.files ?? []))
        event.target.value = ''
      }} />
      <Popover open={open} onOpenChange={(next) => { if (!next) setClosed(true) }}>
        <PopoverAnchor asChild>
          <div>
            <form onSubmit={(event) => { event.preventDefault(); void submit() }}>
              <InputGroup className='rounded-2xl border-transparent bg-input/50 shadow-none duration-200 has-[[data-slot=input-group-control]:focus-visible]:ring-ring/30 dark:bg-input/50'>
                {(selected.length > 0 || attachments.files.length > 0) && (
                  <InputGroupAddon align='block-start' className='flex-wrap'>
                    {selected.map((item) => {
                      return (
                        <Badge key={choiceKey(item)} variant='outline' className='max-w-full gap-1 ps-2 pe-1'>
                          {item.kind === 'file' && <FileTypeIcon file={item} className='size-3' />}
                          {item.kind === 'library' && <BookOpen className='size-3' />}
                          <span className='truncate' title={item.name}>{item.name}</span>
                          <Button type='button' variant='ghost' size='icon' className='size-5' disabled={busy}
                            aria-label={'移除 ' + item.name}
                            onClick={() => onDraftChange({ selected: selected.filter((picked) => choiceKey(picked) !== choiceKey(item)) })}><X className='size-3' /></Button>
                        </Badge>
                      )
                    })}
                    {attachments.files.map((item) => {
                      const progress = Math.floor(item.bytes / item.file.size * 100)
                      const detail = item.status === 'ready' ? '上传完成' : item.status === 'failed' ? '上传失败' :
                        item.status === 'queued' ? '等待上传' : `上传中 ${progress}%`
                      const state = { ready: 'done', failed: 'error', queued: 'idle', uploading: 'uploading' } as const
                      return (
                        <Attachment key={item.record.requestId} size='sm' state={state[item.status]}>
                          <AttachmentMedia><FileText /></AttachmentMedia>
                          <AttachmentContent>
                            <AttachmentTitle title={item.file.name}>{item.file.name}</AttachmentTitle>
                            <AttachmentDescription>{detail}</AttachmentDescription>
                          </AttachmentContent>
                          {!busy && (
                            <AttachmentActions>
                              {item.status === 'failed' && <AttachmentAction type='button' aria-label='重试上传'
                                onClick={() => attachments.retry(item.record.requestId)}><RotateCw /></AttachmentAction>}
                              <AttachmentAction type='button' aria-label={'移除 ' + item.file.name}
                                onClick={() => attachments.remove(item.record.requestId)}><X /></AttachmentAction>
                            </AttachmentActions>
                          )}
                        </Attachment>
                      )
                    })}
                  </InputGroupAddon>
                )}
                <InputGroupTextarea ref={textarea} value={text} rows={1} maxLength={onSupplement ? 6000 : 24_000}
                    className='max-h-40 p-3 focus-visible:outline-none [field-sizing:content]'
                    readOnly={supplementing} disabled={disabled && !onSupplement}
                    aria-label='消息内容' aria-controls={open ? listId : undefined} aria-autocomplete='list'
                    placeholder={disabled ? '选择智能体后开始对话' : '发消息，/ 选择技能，@ 引用资料'}
                    onChange={(event) => {
                      onDraftChange({ text: event.currentTarget.value })
                      setCaret(event.currentTarget.selectionStart)
                      setActiveId('')
                      setClosed(false)
                    }}
                    onSelect={(event) => {
                      if (event.currentTarget.selectionStart !== caret) {
                        setCaret(event.currentTarget.selectionStart)
                        setClosed(false)
                      }
                    }}
                    onKeyDown={keyDown}
                    onPaste={(event) => {
                      if (!canUpload || disabled || busy || waiting) return
                      const files = Array.from(event.clipboardData.files)
                      if (files.length) {
                        event.preventDefault()
                        attachments.add(files)
                      }
                    }} />
                <InputGroupAddon align='block-end'>
                  <InputGroupButton size='icon-sm' variant='outline' className='rounded-full'
                    aria-label='上传文件' title={canUpload ? '上传文件（每个文件最多 512 MiB）' : '当前角色无上传权限'}
                    disabled={disabled || busy || waiting || !canUpload}
                    onClick={() => picker.current?.click()}><Plus /></InputGroupButton>
                  <DropdownMenu onOpenChange={(next) => { if (next) onOpenOptions() }}>
                    <DropdownMenuTrigger asChild>
                      <InputGroupButton size='sm' variant='outline' className='ms-auto max-w-40 min-w-0 rounded-2xl'
                        disabled={disabled || busy || waiting || !options}
                        aria-label={modelLabel ? '选择模型，当前为 ' + modelLabel : '选择模型'}>
                        <span className='truncate'>{modelLabel ?? '选择模型'}</span><ChevronDown />
                      </InputGroupButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align='end'>
                      <DropdownMenuLabel>{options?.models.length ? '模型' : '暂无可用模型'}</DropdownMenuLabel>
                      <DropdownMenuRadioGroup value={activeModel?.name ?? ''}
                        onValueChange={(value) => onDraftChange({ model: value === options?.default_model ? null : value })}>
                        {options?.models.map((item) => <DropdownMenuRadioItem value={item.name} key={item.name}>{item.display_name}</DropdownMenuRadioItem>)}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <InputGroupButton variant='outline' size='sm' className='rounded-2xl'
                        aria-label={'执行强度，当前为' + executionLevels[difficulty].label}
                        disabled={disabled || busy || waiting}>{executionLevels[difficulty].label}<ChevronDown /></InputGroupButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align='end'>
                      <DropdownMenuLabel>执行强度</DropdownMenuLabel>
                      <DropdownMenuRadioGroup value={difficulty} onValueChange={(value) => onDraftChange({ difficulty: value as RunDifficulty })}>
                        {(Object.keys(executionLevels) as RunDifficulty[]).map((level) => {
                          const { label, description } = executionLevels[level]
                          const budget = options?.execution_levels?.[level]
                          const range = budget && budget.initial_rounds !== null && budget.max_rounds !== null
                            ? `${budget.initial_rounds}~${budget.max_rounds} Step` : ''
                          return <DropdownMenuRadioItem key={level} value={level}>
                            <span className='grid gap-0.5'>
                              <span className='flex items-baseline gap-1.5'>
                                <span>{label}</span>
                                {range && <span className='text-xs text-muted-foreground'>{range}</span>}
                              </span>
                              <span className='text-xs text-muted-foreground'>{description}</span>
                            </span>
                          </DropdownMenuRadioItem>
                        })}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {(busy || waiting || onSupplement) && !text.trim() ? (
                    <InputGroupButton type='button' size='icon-sm' variant='outline' className='rounded-full' onClick={onStop} disabled={!canStop}
                      aria-label='停止生成' title='停止生成'><Square /></InputGroupButton>
                  ) : (
                    <InputGroupButton type='submit' size='icon-sm' variant='default' className='rounded-full'
                      disabled={onSupplement ? !canSupplement : !canSend}
                      aria-label={onSupplement ? '发送补充消息' : '发送消息'}
                      title={onSupplement ? '发送补充消息' : '发送消息'}><ArrowUp /></InputGroupButton>
                  )}
                </InputGroupAddon>
              </InputGroup>
            </form>
          </div>
        </PopoverAnchor>
        <PopoverContent side='top' align='start' sideOffset={8} className='w-[min(20rem,calc(100vw-2rem))] p-0'
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => { if (event.target === textarea.current) event.preventDefault() }}
          aria-label={isReference ? '引用知识库或个人文件' : '选择已绑定技能'}>
          {choices.length ? (
            <Command shouldFilter={false} value={active ? choiceKey(active) : ''} onValueChange={setActiveId}>
              <CommandList ref={menu} id={listId} className='max-h-56'>
                {matched.map(({ kind, items }) => items.length > 0 && (
                  <CommandGroup key={kind} heading={choicesLabel[kind]}>
                    {items.map((item) => (
                      <CommandItem key={choiceKey(item)} value={choiceKey(item)}
                        onMouseDown={(event) => event.preventDefault()} onSelect={() => choose(item)}>
                        {item.kind === 'file' ? <FileTypeIcon file={item} /> : item.kind === 'library' ? <BookOpen /> : <Sparkles />}
                        <span className='grid min-w-0'>
                          <span className='truncate'>{item.name}</span>
                          {item.kind === 'file' && item.location && (
                            <span className='truncate text-xs text-muted-foreground' title={item.location}>{item.location}</span>
                          )}
                        </span>
                        {item.kind === 'skill' && item.is_builtin && <Badge variant='outline'>内置</Badge>}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ))}
              </CommandList>
            </Command>
          ) : (
            <p id={listId} role='status' className='px-3 py-2 text-sm text-muted-foreground'>
              {isReference ? (
                searchingFiles && (fileTerm !== searchTerm || search.isPending) ? '正在搜索个人文件…'
                  : searchingFiles && search.isError ? '个人文件暂时无法搜索'
                    : '没有匹配的知识库或个人文件'
              ) :
                options?.skills.length ? '没有匹配的技能' : '此智能体暂无可用技能'}
            </p>
          )}
        </PopoverContent>
      </Popover>
    </div>
  )
}
