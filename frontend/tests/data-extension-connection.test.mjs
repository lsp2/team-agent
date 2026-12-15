import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { transformWithEsbuild } from 'vite'

const source = await readFile(new URL('../src/features/data-extension/api.ts', import.meta.url), 'utf8')
const { code } = await transformWithEsbuild(source, 'data-extension-api.ts', { format: 'cjs' })

const signals = await readFile(new URL('../src/features/browser-extension/use-connection-signals.ts', import.meta.url), 'utf8')
const { code: compiledSignals } = await transformWithEsbuild(signals, 'connection-signals.ts', { format: 'cjs' })
const signalsModule = { exports: {} }
new Function('require', 'module', 'exports', compiledSignals)(() => ({}), signalsModule, signalsModule.exports)

function queryConnection(reply) {
  const origin = 'http://workbench.test:5173'
  const page = new EventTarget()
  page.setTimeout = setTimeout
  page.clearTimeout = clearTimeout
  page.postMessage = ({ id }) => {
    page.dispatchEvent(Object.assign(new Event('message'), {
      origin, source: page, data: { id, source: 'team-agent-data-extension', result: reply },
    }))
  }
  const dependencies = {
    '@tanstack/react-query': { useQuery: ({ queryFn }) => queryFn(), useQueryClient: () => ({ getQueryState: () => undefined }) },
    '@/features/browser-extension/use-connection-signals': { probeConnection: signalsModule.exports.probeConnection, useConnectionSignals() {} },
    '@/features/uploads/upload-api': { createRequestId: () => 'request' },
  }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', 'window', 'location', code)(
    (name) => dependencies[name], module, module.exports, page, { origin },
  )
  return module.exports.useDataConnection()
}

test('a known extension version without a release fingerprint is still detected', async () => {
  assert.deepEqual(await queryConnection({ version: '1.0.6', fingerprint: null }), { version: '1.0.6', fingerprint: null })
})

test('a refused status handshake is reported as disconnected', async () => {
  assert.equal(await queryConnection({ connected: false }), null)
})

const statusModule = { exports: {} }
new Function('require', 'module', 'exports', code)(() => ({}), statusModule, statusModule.exports)
const { dataExtensionNeedsUpdate } = statusModule.exports

test('the latest package remains current after reconnecting or reimporting tools', () => {
  const release = { version: '1.2.3', fingerprint: 'published-config', package_revision: 'new-build' }
  assert.equal(dataExtensionNeedsUpdate({
    version: '1.2.3', fingerprint: 'previous-config', packageRevision: 'previous-build', privateCatalog: true,
  }, release), false)
  assert.equal(dataExtensionNeedsUpdate({ version: '1.2.3', fingerprint: null }, release), false)
})

test('only an older installed version needs an update', () => {
  assert.equal(dataExtensionNeedsUpdate({ version: '1.2.2', fingerprint: 'same' }, { version: '1.2.3' }), true)
  assert.equal(dataExtensionNeedsUpdate({ version: '1.2.9' }, { version: '1.2.10' }), true)
  assert.equal(dataExtensionNeedsUpdate({ version: '1.10.0' }, { version: '1.2.10' }), false)
  assert.equal(dataExtensionNeedsUpdate(null, { version: '1.2.3' }), false)
  assert.equal(dataExtensionNeedsUpdate({ version: '1.2.3' }, undefined), false)
})
