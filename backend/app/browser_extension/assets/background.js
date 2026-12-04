const scriptId = 'team-agent-workbench';
const emptyTabHints = {
  no_web_tabs: '在工作台所在的 Chrome 窗口中打开要操作的 HTTP 或 HTTPS 网页。',
  same_origin: '同一窗口中的其他网页与工作台使用相同的协议、主机和端口，已从可操作列表排除。',
  site_access: 'Chrome 未向扩展开放部分标签页，请检查扩展的「网站访问权限」。',
};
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
  await chrome.storage.session.clear();
  await clearMirrors();
  await chrome.scripting.executeScript({ target: { tabId }, files: ['bridge.js'] });
  return {};
}

async function disconnect() {
  await chrome.storage.local.remove('workbench');
  await clearMirrors();
  await chrome.storage.session.clear();
  const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
  if (scripts.length) await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
  return {};
}

function usableTab(tab, windowId, workbench) {
  const origin = originOf(tab?.url);
  return Boolean(origin && origin !== workbench && tab.windowId === windowId && !tab.incognito);
}

async function listTabs(workbenchTab, workbench) {
  const currentWindow = await chrome.tabs.query({ windowId: workbenchTab.windowId });
  const tabs = [];
  let siteRestricted = false;
  let sameOrigin = false;
  for (const tab of currentWindow) {
    if (tab.id === workbenchTab.id || tab.incognito) continue;
    const origin = originOf(tab.url);
    if (origin === workbench) {
      sameOrigin = true;
      continue;
    }
    if (!tab.url || (origin && !await hasHostAccess(origin))) {
      siteRestricted = true;
      continue;
    }
    if (origin) tabs.push({ id: tab.id, title: (tab.title || '').slice(0, 250), origin });
    if (tabs.length === 20) break;
  }
  if (tabs.length) return { tabs };
  const emptyReason = siteRestricted ? 'site_access' : sameOrigin ? 'same_origin' : 'no_web_tabs';
  return { tabs, emptyReason };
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
const mirrors = new Map();
let frameSequence = 0;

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

function stopMirror(mirror) {
  if (mirror.closing) return mirror.closing;
  clearTimeout(mirror.timer);
  mirror.closing = (async () => {
    await mirror.starting.catch(() => undefined);
    if (mirror.release) {
      if (mirror.started && mirrors.get(mirror.id) === mirror) {
        await bounded(chrome.debugger.sendCommand({ tabId: mirror.id }, 'Page.stopScreencast'), 1000, '画面流已断开')
          .catch(() => undefined);
      }
      await mirror.release();
    }
    if (mirrors.get(mirror.id) === mirror) mirrors.delete(mirror.id);
  })();
  return mirror.closing;
}

async function clearMirrors() {
  await Promise.all(Array.from(mirrors.values(), stopMirror));
}

async function watchPreview(message, sender, workbench) {
  const { tab_id: id, viewer, after } = message.action ?? {};
  if (!Number.isInteger(id) || typeof viewer !== 'string' || !viewer || viewer.length > 64) {
    throw new Error('预览参数无效');
  }
  const owner = sender.tab.id;
  let mirror = mirrors.get(id);
  if (message.type === 'preview-stop') {
    if (mirror?.owner === owner && mirror.viewer === viewer) await stopMirror(mirror);
    return {};
  }

  const tab = await chrome.tabs.get(id).catch(() => null);
  if (!usableTab(tab, sender.tab.windowId, workbench)) throw new Error('网页已关闭或离开当前窗口');
  if (!await hasHostAccess(originOf(tab.url))) throw new Error(emptyTabHints.site_access);
  if (message.type === 'preview-focus') {
    await chrome.tabs.update(id, { active: true });
    return {};
  }

  const origin = originOf(tab.url);
  if (mirror?.owner !== undefined && mirror.owner !== owner) throw new Error('此网页正在其他工作台标签预览');
  if (mirror && (mirror.closing || mirror.viewer !== viewer || mirror.origin !== origin)) {
    await stopMirror(mirror);
    mirror = mirrors.get(id);
    if (mirror) throw new Error('正在切换网页预览，请稍后重试');
  }
  if (!mirror) {
    mirror = { id, owner, viewer, origin, visible: tab.active !== false, openedAt: Date.now(), captureAt: 0 };
    const current = mirror;
    mirrors.set(id, current);
    current.starting = (async () => {
      current.release = await acquireDebugger(id);
      try {
        await bounded(chrome.debugger.sendCommand({ tabId: id }, 'Page.startScreencast', {
          format: 'jpeg', quality: 55, maxWidth: 1024, maxHeight: 768, everyNthFrame: 1,
        }), 2000, 'Chrome 未能启动实时画面');
        current.started = true;
      } catch {
        // Chrome can still produce screenshots when it cannot start a screencast.
      }
    })();
  }
  clearTimeout(mirror.timer);
  const current = mirror;
  current.timer = setTimeout(() => { void stopMirror(current); }, 7000);
  try {
    await current.starting;
  } catch (error) {
    await stopMirror(current);
    return { state: 'paused', error: error.message };
  }
  if (current.closing) return { state: 'paused' };
  const timestamp = Date.now();
  const liveFrame = current.visible ? current.frame : null;
  const needsSnapshot = !liveFrame && (!current.visible || !current.started || timestamp - current.openedAt > 700);
  if (needsSnapshot && !current.capturePending && timestamp - current.captureAt >= 1500 && !busyTabs.has(id)) {
    current.captureAt = timestamp;
    current.capturePending = true;
    const navigation = current.navigation;
    void bounded(chrome.debugger.sendCommand({ tabId: id }, 'Page.captureScreenshot', {
      format: 'jpeg', quality: 42,
    }), 1500, '预览截图超时').then(({ data }) => {
      if (!current.closing && current.navigation === navigation && typeof data === 'string' && data.length <= 1_500_000) {
        const at = Date.now();
        current.fallback = { key: at + ':' + ++frameSequence, at, image: 'data:image/jpeg;base64,' + data };
      }
    }).catch(() => undefined).finally(() => { current.capturePending = false; });
  }
  const state = liveFrame ? 'live' : current.fallback ? 'snapshot' : timestamp - current.openedAt > 2500 ? 'paused' : 'starting';
  const frame = liveFrame ?? current.fallback;
  return {
    state,
    ...(frame && frame.key !== after ? { frame } : {}),
    ...(current.marker?.until > Date.now() ? { marker: current.marker } : {}),
    origin,
  };
}

chrome.debugger.onEvent.addListener(({ tabId }, method, params) => {
  const mirror = mirrors.get(tabId);
  if (!mirror || mirror.closing) return;
  if (method === 'Page.screencastVisibilityChanged') {
    mirror.visible = params.visible;
  } else if (method === 'Page.screencastFrame') {
    if (mirror.visible && typeof params.data === 'string' && params.data.length <= 1_500_000 &&
        (!mirror.frame || Date.now() - mirror.frame.at >= 100)) {
      const at = Date.now();
      mirror.frame = { key: at + ':' + ++frameSequence, at, image: 'data:image/jpeg;base64,' + params.data };
    }
    void chrome.debugger.sendCommand({ tabId }, 'Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => undefined);
  }
});

chrome.debugger.onDetach.addListener(({ tabId }) => {
  debugSessions.delete(tabId);
  const mirror = mirrors.get(tabId);
  if (mirror) {
    clearTimeout(mirror.timer);
    mirrors.delete(tabId);
  }
});

chrome.tabs.onUpdated.addListener((id, changes) => {
  if (!changes.url) return;
  const mirror = mirrors.get(id);
  if (mirror) {
    mirror.frame = null;
    mirror.marker = null;
    mirror.fallback = null;
    mirror.navigation = (mirror.navigation ?? 0) + 1;
    mirror.captureAt = 0;
    mirror.openedAt = Date.now();
    if (originOf(changes.url) !== mirror.origin) void stopMirror(mirror);
  }
});

chrome.tabs.onRemoved.addListener((id) => {
  for (const mirror of mirrors.values()) {
    if (mirror.id === id || mirror.owner === id) void stopMirror(mirror);
  }
});

async function openTab(address, windowId, workbench) {
  const origin = typeof address === 'string' && address.length <= 2083 && originOf(address);
  if (!origin) throw new Error('请输入有效的 HTTP 或 HTTPS 网页地址');
  const target = new URL(address);
  if (target.username || target.password) throw new Error('网页地址不能包含账号凭据');
  if (origin === workbench) throw new Error('扩展不能操作与工作台同源的网页');
  if (!await hasHostAccess(origin)) throw new Error(emptyTabHints.site_access);

  const existing = (await chrome.tabs.query({ windowId })).find(tab =>
    !tab.incognito && (tab.url === target.href || tab.pendingUrl === target.href));
  let tab = existing ?? await chrome.tabs.create({ url: target.href, windowId, active: false });
  const deadline = Date.now() + 4500;
  while ((!tab.url || tab.status === 'loading') && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 150));
    tab = await chrome.tabs.get(tab.id);
  }
  if (!tab.url || tab.status === 'loading') {
    return { name: '标签页已打开，页面仍在加载', tabs: [{ id: tab.id, title: '', origin }] };
  }
  if (!usableTab(tab, windowId, workbench) || !await hasHostAccess(originOf(tab.url))) {
    throw new Error('已打开标签页，但页面跳转到了扩展无法访问的位置');
  }
  return { name: existing ? '已找到目标网页' : '已打开目标网页',
    tabs: [{ id: tab.id, title: (tab.title || '').slice(0, 250), origin: originOf(tab.url) }] };
}

async function execute(message, sender, workbench) {
  const command = message.action;
  if (!command || !['open', 'list', 'read', 'click', 'drag', 'select', 'copy', 'paste'].includes(command.action)) {
    throw new Error('浏览器操作不受支持');
  }
  const windowId = sender.tab.windowId;
  if (command.action === 'open') return openTab(command.url, windowId, workbench);
  if (command.action === 'list') {
    const { tabs, emptyReason } = await listTabs(sender.tab, workbench);
    return emptyReason ? { tabs, name: emptyTabHints[emptyReason] } : { tabs };
  }
  const id = command.tab_id;
  const tab = await chrome.tabs.get(id).catch(() => null);
  if (!usableTab(tab, windowId, workbench)) throw new Error('网页已关闭或不在工作台所在窗口');
  const startOrigin = originOf(tab.url);
  if (!await hasHostAccess(startOrigin)) throw new Error(emptyTabHints.site_access);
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
    const { width, height } = before.viewport;
    const ratio = (value, size) => Math.max(0, Math.min(1, value / size));
    function mark(action, x, y, endX = x, endY = y) {
      const mirror = mirrors.get(id);
      if (!mirror || mirror.origin !== before.origin || mirror.owner !== sender.tab.id) return;
      mirror.marker = {
        action, until: Date.now() + 1500,
        ...(x === undefined ? {} : {
          x: ratio(x, width), y: ratio(y, height), endX: ratio(endX, width), endY: ratio(endY, height),
        }),
      };
    }
    const point = (x, y) => Number.isInteger(x) && Number.isInteger(y) &&
      x >= 0 && y >= 0 && x < before.viewport.width && y < before.viewport.height;
    const clipboardKey = 'clipboard:' + sender.tab.id + ':' + String(command.session_id || '').slice(0, 32);
    let copied;
    if (command.action === 'select') {
      if (typeof command.text !== 'string' || !command.text.trim() || command.text.length > 4000) {
        throw new Error('没有找到可选取的文本');
      }
      const selection = await step(inPage(id, pageSelection, [command.text]));
      if (!selection) throw new Error('没有找到可选取的文本');
      mark('select', selection.x, selection.y, selection.x + selection.width, selection.y + selection.height);
    } else if (command.action === 'copy') {
      copied = await step(inPage(id, pageSelection, [null]));
      if (!copied) throw new Error('请先在页面中选取要复制的文本');
      await chrome.storage.session.set({ [clipboardKey]: copied });
      mark('copy');
    } else if (command.action !== 'read') {
      await attach();
      const send = (method, params) => step(chrome.debugger.sendCommand(target, method, params));
      if (command.action === 'paste') {
        if (!await step(inPage(id, hasEditableFocus))) throw new Error('请先聚焦网页中的可编辑输入框');
        const text = command.text ?? (await chrome.storage.session.get(clipboardKey))[clipboardKey];
        if (typeof text !== 'string' || !text.length || text.length > 4000) throw new Error('没有可粘贴的文本');
        await send('Input.insertText', { text });
        mark('paste');
      } else {
        const { x, y, to_x: endX, to_y: endY } = command;
        if (!point(x, y) || (command.action === 'drag' && !point(endX, endY))) throw new Error('坐标超出网页视口');
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
        mark(command.action, x, y);
        if (command.action === 'drag') {
          for (let step = 1; step <= 8; step++) {
            const moveX = x + (endX - x) * step / 8;
            const moveY = y + (endY - y) * step / 8;
            await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: moveX, y: moveY, button: 'left', buttons: 1 });
            mark('drag', x, y, moveX, moveY);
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
      return { livePreview: true, version: chrome.runtime.getManifest().version, ...await listTabs(sender.tab, workbench) };
    }
    if (message.type === 'execute') return execute(message, sender, workbench);
    if (['preview-watch', 'preview-stop', 'preview-focus'].includes(message.type)) return watchPreview(message, sender, workbench);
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
