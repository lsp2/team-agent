import { ArrowUp, ChevronDown, FileText, Plus, RotateCw, Settings2, Slash, Square, X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle } from '@/components/ui/attachment'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@/components/ui/input-group'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Command, CommandGroup, CommandItem, CommandList } from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { createRequestId } from '@/features/uploads/upload-api'
import { type Options, type SendInput, type Skill } from './api'
import { matchSkills, slashTerm } from './skill-match'
import { useChatAttachments } from './use-chat-attachments'

const defaultModelValue = 'default'

type Props = {
  options?: Options
  disabled: boolean
  busy: boolean
  waiting: boolean
  canUpload: boolean
  canStop: boolean
  onStop: () => void
  onSend: (message: SendInput, accepted: () => void) => Promise<void>
}

export function ChatComposer({ options, disabled, busy, waiting, canUpload, canStop, onStop, onSend }: Props) {
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [closed, setClosed] = useState(false)
  const [activeId, setActiveId] = useState('')
  const [selectedSkills, setSelectedSkills] = useState<Skill[]>([])
  const [model, setModel] = useState<string | null>(null)
  const [steps, setSteps] = useState('8')
  const textarea = useRef<HTMLTextAreaElement>(null)
  const restoreCaret = useRef<number | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const stepId = useId()
  const listId = useId()
  const attachments = useChatAttachments()

  const term = slashTerm(text, caret)
  const open = Boolean(term && !closed && !disabled && !busy && !waiting)
  const skills = matchSkills((options?.skills ?? []).filter((skill) => !selectedSkills.some((picked) => picked.id === skill.id)), term?.query ?? '')
  const active = skills.find((skill) => skill.id === activeId) ?? skills[0]
  const effectiveModel = model && options?.models.some((item) => item.name === model) ? model : null
  const modelLabel = options?.models.find((item) => item.name === (effectiveModel ?? options.default_model))?.display_name || '默认模型'
  const filesReady = attachments.files.every((item) => item.status === 'ready')
  const canSend = !disabled && !waiting && filesReady && Boolean(text.trim() || attachments.files.length)

  useLayoutEffect(() => {
    if (restoreCaret.current === null) return
    textarea.current?.focus()
    textarea.current?.setSelectionRange(restoreCaret.current, restoreCaret.current)
    restoreCaret.current = null
  }, [text])

  useLayoutEffect(() => {
    if (open && active) menu.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  function choose(skill: Skill) {
    if (!term) return
    if (selectedSkills.length >= 8) {
      toast.error('每条消息最多选用 8 项技能')
      return
    }
    restoreCaret.current = term.from
    setText(text.slice(0, term.from) + text.slice(term.to))
    setCaret(term.from)
    setClosed(true)
    setSelectedSkills((current) => [...current, skill])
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
      setActiveId(skills[(skills.indexOf(active) + delta + skills.length) % skills.length].id)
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
    const maxSteps = Number(steps)
    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 32) {
      toast.error('最大执行步数应为 1 至 32')
      return
    }
    if (selectedSkills.some((skill) => !options?.skills.some((current) => current.id === skill.id))) {
      toast.error('所选技能已停用或解绑，请移除后重试')
      return
    }
    await onSend({
      request_id: createRequestId(), text: text.trim(), model: effectiveModel, max_steps: maxSteps,
      skill_ids: selectedSkills.map((skill) => skill.id),
      upload_ids: attachments.files.flatMap((file) => file.record.uploadId ? [file.record.uploadId] : []),
    }, () => {
      setText('')
      setCaret(0)
      setClosed(false)
      setSelectedSkills([])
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
              <InputGroup>
                {(selectedSkills.length > 0 || attachments.files.length > 0) && (
                  <InputGroupAddon align='block-start' className='flex-wrap'>
                    {selectedSkills.map((skill) => (
                      <Badge key={skill.id} variant='secondary' className='gap-1 ps-2 pe-1'>
                        <Slash className='size-3' />{skill.name}
                        <Button type='button' variant='ghost' size='icon' className='size-5' disabled={busy}
                          aria-label={'移除技能 ' + skill.name}
                          onClick={() => setSelectedSkills((items) => items.filter((item) => item.id !== skill.id))}><X className='size-3' /></Button>
                      </Badge>
                    ))}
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
                <InputGroupTextarea ref={textarea} value={text} rows={3} maxLength={24_000} className='p-3'
                    readOnly={busy || waiting} disabled={disabled}
                    aria-label='消息内容' aria-controls={open ? listId : undefined} aria-autocomplete='list'
                    placeholder={disabled ? '选择智能体后开始对话' : '发消息，输入 / 选择技能'}
                    onChange={(event) => {
                      setText(event.currentTarget.value)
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
                      <InputGroupButton size='sm' variant='outline' className='ms-auto max-w-40 min-w-0'
                        disabled={disabled || busy || waiting || !options?.models.length} aria-label={'选择模型，当前为 ' + modelLabel}>
                        <span className='truncate'>{modelLabel}</span><ChevronDown />
                      </InputGroupButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align='start' className='w-48'>
                      <DropdownMenuLabel>模型</DropdownMenuLabel>
                      <DropdownMenuRadioGroup value={effectiveModel === null ? defaultModelValue : 'model:' + effectiveModel}
                        onValueChange={(value) => setModel(value === defaultModelValue ? null : value.slice(6))}>
                        <DropdownMenuRadioItem value={defaultModelValue}>默认模型</DropdownMenuRadioItem>
                        {options?.models.map((item) => <DropdownMenuRadioItem value={'model:' + item.name} key={item.name}>{item.display_name}</DropdownMenuRadioItem>)}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Popover>
                    <PopoverTrigger asChild>
                      <InputGroupButton variant='outline' size='icon-sm' aria-label='对话设置'
                        title='对话设置' disabled={disabled || busy || waiting}><Settings2 /></InputGroupButton>
                    </PopoverTrigger>
                    <PopoverContent align='end' side='top' className='w-52 space-y-2'>
                      <Label htmlFor={stepId}>最大执行步数</Label>
                      <Input id={stepId} type='number' min={1} max={32} value={steps} onChange={(event) => setSteps(event.target.value)} />
                    </PopoverContent>
                  </Popover>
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
          aria-label='选择已绑定技能'>
          {skills.length ? (
            <Command shouldFilter={false} value={active?.id ?? ''} onValueChange={setActiveId}>
              <CommandList ref={menu} id={listId} className='max-h-56'>
                <CommandGroup heading='已绑定技能'>
                  {skills.map((skill) => (
                    <CommandItem key={skill.id} value={skill.id} onMouseDown={(event) => event.preventDefault()} onSelect={() => choose(skill)}>
                      <Slash /> <span className='truncate'>{skill.name}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          ) : (
            <p id={listId} role='status' className='px-3 py-2 text-sm text-muted-foreground'>
              {options?.skills.length ? '没有匹配的技能' : '此智能体暂无可用技能'}
            </p>
          )}
        </PopoverContent>
      </Popover>
    </div>
  )
}
