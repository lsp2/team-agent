import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { abortUpload, createRecord, initiateUpload, MAX_UPLOAD_SIZE, uploadFileParts, type ResumeRecord } from '@/features/uploads/upload-api'

type Status = 'queued' | 'uploading' | 'ready' | 'failed'
export type DraftFile = {
  file: File
  record: ResumeRecord
  controller: AbortController
  status: Status
  bytes: number
}

export function useChatAttachments() {
  const [files, setFiles] = useState<DraftFile[]>([])
  const current = useRef(new Map<string, DraftFile>())
  const queue = useRef(Promise.resolve())

  useEffect(() => () => {
    for (const item of current.current.values()) {
      item.controller.abort()
      if (item.record.uploadId && item.status !== 'ready') void abortUpload(item.record.uploadId).catch(() => {})
    }
    current.current.clear()
  }, [])

  function publish() {
    setFiles([...current.current.values()].map((item) => ({ ...item })))
  }

  function schedule(item: DraftFile) {
    const { signal } = item.controller
    queue.current = queue.current.then(async () => {
      if (signal.aborted) return
      item.status = 'uploading'
      publish()
      try {
        const upload = await initiateUpload(item.record, signal)
        item.record.uploadId = upload.id
        await uploadFileParts(item.file, upload, signal, (bytes) => {
          item.bytes = bytes
          if (!signal.aborted) publish()
        })
        item.status = 'ready'
      } catch (error) {
        if (signal.aborted) return
        item.status = 'failed'
        toast.error(error instanceof Error ? error.message : '附件上传失败')
      }
      if (!signal.aborted) publish()
    })
  }

  function add(selected: File[]) {
    const invalid = selected.some((file) => !file.size || file.size > MAX_UPLOAD_SIZE)
    if (invalid) toast.error('请选择大于 0 字节且不超过 512 MiB 的文件')
    const valid = selected.filter((file) => file.size && file.size <= MAX_UPLOAD_SIZE)
    const available = 8 - current.current.size
    if (valid.length > available) toast.error('每条消息最多附加 8 个文件')
    for (const file of valid.slice(0, available)) {
      const record = createRecord(file)
      const item: DraftFile = { file, record, controller: new AbortController(), status: 'queued', bytes: 0 }
      current.current.set(record.requestId, item)
      schedule(item)
    }
    publish()
  }

  function remove(id: string) {
    const item = current.current.get(id)
    if (!item) return
    current.current.delete(id)
    item.controller.abort()
    if (item.record.uploadId && item.status !== 'ready') void abortUpload(item.record.uploadId).catch(() => {})
    publish()
  }

  function retry(id: string) {
    const item = current.current.get(id)
    if (!item || item.status !== 'failed') return
    item.status = 'queued'
    publish()
    schedule(item)
  }

  function clear() {
    current.current.clear()
    publish()
  }

  return { files, add, remove, retry, clear }
}
