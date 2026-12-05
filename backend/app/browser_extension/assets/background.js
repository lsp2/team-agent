const scriptId = 'team-agent-workbench';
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

function hostPattern(url) {
  return url.protocol + '//' + url.hostname + '/*';
}

function hasHostAccess(origin) {
  return chrome.permissions.contains({ origins: [hostPattern(new URL(origin))] });
}

async function setWorkbench(tabId, origin) {
  const url = new URL(origin);
  if (!await hasHostAccess(origin)) throw new Error('请在 Chrome 扩展设置中允许访问工作台网站');
  const previous = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
  if (previous.length) await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
  await chrome.scripting.registerContentScripts([{
    id: scriptId, js: ['bridge.js'], matches: [hostPattern(url)],
    runAt: 'document_idle', persistAcrossSessions: true,
  }]);
  await chrome.storage.local.set({ workbench: origin });
  await resetTasks();
  await chrome.scripting.executeScript({ target: { tabId }, files: ['bridge.js'] });
  return {};
}

async function disconnect() {
  await chrome.storage.local.remove('workbench');
  await resetTasks();
  const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
  if (scripts.length) await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
  return {};
}

function usableTab(tab, windowId, workbench) {
  const origin = originOf(tab?.url);
  return Boolean(origin && origin !== workbench && tab.windowId === windowId && !tab.incognito);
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
  if (!window.find(text, false, false, true, false, false, false) || !selection.rangeCount) return null;
  const { x, y, width, height } = selection.getRangeAt(0).getBoundingClientRect();
  return { x, y, width, height };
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
const debugSessions = new Map();

async function acquireDebugger(id) {
  let entry = debugSessions.get(id);
  if (entry?.closing) {
    await bounded(entry.closing, 2500, 'Chrome 调试连接仍在释放');
    entry = debugSessions.get(id);
  }
  const target = { tabId: id };
  if (!entry) {
    const attaching = chrome.debugger.attach(target, '1.3');
    entry = { users: 0, ready: bounded(attaching, 2500, '无法建立 Chrome 调试连接') };
    debugSessions.set(id, entry);
    void entry.ready.catch(() => {
      // If Chrome completes an expired attach, release it before allowing another attach.
      if (debugSessions.get(id) !== entry) return;
      entry.closing = attaching.then(() => chrome.debugger.detach(target)).catch(() => undefined)
        .finally(() => {
          if (debugSessions.get(id) === entry) debugSessions.delete(id);
        });
    });
  }
  entry.users++;
  async function release() {
    if (--entry.users !== 0 || debugSessions.get(id) !== entry || entry.closing) return;
    entry.closing = bounded(chrome.debugger.detach(target), 1000, '调试连接释放超时').catch(() => undefined)
      .finally(() => {
        if (debugSessions.get(id) === entry) debugSessions.delete(id);
      });
    await entry.closing;
  }
  try {
    await entry.ready;
  } catch (error) {
    await release();
    throw error;
  }
  return release;
}

chrome.debugger.onDetach.addListener(({ tabId }) => debugSessions.delete(tabId));

const windowPrefix = 'task-window:';
const windowAlarm = 'team-agent-task-windows';
const windowLease = 180_000;
const turnIdPattern = /^[a-f0-9]{32}$/;
const windowKey = (owner, turn) => windowPrefix + owner + ':' + turn;
const clipboardKey = (owner, turn) => 'clipboard:' + owner + ':' + turn;
let windowQueue = Promise.resolve();

function manageWindows(operation) {
  const result = windowQueue.then(operation);
  windowQueue = result.catch(() => undefined);
  return result;
}

async function taskWindows() {
  return Object.entries(await chrome.storage.session.get(null))
    .filter(([key]) => key.startsWith(windowPrefix));
}

async function closeTask(key, task) {
  await chrome.windows.remove(task.windowId).catch(() => undefined);
  // Leave a failed close registered so the next heartbeat or alarm can retry it.
  if (await chrome.windows.get(task.windowId).catch(() => null)) return;
  await forgetTask(key, task);
}

async function forgetTask(key, task) {
  await chrome.storage.session.remove(key);
  await chrome.storage.session.remove(clipboardKey(task.owner, task.turn));
}

async function resetTasks() {
  await manageWindows(async () => {
    for (const [key, task] of await taskWindows()) await closeTask(key, task);
  });
}

async function syncWindows(owner, action) {
  const { checked, active } = action ?? {};
  if (!Array.isArray(checked) || !Array.isArray(active) ||
      checked.length > 50 || active.length > checked.length) throw new Error('任务窗口状态无效');
  const observed = new Set(checked);
  const running = new Set(active);
  await manageWindows(async () => {
    for (const [key, task] of await taskWindows()) {
      if (task.owner !== owner || !observed.has(task.turn)) continue;
      if (running.has(task.turn)) {
        await chrome.storage.session.set({ [key]: { ...task, expiresAt: Date.now() + windowLease } });
      } else {
        await closeTask(key, task);
      }
    }
  });
  return {};
}

chrome.tabs.onRemoved.addListener((id) => {
  void manageWindows(async () => {
    for (const [key, task] of await taskWindows()) {
      if (task.owner === id) await closeTask(key, task);
    }
  }).catch(() => undefined);
});

chrome.windows.onRemoved.addListener((id) => {
  void manageWindows(async () => {
    for (const [key, task] of await taskWindows()) {
      if (task.windowId === id) await forgetTask(key, task);
    }
  }).catch(() => undefined);
});

chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name !== windowAlarm) return;
  void manageWindows(async () => {
    for (const [key, task] of await taskWindows()) {
      if (task.expiresAt <= Date.now()) await closeTask(key, task);
    }
  }).catch(() => undefined);
});

async function ensureWindowAlarm() {
  if (!await chrome.alarms.get(windowAlarm)) chrome.alarms.create(windowAlarm, { periodInMinutes: 1 });
}

void ensureWindowAlarm().catch(() => undefined);

function tabSummary(tab) {
  return { id: tab.id, title: (tab.title || '').slice(0, 250), origin: originOf(tab.url) };
}

async function listTaskTabs(windowId, workbench) {
  if (windowId === undefined) return [];
  const tabs = [];
  for (const tab of await chrome.tabs.query({ windowId })) {
    if (usableTab(tab, windowId, workbench) && await hasHostAccess(originOf(tab.url))) tabs.push(tabSummary(tab));
    if (tabs.length === 20) break;
  }
  return tabs;
}

async function openTaskPage(address, owner, turn, workbench) {
  const origin = typeof address === 'string' && address.length <= 2083 && originOf(address);
  if (!origin) throw new Error('请输入有效的 HTTP 或 HTTPS 网页地址');
  const target = new URL(address);
  if (target.username || target.password) throw new Error('网页地址不能包含账号凭据');
  if (origin === workbench) throw new Error('扩展不能操作与工作台同源的网页');
  if (!await hasHostAccess(origin)) throw new Error('Chrome 扩展没有目标网站的访问权限');

  const key = windowKey(owner, turn);
  const { tab: openedTab, windowId } = await manageWindows(async () => {
    const existing = (await chrome.storage.session.get(key))[key];
    const existingTabs = existing ? await chrome.tabs.query({ windowId: existing.windowId }).catch(() => []) : [];
    if (existingTabs.length) {
      const matching = existingTabs.find((tab) => tab.url === target.href || tab.pendingUrl === target.href);
      const primary = existingTabs.find((tab) => tab.id === existing.tabId) ?? existingTabs.find((tab) => tab.active) ?? existingTabs[0];
      const tab = matching ?? await chrome.tabs.update(primary.id, { url: target.href, active: true });
      return { tab, windowId: existing.windowId };
    }

    await ensureWindowAlarm();
    const taskWindow = await chrome.windows.create({ url: target.href, type: 'normal', focused: true });
    const tab = taskWindow?.tabs?.[0];
    if (!Number.isInteger(taskWindow?.id)) throw new Error('Chrome 未能创建任务窗口');
    try {
      if (!Number.isInteger(tab?.id)) throw new Error('Chrome 未能打开任务网页');
      await chrome.storage.session.set({ [key]: {
        owner, turn, windowId: taskWindow.id, tabId: tab.id, expiresAt: Date.now() + windowLease,
      } });
    } catch (error) {
      await chrome.windows.remove(taskWindow.id).catch(() => undefined);
      throw error;
    }
    return { tab, windowId: taskWindow.id };
  });

  let tab = openedTab;
  const deadline = Date.now() + 4500;
  while ((!tab.url || tab.status === 'loading') && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 150));
    tab = await chrome.tabs.get(tab.id);
  }
  if (!tab.url || tab.status === 'loading') {
    return { name: '标签页已打开，页面仍在加载', tabs: [{ id: tab.id, title: '', origin }] };
  }
  if (!usableTab(tab, windowId, workbench) || !await hasHostAccess(originOf(tab.url))) {
    throw new Error('已打开任务窗口，但页面跳转到了扩展无法访问的位置');
  }
  return { name: '已在任务窗口打开目标网页', tabs: [tabSummary(tab)] };
}

async function execute(message, sender, workbench) {
  const command = message.action;
  if (!command || !['open', 'list', 'read', 'click', 'drag', 'select', 'copy', 'paste'].includes(command.action)) {
    throw new Error('浏览器操作不受支持');
  }
  const turn = command.turn_id;
  if (typeof turn !== 'string' || !turnIdPattern.test(turn)) throw new Error('缺少有效的浏览器任务标识');
  const owner = sender.tab.id;
  if (command.action === 'open') return openTaskPage(command.url, owner, turn, workbench);
  const key = windowKey(owner, turn);
  const windowId = (await chrome.storage.session.get(key))[key]?.windowId;
  if (command.action === 'list') {
    const tabs = await listTaskTabs(windowId, workbench);
    return tabs.length ? { tabs } : { tabs, name: '当前任务暂无可操作网页，请提供网址并打开。' };
  }
  const id = command.tab_id;
  const tab = await chrome.tabs.get(id).catch(() => null);
  if (windowId === undefined || !usableTab(tab, windowId, workbench)) throw new Error('网页已关闭或不在当前任务窗口');
  const startOrigin = originOf(tab.url);
  if (!await hasHostAccess(startOrigin)) throw new Error('Chrome 扩展没有目标网站的访问权限');
  const deadline = Date.now() + commandTimeout;
  const waitUntil = Date.now() + 3500;
  while (busyTabs.has(id)) {
    await bounded(busyTabs.get(id), Math.max(1, waitUntil - Date.now()), '此标签页正在执行另一条操作');
  }
  let release;
  busyTabs.set(id, new Promise(resolve => { release = resolve; }));
  const target = { tabId: id };
  let releaseDebugger;
  const step = (operation) => bounded(operation, Math.max(1, deadline - Date.now()), '浏览器操作超时，请重新读取页面');
  async function attach() {
    if (!releaseDebugger) releaseDebugger = await acquireDebugger(id);
  }
  try {
    const before = await step(inPage(id, inspectPage));
    if (before.origin !== startOrigin) throw new Error('页面已切换，请重新读取页面');
    const point = (x, y) => Number.isInteger(x) && Number.isInteger(y) &&
      x >= 0 && y >= 0 && x < before.viewport.width && y < before.viewport.height;
    const clipboard = clipboardKey(owner, turn);
    let copied;
    if (command.action === 'select') {
      if (typeof command.text !== 'string' || !command.text.trim() || command.text.length > 4000) {
        throw new Error('没有找到可选取的文本');
      }
      const selection = await step(inPage(id, pageSelection, [command.text]));
      if (!selection) throw new Error('没有找到可选取的文本');
    } else if (command.action === 'copy') {
      copied = await step(inPage(id, pageSelection, [null]));
      if (!copied) throw new Error('请先在页面中选取要复制的文本');
      await chrome.storage.session.set({ [clipboard]: copied });
    } else if (command.action !== 'read') {
      await attach();
      const send = (method, params) => step(chrome.debugger.sendCommand(target, method, params));
      if (command.action === 'paste') {
        if (!await step(inPage(id, hasEditableFocus))) throw new Error('请先聚焦网页中的可编辑输入框');
        const text = command.text ?? (await chrome.storage.session.get(clipboard))[clipboard];
        if (typeof text !== 'string' || !text.length || text.length > 4000) throw new Error('没有可粘贴的文本');
        await send('Input.insertText', { text });
      } else {
        const { x, y, to_x: endX, to_y: endY } = command;
        if (!point(x, y) || (command.action === 'drag' && !point(endX, endY))) throw new Error('坐标超出网页视口');
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
        if (command.action === 'drag') {
          for (let step = 1; step <= 8; step++) {
            const moveX = x + (endX - x) * step / 8;
            const moveY = y + (endY - y) * step / 8;
            await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: moveX, y: moveY, button: 'left', buttons: 1 });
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
    return { name: page.title, page: { id, ...page }, ...(copied ? { copied } : {}) };
  } finally {
    if (releaseDebugger) await releaseDebugger();
    busyTabs.delete(id);
    release();
  }
}

async function handle(message, sender) {
  const origin = originOf(sender.url);
  const workbench = (await chrome.storage.local.get('workbench')).workbench;
  if (sender.tab && sender.frameId === 0 && origin && origin === workbench && !sender.tab.incognito) {
    if (!await hasHostAccess(workbench)) throw new Error('请在 Chrome 扩展设置中允许访问工作台网站');
    if (message.type === 'status') {
      return { taskWindows: true, version: chrome.runtime.getManifest().version };
    }
    if (message.type === 'execute') return execute(message, sender, workbench);
    if (message.type === 'window-turns') {
      const tasks = await manageWindows(taskWindows);
      return { turn_ids: tasks.filter(([, task]) => task.owner === sender.tab.id).map(([, task]) => task.turn) };
    }
    if (message.type === 'sync-windows') return syncWindows(sender.tab.id, message.action);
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
