const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

function asset(name) { return readFileSync(path.join(__dirname, '../app/browser_scripts/assets', name), 'utf8'); }

test('custom script queries with its argument, transforms results and returns JSON', async () => {
  const context = vm.createContext({ self: {}, addEventListener() {} });
  const observed = [];
  const finished = new Promise((resolve) => {
    context.postMessage = (message) => {
      if (message.type === 'finish') return resolve(message.result);
      observed.push([message.op, message.query?.keyword]);
      queueMicrotask(() => context.self.onmessage({ data: { seq: message.seq, reply: { data: [{ name: 'A' }, { name: 'B' }] } } }));
    };
  });
  vm.runInContext(asset('sandbox.js') + '\nrunWorker();', context);
  await context.self.onmessage({ data: { args: { term: 'asset' }, source:
    'await page.expand(); const rows = await api.get({ keyword: args.term }); return rows.map(row => row.name);' } });
  assert.deepEqual(observed, [['expand', undefined], ['get', 'asset']]);
  assert.equal((await finished).text, '["A","B"]');
});

test('standalone tool reads a page snapshot and returns JSON without input fields', async () => {
  const context = vm.createContext({ self: {}, addEventListener() {} });
  const finished = new Promise((resolve) => {
    context.postMessage = (message) => {
      if (message.type === 'finish') return resolve(message.result);
      assert.equal(message.op, 'snapshot');
      queueMicrotask(() => context.self.onmessage({ data: { seq: message.seq, reply: { data: { title: 'Business' } } } }));
    };
  });
  vm.runInContext(asset('sandbox.js') + '\nrunWorker();', context);
  await context.self.onmessage({ data: { runtime: 'sandbox', args: {},
    source: 'return (await page.snapshot()).title;' } });
  assert.equal((await finished).text, '"Business"');
});

test('POST uses fixed path and rejects a different origin, method, page or undeclared value', async () => {
  const sent = [];
  const context = vm.createContext({ URL, AbortController, TextDecoder, setTimeout, clearTimeout,
    location: new URL('https://business.example/report'), fetch: async (url, options) => {
      sent.push([url.href, options.method, options.body]);
      return Response.json({ items: ['A'], access_token: 'fixture' });
    } });
  const operate = vm.runInContext(asset('program.js') + '\nbusinessOperation', context);
  const args = [context.location.href, '/api/search', '', 'post', { search: 'example' }, ['example'], 'POST'];
  const result = await operate(...args);
  assert.equal(JSON.stringify(result), '{"data":{"items":["A"]}}');
  for (const [index, value] of [[0, 'https://other.example/'], [1, '//other.example/api'], [3, 'get'], [4, { search: 'different' }]]) {
    const invalid = [...args]; invalid[index] = value;
    assert.ok((await operate(...invalid)).error);
  }
  assert.deepEqual(sent, [['https://business.example/api/search', 'POST', '{"search":"example"}']]);
});
