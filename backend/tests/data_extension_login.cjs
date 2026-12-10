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
  assert.equal(await context.platformTab(ready), 2);
  assert.equal(await context.platformTab(pending), 3);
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
  assert.equal(await context.platformTab(pending), 4);
});
