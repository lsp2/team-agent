importScripts('request.js');

const configReady = fetch(chrome.runtime.getURL('tools.json')).then((response) => response.json());
const setupPrefix = 'setup:';
const offscreen = 'offscreen.html';
const studio = 'studio/extension-studio.html';
const localAccount = ['extension', 'studio'];
const activeCalls = new Set();
const activeSetups = new Set();
let creatingOffscreen;

function safeURL(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash ||
      [...url.searchParams.keys()].some((key) => sensitiveField.test(key))) throw new Error('请使用不含凭据的 HTTP(S) 地址');
  return url;
}

function permission(origin) {
  const { protocol, hostname } = new URL(origin);
  return { origins: [protocol + '//' + hostname + '/*'] };
}

async function workbench(sender) {
  const { workbench: origin } = await chrome.storage.local.get('workbench');
  if (!origin || !sender.tab || sender.tab.incognito || sender.frameId !== 0 || new URL(sender.url).origin !== origin) {
    throw new Error('请在目标工作台打开扩展菜单并连接');
  }
  return origin;
}

async function setupWorkBench(tabId, url) {
  const { origin } = safeURL(url);
  const app = await chrome.tabs.get(tabId);
  if (app.incognito || new URL(app.url).origin !== origin) throw new Error('工作台页面已更改');
  if (!await chrome.permissions.contains(permission(origin))) throw new Error('请允许工作台站点访问');
  await chrome.storage.local.set({ workbench: origin });
  await chrome.scripting.executeScript({ target: { tabId }, files: ['bridge.js'] });
  await registerWorkbench(origin);
  return { connected: true };
}

async function registerWorkbench(origin) {
  await chrome.scripting.unregisterContentScripts({ ids: ['data-workbench'] }).catch(() => {});
  await chrome.scripting.registerContentScripts([{
    id: 'data-workbench', matches: permission(origin).origins, js: ['bridge.js'], runAt: 'document_idle',
  }]);
}

async function disconnected() {
  await chrome.storage.local.remove('workbench');
  await chrome.scripting.unregisterContentScripts({ ids: ['data-workbench'] }).catch(() => {});
  return {};
}

function consentKey(workbench, account, origin) {
  if (!Array.isArray(account) || account.length !== 2 ||
      account.some((part) => typeof part !== 'string' || !part || part.length > 64)) {
    throw new Error('数据接口调用缺少工作台账号信息');
  }
  return 'consent:' + JSON.stringify([workbench, account, origin]);
}

async function newSetup(origin, account, platform, tool, transform = true, studioTab = null) {
  const login = safeURL(platform.login_url);
  if (JSON.stringify({ platform, tool }).length > 40_000) throw new Error('请求定义过长');
  if (!/^[a-z][a-z0-9_]{0,27}$/.test(platform.id)) throw new Error('平台标识无效');
  if (tool && (safeURL(tool.url).origin !== login.origin || !['GET', 'POST'].includes(tool.method))) {
    throw new Error('业务接口必须与登录页同源');
  }
  const key = setupPrefix + consentKey(origin, account, login.origin);
  const { [key]: previous } = await chrome.storage.session.get(key);
  if (previous && previous.until > Date.now() && previous.workbench === origin && previous.studioTab === studioTab && !tool && !previous.tool) {
    const tab = await chrome.tabs.get(previous.tabId).catch(() => null);
    if (tab) return { pending: previous.id };
  }
  const snapshot = await chrome.storage.session.get(null);
  const stale = Object.entries(snapshot).filter(([key, value]) => key.startsWith(setupPrefix) && value.until <= Date.now()).map(([key]) => key);
  if (stale.length) await chrome.storage.session.remove(stale);
  if (Object.keys(snapshot).filter((key) => key.startsWith(setupPrefix)).length - stale.length > 25) {
    throw new Error('待确认的请求太多，请稍后重试');
  }
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (part) => part.toString(16).padStart(2, '0')).join('');
  const record = { id, workbench: origin, account, platform, tool, transform, studioTab, until: Date.now() + 120_000 };
  await chrome.storage.session.set({ [setupPrefix + id]: record });
  const tab = await chrome.tabs.create({ url: chrome.runtime.getURL('setup.html') + '#' + id, active: true });
  if (!tool) await chrome.storage.session.set({
    [key]: { id, workbench: origin, studioTab, tabId: tab.id, until: record.until },
  });
  return { pending: id };
}

async function lookupSetup(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) throw new Error('配置请求无效');
  const { [setupPrefix + id]: record } = await chrome.storage.session.get(setupPrefix + id);
  if (!record || record.until <= Date.now()) throw new Error('操作已过期，请回到工作台重试');
  return record;
}

async function platformTab(platform, open) {
  const url = safeURL(platform.login_url);
  const key = 'tab:' + url.origin;
  const { [key]: tabId } = await chrome.storage.session.get(key);
  const tab = tabId && await chrome.tabs.get(tabId).catch(() => null);
  if (!open && tab && tab.url && new URL(tab.url).origin === url.origin && tab.status !== 'loading') return tab.id;
  if (!open) return null;
  const loginTab = tab && tab.url && new URL(tab.url).origin === url.origin
    ? await chrome.tabs.update(tab.id, { active: true, url: url.href })
    : await chrome.tabs.create({ url: url.href, active: true });
  await chrome.storage.session.set({ [key]: loginTab.id });
  return loginTab.id;
}

async function runRequest(platform, tool, arguments_, preview = false, transform = true) {
  const url = safeURL(tool.url);
  if (!['GET', 'POST'].includes(tool.method) || url.origin !== safeURL(platform.login_url).origin ||
      !Array.isArray(tool.dynamic_headers) || tool.dynamic_headers.some((name) => name !== 'x-client') ||
      Object.keys(tool.headers).some((name) => !['accept', 'accept-language', 'content-type'].includes(name))) {
    return { error: '工具定义无效' };
  }
  if (!await chrome.permissions.contains(permission(url.origin))) return { error: '请在 Chrome 中授予此平台站点访问权限' };
  const tabId = await platformTab(platform, false);
  if (!tabId) return { login: true, error: '请先在 Chrome 打开并登录目标平台' };
  for (const [key, value] of Object.entries(arguments_)) {
    if (!tool.parameters.includes(key) || sensitiveField.test(key) || typeof value !== 'string' || value.length > 500) {
      return { error: '查询参数无效' };
    }
    url.searchParams.set(key, value);
  }
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId }, world: 'ISOLATED', func: requestJSON,
    args: [{ url: url.href, method: tool.method, headers: tool.headers, dynamic_headers: tool.dynamic_headers, body: tool.body }, url.origin],
  });
  if (!result || result.error) return result || { error: '未收到接口结果' };
  const clean = publicJSON(result.data);
  const value = transform && tool.script ? await transformResult(clean, tool.script) : clean;
  if (preview) {
    return { fields: exampleFields(value), preview: JSON.stringify(publicJSON(value), null, 2).slice(0, 6000) };
  }
  return { name: tool.name, text: project(value, tool.fields) };
}

async function transformResult(data, script) {
  if (!creatingOffscreen) {
    creatingOffscreen = (async () => {
      const url = chrome.runtime.getURL(offscreen);
      if (!(await clients.matchAll()).some((client) => client.url === url)) {
        await chrome.offscreen.createDocument({
          url: offscreen, reasons: ['IFRAME_SCRIPTING'], justification: '在隔离环境中转换业务接口的 JSON 结果。',
        });
      }
    })().finally(() => { creatingOffscreen = undefined; });
  }
  await creatingOffscreen;
  const result = await chrome.runtime.sendMessage({ type: 'transform-data', data, script });
  if (!result || result.error) throw new Error(result?.error || '数据处理脚本没有返回结果');
  return result.data;
}

async function execute(workbenchOrigin, action) {
  const bundle = await configReady;
  if (action?.action !== 'data_call' || action.catalog !== bundle.fingerprint) {
    throw new Error('数据工具版本已变更，请安装工作台发布的最新版');
  }
  const tool = bundle.tools.find((item) => item.id === action.tool_id);
  const platform = tool && bundle.platforms.find((item) => item.id === tool.platform_id);
  if (!platform) throw new Error('当前扩展没有此工具');
  const { origin } = safeURL(platform.login_url);
  if (origin === workbenchOrigin) throw new Error('数据工具不能访问工作台自身的接口');
  const key = consentKey(workbenchOrigin, action.account, origin);
  const { [key]: approved } = await chrome.storage.local.get(key);
  if (!approved || !await chrome.permissions.contains(permission(origin))) {
    await newSetup(workbenchOrigin, action.account, platform, null);
    return { error: '请在打开的 Chrome 标签页授权并登录平台，再重新执行查询' };
  }
  if (activeCalls.has(origin)) return { error: '该平台正在处理另一项查询，请稍后重试' };
  activeCalls.add(origin);
  try {
    const result = await runRequest(platform, tool, action.arguments);
    if (result.login) await platformTab(platform, true);
    delete result.login;
    return result;
  } finally {
    activeCalls.delete(origin);
  }
}

async function dispatch(message, sender) {
  if (sender.id !== chrome.runtime.id) return;
  if (sender.url === chrome.runtime.getURL('popup.html')) {
    if (message.type === 'connect') return setupWorkBench(message.tabId, message.url);
    if (message.type === 'disconnect') return disconnected();
  }
  if (sender.url === chrome.runtime.getURL(studio) && sender.tab && !sender.tab.incognito) {
    if (message.type === 'studio-setup') {
      return newSetup('studio', localAccount, message.platform, message.tool, message.transform, sender.tab.id);
    }
    if (message.type === 'studio-setup-status') {
      const record = await lookupSetup(message.id);
      if (record.studioTab !== sender.tab.id) throw new Error('配置请求不属于当前页面');
      return record.result || { pending: message.id };
    }
  }
  if (sender.url?.split('#')[0] === chrome.runtime.getURL('setup.html')) {
    const record = await lookupSetup(message.id);
    const origin = safeURL(record.platform.login_url).origin;
    if (message.type === 'read-setup') return { platform: record.platform, tool: record.tool, draft: record.studioTab !== null, permission: permission(origin) };
    if (message.type === 'confirm-setup') {
      if (record.result) return record.result;
      if (activeSetups.has(record.id)) throw new Error('该请求正在执行');
      activeSetups.add(record.id);
      try {
        if (!await chrome.permissions.contains(permission(origin))) throw new Error('未允许此平台访问');
        const { workbench: connected } = await chrome.storage.local.get('workbench');
        if (record.studioTab === null && connected !== record.workbench) throw new Error('工作台连接已变更');
        let result;
        if (!record.tool) {
          if (record.studioTab === null) {
            await chrome.storage.local.set({ [consentKey(record.workbench, record.account, origin)]: true });
          }
          await platformTab(record.platform, true);
          result = { opened: true };
        } else {
          result = await runRequest(record.platform, record.tool, {}, true, record.transform);
          if (result.login) await platformTab(record.platform, true);
        }
        await chrome.storage.session.set({ [setupPrefix + record.id]: { ...record, result } });
        return result;
      } finally {
        activeSetups.delete(record.id);
      }
    }
  }
  const workbenchOrigin = await workbench(sender);
  if (message.type === 'status') {
    const bundle = await configReady;
    return { version: bundle.version, fingerprint: bundle.fingerprint };
  }
  if (message.type === 'execute') return execute(workbenchOrigin, message.action);

}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 'transform-data') return;
  void dispatch(message, sender).then(respond, (error) => respond({ error: error.message || '数据接口扩展操作失败' }));
  return true;
});
