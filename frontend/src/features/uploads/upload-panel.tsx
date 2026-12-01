import { toast } from 'sonner'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  abortUpload,
  createRecord,
  getUpload,
  initiateUpload,
  MAX_UPLOAD_SIZE,
  UploadError,
  uploadFileParts,
  type CompletedUpload,
  type ResumeRecord,
} from './upload-api'

interface UploadPanelProps {
  /** Stable tenant and actor identity, optionally including the destination. */
  scope: string
  onComplete?: (upload: CompletedUpload) => void | Promise<void>
}

function loadRecord(key: string): ResumeRecord | undefined {
  try {
    const value: Partial<ResumeRecord> | null = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (value && typeof value.requestId === 'string' && typeof value.name === 'string' &&
      typeof value.size === 'number' && typeof value.lastModified === 'number' &&
      typeof value.contentType === 'string' && (value.uploadId === undefined || typeof value.uploadId === 'string')) {
      return value as ResumeRecord
    }
  } catch {
    // Private browsing settings may disable storage. The current tab still works.
  }
}

function UploadSession({ scope, onComplete }: UploadPanelProps) {
  const storageKey = 'agent-dev:upload:' + scope
  const inputId = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const operation = useRef<AbortController | undefined>(undefined)
  const recordRef = useRef<ResumeRecord | undefined>(undefined)
  const [record, setRecord] = useState(() => loadRecord(storageKey))
  const [file, setFile] = useState<File>()
  const [progress, setProgress] = useState<number>()
  const [error, setError] = useState('')
  const status = useQuery({
    queryKey: ['uploads', scope, record?.uploadId],
    enabled: Boolean(record?.uploadId),
    queryFn: ({ signal }) => getUpload(record!.uploadId!, signal),
    retry: false,
  })

  useEffect(() => () => operation.current?.abort(), [])

  function saveRecord(next: ResumeRecord | undefined) {
    recordRef.current = next
    setRecord(next)
    try {
      if (next) localStorage.setItem(storageKey, JSON.stringify(next))
      else localStorage.removeItem(storageKey)
    } catch {
      // The active session can still be retried without storage.
    }
  }

  function resetSelection() {
    saveRecord(undefined)
    setFile(undefined)
    setProgress(undefined)
    if (fileInput.current) fileInput.current.value = ''
  }

  const transfer = useMutation({
    mutationFn: async ({ source, next, signal }: { source: File, next: ResumeRecord, signal: AbortSignal }) => {
      const upload = next.uploadId ? await getUpload(next.uploadId, signal) : await initiateUpload(next, signal)
      saveRecord({ ...next, uploadId: upload.id })
      return uploadFileParts(source, upload, signal, setProgress)
    },
    onSuccess: async (upload) => {
      if (operation.current?.signal.aborted) return
      await onComplete?.(upload)
      resetSelection()
      toast.success(`已上传 ${upload.name}`)
    },
    onError: (failure) => {
      if (!operation.current?.signal.aborted) toast.error('上传未完成，请重试。', { description: failure.message })
      if (operation.current?.signal.aborted) {
        toast.info('上传已暂停，可继续上传。')
      } else {
        setError(failure.message)
      }
      if (recordRef.current?.uploadId) void status.refetch()
    },
    onSettled: () => { operation.current = undefined },
  })

  const discard = useMutation({
    mutationFn: async (pending: ResumeRecord) => {
      const upload = pending.uploadId ? await getUpload(pending.uploadId) : await initiateUpload(pending)
      if (upload.status === 'completed') return upload
      return abortUpload(upload.id)
    },
    onSuccess: async (upload) => {
      if (upload.status === 'completed') await onComplete?.(upload)
      resetSelection()
      toast.success(upload.status === 'completed' ? `已上传 ${upload.name}` : '上传已取消。')
    },
    onError: (failure) => {
      if (failure instanceof UploadError && failure.status === 404) resetSelection()
      setError(failure.message)
    },
  })

  function start() {
    if (!file || operation.current || discard.isPending) return
    setError('')
    if (file.size === 0 || file.size > MAX_UPLOAD_SIZE) {
      setError('请选择大于 0 字节且不超过 512 MiB 的文件。')
      return
    }
    const pending = recordRef.current ?? record
    if (pending && (file.name !== pending.name || file.size !== pending.size || file.lastModified !== pending.lastModified)) {
      setError('请选择原文件继续上传，或取消之前的上传。')
      return
    }
    const controller = new AbortController()
    const next = pending ?? createRecord(file)
    operation.current = controller
    saveRecord(next)
    transfer.mutate({ source: file, next, signal: controller.signal })
  }

  const bytes = progress ?? status.data?.parts.reduce((total, part) => total + part.size, 0) ?? 0
  const total = record?.size || file?.size || 1
  const percent = Math.floor(100 * bytes / total)
  const terminal = status.data?.status === 'expired' || status.data?.status === 'aborted'
  const busy = transfer.isPending || discard.isPending

  return (
    <section aria-labelledby={inputId + '-label'} className='grid gap-3 rounded-md border p-4'>
      <label id={inputId + '-label'} htmlFor={inputId} className='text-sm font-medium'>上传文件</label>
      <input
        id={inputId}
        ref={fileInput}
        type='file'
        disabled={busy}
        aria-describedby={inputId + '-help'}
        className='min-w-0 text-sm file:mr-3 file:rounded-md file:border file:bg-background file:px-3 file:py-1.5 file:text-sm'
        onChange={(event) => {
          setFile(event.currentTarget.files?.[0])
          setError('')
        }}
      />
      <p id={inputId + '-help'} className='text-xs text-muted-foreground'>
        单个文件最多 512 MiB。上传中断后，重新选择原文件继续上传。
      </p>
      {record && (
        <div className='grid gap-1 text-sm'>
          <span className='break-all'>{record.name}</span>
          <progress aria-label='上传进度' value={bytes} max={total} className='w-full' />
          <span className='text-xs text-muted-foreground'>
            {terminal ? '此上传已结束' : percent === 100 && transfer.isPending ? '正在完成上传' : `${percent}%`}
          </span>
        </div>
      )}
      <div className='flex flex-wrap gap-2'>
        <Button type='button' size='sm' onClick={start} disabled={!file || busy || terminal}>
          {record ? '继续上传' : '开始上传'}
        </Button>
        {transfer.isPending && (
          <Button type='button' size='sm' variant='outline' onClick={() => operation.current?.abort()}>暂停</Button>
        )}
        {record && !transfer.isPending && (
          <Button type='button' size='sm' variant='outline' disabled={discard.isPending} onClick={() => {
            setError('')
            if (terminal) resetSelection()
            else discard.mutate(record)
          }}>
            {terminal ? '清除上传记录' : '取消上传'}
          </Button>
        )}
      </div>
      {error && <p role='alert' className='text-sm text-destructive'>{error}</p>}
    </section>
  )
}

export function UploadPanel(props: UploadPanelProps) {
  return <UploadSession key={props.scope} {...props} />
}

export type { CompletedUpload } from './upload-api'
