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

test('typed query inputs override defaults and preserve fixed URL parameters', () => {
  const { applyRequestParameters } = require('../app/data_extension/assets/request.js');
  const url = new URL('https://sales.example/list?sort=recent');
  const parameters = [{ name: 'limit', type: 'number', default: 10 }, { name: 'active', type: 'boolean', default: true }, 'q'];
  assert.equal(!!applyRequestParameters(url, parameters, { active: false, q: 'red' }), true);
  assert.deepEqual([...url.searchParams], [['sort', 'recent'], ['limit', '10'], ['active', 'false'], ['q', 'red']]);
  assert.equal(applyRequestParameters(url, parameters, { limit: '10' }), null);
});

test('selected return fields can be renamed independently and legacy pointers keep their output keys', () => {
  const data = { users: [{ name: 'A' }], total: 1 };
  assert.deepEqual(JSON.parse(project(data, [{ pointer: '/users/0/name', name: '姓名' }, '/total'])), {
    姓名: 'A', '/total': 1,
  });
});

test('required parameters need an explicit typed value and zero and false are valid', () => {
  const { applyRequestParameters } = require('../app/data_extension/assets/request.js');
  const url = new URL('https://sales.example/list');
  const definitions = [{ name: 'limit', type: 'integer', required: true, default: 10 },
    { name: 'active', type: 'boolean', required: true }];
  assert.equal(applyRequestParameters(url, definitions, { active: false }), null);
  assert.equal(applyRequestParameters(url, definitions, { limit: 1.5, active: true }), null);
  assert.equal(!!applyRequestParameters(url, definitions, { limit: 0, active: false }), true);
  assert.equal(url.search, '?limit=0&active=false');
});

test('HTTP success with a JSON authentication code is a failed request', async (t) => {
  global.location = new URL('https://sales.example');
  let code = 401;
  t.mock.method(global, 'fetch', async () => new Response(JSON.stringify({ code, msg: 'cookie token is empty' }), {
    status: 200, headers: { 'content-type': 'application/json' },
  }));
  const plan = { url: 'https://sales.example/api/test', method: 'GET', headers: {}, dynamic_headers: [], body: null };
  const result = await requestJSON(plan, location.origin);
  assert.equal(result.login, true);
  assert.match(result.error, /401/);
  assert.equal(result.data, undefined);
  code = '403';
  assert.match((await requestJSON(plan, location.origin)).error, /403/);
  code = 0;
  assert.equal((await requestJSON(plan, location.origin)).data.code, 0);
  delete global.location;
});

test('explicit Bearer authorization is sent only to the configured origin', async (t) => {
  global.location = new URL('https://sales.example/app');
  const fetch = t.mock.method(global, 'fetch', async (_, options) => {
    assert.equal(options.headers.get('authorization'), 'Bearer test-issued-token');
    assert.equal(options.credentials, 'omit');
    return Response.json({ active: true });
  });
  const plan = { url: 'https://sales.example/api/me', method: 'GET', dynamic_headers: [], headers: {}, body: null };
  assert.deepEqual(await requestJSON(plan, location.origin, 'test-issued-token'), { data: { active: true } });
  assert.ok((await requestJSON({ ...plan, url: 'https://other.example/api' }, location.origin, 'test-issued-token')).error);
  assert.equal(fetch.mock.callCount(), 1);
  delete global.location;
});

test('tabless requests remain bound to the configured origin and omit ambient credentials', async (t) => {
  global.location = new URL('chrome-extension://fixture/');
  const requested = t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'https://data.example/api/me');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers.get('authorization'), 'Bearer scoped-token');
    return Response.json({ allowed: true });
  });
  const plan = { url: 'https://data.example/api/me', method: 'GET', headers: {}, dynamic_headers: [], body: null };
  assert.deepEqual(await requestJSON(plan, 'https://data.example', 'scoped-token', true), { data: { allowed: true } });
  assert.ok((await requestJSON({ ...plan, url: 'https://other.example/api/me' }, 'https://data.example', 'scoped-token', true)).error);
  assert.equal(requested.mock.callCount(), 1);
  delete global.location;
});

test('POST binds typed values into the JSON template and keeps URL parameters separate', () => {
  const { applyRequestParameters } = require('../app/data_extension/assets/request.js');
  const url = new URL('https://sales.example/api');
  const body = { filters: { enabled: true, status: 'open' }, page: { size: 2 } };
  const definitions = [
    { name: 'term', type: 'string' },
    { name: 'enabled', type: 'boolean', body_pointer: '/filters/enabled', required: true },
    { name: 'size', type: 'integer', body_pointer: '/page/size', default: 10 },
  ];
  const result = applyRequestParameters(url, definitions, { term: 'A', enabled: false }, 'POST', body);
  assert.deepEqual(result.body, { filters: { enabled: false, status: 'open' }, page: { size: 10 } });
  assert.equal(url.search, '?term=A');
  assert.equal(body.filters.enabled, true);
  assert.equal(applyRequestParameters(url, definitions, { enabled: true }, 'GET', null), null);
  assert.equal(applyRequestParameters(url, [
    { name: 'it', type: 'string', body_pointer: '/__proto__/bad' },
  ], { it: 'x' }, 'POST', {}), null);
});

test('network rejection and malformed JSON responses have separate diagnostics', async (t) => {
  global.location = new URL('chrome-extension://fixture/');
  const responses = t.mock.method(global, 'fetch', async () => { throw new TypeError('Failed to fetch'); });
  const plan = { url: 'https://sales.example/api', method: 'GET', headers: {}, dynamic_headers: [], body: null };
  assert.match((await requestJSON(plan, 'https://sales.example', 'fixture-token', true)).error, /未能读取接口响应/);
  responses.mock.mockImplementation(async () => new Response('{"broken', { headers: { 'content-type': 'application/json' } }));
  assert.match((await requestJSON(plan, 'https://sales.example', 'fixture-token', true)).error, /正文不是有效 JSON/);
  delete global.location;
});
