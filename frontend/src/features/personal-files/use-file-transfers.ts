import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { abortUpload, createRecord, getUpload, initiateUpload, MAX_UPLOAD_SIZE, uploadFileParts, type ResumeRecord } from '@/features/uploads/upload-api'
import { supportsPersonalUpload } from '@/lib/file-formats'
import { personalFiles } from './api'

export type Transfer = {
  record: ResumeRecord
  file: File
  parent: string | null
  progress: number
  status: 'queued' | 'uploading' | 'failed' | 'completed'
  controller: AbortController
}

export function useFileTransfers(refresh: () => void) {
  const active = useRef(new Map<string, Transfer>())
  const queue = useRef(Promise.resolve())
  const [items, setItems] = useState<Transfer[]>([])
  useEffect(() => () => {
    for (const item of active.current.values()) item.controller.abort()
  }, [])

  function publish() {
    setItems([...active.current.values()].map((item) => ({ ...item })))
  }

  function schedule(item: Transfer) {
    const { signal } = item.controller
    queue.current = queue.current.then(async () => {
      if (signal.aborted) return
      item.status = 'uploading'
      publish()
      try {
        const upload = item.record.uploadId ? await getUpload(item.record.uploadId, signal) : await initiateUpload(item.record, signal)
        item.record.uploadId = upload.id
        await uploadFileParts(item.file, upload, signal, (bytes) => {
          item.progress = Math.floor(100 * bytes / item.file.size)
          if (!signal.aborted) publish()
        })
        await personalFiles.upload(upload.id, item.parent, signal)
        item.status = 'completed'
        refresh()
      } catch (error) {
        if (signal.aborted) return
        item.status = 'failed'
        toast.error(item.file.name, { description: error instanceof Error ? error.message : '上传失败，请重试' })
      }
      if (!signal.aborted) publish()
    })
  }

  function add(files: File[], parent: string | null) {
    for (const file of files) {
      if (!supportsPersonalUpload(file.name)) {
        toast.error(file.name, { description: '平台暂不支持此文件格式' })
        continue
      }
      if (!file.size || file.size > MAX_UPLOAD_SIZE) {
        toast.error(file.name, { description: '请选择大于 0 字节且不超过 512 MiB 的文件' })
        continue
      }
      const record = { ...createRecord(file), personal: true }
      const item: Transfer = { record, file, parent, progress: 0, status: 'queued', controller: new AbortController() }
      active.current.set(record.requestId, item)
      schedule(item)
    }
    publish()
  }

  function retry(id: string) {
    const item = active.current.get(id)
    if (!item || item.status !== 'failed') return
    item.status = 'queued'
    item.controller = new AbortController()
    schedule(item)
    publish()
  }

  function dismiss(id: string) {
    const item = active.current.get(id)
    if (!item) return
    item.controller.abort()
    if (item.record.uploadId && item.status !== 'completed') void abortUpload(item.record.uploadId).catch(() => {})
    active.current.delete(id)
    publish()
  }

  return { items, add, retry, dismiss }
}
