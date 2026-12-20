import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { transformWithEsbuild } from 'vite'

const source = await readFile(new URL('../src/components/tag-overflow-layout.ts', import.meta.url), 'utf8')
const { code } = await transformWithEsbuild(source, 'tag-overflow-layout.ts', { format: 'cjs' })
const module = { exports: {} }
new Function('module', 'exports', code)(module, module.exports)
const { visibleTagCount } = module.exports

const counterWidth = (hidden) => 22 + String(hidden).length * 6

test('wraps tags into two lines before folding the remainder', () => {
  assert.equal(visibleTagCount([42, 42, 42, 42], 100, 6, counterWidth), 4)
  assert.equal(visibleTagCount([42, 42, 42, 42, 42], 100, 6, counterWidth), 3)
})

test('reserves space for the overflow count and adjusts to different widths', () => {
  assert.equal(visibleTagCount([100, 100, 100], 100, 6, counterWidth), 1)
  assert.equal(visibleTagCount([120, 120, 120], 250, 6, counterWidth), 3)
  assert.equal(visibleTagCount([350, 350, 350], 100, 6, counterWidth), 1)
  assert.equal(visibleTagCount([10, 10], 0, 6, counterWidth), 0)
  assert.equal(visibleTagCount([], 100, 6, counterWidth), 0)
})

test('measures the count label for the actual number of hidden tags', () => {
  assert.equal(visibleTagCount(Array(20).fill(20), 100, 5, counterWidth), 6)
})
