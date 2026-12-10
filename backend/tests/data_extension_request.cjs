const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { requestJSON, project, publicJSON, exampleFields } = require('../app/data_extension/assets/request.js');

test('extension popup opens shipped configuration independently of connection state', () => {
  const menu = readFileSync(require.resolve('../app/data_extension/assets/popup.html'), 'utf8');
  assert.ok(menu.includes('<a href="studio/extension-studio.html" target="_blank" rel="noopener">打开工具配置</a>'));
});

test('response projection exposes only selected business fields and strips credential keys', () => {
  const data = { account: { name: 'Demo', accessToken: 'secret' }, items: [{ name: 'A' }], internal: 'hidden' };
  assert.deepEqual(publicJSON(data).account, { name: 'Demo' });
  assert.deepEqual(JSON.parse(project(data, ['/account', '/items/0/name'])), {
    '/account': { name: 'Demo' }, '/items/0/name': 'A',
  });
  assert(!exampleFields(data).includes('/account/accessToken'));
  assert.throws(() => project(data, ['/account/accessToken']), /没有匹配/);
  assert.throws(() => project({ items: 'A'.repeat(7000) }, ['/items']), /过大/);
});

test('request uses same-origin browser credentials and generates a new x-client', async (t) => {
  global.location = new URL('https://sales.example/app');
  const headers = [];
  const fetch = t.mock.method(global, 'fetch', (url, options) => {
    assert.equal(url, 'https://sales.example/api');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.mode, 'same-origin');
    assert.equal(options.redirect, 'manual');
    headers.push(options.headers.get('x-client'));
    return Promise.resolve(new Response('{"value":42}', { headers: { 'content-type': 'application/json' } }));
  });
  const plan = { url: 'https://sales.example/api', method: 'GET', dynamic_headers: ['x-client'], headers: {}, body: null };
  assert.deepEqual(await requestJSON(plan, location.origin), { data: { value: 42 } });
  await requestJSON(plan, location.origin);
  assert.match(headers[0], /^[0-9a-f-]{36}$/);
  assert.notEqual(headers[0], headers[1]);
  assert.ok((await requestJSON({ ...plan, url: 'https://other.example/api' }, location.origin)).error);
  assert.equal(fetch.mock.callCount(), 2);
  delete global.location;
});

test('login navigation preserves a hash route while HTTP requests reject fragments', () => {
  const { httpURL } = require('../app/data_extension/assets/request.js');
  const login = 'http://example.test:880/#/auth/login';
  assert.equal(httpURL(login, true).href, login);
  assert.throws(() => httpURL(login));
  assert.throws(() => httpURL(login + '?access_token=example', true));
});

test('a POST login verification sends its JSON body in the current browser session', async (t) => {
  global.location = new URL('https://sales.example/#/app');
  t.mock.method(global, 'fetch', (url, options) => {
    assert.equal(url, 'https://sales.example/api/account');
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.headers.get('content-type'), 'application/json');
    assert.deepEqual(JSON.parse(options.body), { limit: 1 });
    return Promise.resolve(new Response('{"active":true}', { headers: { 'content-type': 'application/json' } }));
  });
  const probe = { url: 'https://sales.example/api/account', method: 'POST', headers: {}, dynamic_headers: [], body: { limit: 1 } };
  assert.deepEqual(await requestJSON(probe, location.origin), { data: { active: true } });
  delete global.location;
});
