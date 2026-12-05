import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'

export const MAX_UPLOAD_SIZE = 512 * 1024 ** 2

export interface UploadPart {
  number: number
  size: number
  sha256: string
}

interface UploadMetadata {
  id: string
  name: string
  size: number
  content_type: string
  part_size: number
  part_count: number
  parts: UploadPart[]
  expires_at: string
}

export type CompletedUpload = UploadMetadata & {
  status: 'completed'
  bucket: string
  object_key: string
  etag: string
}

export type Upload = CompletedUpload | (UploadMetadata & {
  status: 'active' | 'aborted' | 'expired'
  bucket: null
  object_key: null
  etag: null
})

export interface ResumeRecord {
  personal?: boolean
  requestId: string
  uploadId?: string
  name: string
  size: number
  lastModified: number
  contentType: string
}

export class UploadError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

async function uploadRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch('/api/v1/uploads' + path, {
    ...options,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', ...options.headers },
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { detail?: unknown } | null
    const detail = response.status >= 500 ? '上传服务暂时不可用，请重试。' : typeof body?.detail === 'string' ? body.detail : '上传请求未完成，请检查后重试。'
    throw new UploadError(response.status, detail)
  }
  return await response.json() as T
}

export function createRequestId() {
  // getRandomValues and the JS SHA implementation also work on intranet HTTP.
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytesToHex(bytes)
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export function createRecord(file: File): ResumeRecord {
  const mediaType = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i
  return {
    requestId: createRequestId(),
    name: file.name,
    size: file.size,
    lastModified: file.lastModified,
    contentType: file.type.length <= 128 && mediaType.test(file.type) ? file.type : 'application/octet-stream',
  }
}

export function getUpload(uploadId: string, signal?: AbortSignal) {
  return uploadRequest<Upload>('/' + encodeURIComponent(uploadId), { signal })
}

export function initiateUpload(record: ResumeRecord, signal?: AbortSignal) {
  return uploadRequest<Upload>('', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: record.requestId,
      ...(record.personal ? { personal: true } : {}),
      name: record.name,
      size: record.size,
      content_type: record.contentType,
    }),
  })
}

export function abortUpload(uploadId: string, signal?: AbortSignal) {
  return uploadRequest<Upload>('/' + encodeURIComponent(uploadId), { method: 'DELETE', signal })
}

async function checksum(part: Blob) {
  return bytesToHex(sha256(new Uint8Array(await part.arrayBuffer())))
}

export async function uploadFileParts(
  file: File,
  upload: Upload,
  signal: AbortSignal,
  onProgress: (bytes: number) => void,
): Promise<CompletedUpload> {
  if (upload.status === 'completed') return upload
  if (upload.status !== 'active') throw new Error(upload.status === 'expired' ? '上传已过期' : '上传已取消')
  const path = '/' + encodeURIComponent(upload.id)
  const uploaded = new Map(upload.parts.map((part) => [part.number, part]))
  let sent = upload.parts.reduce((total, part) => total + part.size, 0)
  onProgress(sent)

  const getPart = (number: number) => {
    const start = (number - 1) * upload.part_size
    return file.slice(start, start + upload.part_size)
  }

  // Validate every accepted part before sending anything from a reselected file.
  for (const part of uploaded.values()) {
    if (signal.aborted) throw new DOMException('Upload paused', 'AbortError')
    if (await checksum(getPart(part.number)) !== part.sha256) {
      throw new Error('所选文件与已上传的分片不一致，请重新选择原文件。')
    }
  }

  for (let number = 1; number <= upload.part_count; number++) {
    if (uploaded.has(number)) continue
    if (signal.aborted) throw new DOMException('Upload paused', 'AbortError')
    const part = getPart(number)
    const digest = await checksum(part)
    await uploadRequest<UploadPart>(path + '/parts/' + number, {
      method: 'PUT',
      signal,
      headers: { 'Content-Type': 'application/octet-stream', 'X-Part-SHA256': digest },
      body: part,
    })
    sent += part.size
    onProgress(sent)
  }

  return uploadRequest<CompletedUpload>(path + '/complete', { method: 'POST', signal })
}
