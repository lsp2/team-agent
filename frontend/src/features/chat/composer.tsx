import { ArrowUp, BookOpen, ChevronDown, FileText, Plus, RotateCw, Sparkles, Square, X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle } from '@/components/ui/attachment'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { createRequestId } from '@/features/uploads/upload-api'
import { type Options, type RunDifficulty, type SendInput, type SessionFile } from './api'
import { matchNames, referenceTerm, slashTerm } from './skill-match'
import { emptyChatDraft, type ChatDraft, type ChatDraftChoice } from './chat-drafts'
import type { useChatAttachments } from './use-chat-attachments'

function resizePromptTextarea(element: HTMLTextAreaElement) {
  element.style.height = 'auto'
  element.style.height = element.scrollHeight + 'px'
}

type Props = {
  options?: Options
  draft: ChatDraft
  onDraftChange: (patch: Partial<ChatDraft>) => void
  attachments: ReturnType<typeof useChatAttachments>
  sessionFiles: SessionFile[]
  canLoadOlderFiles: boolean
  loadingOlderFiles: boolean
  onLoadOlderFiles: () => void
  disabled: boolean
  busy: boolean
  waiting: boolean
  canUpload: boolean
  canStop: boolean
  onStop: () => void
  onSend: (message: SendInput, accepted: () => void) => Promise<void>
}

type Choice = ChatDraftChoice

const executionLevels = {
  quick: { label: '快速', description: '简单问答、一次检索或短操作' },
  medium: { label: '中等', description: '资料整理、常规网页操作或多步查询' },
  complex: { label: '复杂', description: '多网页、多文件或需反复核对的任务' },
  unlimited: { label: '不限', description: '由模型决定执行轮数和收尾时机' },
} as const

const choicesLabel = { skill: '已绑定技能', library: '知识库', file: '会话附件' }
const choiceIcons = { skill: Sparkles, library: BookOpen, file: FileText }
const choiceKey = (item: Choice) => item.kind + ':' + item.id

export function ChatComposer({ options, draft, onDraftChange, attachments, sessionFiles, canLoadOlderFiles, loadingOlderFiles, onLoadOlderFiles, disabled, busy, waiting, canUpload, canStop, onStop, onSend }: Props) {
  const { text, selected, model, difficulty } = draft
  const [caret, setCaret] = useState(0)
  const [closed, setClosed] = useState(false)
  const [activeId, setActiveId] = useState('')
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
  const groups: { kind: Choice['kind']; items: Choice[] }[] = isReference ? [
    { kind: 'library', items: (options?.libraries ?? []).map((item) => ({ ...item, kind: 'library' })) },
    { kind: 'file', items: sessionFiles.map((item) => ({ ...item, kind: 'file' })) },
  ] : [{ kind: 'skill', items: (options?.skills ?? []).map((item) => ({ ...item, kind: 'skill' })) }]
  const matched = groups.map((group) => ({
    ...group, items: matchNames(group.items.filter((item) => !selected.some((picked) =>
      choiceKey(picked) === choiceKey(item))), term?.query ?? ''),
  }))
  const choices = matched.flatMap((group) => group.items)
  const active = choices.find((item) => choiceKey(item) === activeId) ?? choices[0]
  const effectiveModel = model && options?.models.some((item) => item.name === model) ? model : null
  const activeModel = effectiveModel ?? options?.default_model
  const modelLabel = options?.models.find((item) => item.name === activeModel)?.display_name
  const filesReady = attachments.files.every((item) => item.status === 'ready')
  const hasLibrary = selected.some((item) => item.kind === 'library')
  const referencedFiles = selected.filter((item) => item.kind === 'file')
  const canSend = !disabled && !waiting && filesReady && Boolean(
    text.trim() || (!hasLibrary && (attachments.files.length || referencedFiles.length)),
  )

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
      } else if (!busy && canSend) {
        event.currentTarget.form?.requestSubmit()
      }
    }
  }

  async function submit() {
    if (!canSend || busy) return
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
      request_id: createRequestId(), text: text.trim(), model: effectiveModel, difficulty,
      skill_ids: selected.filter((item) => item.kind === 'skill').map((item) => item.id),
      library_ids: selected.filter((item) => item.kind === 'library').map((item) => item.id),
      file_references: referencedFiles.map((file) => ({ turn_id: file.turn_id, file_id: file.id })),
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
      <input ref={picker} type='file' multiple className='hidden' onChange={(event) => {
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
                      const Icon = choiceIcons[item.kind]
                      return (
                        <Badge key={choiceKey(item)} variant='secondary' className='max-w-full gap-1 ps-2 pe-1'>
                          {item.kind !== 'skill' && <Icon className='size-3' />}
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
                <InputGroupTextarea ref={textarea} value={text} rows={1} maxLength={24_000}
                    className='max-h-40 p-3 focus-visible:outline-none [field-sizing:content]'
                    readOnly={busy || waiting} disabled={disabled}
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
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <InputGroupButton size='sm' variant='outline' className='ms-auto max-w-40 min-w-0 rounded-2xl'
                        disabled={disabled || busy || waiting || !options?.models.length}
                        aria-label={modelLabel ? '选择模型，当前为 ' + modelLabel : '选择模型'}>
                        <span className='truncate'>{modelLabel ?? '选择模型'}</span><ChevronDown />
                      </InputGroupButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align='start' className='w-48 rounded-2xl'>
                      <DropdownMenuLabel>模型</DropdownMenuLabel>
                      <DropdownMenuRadioGroup value={activeModel ?? ''}
                        onValueChange={(value) => onDraftChange({ model: value === options?.default_model ? null : value })}>
                        {options?.models.map((item) => <DropdownMenuRadioItem value={item.name} key={item.name} className='rounded-[0.75rem]'>{item.display_name}</DropdownMenuRadioItem>)}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <InputGroupButton variant='outline' size='sm' className='rounded-2xl'
                        aria-label={'执行强度，当前为' + executionLevels[difficulty].label}
                        disabled={disabled || busy || waiting}>{executionLevels[difficulty].label}<ChevronDown /></InputGroupButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align='end' className='w-72'>
                      <DropdownMenuLabel>执行强度</DropdownMenuLabel>
                      <DropdownMenuRadioGroup value={difficulty} onValueChange={(value) => onDraftChange({ difficulty: value as RunDifficulty })}>
                        {(Object.keys(executionLevels) as RunDifficulty[]).map((level) => {
                          const { label, description } = executionLevels[level]
                          const budget = options?.execution_levels?.[level]
                          return <DropdownMenuRadioItem key={level} value={level}>
                            <span className='grid gap-0.5'>
                              <span>{label}</span>
                              <span className='text-xs text-muted-foreground'>{description}</span>
                              {budget && budget.initial_rounds !== null && budget.max_rounds !== null &&
                                <span className='text-xs text-muted-foreground'>
                                起始 {budget.initial_rounds} 轮 · 最多 {budget.max_rounds} 轮
                              </span>}
                            </span>
                          </DropdownMenuRadioItem>
                        })}
                      </DropdownMenuRadioGroup>
                      <DropdownMenuSeparator />
                      <p className='px-2 py-1.5 text-xs text-muted-foreground'>
                        每轮可调用多个工具。有新进展时可延长。不限档仍受服务超时保护。
                      </p>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  {busy || waiting ? (
                    <InputGroupButton size='icon-sm' variant='default' className='rounded-full' onClick={onStop} disabled={!canStop}
                      aria-label='停止生成' title='停止生成'><Square /></InputGroupButton>
                  ) : (
                    <InputGroupButton type='submit' size='icon-sm' variant='default' className='rounded-full'
                      disabled={!canSend} aria-label='发送消息' title='发送消息'><ArrowUp /></InputGroupButton>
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
          aria-label={isReference ? '引用知识库或会话附件' : '选择已绑定技能'}>
          {choices.length ? (
            <Command shouldFilter={false} value={active ? choiceKey(active) : ''} onValueChange={setActiveId}>
              <CommandList ref={menu} id={listId} className='max-h-56'>
                {matched.map(({ kind, items }) => items.length > 0 && (
                  <CommandGroup key={kind} heading={choicesLabel[kind]}>
                    {items.map((item) => {
                      const Icon = choiceIcons[item.kind]
                      return (
                        <CommandItem key={choiceKey(item)} value={choiceKey(item)}
                          onMouseDown={(event) => event.preventDefault()} onSelect={() => choose(item)}>
                          <Icon /> <span className='truncate'>{item.name}</span>
                        </CommandItem>
                      )
                    })}
                  </CommandGroup>
                ))}
              </CommandList>
            </Command>
          ) : (
            <p id={listId} role='status' className='px-3 py-2 text-sm text-muted-foreground'>
              {isReference ? '没有可引用的知识库或会话附件' :
                options?.skills.length ? '没有匹配的技能' : '此智能体暂无可用技能'}
            </p>
          )}
          {isReference && canLoadOlderFiles && (
            <div className='border-t p-1'>
              <Button type='button' variant='ghost' size='sm' className='w-full justify-start'
                disabled={loadingOlderFiles} onMouseDown={(event) => event.preventDefault()} onClick={onLoadOlderFiles}>
                {loadingOlderFiles ? '正在加载…' : '加载更早的会话附件'}
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </div>
  )
}
