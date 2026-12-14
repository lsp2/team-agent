importScripts('program.js', 'browser-page-headings.js', 'browser-table-rows.js');

const studio = 'studio/browser-script-studio.html';
const version = chrome.runtime.getManifest().version;
const revision = fetch(chrome.runtime.getURL('package-revision.json')).then((response) => response.json()).catch(() => null);
const actions = new Map([['page_headings', pageHeadings], ['table_rows', tableRows]]);
const activeTabs = new Set();
let enabling;

function permission(origin) {
  const url = new URL(origin);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('站点地址无效');
  return { origins: [url.protocol + '//' + url.hostname + '/*'] };
}

function sameOrigin(tab, origin) {
  return !!tab?.url && !tab.incognito && new URL(tab.url).origin === origin;
}

async function enablePending() {
  if (enabling) return enabling;
  enabling = (async () => {
    const { pending } = await chrome.storage.session.get('pending');
    if (!pending || pending.until < Date.now()) return { connected: false };
    const { tabId, origin } = pending;
    if (!await chrome.permissions.contains(permission(origin))) return { connected: false };
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!sameOrigin(tab, origin)) return { connected: false };
    const reply = await workbenchRequest(tab, origin, 'catalog');
    if (reply.error) return { connected: false, error: reply.error };
    await chrome.scripting.unregisterContentScripts({ ids: ['scripts-workbench'] }).catch(() => {});
    await chrome.scripting.registerContentScripts([{ id: 'scripts-workbench', matches: permission(origin).origins,
      js: ['bridge.js'], runAt: 'document_idle', persistAcrossSessions: true }]);
    await chrome.storage.local.set({ workbench: origin });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['bridge.js'] });
    await chrome.storage.session.remove('pending');
    return { connected: true, version };
  })().finally(() => { enabling = undefined; });
  return enabling;
}

/* Runs in the workbench's isolated world so its session authenticates the fixed API paths. */
async function readWorkspace(origin, action, payload) {
  if (location.origin !== origin) return { error: '工作台标签页已更改' };
  const mode = action === 'draft' ? ['draft', 'POST'] : ['catalog', action === 'publish' ? 'PUT' : 'GET'];
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), action === 'draft' ? 25_000 : 8000);
  try {
    const response = await fetch('/api/v1/connectors/browser-scripts/' + mode[0], {
      method: mode[1], credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: timeout.signal,
      ...(payload ? { body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } } : {}),
    });
    const result = await response.json();
    return response.ok ? result : { error: typeof result.detail === 'string' ? result.detail : '工作台拒绝了此请求' };
  } catch {
    return { error: '无法读取工作台，请检查登录状态和版本' };
  } finally {
    clearTimeout(timer);
  }
}

async function workbenchRequest(tab, origin, action, payload) {
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: 'ISOLATED', func: readWorkspace, args: [origin, action, payload ?? null],
  });
  return result ?? { error: '工作台没有响应' };
}

async function execute(action, origin, windowId) {
  const fn = actions.get(action?.script);
  if ((!fn && action?.script !== 'custom') || action.action !== 'browser_script') return { error: '未找到扩展内置脚本' };
  const page = new URL(action.page_url);
  if (!['http:', 'https:'].includes(page.protocol) || page.origin === origin || page.username || page.password) {
    return { error: '脚本目标页地址无效' };
  }
  if (!await chrome.permissions.contains(permission(page.origin))) {
    return { error: '请在浏览器远程执行的工具配置页授权此站点' };
  }
  const number = action.table_number;
  if (action.script === 'table_rows' && (!Number.isInteger(number) || number < 1 || number > 20)) {
    return { error: '表格序号须为 1 至 20 的整数' };
  }
  const tabs = (await chrome.tabs.query({ url: permission(page.origin).origins }))
    .filter((tab) => sameOrigin(tab, page.origin) && tab.url === page.href && tab.status === 'complete');
  const tab = tabs.find((item) => item.windowId === windowId && item.active) ??
    tabs.find((item) => item.windowId === windowId) ?? tabs[0];
  if (!tab) return { error: '请先打开配置的完整业务页面地址' };
  if (activeTabs.has(tab.id)) return { error: '此标签页已有脚本正在运行，请稍后重试' };
  activeTabs.add(tab.id);
  try {
    if (action.script === 'custom') return await runProgram(action, tab.id);
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, world: 'ISOLATED', func: fn, args: [page.href, number ?? null],
    });
    if (!result?.data) return { error: result?.error ?? '脚本未返回数据' };
    const text = JSON.stringify(result.data);
    if (text.length > 7000) return { error: '脚本输出超过长度限制' };
    return { text };
  } finally {
    activeTabs.delete(tab.id);
  }
}

async function dispatch(message, sender) {
  if (sender.id !== chrome.runtime.id) return;
  const { workbench } = await chrome.storage.local.get('workbench');
  const type = message?.type;
  if (sender.url === chrome.runtime.getURL('popup.html')) {
    if (type === 'status') return { connected: !!workbench && workbench === message.origin, version };
    if (type === 'prepare') {
      const url = new URL(message.origin);
      if (url.origin !== message.origin) throw new Error('工作台地址无效');
      permission(url.origin);
      await chrome.storage.session.set({ pending: { tabId: message.tabId, origin: url.origin, until: Date.now() + 60_000 } });
      void enablePending().catch(() => {});
      return { ready: true };
    }
    if (type === 'enable') {
      const result = await enablePending();
      if (result.connected || result.error) return result;
      const current = (await chrome.storage.local.get('workbench')).workbench;
      return { connected: current === message.origin, version };
    }
    if (type === 'disconnect') {
      await chrome.scripting.unregisterContentScripts({ ids: ['scripts-workbench'] }).catch(() => {});
      await chrome.storage.local.remove('workbench');
      await chrome.storage.session.remove('pending');
      return { connected: false };
    }
    return;
  }
  if (sender.url?.split('#')[0] === chrome.runtime.getURL(studio) && !sender.tab?.incognito) {
    if (!workbench) return { error: '请先在工作台标签页启用浏览器远程执行扩展' };
    if (type === 'preview') return execute(message.action, workbench, sender.tab?.windowId);
    if (!['catalog', 'publish', 'draft'].includes(type)) return;
    const tabs = (await chrome.tabs.query({ url: permission(workbench).origins })).filter((tab) => sameOrigin(tab, workbench));
    const tab = tabs.find((item) => item.active) ?? tabs[0];
    if (!tab) return { error: '请打开已登录的工作台标签页' };
    return workbenchRequest(tab, workbench, type, message.payload);
  }
  if (!workbench || sender.frameId !== 0 || !sameOrigin(sender.tab, workbench) || new URL(sender.url).origin !== workbench) return;
  if (type === 'status') return { version, packageRevision: await revision };
  if (type === 'execute') return execute(message.action, workbench, sender.tab.windowId);
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 'run-isolated') return;
  const job = message?.type === 'program-operation' ? handleOperation(message, sender) : dispatch(message, sender);
  void job.then(respond, (error) => respond({ error: error.message || '扩展执行失败' }));
  return true;
});
chrome.permissions.onAdded.addListener(() => { void enablePending().catch(() => {}); });
