const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const cases = [
  ['browser_extension', 'workbench', 'workbench'],
  ['data_extension', 'connect', 'workbench'],
  ['local_file_extension', 'enable', 'workspace'],
];
const wait = () => new Promise(setImmediate);
function menu(kind, buttonId, key, active = false) {
  const origin = 'http://workbench.example';
  const saved = active ? { [key]: key === 'workspace' ? { origin, account: ['tenant', 'user'] } : origin } : {};
  const elements = {};
  const calls = [];
  let fail = false;
  function element(id) {
    return elements[id] ||= { textContent: '', disabled: false, classList: { toggle() {} },
      addEventListener(type, callback) { this[type] = callback; } };
  }
  const chrome = {
    tabs: { query: async () => [{ id: 1, url: origin + '/', incognito: false }] },
    permissions: { request: async () => true },
    storage: { local: {
      get: async () => ({ ...saved }),
      set: async (data) => Object.assign(saved, data),
      remove: async (name) => { delete saved[name]; },
    } },
    scripting: {
      getRegisteredContentScripts: async () => [], unregisterContentScripts: async () => {},
      registerContentScripts: async () => {},
      executeScript: async () => [{ result: { tenant_id: 'tenant', user_id: 'user' } }],
    },
    runtime: {
      sendNativeMessage: async () => { if (fail) throw Error('offline'); return {}; },
      sendMessage: async (message) => {
        calls.push(message.type);
        if (fail) return { error: 'offline' };
        if (message.type === 'disconnect') delete saved[key];
        else saved[key] = origin;
        return { connected: true, fingerprint: 'build' };
      },
    },
  };
  const context = vm.createContext({ chrome, URL, document: {
    querySelector: (selector) => element(selector.slice(1)), getElementById: element,
  } });
  const path = join(__dirname, '../app', kind, 'assets/popup.js');
  vm.runInContext(readFileSync(path, 'utf8'), context);
  return { saved, elements, calls, setFail: () => { fail = true; },
    click: () => (element(buttonId).click || element(buttonId).onclick)() };
}

for (const [kind, button, key] of cases) {
  test(kind + ' switches one button from enable to disable and back', async () => {
    const view = menu(kind, button, key);
    await wait();
    assert.equal(view.elements[button].textContent, '在当前页启用扩展');
    await view.click();
    assert.equal(view.elements[button].textContent, '停用扩展');
    assert.ok(view.saved[key]);
    await view.click();
    assert.equal(view.elements[button].textContent, '在当前页启用扩展');
    assert.equal(view.saved[key], undefined);
  });
  test(kind + ' restores enabled action and preserves it on a failed request', async () => {
    const view = menu(kind, button, key, true);
    await wait();
    assert.equal(view.elements[button].textContent, '停用扩展');
    if (kind !== 'local_file_extension') {
      view.setFail();
      await view.click();
      assert.equal(view.elements[button].textContent, '停用扩展');
      assert.equal(view.elements[button].disabled, false);
    } else {
      assert.equal(view.elements.settings.disabled, false);
    }
    const html = readFileSync(join(__dirname, '../app', kind, 'assets/popup.html'), 'utf8');
    assert.ok(!html.includes('id="disconnect"'));
  });
}
