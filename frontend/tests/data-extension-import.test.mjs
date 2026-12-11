import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { transformWithEsbuild } from 'vite'

const source = await readFile(new URL('../src/features/data-extension/import-fetch.ts', import.meta.url), 'utf8')
const { code } = await transformWithEsbuild(source, 'import-fetch.ts', { format: 'cjs' })
const module = { exports: {} }
new Function('require', 'module', 'exports', code)(createRequire(import.meta.url), module, module.exports)
const { importFetch } = module.exports

const loginEndpoint = 'http://example.test:880/api/v1/user/verify'
function copiedRequest(url, body) {
  return 'fetch(' + JSON.stringify(url) + ', ' + JSON.stringify({
    headers: { accept: 'application/json, text/plain, */*', 'content-type': 'application/json;charset=UTF-8' },
    body: JSON.stringify(body), method: 'POST', credentials: 'omit',
  }) + ');'
}

test('a login POST is recognized without exporting username, password or 2FA data', () => {
  const result = importFetch(copiedRequest(loginEndpoint, { username: 'sample', password: '', code2fa: '' }))
  assert.deepEqual(result, { kind: 'sign-in', origin: 'http://example.test:880', login: {
    url: loginEndpoint, dynamic_headers: [], fields: [
      { name: 'username', label: 'username', secret: false, required: true },
      { name: 'password', label: 'password', secret: true, required: true },
      { name: 'code2fa', label: 'code2fa', secret: true, required: false },
    ],
  } })
  assert(!JSON.stringify(result).includes('sample'))
})

test('an ordinary POST remains available as a JSON request', () => {
  const result = importFetch(copiedRequest('http://example.test:880/api/account', { limit: 1 }))
  assert.equal(result.kind, 'request')
  assert.equal(result.method, 'POST')
  assert.deepEqual(result.body, { limit: 1 })
})

test('Fetch URL parameters become editable items with their original values', () => {
  const code = 'fetch("https://sales.example/items?q=red+fox&page=02&empty=&tags=a&tags=b&token=dropped")';
  const imported = importFetch(code);
  assert.equal(imported.kind, 'request');
  const { extractQueryParameters } = module.exports;
  const result = extractQueryParameters(imported.url);
  assert.deepEqual(result.parameters, [
    { name: 'q', type: 'string', default: 'red fox' },
    { name: 'page', type: 'string', default: '02' },
    { name: 'empty', type: 'string', default: '' },
  ]);
  assert.equal(result.url, 'https://sales.example/items?tags=a&tags=b');
});

test('Fetch import enables generated x-client for case-insensitive object and tuple headers', () => {
  for (const headers of [{ 'X-Client': 'old-browser-value' }, [['x-client', 'old-browser-value']]]) {
    const request = importFetch('fetch("https://sales.example/api", ' +
      JSON.stringify({ method: 'POST', headers, body: '{"active":false}' }) + ')')
    assert.equal(request.kind, 'request')
    assert.deepEqual(request.dynamic_headers, ['x-client'])
    assert.deepEqual(request.headers, {})
    assert.deepEqual(request.body, { active: false })
  }
})
