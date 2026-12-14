const scriptId = 'team-agent-workbench';
const commandTimeout = 11_000;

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

async function registerWorkbench(origin) {
  const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
  const match = hostPattern(new URL(origin));
  if (current?.matches?.length === 1 && current.matches[0] === match && current.persistAcrossSessions !== false) return;
  const script = { id: scriptId, js: ['bridge.js'], matches: [match],
    runAt: 'document_idle', persistAcrossSessions: true };
  if (current) await chrome.scripting.updateContentScripts([script]);
  else await chrome.scripting.registerContentScripts([script]);
}

async function restoreWorkbench() {
  const { workbench: origin } = await chrome.storage.local.get('workbench');
  if (!origin || !await hasHostAccess(origin)) return;
  await registerWorkbench(origin);
  const tabs = await chrome.tabs.query({ url: hostPattern(new URL(origin)), status: 'complete' });
  await Promise.allSettled(tabs.filter(tab => !tab.incognito && originOf(tab.url) === origin).map(tab =>
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['bridge.js'] })));
}

function restoreConnection() { void restoreWorkbench().catch(() => {}); }
chrome.runtime.onInstalled.addListener(restoreConnection);
chrome.runtime.onStartup.addListener(restoreConnection);

async function setWorkbench(tabId, origin) {
  if (!await hasHostAccess(origin)) throw new Error('请在 Chrome 扩展设置中允许访问工作台网站');
  await registerWorkbench(origin);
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

// executeScript serializes this function. Snapshot references stay in the isolated world
// of the specific document and are never exposed by a DOM attribute.
function pageOperation(mode, scope, command, expectedUrl) {
  const pool = globalThis.__agentWorkbenchSnapshots ??= new Map();
  if (location.href !== expectedUrl) return { error: '页面地址已变化，请重新读取页面' };
  const now = Date.now();
  for (const [id, snapshot] of pool) {
    if (snapshot.expires < now || snapshot.url !== location.href) pool.delete(id);
  }

  const selector = 'a[href],button,input:not([type=password]):not([type=file]):not([type=hidden]),textarea,select,summary,' +
    '[role=button],[role=link],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=tab],[contenteditable=true]';
  const eligible = (element) => element.matches(selector) &&
    !element.matches('input[type=password],input[type=file],input[type=hidden],iframe');
  const parent = (node) => node.assignedSlot || node.parentElement || node.getRootNode().host;
  const root = document.scrollingElement || document.documentElement;
  const scroll = () => ({ x: Math.round(window.scrollX), y: Math.round(window.scrollY),
    max_x: Math.max(0, root.scrollWidth - innerWidth), max_y: Math.max(0, root.scrollHeight - innerHeight) });
  const viewport = { width: innerWidth, height: innerHeight };
  const disabled = (element) => {
    if (element.matches(':disabled')) return true;
    for (let node = element; node; node = parent(node)) {
      if (node.hasAttribute('inert') || node.getAttribute('aria-disabled') === 'true') return true;
    }
    return false;
  };
  const rendered = (element) => {
    if (!element.isConnected || !element.getClientRects().length) return false;
    for (let node = element; node; node = parent(node)) {
      const style = getComputedStyle(node);
      if (style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) === 0) return false;
    }
    return true;
  };
  function hit(element, x, y) {
    let node = document.elementFromPoint(x, y);
    while (node?.shadowRoot) {
      const deeper = node.shadowRoot.elementFromPoint(x, y);
      if (!deeper || deeper === node) break;
      node = deeper;
    }
    for (; node; node = parent(node)) if (node === element) return true;
    return false;
  }
  function pointFor(element) {
    if (getComputedStyle(element).pointerEvents === 'none') return null;
    const rect = element.getBoundingClientRect();
    const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
    if (right <= left || bottom <= top) return null;
    for (const [rx, ry] of [[.5, .5], [.25, .5], [.75, .5], [.5, .25], [.5, .75]]) {
      const x = Math.floor(left + (right - left) * rx);
      const y = Math.floor(top + (bottom - top) * ry);
      if (hit(element, x, y)) return { x, y };
    }
    return null;
  }
  function labelOf(element) {
    const tree = element.getRootNode();
    const labelled = (element.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)
      .map(id => (tree.getElementById(id) || document.getElementById(id))?.textContent || '').join(' ');
    const native = element.labels ? Array.from(element.labels, label => label.innerText).join(' ') : '';
    const text = element.tagName === 'SELECT' ? element.selectedOptions[0]?.text :
      element.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes(element.type) ? element.value : element.innerText;
    return [labelled, element.getAttribute('aria-label'), native, text, element.getAttribute('placeholder'),
      element.getAttribute('title'), element.tagName].find(value => value?.trim()).trim().replace(/\s+/g, ' ').slice(0, 100);
  }
  function roleOf(element) {
    return (element.getAttribute('role') || ({ A: 'link', BUTTON: 'button', SELECT: 'combobox',
      INPUT: ({ checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button' })[element.type] || 'textbox',
      TEXTAREA: 'textbox', SUMMARY: 'button' })[element.tagName] || 'interactive').slice(0, 32);
  }
  const identity = (element) => JSON.stringify([
    labelOf(element), roleOf(element), element.type || '', element.getAttribute('href') || '',
  ]);
  const mainText = () => (document.body?.innerText || '').trim();
  if (mode === 'wait') return { found: mainText().includes(command.text) };
  if (mode === 'state') return { viewport, scroll: scroll() };

  if (mode === 'read') {
    const visible = [], offscreen = [];
    const roots = [document];
    let visited = 0, limited = false;
    for (let index = 0; index < roots.length && !limited; index++) {
      const walk = document.createTreeWalker(roots[index], NodeFilter.SHOW_ELEMENT);
      for (let element = walk.nextNode(); element; element = walk.nextNode()) {
        if (++visited > 12000 || visible.length + offscreen.length >= 1000) {
          limited = true;
          break;
        }
        if (element.shadowRoot) roots.push(element.shadowRoot);
        if (!eligible(element) || !rendered(element)) continue;
        const rect = element.getBoundingClientRect();
        const inViewport = rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight;
        const candidate = { element, inViewport };
        (inViewport ? visible : offscreen).push(candidate);
      }
    }
    const candidates = [...visible, ...offscreen];
    const offset = command.target_offset ?? 0;
    const selected = candidates.slice(offset, offset + 40);
    const refs = new Map();
    const targets = selected.map(({ element, inViewport }, index) => {
      const number = index + offset + 1;
      refs.set(number, { element, identity: identity(element) });
      const isDisabled = disabled(element);
      const position = inViewport && !isDisabled ? pointFor(element) : null;
      const check = element.getAttribute('aria-checked');
      return { index: number, label: labelOf(element), role: roleOf(element),
        type: typeof element.type === 'string' ? element.type.slice(0, 32) : undefined,
        checked: check === 'true' || check === 'false' ? check === 'true' :
          ['checkbox', 'radio'].includes(element.type) ? element.checked : undefined,
        has_value: typeof element.value === 'string' ? Boolean(element.value) : undefined,
        disabled: isDisabled, visible: inViewport, actionable: Boolean(position), ...position };
    });
    const snapshot_id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    while (pool.size >= 4) pool.delete(pool.keys().next().value);
    pool.set(snapshot_id, { refs, url: location.href, scope, expires: now + 90_000 });
    const text = mainText();
    return { title: document.title.slice(0, 200), origin: location.origin, path: location.pathname.slice(0, 2048),
      viewport, scroll: scroll(), ready_state: document.readyState, snapshot_id, text: text.slice(0, 6000),
      text_truncated: text.length > 6000, targets, targets_truncated: limited || offset + 40 < candidates.length,
      next_target_offset: offset + 40 < candidates.length ? offset + 40 : undefined };
  }

  const snapshot = pool.get(command.snapshot_id);
  const reference = snapshot?.scope === scope ? snapshot.refs.get(command.target_index) : null;
  const element = reference?.element;
  if (mode === 'confirm') return { hit: Boolean(element && snapshot.clicked === element) };
  if (mode === 'scroll' && !command.snapshot_id) {
    window.scrollBy({ top: command.delta_y, behavior: 'instant' });
    return { scroll: scroll() };
  }
  if (!element?.isConnected || !eligible(element) || !rendered(element) ||
      (mode !== 'confirm' && identity(element) !== reference.identity)) {
    return { error: '目标已失效，请重新读取页面并选择目标' };
  }
  if (mode === 'scroll') {
    let container = parent(element);
    while (container && container !== root) {
      if (container.scrollHeight > container.clientHeight &&
          ['auto', 'scroll'].includes(getComputedStyle(container).overflowY)) break;
      container = parent(container);
    }
    (container || root).scrollBy({ top: command.delta_y, behavior: 'instant' });
    return { scroll: scroll() };
  }
  if (disabled(element)) return { error: '目标已禁用，无法操作' };
  if (mode === 'prepare') {
    const rect = element.getBoundingClientRect();
    if (rect.left < 0 || rect.right > innerWidth || rect.top < 0 || rect.bottom > innerHeight) {
      element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
  }
  const point = pointFor(element);
  if (!point) return { error: '目标被遮挡或无法接收指针，请重新读取页面' };
  if (mode === 'arm') {
    snapshot.clicked = null;
    const listener = (event) => {
      if (event.isTrusted && event.composedPath().includes(element)) snapshot.clicked = element;
    };
    window.addEventListener('click', listener, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', listener, true), 1000);
  }
  return point;
}

function pageSelection(text) {
  if (text === null) return String(window.getSelection()).slice(0, 4000);
  const selection = window.getSelection();
  selection.removeAllRanges();
  if (!window.find(text, false, false, true, false, false, false) || !selection.rangeCount) return null;
  const { x, y, width, height } = selection.getRangeAt(0).getBoundingClientRect();
  return { x, y, width, height };
}

function safeDragPoints(url, x, y, endX, endY) {
  if (location.href !== url) return false;
  return [[x, y], [endX, endY]].every(([left, top]) => {
    const element = document.elementFromPoint(left, top);
    return element && !element.closest('iframe,input[type=password],input[type=file],:disabled,[aria-disabled=true],[inert]');
  });
}

function keyTargetAllowed(url) {
  if (location.href !== url) return false;
  let target = document.activeElement;
  while (target?.shadowRoot?.activeElement) target = target.shadowRoot.activeElement;
  return Boolean(target && !target.closest('iframe,input[type=password],input[type=file],:disabled,[aria-disabled=true],[inert]'));
}

function hasEditableFocus(url) {
  if (location.href !== url) return false;
  let target = document.activeElement;
  while (target?.shadowRoot?.activeElement) target = target.shadowRoot.activeElement;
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
    entry = { users: 0, detached: false, ready: bounded(attaching, 2500, '无法建立 Chrome 调试连接') };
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
    if (entry.detached) {
      debugSessions.delete(id);
      return;
    }
    // Keep the generation registered until Chrome finishes the detach. A timeout
    // on this caller cannot start a new attach while the old detach is in flight.
    entry.closing = chrome.debugger.detach(target).catch(() => undefined).finally(() => {
      if (debugSessions.get(id) === entry) debugSessions.delete(id);
    });
    await bounded(entry.closing, 1000, '调试连接释放超时').catch(() => undefined);
  }
  try {
    await entry.ready;
    if (entry.detached) throw new Error('Chrome 调试连接已断开，请重新读取页面');
  } catch (error) {
    await release();
    throw error;
  }
  return release;
}

chrome.debugger.onDetach.addListener(({ tabId }) => {
  const entry = debugSessions.get(tabId);
  if (!entry || entry.closing) return;
  entry.detached = true;
  if (!entry.users) debugSessions.delete(tabId);
});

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
  const deadline = Date.now() + 6500;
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
  if (!command || !['open', 'list', 'read', 'click', 'drag', 'select', 'copy', 'paste', 'scroll',
    'hover', 'type', 'keypress', 'back', 'forward', 'reload', 'wait_for'].includes(command.action)) {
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
    const currentTab = await step(chrome.tabs.get(id));
    if (!usableTab(currentTab, windowId, workbench) || currentTab.url !== tab.url ||
        (currentTab.pendingUrl && currentTab.pendingUrl !== currentTab.url)) {
      throw new Error('页面已切换或正在跳转，请重新读取页面');
    }
    const scope = owner + ':' + turn;
    const inDocument = async (mode, address = currentTab.url) => {
      const result = await step(inPage(id, pageOperation, [mode, scope, command, address]));
      if (!result || result.error) throw new Error(result?.error || '无法读取当前页面');
      return result;
    };
    if (command.action === 'read') return { page: { id, ...await inDocument('read') } };
    const clipboard = clipboardKey(owner, turn);
    let copied, outcome;
    if (command.action === 'wait_for') {
      if (typeof command.text !== 'string' || !command.text.trim()) throw new Error('请输入要等待的页面文本');
      const waitUntil = Date.now() + 6500;
      while (!(await inDocument('wait')).found) {
        if (Date.now() >= waitUntil) throw new Error('未找到指定文本，请重新读取页面');
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    } else if (command.action === 'back' || command.action === 'forward' || command.action === 'reload') {
      const navigate = { back: chrome.tabs.goBack, forward: chrome.tabs.goForward, reload: chrome.tabs.reload }[command.action];
      await step(navigate.call(chrome.tabs, id));
      outcome = 'unverified';
    } else if (command.action === 'scroll') {
      if (!Number.isInteger(command.delta_y) || !command.delta_y || Math.abs(command.delta_y) > 4000) throw new Error('滚动距离无效');
      await inDocument('scroll');
    } else if (command.action === 'select') {
      if (typeof command.text !== 'string' || !command.text.trim() || command.text.length > 4000) {
        throw new Error('没有找到可选取的文本');
      }
      const selection = await step(inPage(id, pageSelection, [command.text]));
      if (!selection) throw new Error('没有找到可选取的文本');
    } else if (command.action === 'copy') {
      copied = await step(inPage(id, pageSelection, [null]));
      if (!copied) throw new Error('请先在页面中选取要复制的文本');
      await chrome.storage.session.set({ [clipboard]: copied });
    } else {
      const send = (method, params) => step(chrome.debugger.sendCommand(target, method, params));
      if (command.action === 'click' || command.action === 'hover') {
        if (!command.snapshot_id || !Number.isInteger(command.target_index)) throw new Error('缺少网页快照和目标编号');
        const before = await inDocument('read');
        await inDocument('prepare');
        await attach();
        let point = await inDocument('prepare');
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
        if (command.action === 'click') {
          point = await inDocument('arm');
          if ((await step(chrome.tabs.get(id))).url !== currentTab.url) throw new Error('页面已切换，请重新读取页面');
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 });
          const latest = await step(chrome.tabs.get(id)).catch(() => null);
          if (latest?.url === currentTab.url && !latest.pendingUrl) {
            if (!(await inDocument('confirm')).hit) throw new Error('未确认点击命中目标，请重新读取页面');
            const after = await inDocument('read');
            const signature = ({ title, text, targets }) => JSON.stringify([title, text,
              targets.map(({ label, role, disabled, checked, has_value, actionable }) =>
                [label, role, disabled, checked, has_value, actionable])]);
            return { page: { id, ...after }, outcome: signature(before) === signature(after) ? 'no_visible_change' : 'changed' };
          }
          outcome = 'unverified';
        }
      } else if (command.action === 'paste' || command.action === 'type') {
        await attach();
        if (!await step(inPage(id, hasEditableFocus, [currentTab.url]))) throw new Error('请聚焦支持的可编辑输入框');
        const text = command.text ?? (await chrome.storage.session.get(clipboard))[clipboard];
        if (typeof text !== 'string' || !text.length || text.length > 4000) throw new Error('没有可输入的文本');
        await send('Input.insertText', { text });
      } else if (command.action === 'keypress') {
        const key = command.key;
        const keys = { Enter: 13, Escape: 27, Tab: 9, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39 };
        if (!Object.prototype.hasOwnProperty.call(keys, key)) throw new Error('按键不受支持');
        await attach();
        if (!await step(inPage(id, keyTargetAllowed, [currentTab.url]))) throw new Error('当前控件需要用户在 Chrome 中操作');
        for (const type of ['rawKeyDown', 'keyUp']) {
          await send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: keys[key] });
        }
      } else {
        const { viewport } = await inDocument('state');
        const valid = (x, y) => Number.isInteger(x) && Number.isInteger(y) &&
          x >= 0 && y >= 0 && x < viewport.width && y < viewport.height;
        const { x, y, to_x: endX, to_y: endY } = command;
        if (!valid(x, y) || !valid(endX, endY)) throw new Error('坐标超出网页视口');
        await attach();
        if (!await step(inPage(id, safeDragPoints, [currentTab.url, x, y, endX, endY]))) {
          throw new Error('拖拽坐标无法命中受支持的页面元素');
        }
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
        try {
          for (let n = 1; n <= 8; n++) {
            await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + (endX - x) * n / 8,
              y: y + (endY - y) * n / 8, button: 'left', buttons: 1 });
          }
        } finally {
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: endX, y: endY, button: 'left', buttons: 0 });
        }
        outcome = 'unverified';
      }
    }
    const current = await step(chrome.tabs.get(id)).catch(() => null);
    if (!usableTab(current, windowId, workbench) || !await hasHostAccess(originOf(current.url))) {
      return { name: '页面已离开可用范围', outcome: 'unverified' };
    }
    if (current.pendingUrl) return { name: '页面正在跳转，请重新读取', outcome: 'unverified' };
    const page = await inDocument('read', current.url).catch(() => null);
    return { ...(page ? { page: { id, ...page } } : { name: '页面暂不可读取', outcome: 'unverified' }),
      ...(copied ? { copied } : {}), ...(outcome ? { outcome } : {}) };
  } finally {
    if (releaseDebugger) await releaseDebugger();
    busyTabs.delete(id);
    release();
  }
}

async function handle(message, sender) {
  const origin = originOf(sender.url);
  const workbench = (await chrome.storage.local.get('workbench')).workbench;
  if (message.type === 'status' && sender.tab && sender.frameId === 0 && origin && !sender.tab.incognito) {
    if (origin !== workbench || !await hasHostAccess(origin)) return { connected: false };
    return { taskWindows: true, verifiedJobs: true, version: chrome.runtime.getManifest().version };
  }
  if (sender.tab && sender.frameId === 0 && origin && origin === workbench && !sender.tab.incognito) {
    if (!await hasHostAccess(workbench)) throw new Error('请在 Chrome 扩展设置中允许访问工作台网站');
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
