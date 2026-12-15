const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { webcrypto } = require('node:crypto');
const { test } = require('node:test');
const { createContext, runInContext } = require('node:vm');

const office = 'http://workbench.test:5173';
const ready = {
  id: 'ready', login_url: 'https://ready.test/#/login',
  probe: { url: 'https://ready.test/api/me', method: 'POST', body: {}, dynamic_headers: [], headers: {} },
};
const pending = { id: 'pending', login_url: 'https://pending.test/#/login' };

function fixture({ signedIn = true, allowPending = true, onRequest, remoteCatalog } = {}) {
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
      local: { get: async (key) => ({ [key]: consent.get(key) }), set: async (values) => Object.entries(values).forEach(([key, value]) => consent.set(key, value)) },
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
    scripting: { executeScript: async ({ target, args, func }) => {
      if (target.tabId === 1 && func?.name === 'requestWorkbenchCatalog') return [{ result: remoteCatalog }];
      if (target.tabId === 1) return [{ result: signedIn ? ['team', 'actor'] : null }];
      if (onRequest) return [{ result: await onRequest(args) }];
      assert.equal(args[0].method, 'POST');
      assert.equal(args[0].url, ready.probe.url);
      return [{ result: { data: { signedIn: true } } }];
    } },
  };
  const context = createContext({ chrome, URL, URLSearchParams, crypto: webcrypto, TextEncoder, TextDecoder, atob });
  for (const file of ['request.js', 'platform-login.js', 'remembered-session.js', 'platform-session.js']) {
    runInContext(readFileSync(require('node:path').join(__dirname, '../app/data_extension/assets', file), 'utf8'), context);
  }
  const catalogs = new Map();
  context.sessionStorageRequest = async (_mode, operation, storeName) => {
    assert.equal(storeName, 'catalogs');
    return operation({ get: (key) => catalogs.get(key), put: (value, key) => catalogs.set(key, value) });
  };
  if (onRequest) context.requestJSON = (plan, expectedOrigin, bearer, extensionFetch) => {
    assert.equal(extensionFetch, true);
    return onRequest([plan, expectedOrigin, bearer]);
  };
  return { context, consent, opened, pages, own };
}

function startBackground(context) {
  const { runtime, tabs } = context.chrome;
  const events = {};
  runtime.onInstalled = { addListener() {} };
  runtime.onStartup = { addListener: (listener) => { events.start = listener; } };
  tabs.onUpdated = { addListener: (listener) => { events.tabUpdated = listener; }, removeListener() {} };
  runInContext(readFileSync(require('node:path').join(__dirname, '../app/data_extension/assets/background.js'), 'utf8'), context);
  return events;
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
  context.fetch = async () => ({ json: async () => ({ platforms: [], tools: [] }) });
  startBackground(context);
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

test('popup only exposes enabling the extension and configuration', () => {
  const popup = readFileSync(require('node:path').join(__dirname, '../app/data_extension/assets/popup.html'), 'utf8');
  assert.match(popup, /在当前页启用扩展/);
  assert.doesNotMatch(popup, /一键登录|login-all/);
});

const apiPlatform = {
  ...ready,
  api_login: {
    url: 'https://ready.test/api/login',
    username_field: 'username', password_field: 'password', code_field: 'otp',
    token_pointer: '/data/access_token',
  },
  probe_success: { pointer: '/active', value: true },
};
const scope = [office, ['team', 'actor']];
const signIn = { username: 'alice', password: 'test-password', otp: '321456' };

test('the installed agent tool reuses a verified credential only for the authorizing workbench account', async () => {
  const calls = [];
  const { context, own, consent, opened } = fixture({ onRequest: ([plan, origin, authorization]) => {
    calls.push(plan.url);
    assert.equal(origin, 'https://ready.test');
    if (plan.url === apiPlatform.api_login.url) {
      assert.equal(authorization, null);
      assert.equal(plan.body.username, 'alice');
      assert.equal(plan.body.password, 'test-password');
      assert.equal(plan.body.otp, calls.length === 1 ? '321456' : '');
      return { data: { data: { access_token: 'issued-test-token' } } };
    }
    assert.equal(authorization, 'issued-test-token');
    return { data: plan.url === apiPlatform.probe.url ? { active: true } : { item: 'sample', echo: 'issued-test-token' } };
  } });
  let listener;
  const tool = {
    ...apiPlatform.probe, url: 'https://ready.test/api/items', id: 'sample', name: 'Sample',
    platform_id: apiPlatform.id, parameters: [], fields: ['/item', '/echo'], script: '',
  };
  context.chrome.runtime = {
    id: 'fixture',
    getURL: (path) => 'chrome-extension://fixture/' + path,
    onMessage: { addListener: (value) => { listener = value; } },
  };
  context.importScripts = () => {};
  context.fetch = async () => ({
    json: async () => ({ fingerprint: 'release', platforms: [apiPlatform], tools: [tool] }),
  });
  consent.set('workbench', office);
  startBackground(context);
  const studioSender = { id: 'fixture', url: 'chrome-extension://fixture/studio/extension-studio.html', tab: { id: 8 } };
  const siteSender = { id: 'fixture', url: office + '/#chat', tab: { id: 1 }, frameId: 0 };
  const send = (sender, message) => new Promise((resolve) => listener(message, sender, resolve));
  const durable = new Map();
  context.indexedDB = {};
  context.sessionStorageRequest = async (_mode, operation) => operation({
    get: (key) => durable.get(key), put: (value, key) => durable.set(key, value),
  });
  const result = await send(studioSender, { type: 'studio-connect', platform: apiPlatform, credentials: signIn, remember: true });
  assert.equal(result.remembered, true);
  assert.equal(result.status, 'connected');
  assert.equal(Object.hasOwn(result, 'bearer'), false);
  assert.equal(JSON.stringify([...own]).includes('test-password'), false);
  assert.equal(JSON.stringify([...consent]).includes('issued-test-token'), false);
  const action = { action: 'data_call', catalog: 'release', account: scope[1], tool_id: 'sample', arguments: {} };
  assert.deepEqual(JSON.parse((await send(siteSender, { type: 'execute', action })).text),
    { '/item': 'sample', '/echo': '[已隐藏]' });
  assert.deepEqual(calls, [apiPlatform.api_login.url, apiPlatform.probe.url, tool.url]);
  assert.equal((await context.connectionStatus(apiPlatform, [office, ['team', 'other']])).status, 'pending');
  const unavailable = await send(siteSender, { type: 'execute', action: { ...action, account: ['team', 'other'] } });
  assert.match(unavailable.error, /平台接入/);
  own.clear();
  assert.deepEqual(JSON.parse((await send(siteSender, { type: 'execute', action })).text),
    { '/item': 'sample', '/echo': '[已隐藏]' });
  assert.deepEqual(calls.slice(3), [apiPlatform.api_login.url, apiPlatform.probe.url, tool.url]);
  assert.deepEqual(opened, []);

});

test('successful login alone does not connect when the protected query rejects the session', async () => {
  const { context, own } = fixture({
    onRequest: ([plan]) => plan.url === apiPlatform.api_login.url
      ? { data: { data: { access_token: 'issued-test-token' } } }
      : { data: { active: false } },
  });
  const result = await context.connectPlatform(apiPlatform, scope, 7, signIn);
  assert.equal(result.status, 'expired');
  assert.match(result.error, /\/active 期望 布尔值 true，实际为 布尔值 false/);
  assert.equal(JSON.stringify([...own]).includes('issued-test-token'), false);
  assert.equal((await context.connectionStatus(apiPlatform, scope)).status, 'expired');
});

test('batch reports platform accounts requiring interactive login without opening the target or granting access', async () => {
  const { context, opened, consent } = fixture();
  const result = await context.loginPublishedPlatforms([apiPlatform], office, 1);
  assert.equal(result.pending, 1);
  assert.equal(result.interactive, 1);
  assert.deepEqual(opened, []);
  assert.equal(consent.size, 0);
});

test('separately connected platforms use independent accounts and credentials', async () => {
  const otherOrigin = 'https://other.test';
  const other = {
    ...apiPlatform,
    id: 'other',
    login_url: otherOrigin + '/login',
    api_login: { ...apiPlatform.api_login, url: otherOrigin + '/api/login' },
    probe: { ...apiPlatform.probe, url: otherOrigin + '/api/me' },
  };
  const { context, pages, own } = fixture({ onRequest: ([plan, origin, bearer]) => {
    const ready = origin === 'https://ready.test';
    if (plan.url.endsWith('/api/login')) {
      assert.equal(plan.body.username, ready ? 'alice' : 'bob');
      assert.equal(plan.body.password, ready ? 'test-password' : 'other-password');
      return { data: { data: { access_token: ready ? 'ready-token' : 'other-token' } } };
    }
    assert.equal(bearer, ready ? 'ready-token' : 'other-token');
    return { data: { active: true } };
  } });
  pages.set(4, { id: 4, url: other.login_url, status: 'complete' });
  context.chrome.runtime = { id: 'fixture', getURL: (path) => path, onMessage: { addListener() {} } };
  context.importScripts = () => {};
  context.fetch = async () => ({ json: async () => ({ platforms: [] }) });
  startBackground(context);

  const first = await context.connectPlatform(apiPlatform, scope, 7, signIn);
  const second = await context.connectPlatform(other, scope, 7, { username: 'bob', password: 'other-password', otp: '' });
  assert.equal(first.status, 'connected');
  assert.equal(second.status, 'connected');
  assert.equal(JSON.stringify([...own]).includes('other-password'), false);
  assert.equal((await context.connectedSession(apiPlatform, scope)).saved.bearer, 'ready-token');
  assert.equal((await context.connectedSession(other, scope)).saved.bearer, 'other-token');
});

test('popup status repairs a missing bridge only on the saved workbench origin', async () => {
  const { context, pages, consent } = fixture();
  consent.set('workbench', office);
  pages.set(3, { id: 3, url: 'http://workbench.test:5174/#chat' });
  const installed = new Set();
  const injected = [];
  const chrome = context.chrome;
  chrome.runtime = { id: 'fixture', getURL: (path) => 'chrome-extension://fixture/' + path, onMessage: { addListener() {} } };
  chrome.tabs.sendMessage = async (id, message, options) => {
    assert.equal(message.type, 'data-bridge-status');
    assert.equal(options.frameId, 0);
    if (!installed.has(id)) throw new Error('No receiving end');
    return { version: '1.0.7', fingerprint: 'release' };
  };
  chrome.scripting.getRegisteredContentScripts = async () => [];
  chrome.scripting.registerContentScripts = async () => {};
  chrome.scripting.executeScript = async ({ target }) => {
    installed.add(target.tabId);
    injected.push(target.tabId);
  };
  context.importScripts = () => {};
  context.fetch = async () => ({ json: async () => ({}) });
  startBackground(context);
  const popup = { id: 'fixture', url: chrome.runtime.getURL('popup.html') };
  const mismatched = await context.dispatch({ type: 'popup-workbench-status', tabId: 3 }, popup);
  assert.equal(mismatched.connected, false);
  const repaired = await context.dispatch({ type: 'popup-workbench-status', tabId: 1 }, popup);
  assert.equal(repaired.connected, true);
  assert.deepEqual(injected, [1]);
  await context.dispatch({ type: 'popup-workbench-status', tabId: 1 }, popup);
  assert.deepEqual(injected, [1]);
});

test('a workbench tab that finishes loading after Chrome startup recovers without the popup', async () => {
  const { context, consent, pages } = fixture();
  const chrome = context.chrome;
  consent.set('workbench', office);
  const [tab] = pages.values();
  const installed = [];
  chrome.runtime = { id: 'fixture', getURL: (path) => path, onMessage: { addListener() {} } };
  chrome.tabs.sendMessage = async () => null;
  chrome.scripting.getRegisteredContentScripts = async () => [
    { matches: ['http://workbench.test/*'], persistAcrossSessions: true },
  ];
  chrome.scripting.executeScript = async ({ target }) => installed.push(target.tabId);
  chrome.tabs.query = async () => [];
  context.importScripts = () => {};
  context.fetch = async () => ({ json: async () => ({}) });
  const events = startBackground(context);
  events.start();
  events.tabUpdated(2, { status: 'complete' }, pages.get(2));
  events.tabUpdated(tab.id, { status: 'loading' }, tab);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(installed, []);
  events.tabUpdated(tab.id, { status: 'complete' }, tab);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(installed, [tab.id]);
});

test('a locally packed catalog reports a working bridge without a published fingerprint', async () => {
  const { context, consent } = fixture();
  consent.set('workbench', office);
  const chrome = context.chrome;
  chrome.runtime = { id: 'fixture', getURL: (path) => 'chrome-extension://fixture/' + path, onMessage: { addListener() {} } };
  context.importScripts = () => {};
  context.fetch = async () => ({ json: async () => ({ version: '1.0.7', platforms: [], tools: [] }) });
  startBackground(context);
  const status = await context.dispatch({ type: 'status' }, {
    id: 'fixture', url: office + '/#chat', tab: { id: 1 }, frameId: 0,
  });
  assert.equal(status.version, '1.0.7');
  assert.equal(status.fingerprint, null);
});

test('interface login submits arbitrary configured fields and ignores unconfigured inputs', async () => {
  const platform = { ...apiPlatform, api_login: {
    url: apiPlatform.api_login.url, token_pointer: '/data/access_token',
    fields: [{ name: 'tenantCode', label: '租户号', required: true }, { name: 'pin', label: '凭证', required: true }],
  } };
  const { context } = fixture({ onRequest: ([plan]) => {
    if (plan.url === platform.api_login.url) {
      assert.equal(JSON.stringify(plan.body), '{"tenantCode":"A","pin":"42"}');
      return { data: { data: { access_token: 'published-test-token' } } };
    }
    return { data: { active: true } };
  } });
  const reply = await context.connectPlatform(platform, scope, 7, { tenantCode: 'A', pin: '42', unexpected: 'ignored' });
  assert.equal(reply.status, 'connected');
});

test('first Chrome grant enables the current tab even after the popup closes', async () => {
  const { context, own } = fixture();
  const chrome = context.chrome;
  const events = [];
  let bridge = false;
  let allowed = false;
  let onAdded;
  let connected;
  const finished = new Promise((resolve) => { connected = resolve; });
  chrome.permissions = { contains: async () => allowed, onAdded: { addListener: (listener) => { onAdded = listener; } } };
  chrome.storage.session.remove = async (key) => own.delete(key);
  chrome.runtime = { id: 'fixture', getURL: (path) => path, onMessage: { addListener() {} } };
  chrome.scripting.getRegisteredContentScripts = async () => [];
  chrome.scripting.registerContentScripts = async () => {};
  chrome.tabs.sendMessage = async () => {
    if (!bridge) throw new Error('Bridge not installed yet');
    return { version: '1.0.11', fingerprint: 'fixture' };
  };
  chrome.scripting.executeScript = async ({ target, args, files }) => {
    assert.equal(target.tabId, 1);
    if (files) bridge = true;
    else {
      events.push(args[1]);
      if (args[1].connection?.version) connected();
    }
  };
  context.importScripts = () => {};
  context.fetch = async () => ({ json: async () => ({}) });
  startBackground(context);
  assert.equal((await context.prepareWorkbenchEnable(1, office)).pending, true);
  assert.deepEqual(events, []);
  allowed = true;
  onAdded({ origins: ['https://elsewhere.test/*'] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, []);
  onAdded({ origins: ['http://workbench.test/*'] });
  await finished;
  assert.deepEqual(events.map((event) => event.type), ['connection-progress', 'connection-change']);
  assert.equal(events[1].connection.version, '1.0.11');
});

test('Bearer login and its protected verification can run without opening a site tab', async () => {
  const { context, pages, opened } = fixture();
  pages.delete(2);
  const requests = [];
  context.requestJSON = async (plan, origin, bearer, extensionFetch) => {
    requests.push({ url: plan.url, origin, bearer, extensionFetch });
    return plan.url === apiPlatform.api_login.url
      ? { data: { data: { access_token: 'no-tab-token' } } }
      : { data: { active: true } };
  };
  assert.equal((await context.connectPlatform(apiPlatform, scope, 7, signIn)).status, 'connected');
  assert.deepEqual(opened, []);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].extensionFetch, true);
  assert.equal(requests[1].bearer, 'no-tab-token');
  assert.ok(requests.every(({ origin, url }) => new URL(url).origin === origin));
});

test('private edits run in their own browser account without publishing the extension', async () => {
  const tool = {
    ...ready.probe, url: 'https://ready.test/api/private-items', id: 'private_items', name: '本机查询',
    description: '测试本机工具', platform_id: ready.id, body: { filters: { scope: 'mine' } },
    parameters: [{ name: 'active', type: 'boolean', required: true, body_pointer: '/filters/active' }],
    fields: ['/items'], script: '',
  };
  const { context, consent } = fixture({
    remoteCatalog: { catalog: { platforms: [ready], tools: [tool] }, account: ['team', 'actor'], revision: 6 },
    onRequest: ([plan]) => {
    if (plan.url === ready.probe.url) return { data: { active: true } };
    assert.equal(plan.method, 'POST');
    assert.deepEqual(JSON.parse(JSON.stringify(plan.body)), { filters: { scope: 'mine', active: false } });
    return { data: { items: ['private'] } };
  } });
  context.chrome.runtime = { id: 'fixture', getURL: (path) => 'chrome-extension://fixture/' + path, onMessage: { addListener() {} } };
  context.importScripts = () => {};
  context.fetch = async () => ({ json: async () => ({ fingerprint: 'published', platforms: [], tools: [] }) });
  consent.set('workbench', office);
  startBackground(context);
  const studio = { id: 'fixture', url: 'chrome-extension://fixture/studio/extension-studio.html', tab: { id: 8 } };
  const page = { id: 'fixture', url: office + '/#chat', tab: { id: 1 }, frameId: 0 };
  const scopeKey = JSON.stringify(scope);
  const importMessage = { type: 'studio-import-catalog', scopeKey, revision: 6 };
  await assert.rejects(context.dispatch({ ...importMessage, revision: 5 }, studio), /远程配置已更新/);
  await assert.rejects(context.dispatch({ ...importMessage, scopeKey: '{}' }, studio), /工作台账号已切换/);
  await context.dispatch(importMessage, studio);
  assert.equal((await context.dispatch({ type: 'studio-load-catalog' }, studio)).catalog.tools[0].id, tool.id);
  assert.equal(consent.has('private-data-catalog:' + scopeKey), false);
  assert.equal((await context.dispatch({ type: 'studio-connect', platform: ready }, studio)).status, 'connected');
  const { catalog } = await context.dispatch({ type: 'catalog' }, page);
  assert.match(catalog.revision, /^[0-9a-f]{64}$/);
  assert.equal(catalog.tools[0].id, tool.id);
  assert.equal(Object.hasOwn(catalog.tools[0], 'url'), false);
  assert.equal(Object.hasOwn(catalog.tools[0], 'script'), false);
  const action = { action: 'data_call', catalog: catalog.revision, account: scope[1], tool_id: tool.id, arguments: { active: false } };
  assert.deepEqual(JSON.parse((await context.dispatch({ type: 'execute', action }, page)).text), { '/items': ['private'] });
  await assert.rejects(context.dispatch({ type: 'execute', action: { ...action, account: ['team', 'other'] } }, page), /版本已变更/);
});

test('remembered login fields are encrypted and used to obtain a new Bearer after the browser restarts', async () => {
  const loginBodies = [];
  const { context, own } = fixture({ onRequest: ([plan, _origin, bearer]) => {
    if (plan.url === apiPlatform.api_login.url) {
      loginBodies.push(JSON.parse(JSON.stringify(plan.body)));
      return { data: { data: { access_token: 'fixture-token-' + loginBodies.length } } };
    }
    assert.equal(bearer, 'fixture-token-' + loginBodies.length);
    return { data: { active: true } };
  } });
  const disk = new Map();
  context.indexedDB = {};
  context.sessionStorageRequest = async (_mode, operation) => operation({
    get: (key) => disk.get(key), put: (value, key) => disk.set(key, value), delete: (key) => disk.delete(key),
  });
  const initial = await context.connectPlatform(apiPlatform, scope, 7, signIn, true);
  assert.equal(initial.remembered, true);
  const key = await context.rememberedLoginKey(apiPlatform, scope);
  assert.ok(disk.get(key).ciphertext.byteLength > 0);
  assert.equal(disk.get('key').extractable, false);
  assert.equal(JSON.stringify([...disk]).includes('test-password'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(await context.recallLogin(key))), { username: 'alice', password: 'test-password' });
  assert.equal((await context.connectionStatus(apiPlatform, [office, ['team', 'someone-else']])).remembered, false);
  own.clear();
  assert.equal((await context.connectionStatus(apiPlatform, scope)).remembered, true);
  const reused = await context.restoreRememberedPlatform(apiPlatform, scope, 7, await context.connectedSession(apiPlatform, scope));
  assert.equal(reused.status, 'connected');
  assert.equal(loginBodies.length, 2);
  assert.deepEqual(loginBodies[1], { username: 'alice', password: 'test-password', otp: '' });
  assert.equal((await context.connectedSession(apiPlatform, scope)).saved.bearer, 'fixture-token-2');
});

test('remembered login prompts only for the fresh required one-time field', async () => {
  const platform = { ...apiPlatform, api_login: {
    url: apiPlatform.api_login.url, token_pointer: apiPlatform.api_login.token_pointer,
    fields: [{ name: 'username', required: true }, { name: 'password', required: true },
      { name: 'challenge', required: true, one_time: true }],
  } };
  const loginBodies = [];
  const { context, own } = fixture({ onRequest: ([plan]) => {
    if (plan.url === platform.api_login.url) {
      loginBodies.push(JSON.parse(JSON.stringify(plan.body)));
      return { data: { data: { access_token: 'fixture-token' } } };
    }
    return { data: { active: true } };
  } });
  const disk = new Map();
  context.indexedDB = {};
  context.sessionStorageRequest = async (_mode, operation) => operation({
    get: (key) => disk.get(key), put: (value, key) => disk.set(key, value), delete: (key) => disk.delete(key),
  });
  const initial = { username: 'alice', password: 'test-password', challenge: 'one' };
  assert.equal((await context.connectPlatform(platform, scope, 7, initial, true)).status, 'connected');
  own.clear();
  const retry = await context.connectPlatform(platform, scope, 7);
  assert.equal(retry.needsOneTime, true);
  assert.equal(loginBodies.length, 1);
  assert.equal((await context.connectPlatform(platform, scope, 7, { challenge: 'two' }, true)).status, 'connected');
  assert.deepEqual(loginBodies[1], { ...initial, challenge: 'two' });
});

test('status checks distinguish valid sessions, login failures and unreachable platforms without opening tabs', async () => {
  let response = { data: { signedIn: true } };
  let requested = [];
  const { context, opened, pages } = fixture({
    onRequest: async (args) => {
      requested.push(args);
      return response;
    },
  });
  const scope = [office, ['team', 'actor']];
  assert.equal((await context.refreshPlatformVerification(ready, scope)).status, 'connected');

  response = { error: '接口请求超时', unreachable: true };
  assert.equal((await context.refreshPlatformVerification(ready, scope)).status, 'unreachable');
  assert.equal((await context.connectionStatus(ready, scope)).status, 'connected');

  response = { error: '需要登录', login: true };
  assert.equal((await context.refreshPlatformVerification(ready, scope)).status, 'expired');

  pages.delete(2);
  response = { data: { signedIn: true } };
  assert.equal((await context.refreshPlatformVerification(ready, scope)).status, 'pending');

  response = { error: '连接失败', unreachable: true };
  assert.equal((await context.refreshPlatformVerification(pending, scope)).status, 'unreachable');
  assert.equal(requested.at(-1)[0].method, 'GET');
  assert.equal(opened.length, 0);
});
