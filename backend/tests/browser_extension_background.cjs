const { readFileSync } = require('node:fs')
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createContext, runInContext } = require('node:vm')

test('browser tasks own their windows and clean up independently', async () => {
  const workbench = 'http://workbench.test:5173'
  const website = 'https://docs.example'
  const first = 'a'.repeat(32)
  const second = 'b'.repeat(32)
  const tabs = new Map([
    [1, { id: 1, windowId: 7, url: workbench, title: 'Workbench' }],
    [2, { id: 2, windowId: 7, url: website + '/', title: 'Personal tab' }],
  ])
  const storage = new Map()
  const removed = []
  let linked = workbench
  let nextWindow = 20
  let handle
  let onAlarm
  let onTabRemoved
  let onWindowRemoved
  let wallTime = Date.now()
  let deniedOrigin
  const page = { snapshot_id: '1'.repeat(32), origin: website, title: 'Docs', viewport: { width: 800, height: 600 }, text: '', targets: [] }
  const chrome = {
    runtime: {
      getManifest: () => ({ version: '1.0.6' }),
      getURL: (path) => 'chrome-extension://fixture/' + path,
      onMessage: { addListener: (fn) => { handle = fn } },
    },
    alarms: {
      get: async () => undefined,
      create: () => {},
      onAlarm: { addListener: (fn) => { onAlarm = fn } },
    },
    storage: {
      local: { get: async () => ({ workbench: linked }), remove: async () => { linked = undefined } },
      session: {
        get: async (key) => key === null ? Object.fromEntries(storage) : { [key]: storage.get(key) },
        set: async (items) => { for (const [key, value] of Object.entries(items)) storage.set(key, value) },
        remove: async (key) => { storage.delete(key) },
        clear: async () => { storage.clear() },
      },
    },
    permissions: { contains: async ({ origins }) => !origins.includes(deniedOrigin + '/*') },
    scripting: {
      executeScript: async ({ args }) => {
      const mode = args?.[0]
      return [{ result: mode === 'confirm' ? { hit: true } :
        mode === 'prepare' || mode === 'arm' ? { x: 5, y: 5 } : page }]
    },
      getRegisteredContentScripts: async () => [],
    },
    tabs: {
      onRemoved: { addListener: (fn) => { onTabRemoved = fn } },
      get: async (id) => tabs.get(id),
      query: async ({ windowId }) => [...tabs.values()].filter((tab) => tab.windowId === windowId),
      update: async (id, changes) => Object.assign(tabs.get(id), changes),
    },
    windows: {
      onRemoved: { addListener: (fn) => { onWindowRemoved = fn } },
      create: async (options) => {
        assert.equal(options.focused, true)
        const id = nextWindow++
        const tab = { id: id + 100, windowId: id, url: options.url, status: 'complete' }
        tabs.set(tab.id, tab)
        return { id, tabs: [tab] }
      },
      get: async (id) => {
        if (id === 7 || [...tabs.values()].some((tab) => tab.windowId === id)) return { id }
        throw new Error('No window')
      },
      remove: async (id) => {
        removed.push(id)
        for (const [tabId, tab] of tabs) if (tab.windowId === id) tabs.delete(tabId)
        onWindowRemoved(id)
      },
    },
    debugger: {
      onDetach: { addListener: () => {} },
      attach: async () => {},
      detach: async () => {},
      sendCommand: async () => {},
    },
  }
  const source = readFileSync(require('node:path').join(__dirname, '../app/browser_extension/assets/background.js'), 'utf8')
  const context = createContext({
    chrome, URL, clearTimeout, setTimeout,
    Date: class extends Date { static now() { return wallTime } },
  })
  runInContext(source, context)
  const sender = { tab: tabs.get(1), frameId: 0, url: workbench + '/' }
  const send = (message, source = sender) => new Promise((resolve) => handle(message, source, resolve))
  const execute = (turn_id, action, fields = {}) => send({ type: 'execute', action: { turn_id, action, ...fields } })
  const managed = () => send({ type: 'window-turns' })
  const sync = (checked, active) => send({ type: 'sync-windows', action: { checked, active } })

  assert.equal((await send({ type: 'status' })).taskWindows, true)
  assert.equal((await execute(first, 'list')).tabs.length, 0)
  assert.match((await execute(first, 'open', { url: workbench + '/report' })).error, /同源/)
  assert.match((await execute(first, 'open', { url: 'file:///tmp/test' })).error, /HTTP/)
  deniedOrigin = website
  assert.match((await execute(first, 'open', { url: website })).error, /Chrome/)
  deniedOrigin = undefined

  const opened = await execute(first, 'open', { url: website + '/' })
  const id = opened.tabs[0].id
  assert.notEqual(id, 2)
  assert.equal(tabs.get(id).windowId, 20)
  assert.equal((await execute(first, 'open', { url: website + '/next' })).tabs[0].id, id)
  assert.equal(tabs.get(id).url, website + '/next')
  assert.match((await execute(first, 'click', { tab_id: id, x: 5, y: 5 })).error, /快照/)
  const snapshot = (await execute(first, 'read', { tab_id: id })).page
  assert.equal((await execute(first, 'click', { tab_id: id, snapshot_id: snapshot.snapshot_id, target_index: 1 })).page.id, id)
  assert.ok((await execute(first, 'read', { tab_id: 2 })).error)
  assert.ok((await execute(second, 'read', { tab_id: id })).error)
  const other = await execute(second, 'open', { url: website + '/' })
  assert.equal(tabs.get(other.tabs[0].id).windowId, 21)
  assert.equal((await managed()).turn_ids.join(','), first + ',' + second)

  // A reload or Manifest V3 worker restart must preserve ownership and permit cleanup.
  const restarted = createContext({ chrome, URL, clearTimeout, setTimeout,
    Date: class extends Date { static now() { return wallTime } } })
  runInContext(source, restarted)
  assert.equal((await managed()).turn_ids.join(','), first + ',' + second)
  await sync([first], [])
  assert.deepEqual(removed, [20])
  assert.equal((await managed()).turn_ids.join(','), second)
  await sync([second], [second])
  assert.deepEqual(removed, [20])

  // Manually closing the task window releases its stored ownership.
  const otherId = other.tabs[0].id
  tabs.delete(otherId)
  onTabRemoved(otherId)
  onWindowRemoved(21)
  assert.equal((await managed()).turn_ids.length, 0)
  assert.equal(tabs.get(2).windowId, 7)

  await execute(second, 'open', { url: website + '/' })
  wallTime += 181_000
  onAlarm({ name: 'team-agent-task-windows' })
  await managed()
  assert.deepEqual(removed, [20, 22])

  await execute(first, 'open', { url: website + '/' })
  onTabRemoved(1)
  await managed()
  assert.deepEqual(removed, [20, 22, 23])
  await send({ type: 'disconnect' }, { url: 'chrome-extension://fixture/popup.html' })
  assert.equal(linked, undefined)
})

test('the workbench bridge forwards terminal turn state to the extension', async () => {
  const id = 'a'.repeat(32)
  const messages = []
  const source = readFileSync(require('node:path').join(__dirname, '../app/browser_extension/assets/bridge.js'), 'utf8')
  let checked
  const result = new Promise((resolve) => { checked = resolve })
  runInContext(source, createContext({
    window: { addEventListener: () => {}, postMessage: () => {} },
    location: { origin: 'http://workbench.test:5173' },
    chrome: { runtime: {
      sendMessage: async (message) => {
        messages.push(message)
        if (message.type === 'window-turns') return { turn_ids: [id] }
        checked(message.action)
        return {}
      },
    } },
    AbortController,
    setTimeout: () => 1,
    clearTimeout: () => {},
    fetch: async (url, options) => {
      assert.equal(url, '/api/v1/connectors/browser-extension/jobs/active-turns')
      assert.equal(options.credentials, 'same-origin')
      assert.deepEqual(JSON.parse(options.body), { turn_ids: [id] })
      return { ok: true, json: async () => [] }
    },
  }))
  const { checked: turnIds, active } = await result
  assert.equal(turnIds.join(','), id)
  assert.equal(active.length, 0)
  assert.equal(messages.at(-1).type, 'sync-windows')
})

test('both connection bridges notify the same-origin page on connect and disconnect', async () => {
  const origin = 'http://workbench.test:5173'
  for (const [directory, source] of [['browser_extension', 'team-agent-extension'], ['data_extension', 'team-agent-data-extension']]) {
    const messages = []
    let storageChanged
    runInContext(readFileSync(require('node:path').join(__dirname, '../app', directory, 'assets/bridge.js'), 'utf8'), createContext({
      window: { addEventListener: () => {}, postMessage: (message, target) => { assert.equal(target, origin); messages.push(message) } },
      location: { origin },
      chrome: {
        runtime: { sendMessage: async () => ({ turn_ids: [] }) },
        storage: { onChanged: { addListener: (listener) => { storageChanged = listener } } },
      },
    }))
    storageChanged({ workbench: { oldValue: origin } }, 'local')
    storageChanged({ workbench: { newValue: origin } }, 'local')
    storageChanged({ unrelated: { newValue: origin } }, 'local')
    assert.equal(messages.length, 3)
    assert.ok(messages.every((message) => message.source === source && message.type === 'connection-change'))
  }
})
