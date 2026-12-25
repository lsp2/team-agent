import type { Conversation } from './api'

export function previewText(last: Conversation['last'], userId: string) {
  if (!last) return ''
  const sender = !last.sender_is_agent && last.sender_id === userId ? '你' : last.sender_name
  const content = last.share ? '[分享] ' + last.share.name : last.text.trim().replace(/\s+/g, ' ')
  return content ? sender + '：' + content : ''
}

// Presentation only. The untouched server count still drives acknowledgement after delivery.
export function visibleUnread(row: Conversation, readingId: string | undefined) {
  return row.id === readingId ? 0 : row.unread
}

export function canAcknowledge(row: Conversation, readingId: string | undefined, delivered: number, requested: number) {
  return row.id === readingId && row.unread > 0 && delivered >= row.last_id && delivered > requested
}
