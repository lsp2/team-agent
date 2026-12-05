import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { supportsPersonalUpload } from '@/lib/file-formats'
import { abortUpload, createRecord, initiateUpload, MAX_UPLOAD_SIZE, uploadFileParts, type ResumeRecord } from '@/features/uploads/upload-api'

type Status = 'queued' | 'uploading' | 'ready' | 'failed'
export type DraftFile = {
  file: File
  record: ResumeRecord
  controller: AbortController
  status: Status
  bytes: number
}

export function useChatAttachments(draftKey: string) {
  const [draftFiles, setDraftFiles] = useState(() => new Map<string, DraftFile[]>())
  const current = useRef(new Map<string, Map<string, DraftFile>>())
  const queue = useRef(Promise.resolve())

  function cancel(item: DraftFile) {
    item.controller.abort()
    if (item.record.uploadId && item.status !== 'ready') void abortUpload(item.record.uploadId).catch(() => {})
  }

  useEffect(() => () => {
    for (const draft of current.current.values()) {
      for (const item of draft.values()) cancel(item)
    }
    current.current.clear()
  }, [])

  function publish(key: string) {
    const draft = current.current.get(key)
    const files = draft && [...draft.values()].map((item) => ({ ...item }))
    setDraftFiles((previous) => {
      const next = new Map(previous)
      if (files?.length) next.set(key, files)
      else next.delete(key)
      return next
    })
  }

  function schedule(key: string, item: DraftFile) {
    const { signal } = item.controller
    queue.current = queue.current.then(async () => {
      if (signal.aborted) return
      item.status = 'uploading'
      publish(key)
      try {
        const upload = await initiateUpload(item.record, signal)
        item.record.uploadId = upload.id
        await uploadFileParts(item.file, upload, signal, (bytes) => {
          item.bytes = bytes
          if (!signal.aborted) publish(key)
        })
        item.status = 'ready'
      } catch (error) {
        if (signal.aborted) return
        item.status = 'failed'
        toast.error(error instanceof Error ? error.message : '附件上传失败')
      }
      if (!signal.aborted) publish(key)
    })
  }

  function add(selected: File[]) {
    const invalid = selected.some((file) => !file.size || file.size > MAX_UPLOAD_SIZE)
    if (invalid) toast.error('请选择大于 0 字节且不超过 512 MiB 的文件')
    const allowed = selected.filter((file) => supportsPersonalUpload(file.name))
    if (allowed.length !== selected.length) toast.error('部分文件格式暂不支持')
    const valid = allowed.filter((file) => file.size && file.size <= MAX_UPLOAD_SIZE)
    const draft = current.current.get(draftKey) ?? new Map<string, DraftFile>()
    current.current.set(draftKey, draft)
    const available = 8 - draft.size
    if (valid.length > available) toast.error('每条消息最多附加 8 个文件')
    for (const file of valid.slice(0, available)) {
      const record = { ...createRecord(file), personal: true }
      const item: DraftFile = { file, record, controller: new AbortController(), status: 'queued', bytes: 0 }
      draft.set(record.requestId, item)
      schedule(draftKey, item)
    }
    publish(draftKey)
  }

  function remove(id: string) {
    const draft = current.current.get(draftKey)
    const item = draft?.get(id)
    if (!item) return
    draft?.delete(id)
    cancel(item)
    publish(draftKey)
  }

  function retry(id: string) {
    const item = current.current.get(draftKey)?.get(id)
    if (!item || item.status !== 'failed') return
    item.status = 'queued'
    publish(draftKey)
    schedule(draftKey, item)
  }

  function discard(key: string) {
    const draft = current.current.get(key)
    if (draft) for (const item of draft.values()) cancel(item)
    current.current.delete(key)
    publish(key)
  }

  function moveReadyTo(key: string) {
    const draft = current.current.get(draftKey)
    if (!draft?.size) return
    current.current.set(key, draft)
    current.current.delete(draftKey)
    publish(key)
    publish(draftKey)
  }

  return { files: draftFiles.get(draftKey) ?? [], add, remove, retry, clear: () => discard(draftKey), discard, moveReadyTo }
}
