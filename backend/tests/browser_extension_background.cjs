const { readFileSync } = require('node:fs')
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createContext, runInContext } = require('node:vm')

test('one connection exposes same-window tabs and a stalled screenshot does not block later commands', async () => {
  const workbench = 'http://workbench.test:5173'
  const website = 'https://docs.example'
  const tabs = [
    { id: 1, windowId: 7, url: workbench, title: 'Workbench' },
    { id: 2, windowId: 7, url: website, title: 'Docs' },
    { id: 3, windowId: 8, url: website, title: 'Other window' },
    { id: 4, windowId: 7, url: 'chrome://extensions', title: 'Chrome' },
  ]
  const page = { origin: website, title: 'Docs', viewport: { width: 800, height: 600 }, text: '', targets: [] }
  let handle
  let granted = true
  let linked = workbench
  let screenshots = 0
  let attached = false
  const chrome = {
    runtime: {
      getManifest: () => ({ version: '1.0.1' }),
      getURL: (path) => 'chrome-extension://fixture/' + path,
      onMessage: { addListener: (fn) => { handle = fn } },
    },
    storage: {
      local: { get: async () => ({ workbench: linked }), remove: async () => { linked = undefined } },
      session: { clear: async () => {} },
    },
    permissions: { contains: async () => granted, remove: async () => { granted = false } },
    scripting: {
      executeScript: async () => [{ result: page }],
      getRegisteredContentScripts: async () => [],
    },
    tabs: {
      get: async (id) => tabs.find((tab) => tab.id === id),
      query: async ({ windowId }) => tabs.filter((tab) => tab.windowId === windowId),
    },
    debugger: {
      attach: async () => { assert.equal(attached, false); attached = true },
      detach: async () => { attached = false },
      sendCommand: async (_, action) => {
        if (action === 'Page.captureScreenshot') {
          screenshots++
          return new Promise(() => {})
        }
      },
    },
  }
  const source = readFileSync(require('node:path').join(__dirname, '../app/browser_extension/assets/background.js'), 'utf8')
  const context = createContext({
    chrome, URL, clearTimeout,
    setTimeout: (fn, ms) => setTimeout(fn, ms === 1500 ? 1 : ms),
  })
  runInContext(source, context)
  const sender = { tab: tabs[0], frameId: 0, url: workbench + '/' }
  const send = (message, source = sender) => new Promise((resolve) => handle(message, source, resolve))

  assert.equal((await send({ type: 'status' })).tabs.map((tab) => tab.id).join(','), '2')
  const click = { type: 'execute', action: { action: 'click', tab_id: 2, x: 5, y: 5 } }
  assert.equal((await send(click)).page.id, 2)
  assert.equal(screenshots, 0)
  const previewRequest = send({ type: 'execute', preview: true, action: { action: 'read', tab_id: 2 } })
  const nextClick = send(click)
  const [preview, next] = await Promise.all([previewRequest, nextClick])
  assert.equal(preview.page.id, 2)
  assert.equal(preview.image, undefined)
  assert.equal(screenshots, 1)
  assert.equal(attached, false)
  assert.equal(next.page.id, 2)
  assert.ok((await send({ ...click, action: { ...click.action, tab_id: 3 } })).error)
  assert.ok((await send(click, { ...sender, url: website })).error)
  await send({ type: 'disconnect' }, { url: 'chrome-extension://fixture/popup.html' })
  assert.equal(granted, false)
  assert.ok((await send(click)).error)
})
