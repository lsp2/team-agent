importScripts('request.js', 'platform-login.js', 'platform-session.js');

const configReady = fetch(chrome.runtime.getURL('tools.json')).then((response) => response.json());
const setupPrefix = 'setup:';
const offscreen = 'offscreen.html';
const studio = 'studio/extension-studio.html';
const activeCalls = new Set();
const activeSetups = new Set();
let creatingOffscreen;
let activeLoginBatch;

async function workbench(sender) {
  const { workbench: origin } = await chrome.storage.local.get('workbench');
  if (!origin || !sender.tab || sender.tab.incognito || sender.frameId !== 0 || new URL(sender.url).origin !== origin) {
    throw new Error('请在目标工作台打开扩展菜单并连接');
  }
  return origin;
}

const workbenchScriptId = 'data-workbench';

async function registerWorkbench(origin) {
  const matches = permission(origin).origins;
  const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: [workbenchScriptId] });
  if (current?.matches?.length === 1 && current.matches[0] === matches[0]) return;
  const script = { id: workbenchScriptId, matches, js: ['bridge.js'], runAt: 'document_idle', persistAcrossSessions: true };
  if (current) await chrome.scripting.updateContentScripts([script]);
  else await chrome.scripting.registerContentScripts([script]);
}

async function probeWorkbenchBridge(tabId, origin) {
  const response = await chrome.tabs.sendMessage(tabId, { type: 'data-bridge-status', origin }, { frameId: 0 })
    .catch(() => null);
  return typeof response?.version === 'string' ? response : null;
}

async function verifyWorkbenchTab(tabId, origin) {
  if (!sameOriginTab(await chrome.tabs.get(tabId).catch(() => null), origin)) {
    return { connected: false, error: '当前标签页未连接到此工作台' };
  }
  if (!await chrome.permissions.contains(permission(origin))) {
    return { connected: false, error: '请在 Chrome 中允许扩展访问当前工作台' };
  }
  await registerWorkbench(origin);
  let status = await probeWorkbenchBridge(tabId, origin);
  if (!status) {
    if (!sameOriginTab(await chrome.tabs.get(tabId).catch(() => null), origin)) {
      return { connected: false, error: '工作台页面已更改' };
    }
    await chrome.scripting.executeScript({ target: { tabId }, files: ['bridge.js'] });
    status = await probeWorkbenchBridge(tabId, origin);
  }
  return status ? { connected: true, ...status } :
    { connected: false, error: '当前标签页无法完成扩展握手，请刷新工作台后重试' };
}

async function setupWorkBench(tabId, url) {
  const { origin } = httpURL(url);
  if (!sameOriginTab(await chrome.tabs.get(tabId).catch(() => null), origin)) throw new Error('工作台页面已更改');
  if (!await chrome.permissions.contains(permission(origin))) throw new Error('请允许工作台站点访问');
  const { workbench: previous } = await chrome.storage.local.get('workbench');
  if (previous !== origin) await chrome.storage.local.set({ workbench: origin });
  try {
    const result = await verifyWorkbenchTab(tabId, origin);
    if (!result.connected) throw new Error(result.error);
    return result;
  } catch (error) {
    if (previous !== origin) {
      if (previous) {
        await chrome.storage.local.set({ workbench: previous });
        await registerWorkbench(previous).catch(() => {});
      } else {
        await disconnected();
      }
    }
    throw error;
  }
}

async function popupWorkbenchStatus(tabId) {
  const { workbench: origin } = await chrome.storage.local.get('workbench');
  if (!origin || !Number.isInteger(tabId)) return { connected: false };
  return verifyWorkbenchTab(tabId, origin);
}

async function disconnected() {
  await chrome.storage.local.remove('workbench');
  await chrome.scripting.unregisterContentScripts({ ids: [workbenchScriptId] }).catch(() => {});
  return {};
}

async function newSetup(workbench, account, platform) {
  const login = httpURL(platform.login_url, true);
  const key = setupPrefix + consentKey(workbench, account, login.origin);
  const { [key]: previous } = await chrome.storage.session.get(key);
  if (previous && previous.until > Date.now() && await chrome.tabs.get(previous.tabId).catch(() => null)) return;

  const snapshot = await chrome.storage.session.get(null);
  const entries = Object.entries(snapshot).filter(([key]) => key.startsWith(setupPrefix));
  const stale = entries.filter(([, value]) => value.until <= Date.now()).map(([key]) => key);
  if (stale.length) await chrome.storage.session.remove(stale);
  if (entries.length - stale.length > 25) throw new Error('待确认的请求太多，请稍后重试');

  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (part) => part.toString(16).padStart(2, '0')).join('');
  const until = Date.now() + 120_000;
  await chrome.storage.session.set({ [setupPrefix + id]: { workbench, account, platform, until } });
  const tab = await chrome.tabs.create({ url: chrome.runtime.getURL('setup.html') + '#' + id, active: true });
  await chrome.storage.session.set({ [key]: { tabId: tab.id, until } });
}

async function lookupSetup(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) throw new Error('配置请求无效');
  const { [setupPrefix + id]: record } = await chrome.storage.session.get(setupPrefix + id);
  if (!record || record.until <= Date.now()) throw new Error('操作已过期，请回到工作台重试');
  return record;
}

async function runRequest(platform, tool, arguments_, { preview = false, transform = true, windowId, scope = null } = {}) {
  const url = httpURL(tool.url);
  if (!['GET', 'POST'].includes(tool.method) || url.origin !== httpURL(platform.login_url, true).origin ||
      !Array.isArray(tool.dynamic_headers) || tool.dynamic_headers.some((name) => name !== 'x-client') ||
      Object.keys(tool.headers).some((name) => !['accept', 'accept-language', 'content-type'].includes(name))) {
    return { error: '工具定义无效' };
  }
  const bundle = await configReady;
  const loginEndpoints = [platform, ...(bundle.platforms || [])].map((item) => item.api_login?.url).filter(Boolean);
  if (loginEndpoints.some((endpoint) => endpointMatches(endpoint, url.href))) return { error: '登录接口不能作为业务工具执行' };
  if (!await chrome.permissions.contains(permission(url.origin))) return { error: '请在 Chrome 中授予此平台站点访问权限' };
  if (activePlatformConnections.has(url.origin)) return { error: '该平台正在连接，请稍后重试' };
  const session = platform.api_login ? await connectedSession(platform, scope) : null;
  if (session && !session.saved?.verified) return { error: '请先在数据接口扩展的「平台接入」中连接此平台' };
  const bearer = session?.saved?.bearer;
  const tabId = await platformRequestTab(platform, windowId);
  if (!tabId) return { login: true, error: '请先在 Chrome 打开并登录目标平台' };
  if (!applyQueryParameters(url, tool.parameters, arguments_)) return { error: '查询参数无效' };
  const result = await fetchPlatformJSON(tabId, {
    url: url.href, method: tool.method, headers: tool.headers, dynamic_headers: tool.dynamic_headers, body: tool.body,
  }, url.origin, bearer);
  if (!result || result.error) {
    if (session && result?.login) {
      const { [session.key]: current } = await chrome.storage.session.get(session.key);
      if (current?.verified === session.saved.verified && current?.bearer === bearer) {
        await chrome.storage.session.set({ [session.key]: { disconnected: true } });
      }
      return { error: '平台会话已失效，请在数据接口扩展中重新连接' };
    }
    return result || { error: '未收到接口结果' };
  }
  const clean = publicJSON(result.data, bearer);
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

async function execute(workbenchOrigin, action, windowId) {
  const bundle = await configReady;
  if (action?.action !== 'data_call' || action.catalog !== bundle.fingerprint) {
    throw new Error('数据工具版本已变更，请安装工作台发布的最新版');
  }
  const tool = bundle.tools.find((item) => item.id === action.tool_id);
  const platform = tool && bundle.platforms.find((item) => item.id === tool.platform_id);
  if (!platform) throw new Error('当前扩展没有此工具');
  const { origin } = httpURL(platform.login_url, true);
  if (origin === workbenchOrigin) throw new Error('数据工具不能访问工作台自身的接口');
  const key = consentKey(workbenchOrigin, action.account, origin);
  const { [key]: approved } = await chrome.storage.local.get(key);
  if (!approved || !await chrome.permissions.contains(permission(origin))) {
    await newSetup(workbenchOrigin, action.account, platform);
    return { error: '请在打开的 Chrome 标签页授权并登录平台，再重新执行查询' };
  }
  if (activeCalls.has(origin)) return { error: '该平台正在处理另一项查询，请稍后重试' };
  activeCalls.add(origin);
  try {
    const result = await runRequest(platform, tool, action.arguments, { windowId, scope: [workbenchOrigin, action.account] });
    if (result.login) await openPlatformLogin(platform);
    delete result.login;
    return result;
  } finally {
    activeCalls.delete(origin);
  }
}

async function connectStudioPlatform(platform, scope, windowId, credentials) {
  const login = httpURL(platform.login_url, true);
  if (typeof platform.id !== 'string' || !/^[a-z][a-z0-9_]{0,27}$/.test(platform.id)) throw new Error('平台标识无效');
  const { workbench: connected } = await chrome.storage.local.get('workbench');
  if (connected === login.origin) throw new Error('数据工具不能连接工作台自身的接口');
  if (activeCalls.has(login.origin)) return { error: '该平台有查询正在执行，请稍后重试' };
  const result = await connectPlatform(platform, scope, windowId, credentials);
  if (result.status === 'connected' && scope) {
    const installed = (await configReady).platforms.find((item) => item.id === platform.id);
    if (installed && stableJSON(platformDefinition(platform)) === stableJSON(platformDefinition(installed))) {
      const [workbenchOrigin, account] = scope;
      await chrome.storage.local.set({ [consentKey(workbenchOrigin, account, login.origin)]: true });
    }
  }
  return result;
}

async function connectStudioBatch(entries, scope, windowId) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 12) throw new Error('请先选择要连接的平台');
  const queues = new Map();
  for (const entry of entries) {
    const origin = httpURL(entry.platform.login_url, true).origin;
    if (!queues.has(origin)) queues.set(origin, []);
    queues.get(origin).push(entry);
  }
  const groups = await Promise.all([...queues.values()].map(async (group) => {
    const results = [];
    for (const { platform, credentials } of group) {
      try { results.push([platform.id, await connectStudioPlatform(platform, scope, windowId, credentials)]); }
      catch (error) { results.push([platform.id, { error: error.message || '连接失败' }]); }
    }
    return results;
  }));
  return { results: Object.fromEntries(groups.flat()) };
}

async function dispatch(message, sender) {
  if (sender.id !== chrome.runtime.id) return;
  if (sender.url === chrome.runtime.getURL('popup.html')) {
    if (message.type === 'connect') return setupWorkBench(message.tabId, message.url);
    if (message.type === 'popup-workbench-status') return popupWorkbenchStatus(message.tabId);
    if (message.type === 'disconnect') return disconnected();
    if (message.type === 'login-options' || message.type === 'login-all') {
      const [{ workbench }, bundle] = await Promise.all([chrome.storage.local.get('workbench'), configReady]);
      if (message.type === 'login-options') {
        const targets = loginTargets(bundle.platforms, message.drafts, workbench);
        return { origins: loginPermissions(targets.map((target) => target.platform)), count: targets.length };
      }
      if (!activeLoginBatch) {
        activeLoginBatch = loginPublishedPlatforms(bundle.platforms, workbench, message.tabId, message.drafts, message.windowId)
          .finally(() => { activeLoginBatch = undefined; });
      }
      return activeLoginBatch;
    }
  }
  if (sender.url?.split('#')[0] === chrome.runtime.getURL(studio) && sender.tab && !sender.tab.incognito &&
      ['studio-request', 'studio-connect', 'studio-connect-batch', 'studio-status'].includes(message.type)) {
    const scope = await studioScope(sender.tab.id);
    if (message.type === 'studio-status') {
      const statuses = await Promise.all(message.platforms.slice(0, 12).map(async (platform) => [
        platform.id, await (message.verify
          ? refreshPlatformVerification(platform, scope, sender.tab.windowId)
          : connectionStatus(platform, scope)).catch(() => ({ status: 'unconfigured' })),
      ]));
      return { statuses: Object.fromEntries(statuses) };
    }
    if (message.type === 'studio-connect-batch') return connectStudioBatch(message.entries, scope, sender.tab.windowId);
    const { platform, tool, transform } = message;
    const login = httpURL(platform.login_url, true);
    if (typeof platform.id !== 'string' || !/^[a-z][a-z0-9_]{0,27}$/.test(platform.id)) throw new Error('平台标识无效');
    if (!await chrome.permissions.contains(permission(login.origin))) throw new Error('请允许扩展访问目标平台');
    if (message.type === 'studio-connect') return connectStudioPlatform(platform, scope, sender.tab.windowId, message.credentials);
    if (!tool) {
      await openPlatformLogin(platform);
      return { opened: true };
    }
    if (JSON.stringify(tool).length > 40_000) throw new Error('请求定义过长');
    if (containsCredentials(tool.body)) throw new Error('接口测试正文不能包含密码或验证码');
    return runRequest(platform, tool, {}, { preview: true, transform, windowId: sender.tab.windowId, scope });
  }
  if (sender.url?.split('#')[0] === chrome.runtime.getURL('setup.html')) {
    const record = await lookupSetup(message.id);
    const origin = httpURL(record.platform.login_url, true).origin;
    if (message.type === 'read-setup') return { platform: record.platform, permission: permission(origin) };
    if (message.type === 'confirm-setup') {
      if (activeSetups.has(message.id)) throw new Error('该请求正在执行');
      activeSetups.add(message.id);
      try {
        if (!await chrome.permissions.contains(permission(origin))) throw new Error('未允许此平台访问');
        const { workbench: connected } = await chrome.storage.local.get('workbench');
        if (connected !== record.workbench) throw new Error('工作台连接已变更');
        await chrome.storage.local.set({ [consentKey(record.workbench, record.account, origin)]: true });
        if (record.platform.api_login) await chrome.tabs.create({ url: chrome.runtime.getURL(studio) + '#platforms' });
        else await openPlatformLogin(record.platform);
        await chrome.storage.session.remove(setupPrefix + message.id);
        return { opened: true };
      } finally {
        activeSetups.delete(message.id);
      }
    }
  }
  const workbenchOrigin = await workbench(sender);
  if (message.type === 'status') {
    const bundle = await configReady;
    return { version: bundle.version, fingerprint: bundle.fingerprint ?? null };
  }
  if (message.type === 'execute') return execute(workbenchOrigin, message.action, sender.tab.windowId);

}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 'transform-data') return;
  void dispatch(message, sender).then(respond, (error) => respond({ error: error.message || '数据接口扩展操作失败' }));
  return true;
});
