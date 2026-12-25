import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { transformWithEsbuild } from 'vite'

const source = await readFile(new URL('../src/features/messenger/conversation-list.ts', import.meta.url), 'utf8')
const { code } = await transformWithEsbuild(source, 'conversation-list.ts', { format: 'cjs' })
const module = { exports: {} }
new Function('module', 'exports', code)(module, module.exports)
const { previewText, visibleUnread, canAcknowledge } = module.exports

test('prefix group, direct and resource previews with the real sender', () => {
  const last = { sender_id: 'a', sender_name: '小明', text: '进度\n如何' }
  assert.equal(previewText(last, 'a'), '你：进度 如何')
  assert.equal(previewText(last, 'b'), '小明：进度 如何')
  assert.equal(previewText({ ...last, sender_is_agent: true, sender_name: '助手', share: { name: '清单.xlsx' } }, 'a'), '助手：[分享] 清单.xlsx')
  assert.equal(previewText(null, 'a'), '')
})

test('hide only the visible thread count while waiting for read acknowledgement', () => {
  const active = { id: 'a', unread: 2, last_id: 15 }
  const other = { id: 'b', unread: 3, last_id: 21 }
  assert.equal(visibleUnread(active, 'a') + visibleUnread(other, 'a'), 3)
  assert.equal(visibleUnread(active, undefined), 2)
  assert.equal(canAcknowledge(active, 'a', 14, 0), false)
  assert.equal(canAcknowledge(active, 'a', 15, 0), true)
  assert.equal(canAcknowledge(active, 'a', 15, 15), false)
  assert.equal(canAcknowledge(active, undefined, 15, 0), false)
  assert.equal(canAcknowledge(other, 'a', 21, 0), false)
})
