const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const source = readFileSync(path.join(__dirname, '../app/browser_extension/assets/background.js'), 'utf8');

function fixture() {
  const noop = { addListener() {} };
  const location = { href: 'https://example.test/form', origin: 'https://example.test', pathname: '/form' };
  const window = { scrollX: 0, scrollY: 0 };
  let target;
  const document = {
    title: 'Form', readyState: 'complete', body: { innerText: 'Hello '.repeat(1500) },
    scrollingElement: { scrollWidth: 600, scrollHeight: 1400 },
    createTreeWalker() {
      let index = 0;
      return { nextNode: () => elements[index++] ?? null };
    },
    elementFromPoint: () => target,
    getElementById: () => null,
  };
  function button(name, left = 20) {
    return {
      tagName: 'BUTTON', innerText: name, isConnected: true, left, offscreen: false, disabled: false,
      style: { visibility: 'visible', display: 'block', opacity: '1', pointerEvents: 'auto' },
      getAttribute: () => null, hasAttribute: () => false, getRootNode: () => document,
      getClientRects: () => [1], matches(selector) {
        if (selector === ':disabled') return this.disabled;
        return !selector.startsWith('input[type=password]');
      },
      getBoundingClientRect: function () {
        const top = this.offscreen ? 1200 : 20;
        return { left: this.left, top, right: this.left + 100, bottom: top + 40 };
      },
      scrollIntoView() { this.offscreen = false; },
    };
  }
  const primary = button('继续');
  const second = button('更多', 200);
  second.offscreen = true;
  const elements = [primary, second];
  target = primary;
  const sandbox = {
    chrome: { debugger: { onDetach: noop }, tabs: { onRemoved: noop }, windows: { onRemoved: noop },
      alarms: { onAlarm: noop, get: async () => ({}) }, runtime: { onMessage: noop } },
    window, document, location, innerWidth: 600, innerHeight: 400, NodeFilter: { SHOW_ELEMENT: 1 },
    getComputedStyle: (element) => element.style, crypto: webcrypto, setTimeout, clearTimeout,
  };
  vm.runInNewContext(source, sandbox);
  return { location, primary, second, document, setHit: (value) => target = value,
    run: (mode, command = {}, url = location.href, scope = 'owner:turn') =>
      sandbox.pageOperation(mode, scope, command, url) };
}

test('read exposes stable targets, off-screen elements and truncation', () => {
  const page = fixture().run('read');
  assert.equal(page.path, '/form');
  assert.equal(page.scroll.max_y, 1000);
  assert.equal(page.text_truncated, true);
  assert.equal(page.targets[0].role, 'button');
  assert.equal(page.targets[0].actionable, true);
  assert.equal(page.targets[1].visible, false);
  assert.match(page.snapshot_id, /^[a-f0-9]{32}$/);
});

test('target resolution recalculates geometry and rejects overlay, disable and reused DOM', () => {
  const ctx = fixture();
  const request = { snapshot_id: ctx.run('read').snapshot_id, target_index: 1 };
  ctx.primary.left = 210;
  assert.equal(ctx.run('prepare', request).x, 260);
  ctx.setHit(ctx.second);
  assert.match(ctx.run('prepare', request).error, /遮挡/);
  ctx.setHit(ctx.primary);
  ctx.primary.disabled = true;
  assert.match(ctx.run('prepare', request).error, /禁用/);
  ctx.primary.disabled = false;
  ctx.primary.innerText = '不同操作';
  assert.match(ctx.run('prepare', request).error, /失效/);
});

test('stale route, another task or removed nodes cannot reuse references', () => {
  const ctx = fixture();
  const request = { snapshot_id: ctx.run('read').snapshot_id, target_index: 1 };
  assert.match(ctx.run('prepare', request, ctx.location.href, 'other').error, /失效/);
  ctx.primary.isConnected = false;
  assert.match(ctx.run('prepare', request).error, /失效/);
  ctx.location.href = 'https://example.test/dashboard';
  assert.match(ctx.run('prepare', request).error, /失效/);
});
