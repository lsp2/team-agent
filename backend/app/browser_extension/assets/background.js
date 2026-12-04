const scriptId = 'team-agent-workbench';
const grantKey = (id) => 'tab:' + id;
const originOf = (url) => {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.origin : null;
  } catch {
    return null;
  }
};

async function setWorkbench(tabId, origin) {
  const url = new URL(origin);
  const previous = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
  if (previous.length) await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
  await chrome.scripting.registerContentScripts([{
    id: scriptId, js: ['bridge.js'], matches: [url.protocol + '//' + url.hostname + '/*'],
    runAt: 'document_idle', persistAcrossSessions: true,
  }]);
  await chrome.storage.local.set({ workbench: origin });
  await chrome.storage.session.clear();
  await chrome.scripting.executeScript({ target: { tabId }, files: ['bridge.js'] });
  return {};
}

async function listTabs(windowId) {
  const permissions = await chrome.storage.session.get(null);
  const grants = Object.entries(permissions).filter(([key, grant]) =>
    key.startsWith('tab:') && grant.windowId === windowId);
  const tabs = await Promise.all(grants.map(async ([key, grant]) => {
    const id = Number(key.slice(4));
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (!tab || originOf(tab.url) !== grant.origin) return null;
    return { id, title: tab.title || grant.title, origin: grant.origin };
  }));
  return tabs.filter(Boolean).slice(0, 20);
}

// These functions run in Chrome's isolated world on an explicitly authorized tab.
function inspectPage() {
  const elements = [...document.querySelectorAll('a[href],button,input:not([type=password]):not([type=file]),textarea,select,[role=button],[contenteditable=true]')]
    .filter(element => {
      const rect = element.getBoundingClientRect();
      return rect.width && rect.height && rect.left + rect.width / 2 >= 0 && rect.left + rect.width / 2 < innerWidth &&
        rect.top + rect.height / 2 >= 0 && rect.top + rect.height / 2 < innerHeight &&
        getComputedStyle(element).visibility === 'visible';
    })
    .slice(0, 40);
  const targets = elements.map((element, index) => {
    const rect = element.getBoundingClientRect();
    return { index: index + 1, label: (element.getAttribute('aria-label') || element.innerText ||
      element.getAttribute('placeholder') || element.tagName).trim().slice(0, 100),
      x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  });
  return { title: document.title.slice(0, 200), origin: location.origin, viewport: { width: innerWidth, height: innerHeight },
    text: (document.body?.innerText || '').trim().slice(0, 6000), targets };
}

function pageSelection(text) {
  if (text === null) return String(window.getSelection()).slice(0, 4000);
  const selection = window.getSelection();
  selection.removeAllRanges();
  return window.find(text, false, false, true, false, false, false);
}

function hasEditableFocus() {
  const target = document.activeElement;
  return Boolean(target?.isContentEditable ||
    (target instanceof HTMLTextAreaElement && !target.readOnly && !target.disabled) ||
    (target instanceof HTMLInputElement && !target.readOnly && !target.disabled &&
      ['text', 'email', 'search', 'tel', 'url', 'number', 'password'].includes(target.type)));
}

async function inPage(tabId, func, args = []) {
  return (await chrome.scripting.executeScript({ target: { tabId }, func, args }))[0].result;
}

const busyTabs = new Set();

async function execute(message, sender) {
  const command = message.action;
  if (!command || !['list', 'read', 'click', 'drag', 'select', 'copy', 'paste'].includes(command.action)) {
    throw new Error('浏览器操作不受支持');
  }
  if (command.action === 'list') return { tabs: await listTabs(sender.tab.windowId) };
  const id = command.tab_id;
  const key = grantKey(id);
  const grant = (await chrome.storage.session.get(key))[key];
  const tab = grant ? await chrome.tabs.get(id).catch(() => null) : null;
  if (!tab || grant.windowId !== sender.tab.windowId || originOf(tab.url) !== grant.origin) {
    throw new Error('此标签页尚未授权或已切换站点');
  }
  if (busyTabs.has(id)) throw new Error('此标签页正在执行另一条操作');
  busyTabs.add(id);
  const target = { tabId: id };
  let attached = false;
  try {
    const before = await inPage(id, inspectPage);
    if (before.origin !== grant.origin) throw new Error('此标签页已切换站点');
    const point = (x, y) => Number.isInteger(x) && Number.isInteger(y) &&
      x >= 0 && y >= 0 && x < before.viewport.width && y < before.viewport.height;
    const clipboardKey = 'clipboard:' + sender.tab.id + ':' + String(command.session_id || '').slice(0, 32);
    let copied;
    if (command.action === 'select') {
      if (typeof command.text !== 'string' || !command.text.trim() || command.text.length > 4000 ||
          !await inPage(id, pageSelection, [command.text])) throw new Error('没有找到可选取的文本');
    } else if (command.action === 'copy') {
      copied = await inPage(id, pageSelection, [null]);
      if (!copied) throw new Error('请先在页面中选取要复制的文本');
      await chrome.storage.session.set({ [clipboardKey]: copied });
    } else if (command.action !== 'read') {
      await chrome.debugger.attach(target, '1.3');
      attached = true;
      const send = (method, params) => chrome.debugger.sendCommand(target, method, params);
      if (command.action === 'paste') {
        if (!await inPage(id, hasEditableFocus)) throw new Error('请先聚焦网页中的可编辑输入框');
        const text = command.text ?? (await chrome.storage.session.get(clipboardKey))[clipboardKey];
        if (typeof text !== 'string' || !text.length || text.length > 4000) throw new Error('没有可粘贴的文本');
        await send('Input.insertText', { text });
      } else {
        const { x, y, to_x: endX, to_y: endY } = command;
        if (!point(x, y) || (command.action === 'drag' && !point(endX, endY))) throw new Error('坐标超出网页视口');
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
        if (command.action === 'drag') {
          for (let step = 1; step <= 8; step++) {
            await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + (endX - x) * step / 8,
              y: y + (endY - y) * step / 8, button: 'left', buttons: 1 });
          }
        }
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: endX ?? x, y: endY ?? y,
          button: 'left', buttons: 0, clickCount: 1 });
      }
    }
    const page = await inPage(id, inspectPage).catch(() => null);
    if (!page || page.origin !== grant.origin) return { name: '操作已执行，页面导航后需重新授权' };
    let image;
    try {
      if (!attached) {
        await chrome.debugger.attach(target, '1.3');
        attached = true;
      }
      const screenshot = await chrome.debugger.sendCommand(target, 'Page.captureScreenshot', { format: 'jpeg', quality: 42 });
      if (screenshot.data.length <= 1_500_000) image = 'data:image/jpeg;base64,' + screenshot.data;
    } catch {
      // The text preview still works when DevTools or browser policies prevent screenshots.
    }
    return { name: page.title, page: { id, ...page }, ...(copied ? { copied } : {}), ...(image ? { image } : {}) };
  } finally {
    if (attached) await chrome.debugger.detach(target).catch(() => undefined);
    busyTabs.delete(id);
  }
}

chrome.tabs.onRemoved.addListener((id) => { void chrome.storage.session.remove(grantKey(id)); });
chrome.tabs.onUpdated.addListener((id, changes) => {
  if (!changes.url) return;
  const key = grantKey(id);
  void chrome.storage.session.get(key).then((stored) => {
    if (stored[key] && originOf(changes.url) !== stored[key].origin) return chrome.storage.session.remove(key);
  });
});

async function handle(message, sender) {
  const origin = originOf(sender.url);
  const workbench = (await chrome.storage.local.get('workbench')).workbench;
  if (sender.tab && sender.frameId === 0 && origin && origin === workbench) {
    if (message.type === 'status') return { version: chrome.runtime.getManifest().version, tabs: await listTabs(sender.tab.windowId) };
    if (message.type === 'execute') return execute(message, sender);
    throw new Error('未知工作台请求');
  }
  if (sender.url !== chrome.runtime.getURL('popup.html')) throw new Error('请在扩展工具栏中授权网页');
  const tab = await chrome.tabs.get(message.tabId);
  const targetOrigin = originOf(tab.url);
  if (!targetOrigin || targetOrigin !== message.origin) throw new Error('网页已切换，请重新选择');
  if (message.type === 'set-workbench') return setWorkbench(tab.id, targetOrigin);
  if (message.type === 'revoke') {
    await chrome.storage.session.remove(grantKey(tab.id));
  } else if (message.type === 'allow') {
    if (!workbench || targetOrigin === workbench) throw new Error('请先连接工作台，再切换到要授权的网页');
    await chrome.storage.session.set({ [grantKey(tab.id)]: { origin: targetOrigin, title: tab.title, windowId: tab.windowId } });
  } else {
    throw new Error('未知扩展请求');
  }
  return {};
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  handle(message, sender).then(respond, (error) => respond({ error: error.message || '浏览器操作失败' }));
  return true;
});
