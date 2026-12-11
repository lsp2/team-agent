import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { transformWithEsbuild } from 'vite'

const source = await readFile(new URL('../src/features/data-extension/tool-draft.ts', import.meta.url), 'utf8')
const { code } = await transformWithEsbuild(source, 'tool-draft.ts', { format: 'cjs' })
const module = { exports: {} }
new Function('module', 'exports', code)(module, module.exports)
const { fieldRow, initToolDraft, queryRow, readToolDraft, toolDefinition, toolDraftKey } = module.exports
const platform = { id: 'sales', login_url: 'https://sales.example/login' }

test('unsaved forms round-trip by platform and tool and removing the draft restores saved values', () => {
  const initial = initToolDraft('sales')
  const key = toolDraftKey('sales')
  const storage = new Map()
  const local = { getItem: (name) => storage.get(name) ?? null }
  const editing = { ...initial, name: '未完成', bodyText: '{', fields: [fieldRow('field', '/items')] }
  storage.set(key, JSON.stringify(editing))
  assert.deepEqual(readToolDraft(local, key, initial), editing)
  assert.deepEqual(readToolDraft(local, toolDraftKey('other'), initToolDraft('other')), initToolDraft('other'))
  storage.delete(key)
  assert.equal(readToolDraft(local, key, initial), initial)
})

test('preview uses a typed test value without publishing it, and validates required parameters', () => {
  const parameter = { ...queryRow('limit', { name: 'limit', type: 'integer', required: true, description: '条数' }), testValue: '0' }
  const draft = { ...initToolDraft('sales'), url: 'https://sales.example/list', parameters: [parameter],
    fields: [fieldRow('field', { pointer: '/items', name: '条目' })] }
  const saved = toolDefinition(draft, platform)
  assert.deepEqual(saved.parameters, [{ name: 'limit', type: 'integer', required: true, description: '条数', default: null }])
  assert.deepEqual(saved.fields, [{ pointer: '/items', name: '条目' }])
  const preview = toolDefinition(draft, platform, true)
  assert.equal(preview.parameters[0].default, 0)
  assert.equal(preview.parameters[0].required, false)
  assert.throws(() => toolDefinition({ ...draft, parameters: [{ ...parameter, testValue: null }] }, platform, true), /必填参数/)
})

test('tool addresses can be saved while the platform address is being edited', () => {
  const draft = { ...initToolDraft('sales'), url: 'https://new.example/list', fields: [fieldRow('field', '/items')] }
  assert.equal(toolDefinition(draft, platform).url, draft.url)
  assert.throws(() => toolDefinition(draft, platform, true), /同源/)
  assert.throws(() => toolDefinition({ ...draft, url: 'https://name:password@new.example/list' }, platform), /凭据/)
})

test('legacy paths rebase to the configured platform origin and preserve queries and hash login routes', async () => {
  const source = await readFile(new URL('../src/features/data-extension/platform-urls.ts', import.meta.url), 'utf8')
  const { code } = await transformWithEsbuild(source, 'platform-urls.ts', { format: 'cjs' })
  const urlModule = { exports: {} }
  new Function('module', 'exports', code)(urlModule, urlModule.exports)
  const { platformURL, endpointPath } = urlModule.exports
  assert.equal(platformURL('http://new.example:880', endpointPath('http://old.example:880/api/items?q=1')),
    'http://new.example:880/api/items?q=1')
  assert.equal(platformURL('http://new.example:880', '/#/auth/login', true), 'http://new.example:880/#/auth/login')
  assert.throws(() => platformURL('http://new.example:880/api', '/items'), /Base URL/)
  assert.throws(() => platformURL('http://new.example:880', '//other.example/items'), /路径/)
  const draft = { ...initToolDraft('sales'), url: '/items?q=1', fields: [fieldRow('field', '/items')] }
  assert.equal(toolDefinition(draft, platform).url, 'https://sales.example/items?q=1')
})

test('POST body paths survive re-editing and use typed preview overrides without changing the template', () => {
  const param = queryRow('enabled', { name: 'enabled', type: 'boolean', required: true, body_pointer: '/filters/enabled' })
  const draft = { ...initToolDraft('sales'), method: 'POST', url: '/items',
    bodyText: '{"filters":{"scope":"mine"}}', fields: [fieldRow('items', '/items')],
    parameters: [{ ...param, testValue: 'false' }],
  }
  const saved = toolDefinition(draft, platform)
  assert.equal(saved.parameters[0].body_pointer, '/filters/enabled')
  assert.equal(initToolDraft('sales', saved).parameters[0].bodyPointer, '/filters/enabled')
  assert.deepEqual(saved.body, { filters: { scope: 'mine' } })
  assert.equal(toolDefinition(draft, platform, true).parameters[0].default, false)
  assert.throws(() => toolDefinition({ ...draft, method: 'GET' }, platform), /仅 POST/)
})

test('imported JSON scalars become editable typed rows without a second copy of their values', () => {
  const { extractBodyParameters } = module.exports
  const original = { limit: 0, outer: { limit: 2, enabled: false }, tags: ['red', 'blue'], extra: null }
  const { template, parameters } = extractBodyParameters(original, [queryRow('url-limit', 'limit')])
  assert.deepEqual(template, { outer: {}, tags: [null, null], extra: null })
  assert.deepEqual(parameters.map(({ name, type, default: value, body_pointer: path }) => [name, type, value, path]), [
    ['limit_2', 'integer', 0, '/limit'], ['limit_3', 'integer', 2, '/outer/limit'],
    ['enabled', 'boolean', false, '/outer/enabled'], ['body_parameter', 'string', 'red', '/tags/0'],
    ['body_parameter_2', 'string', 'blue', '/tags/1'],
  ])
  assert.equal(original.outer.enabled, false)
})
