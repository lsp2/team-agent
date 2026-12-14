const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

for (const kind of ['browser_extension', 'data_extension']) {
  test(kind + ' preserves its last status on a failed probe and announces revocation', async () => {
    const events = [];
    const origin = 'http://workbench.example';
    const runtime = { onMessage: { addListener() {} } };
    let response = { version: '1.2.0' };
    let offline = false;
    let change;
    runtime.sendMessage = (message, callback) => {
      if (message.type !== 'status') return Promise.resolve({});
      if (!callback) return offline ? Promise.reject(new Error('Worker waking')) : Promise.resolve(response);
      runtime.lastError = offline ? { message: 'Worker waking' } : undefined;
      callback(offline ? undefined : response);
      runtime.lastError = undefined;
    };
    const context = vm.createContext({
      chrome: { runtime, storage: { onChanged: { addListener(listener) { change = listener; } } } },
      document: { documentElement: { setAttribute() {} } },
      location: { origin },
      window: { addEventListener() {}, postMessage(event) { events.push(event.connection); } },
    });
    const path = join(__dirname, '../app', kind, 'assets/bridge.js');
    vm.runInContext(readFileSync(path, 'utf8'), context);
    const wait = () => new Promise(setImmediate);
    await wait();
    assert.equal(events.length, 1);
    assert.equal(events[0].version, '1.2.0');

    offline = true;
    change({ workbench: { newValue: origin } }, 'local');
    await wait();
    assert.equal(events.length, 1);

    offline = false;
    response = { connected: false };
    change({ workbench: { newValue: origin } }, 'local');
    await wait();
    assert.equal(events.length, 2);
    assert.equal(events[1], null);
  });
}
