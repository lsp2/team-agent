const scriptId = 'team-agent-workbench';
const webPatterns = ['http://*/*', 'https://*/*'];
const commandTimeout = 12_000;

async function bounded(operation, timeout, message) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeout);
    })]);
  } finally {
    clearTimeout(timer);
  }
}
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
  if (!await hasBrowserAccess()) throw new Error('请先允许扩展访问网页');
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

function hasBrowserAccess() {
  return chrome.permissions.contains({ origins: webPatterns });
}

async function disconnect() {
  await chrome.storage.local.remove('workbench');
  await chrome.storage.session.clear();
  const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
  if (scripts.length) await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
  await chrome.permissions.remove({ origins: webPatterns });
  return {};
}

function usableTab(tab, windowId, workbench) {
  const origin = originOf(tab?.url);
  return Boolean(origin && origin !== workbench && tab.windowId === windowId && !tab.incognito);
}

async function listTabs(windowId, workbench) {
  const tabs = await chrome.tabs.query({ windowId });
  return tabs.filter(tab => usableTab(tab, windowId, workbench)).slice(0, 20)
    .map(tab => ({ id: tab.id, title: (tab.title || '').slice(0, 250), origin: originOf(tab.url) }));
}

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
      ['text', 'email', 'search', 'tel', 'url', 'number'].includes(target.type)));
}

async function inPage(tabId, func, args = []) {
  return (await chrome.scripting.executeScript({ target: { tabId }, func, args }))[0].result;
}

const busyTabs = new Map();

async function execute(message, sender, workbench) {
  const command = message.action;
  if (!command || !['list', 'read', 'click', 'drag', 'select', 'copy', 'paste'].includes(command.action)) {
    throw new Error('浏览器操作不受支持');
  }
  const windowId = sender.tab.windowId;
  if (command.action === 'list') return { tabs: await listTabs(windowId, workbench) };
  const id = command.tab_id;
  const tab = await chrome.tabs.get(id).catch(() => null);
  if (!usableTab(tab, windowId, workbench)) throw new Error('网页已关闭或不在工作台所在窗口');
  const startOrigin = originOf(tab.url);
  const deadline = Date.now() + commandTimeout;
  const waitUntil = Date.now() + 3500;
  while (busyTabs.has(id)) {
    await bounded(busyTabs.get(id), Math.max(1, waitUntil - Date.now()), '此标签页正在执行另一条操作');
  }
  let release;
  busyTabs.set(id, new Promise(resolve => { release = resolve; }));
  const target = { tabId: id };
  let attached = false;
  const step = (operation) => bounded(operation, Math.max(1, deadline - Date.now()), '浏览器操作超时，请重新读取页面');
  async function attach() {
    const attaching = chrome.debugger.attach(target, '1.3');
    try {
      await step(attaching);
      attached = true;
    } catch (error) {
      void attaching.then(() => chrome.debugger.detach(target)).catch(() => undefined);
      throw error;
    }
  }
  try {
    const before = await step(inPage(id, inspectPage));
    if (before.origin !== startOrigin) throw new Error('页面已切换，请重新读取页面');
    const point = (x, y) => Number.isInteger(x) && Number.isInteger(y) &&
      x >= 0 && y >= 0 && x < before.viewport.width && y < before.viewport.height;
    const clipboardKey = 'clipboard:' + sender.tab.id + ':' + String(command.session_id || '').slice(0, 32);
    let copied;
    if (command.action === 'select') {
      if (typeof command.text !== 'string' || !command.text.trim() || command.text.length > 4000 ||
          !await step(inPage(id, pageSelection, [command.text]))) throw new Error('没有找到可选取的文本');
    } else if (command.action === 'copy') {
      copied = await step(inPage(id, pageSelection, [null]));
      if (!copied) throw new Error('请先在页面中选取要复制的文本');
      await chrome.storage.session.set({ [clipboardKey]: copied });
    } else if (command.action !== 'read') {
      await attach();
      const send = (method, params) => step(chrome.debugger.sendCommand(target, method, params));
      if (command.action === 'paste') {
        if (!await step(inPage(id, hasEditableFocus))) throw new Error('请先聚焦网页中的可编辑输入框');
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
    const current = await step(chrome.tabs.get(id)).catch(() => null);
    if (!usableTab(current, windowId, workbench)) return { name: '操作已完成，页面已离开可用范围' };
    const page = command.action === 'read' ? before : await step(inPage(id, inspectPage)).catch(() => null);
    if (!page || page.origin !== originOf(current.url)) {
      return { name: '操作已完成，页面正在跳转，请重新读取' };
    }
    let image;
    if (message.preview === true && command.action === 'read') {
      try {
        await attach();
        const screenshot = await bounded(
          chrome.debugger.sendCommand(target, 'Page.captureScreenshot', { format: 'jpeg', quality: 42 }),
          1500, '预览截图超时',
        );
        if (screenshot.data.length <= 1_500_000) image = 'data:image/jpeg;base64,' + screenshot.data;
      } catch {
        // Preview still returns the page text when Chrome cannot capture a screenshot.
      }
    }
    return { name: page.title, page: { id, ...page }, ...(copied ? { copied } : {}), ...(image ? { image } : {}) };
  } finally {
    if (attached) await bounded(chrome.debugger.detach(target), 1000, '调试连接释放超时').catch(() => undefined);
    busyTabs.delete(id);
    release();
  }
}

async function handle(message, sender) {
  const origin = originOf(sender.url);
  const workbench = (await chrome.storage.local.get('workbench')).workbench;
  if (sender.tab && sender.frameId === 0 && origin && origin === workbench && !sender.tab.incognito) {
    if (!await hasBrowserAccess()) throw new Error('请在扩展工具栏重新连接工作台');
    if (message.type === 'status') return { version: chrome.runtime.getManifest().version, tabs: await listTabs(sender.tab.windowId, workbench) };
    if (message.type === 'execute') return execute(message, sender, workbench);
    throw new Error('未知工作台请求');
  }
  if (sender.url !== chrome.runtime.getURL('popup.html')) throw new Error('请从扩展工具栏连接工作台');
  if (message.type === 'disconnect') return disconnect();
  if (message.type !== 'set-workbench') throw new Error('未知扩展请求');
  const tab = await chrome.tabs.get(message.tabId);
  const targetOrigin = originOf(tab.url);
  if (!targetOrigin || targetOrigin !== message.origin || tab.incognito) throw new Error('请选择工作台网页');
  return setWorkbench(tab.id, targetOrigin);
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  handle(message, sender).then(respond, (error) => respond({ error: error.message || '浏览器操作失败' }));
  return true;
});
