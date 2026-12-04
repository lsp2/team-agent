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
  let onDebuggerEvent
  let screencasting = false
  let acks = 0
  let deniedOrigin
  let linked = workbench
  let screenshots = 0
  let snapshotAvailable = false
  let attached = false
  const createdTabs = []
  const chrome = {
    runtime: {
      getManifest: () => ({ version: '1.0.5' }),
      getURL: (path) => 'chrome-extension://fixture/' + path,
      onMessage: { addListener: (fn) => { handle = fn } },
    },
    storage: {
      local: { get: async () => ({ workbench: linked }), remove: async () => { linked = undefined } },
      session: { clear: async () => {} },
    },
    permissions: {
      contains: async ({ origins }) => !deniedOrigin || !origins.includes(deniedOrigin + '/*'),
      remove: async () => assert.fail('Disconnect must retain the permissions declared at installation'),
    },
    scripting: {
      executeScript: async () => [{ result: page }],
      getRegisteredContentScripts: async () => [],
    },
    tabs: {
      onUpdated: { addListener: () => {} },
      onRemoved: { addListener: () => {} },
      create: async (options) => {
        createdTabs.push(options)
        const tab = { id: 6, windowId: options.windowId, url: options.url, status: 'complete', title: 'Opened' }
        tabs.push(tab)
        return tab
      },
      get: async (id) => tabs.find((tab) => tab.id === id),
      query: async ({ windowId }) => tabs.filter((tab) => tab.windowId === windowId),
    },
    debugger: {
      onEvent: { addListener: (listener) => { onDebuggerEvent = listener } },
      onDetach: { addListener: () => {} },
      attach: async () => { assert.equal(attached, false); attached = true },
      detach: async () => { attached = false },
      sendCommand: async (_, action) => {
        if (action === 'Page.startScreencast') screencasting = true
        if (action === 'Page.stopScreencast') screencasting = false
        if (action === 'Page.screencastFrameAck') acks++
        if (action === 'Page.captureScreenshot') {
          screenshots++
          if (snapshotAvailable) return { data: 'YWJj' }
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
  const watch = { type: 'preview-watch', action: { tab_id: 2, viewer: 'fixture' } }
  const watching = await send(watch)
  assert.equal(watching.state, 'starting')
  assert.equal(screencasting, true)
  onDebuggerEvent({ tabId: 2 }, 'Page.screencastFrame', { sessionId: 3, data: 'YWJj' })
  const firstFrame = (await send(watch)).frame
  assert.equal(firstFrame.image, 'data:image/jpeg;base64,YWJj')
  assert.equal((await send({ ...watch, action: { ...watch.action, after: firstFrame.key } })).frame, undefined)
  assert.equal(acks, 1)
  assert.equal((await send(click)).page.id, 2)
  assert.equal((await send(watch)).marker.action, 'click')
  assert.equal(attached, true)
  assert.ok((await send(watch, { ...sender, tab: { ...sender.tab, id: 9 } })).error)
  const replacement = { ...watch, action: { ...watch.action, viewer: 'next' } }
  await send(replacement)
  await send({ ...watch, type: 'preview-stop' })
  assert.equal(screencasting, true)
  snapshotAvailable = true
  onDebuggerEvent({ tabId: 2 }, 'Page.screencastVisibilityChanged', { visible: false })
  await send(replacement)
  const snapshot = await send(replacement)
  assert.equal(snapshot.state, 'snapshot')
  assert.equal(snapshot.frame.image, 'data:image/jpeg;base64,YWJj')
  snapshotAvailable = false
  assert.equal((await send(click)).page.id, 2)
  await send({ ...replacement, type: 'preview-stop' })
  assert.equal(screencasting, false)
  assert.equal(attached, false)
  assert.ok((await send({ ...click, action: { ...click.action, tab_id: 3 } })).error)
  assert.ok((await send(click, { ...sender, url: website })).error)
  const list = { type: 'execute', action: { action: 'list' } }
  deniedOrigin = website
  assert.equal((await send({ type: 'status' })).emptyReason, 'site_access')
  assert.match((await send(list)).name, /Chrome/)
  assert.match((await send(click)).error, /Chrome/)
  deniedOrigin = undefined
  delete tabs[1].url
  assert.equal((await send({ type: 'status' })).emptyReason, 'site_access')
  tabs[1].url = workbench + '/report'
  assert.equal((await send({ type: 'status' })).emptyReason, 'same_origin')
  tabs[1].url = 'chrome://settings'
  assert.equal((await send({ type: 'status' })).emptyReason, 'no_web_tabs')
  const target = 'http://192.168.200.181:5173/'
  const open = { type: 'execute', action: { action: 'open', url: target } }
  assert.match((await send({ ...open, action: { action: 'open', url: 'file:///tmp/test' } })).error, /HTTP/)
  assert.match((await send({ ...open, action: { action: 'open', url: workbench + '/report' } })).error, /同源/)
  deniedOrigin = 'http://192.168.200.181'
  assert.match((await send(open)).error, /Chrome/)
  deniedOrigin = undefined
  assert.equal(createdTabs.length, 0)
  const opened = await send(open)
  assert.equal(opened.tabs[0].id, 6)
  assert.equal(opened.tabs[0].origin, 'http://192.168.200.181:5173')
  assert.equal(createdTabs[0].windowId, sender.tab.windowId)
  assert.equal(createdTabs[0].active, false)
  assert.equal((await send(open)).tabs[0].id, 6)
  assert.equal(createdTabs.length, 1)
  await send({ type: 'disconnect' }, { url: 'chrome-extension://fixture/popup.html' })
  assert.equal(linked, undefined)
  assert.ok((await send(click)).error)
})
