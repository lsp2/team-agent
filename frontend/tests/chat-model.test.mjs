import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { transformWithEsbuild } from 'vite'

const source = await readFile(new URL('../src/features/chat/chat-model.ts', import.meta.url), 'utf8')
const { code } = await transformWithEsbuild(source, 'chat-model.ts', { format: 'cjs' })
const module = { exports: {} }
new Function('module', 'exports', code)(module, module.exports)
const { resolveChatModel } = module.exports

const primary = { name: 'primary', context_window: 8192 }
const large = { name: 'large', context_window: 128_000 }
const unknown = { name: 'unknown', context_window: null }
const options = { default_model: primary.name, models: [primary, large, unknown] }
const lastTurn = { model: primary.name, context_usage: { max_tokens: 4096 } }

test('switching models uses the selected context limit before another reply', () => {
  assert.deepEqual(resolveChatModel(options, large.name, lastTurn), { model: large, maxTokens: 128_000 })
  assert.deepEqual(resolveChatModel(options, null, lastTurn), { model: primary, maxTokens: 8192 })
  assert.deepEqual(resolveChatModel(options, 'removed', lastTurn), { model: primary, maxTokens: 8192 })
})

test('only historical usage from the selected model can supply a missing limit', () => {
  assert.deepEqual(resolveChatModel(options, unknown.name, lastTurn), { model: unknown, maxTokens: 0 })
  const sameModel = { model: unknown.name, context_usage: { max_tokens: 2048 } }
  assert.deepEqual(resolveChatModel(options, unknown.name, sameModel), { model: unknown, maxTokens: 2048 })
})
