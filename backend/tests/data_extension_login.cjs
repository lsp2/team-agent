const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { createContext, runInContext } = require('node:vm');

const office = 'http://workbench.test:5173';
const ready = {
  id: 'ready', login_url: 'https://ready.test/#/login',
  probe: { url: 'https://ready.test/api/me', method: 'POST', body: {}, dynamic_headers: [], headers: {} },
};
const pending = { id: 'pending', login_url: 'https://pending.test/#/login' };

function fixture({ signedIn = true, allowPending = true } = {}) {
  const own = new Map();
  const consent = new Map();
  const pages = new Map([
    [1, { id: 1, url: office + '/#overview', status: 'complete' }],
    [2, { id: 2, url: 'https://ready.test/#/home', status: 'complete' }],
  ]);
  const opened = [];
  const chrome = {
    permissions: { contains: async ({ origins }) => allowPending || !origins.includes('https://pending.test/*') },
    storage: {
      session: { get: async (key) => ({ [key]: own.get(key) }), set: async (values) => Object.entries(values).forEach(([key, value]) => own.set(key, value)) },
      local: { set: async (values) => Object.entries(values).forEach(([key, value]) => consent.set(key, value)) },
    },
    tabs: {
      query: async () => [...pages.values()],
      get: async (id) => pages.get(id),
      create: async (options) => {
        opened.push(options);
        const id = pages.size + 1;
        const tab = { id, url: options.url, status: 'complete' };
        pages.set(id, tab);
        return tab;
      },
      update: async (id, options) => Object.assign(pages.get(id), options),
    },
    scripting: { executeScript: async ({ target, args }) => {
      if (target.tabId === 1) return [{ result: signedIn ? ['team', 'actor'] : null }];
      assert.equal(args[0].method, 'POST');
      assert.equal(args[0].url, ready.probe.url);
      return [{ result: { data: { signedIn: true } } }];
    } },
  };
  const context = createContext({ chrome, URL, URLSearchParams });
  for (const file of ['request.js', 'platform-login.js']) {
    runInContext(readFileSync(require('node:path').join(__dirname, '../app/data_extension/assets', file), 'utf8'), context);
  }
  return { context, consent, opened, pages };
}

test('batch login reuses an authenticated tab, opens other login pages and authorizes the current workbench account', async () => {
  const { context, consent, opened } = fixture();
  const result = await context.loginPublishedPlatforms([ready, pending], office, 1);
  assert.equal(result.verified, 1);
  assert.equal(result.pending, 1);
  assert.equal(result.connected, true);
  assert.deepEqual(opened.map((tab) => tab.url), [pending.login_url]);
  assert.equal(await context.platformRequestTab(ready), 2);
  assert.equal(await context.platformRequestTab(pending), 3);
  assert.equal(consent.get(context.consentKey(office, ['team', 'actor'], 'https://pending.test')), true);
  assert.equal(consent.get(context.consentKey(office, ['team', 'other'], 'https://pending.test')), undefined);
  await context.loginPublishedPlatforms([ready, pending], office, 1);
  assert.equal(opened.length, 1);
});

test('batch login can open approved sites before a workbench session is present and skips denied sites', async () => {
  const { context, consent, opened } = fixture({ signedIn: false, allowPending: false });
  const result = await context.loginPublishedPlatforms([ready, pending, { id: 'third', login_url: 'https://third.test/login' }], office, 1);
  assert.equal(result.connected, false);
  assert.equal(result.failed, 1);
  assert.deepEqual(opened.map((tab) => tab.url), ['https://third.test/login']);
  assert.equal(consent.size, 0);
});

test('an unrelated open page on an unverified site does not substitute for its login URL', async () => {
  const { context, opened, pages } = fixture();
  pages.set(3, { id: 3, url: 'https://pending.test/home', status: 'complete' });
  const result = await context.loginPublishedPlatforms([pending], office, 1);
  assert.equal(result.pending, 1);
  assert.deepEqual(opened.map((tab) => tab.url), [pending.login_url]);
  const tracked = await context.chrome.storage.session.get('tab:pending:https://pending.test');
  assert.equal(tracked['tab:pending:https://pending.test'].id, 4);
});

test('a direct Studio test reuses a ready platform tab without opening a confirmation page', async () => {
  const { context, opened } = fixture();
  const chrome = context.chrome;
  let listener;
  chrome.runtime = {
    id: 'fixture',
    getURL: (path) => 'chrome-extension://fixture/' + path,
    onMessage: { addListener: (value) => { listener = value; } },
  };
  context.importScripts = () => {};
  context.fetch = async () => ({ json: async () => ({}) });
  runInContext(readFileSync(require('node:path').join(__dirname, '../app/data_extension/assets/background.js'), 'utf8'), context);
  const sender = { id: 'fixture', url: 'chrome-extension://fixture/studio/extension-studio.html#platforms/ready/tools', tab: { id: 6 } };
  const request = await new Promise((resolve) => listener({
    type: 'studio-request', platform: ready,
    tool: { ...ready.probe, id: 'sample', name: 'Sample', platform_id: ready.id, parameters: [], fields: [], script: '' },
    transform: false,
  }, sender, resolve));
  assert.deepEqual(JSON.parse(request.preview), { signedIn: true });
  assert.equal(opened.length, 0);
});

test('request context prefers the signed-in page in the same window over a tracked login page', async () => {
  const { context, pages } = fixture();
  pages.get(2).windowId = 7;
  pages.set(3, { id: 3, windowId: 7, url: ready.login_url, status: 'complete' });
  await context.chrome.storage.session.set({ 'tab:ready:https://ready.test': { id: 3, owned: true, openedAt: Date.now() } });
  assert.equal(await context.platformRequestTab(ready, 7), 2);
});

test('one-click login opens locally saved platforms without granting unpublished tools access', async () => {
  const { context, consent, opened } = fixture();
  const local = { id: 'local', login_url: 'https://local.test/#/login' };
  const result = await context.loginPublishedPlatforms([], office, 1, [local], 7);
  assert.equal(result.drafts, 1);
  assert.deepEqual(opened.map((tab) => tab.url), [local.login_url]);
  assert.equal(consent.size, 0);
});

test('popup submits saved platform addresses from an earlier starter draft', async () => {
  const previous = 'data-extension-draft:1.0.3';
  const listeners = new Map();
  const status = {};
  let finish;
  const started = new Promise((resolve) => { finish = resolve; });
  const localStorage = {
    [previous]: JSON.stringify({ platforms: [{ id: 'local', login_url: 'https://local.test/login' }] }),
    getItem(key) { return this[key] ?? null; },
  };
  const chrome = {
    tabs: { query: async () => [{ id: 1, windowId: 7, url: office }] },
    storage: { local: { get: async () => ({ workbench: office }) } },
    runtime: {
      getURL: (path) => 'chrome-extension://fixture/' + path,
      sendMessage: async (message) => {
        if (message.type === 'login-options') {
          assert.equal(message.drafts[0].login_url, 'https://local.test/login');
          return { count: 1, origins: ['https://local.test/*'] };
        }
        if (message.type === 'login-all') {
          finish(message);
          return { verified: 0, pending: 1, failed: 0, drafts: 1, published: 0 };
        }
      },
    },
    permissions: { request: async () => true },
  };
  const popup = readFileSync(require('node:path').join(__dirname, '../app/data_extension/assets/popup.js'), 'utf8');
  runInContext(popup, createContext({
    chrome, URL, localStorage, fetch: async () => ({ json: async () => ({ version: '1.0.4', starter: true }) }),
    document: { querySelector: (id) => id === '#status' ? status : { addEventListener: (_, callback) => listeners.set(id, callback) } },
  }));
  await new Promise((resolve) => setImmediate(resolve));
  await listeners.get('#login-all')();
  const sent = await started;
  assert.equal(sent.windowId, 7);
  assert.equal(sent.drafts[0].id, 'local');
  assert.match(status.textContent, /已保存平台 1 个/);
});
