importScripts('request.js', 'platform-login.js', 'remembered-session.js', 'platform-session.js');

const configReady = fetch(chrome.runtime.getURL('tools.json')).then((response) => response.json());
const offscreen = 'offscreen.html';
const studio = 'studio/extension-studio.html';
const activeCalls = new Set();
let creatingOffscreen;
let activeLoginBatch;

async function workbench(sender, statusOnly = false) {
  const { workbench: origin } = await chrome.storage.local.get('workbench');
  if (!origin || !sender.tab || sender.tab.incognito || sender.frameId !== 0 || new URL(sender.url).origin !== origin) {
    if (statusOnly) return null;
    throw new Error('请在目标工作台打开扩展菜单并连接');
  }
  if (!await chrome.permissions.contains(permission(origin))) {
    if (statusOnly) return null;
    throw new Error('请在 Chrome 中允许扩展访问当前工作台');
  }
  return origin;
}

const workbenchScriptId = 'data-workbench';

async function registerWorkbench(origin) {
  const matches = permission(origin).origins;
  const [current] = await chrome.scripting.getRegisteredContentScripts({ ids: [workbenchScriptId] });
  if (current?.matches?.length === 1 && current.matches[0] === matches[0] && current.persistAcrossSessions !== false) return;
  const script = { id: workbenchScriptId, matches, js: ['bridge.js'], runAt: 'document_idle', persistAcrossSessions: true };
  if (current) await chrome.scripting.updateContentScripts([script]);
  else await chrome.scripting.registerContentScripts([script]);
}

async function restoreWorkbench() {
  const { workbench: origin } = await chrome.storage.local.get('workbench');
  if (!origin || !await chrome.permissions.contains(permission(origin))) return;
  await registerWorkbench(origin);
  const tabs = await chrome.tabs.query({ url: permission(origin).origins, status: 'complete' });
  await Promise.allSettled(tabs.filter(tab => sameOriginTab(tab, origin)).map(tab =>
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['bridge.js'] })));
}

function restoreConnection() { void restoreWorkbench().catch(() => {}); }
chrome.runtime.onInstalled.addListener(restoreConnection);
chrome.runtime.onStartup.addListener(restoreConnection);
chrome.tabs.onUpdated?.addListener((tabId, change, tab) => {
  if (change.status !== 'complete' || !tab.url || tab.incognito) return;
  void (async () => {
    const { workbench: origin } = await chrome.storage.local.get('workbench');
    if (!origin || !sameOriginTab(tab, origin) || !await chrome.permissions.contains(permission(origin))) return;
    if (!await probeWorkbenchBridge(tabId, origin) && sameOriginTab(await chrome.tabs.get(tabId), origin)) {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['bridge.js'] });
    }
  })().catch(() => {});
});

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

/* Inject progress independently of the bridge already loaded in the tab. */
function sendWorkbenchSignal(origin, signal) {
  if (location.origin !== origin) return;
  document.documentElement.setAttribute('data-agent-data-extension', JSON.stringify(signal));
  window.postMessage({ source: 'team-agent-data-extension', ...signal }, origin);
}

function publishWorkbenchSignal(tabId, origin, signal) {
  return chrome.scripting.executeScript({
    target: { tabId }, world: 'ISOLATED', func: sendWorkbenchSignal, args: [origin, signal],
  }).catch(() => {});
}

async function setupWorkBench(tabId, url) {
  const { origin } = httpURL(url);
  if (!sameOriginTab(await chrome.tabs.get(tabId).catch(() => null), origin)) throw new Error('工作台页面已更改');
  if (!await chrome.permissions.contains(permission(origin))) throw new Error('请允许工作台站点访问');
  await publishWorkbenchSignal(tabId, origin, { type: 'connection-progress' });
  const { workbench: previous } = await chrome.storage.local.get('workbench');
  if (previous !== origin) await chrome.storage.local.set({ workbench: origin });
  try {
    const result = await verifyWorkbenchTab(tabId, origin);
    if (!result.connected) throw new Error(result.error);
    await publishWorkbenchSignal(tabId, origin, { type: 'connection-change',
      connection: { version: result.version, fingerprint: result.fingerprint ?? null,
        packageRevision: result.packageRevision ?? null, privateCatalog: !!result.privateCatalog } });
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
    if (previous !== origin) await publishWorkbenchSignal(tabId, origin, { type: 'connection-change', connection: null });
    throw error;
  }
}

const enableIntentKey = 'workbench-enable-intent';
const enablingWorkbenches = new Map();

function enableWorkbench(tabId, origin) {
  const key = tabId + ':' + origin;
  let enabling = enablingWorkbenches.get(key);
  if (!enabling) {
    enabling = setupWorkBench(tabId, origin).finally(() => enablingWorkbenches.delete(key));
    enablingWorkbenches.set(key, enabling);
  }
  return enabling;
}

async function finishWorkbenchIntent(grant) {
  const { [enableIntentKey]: intent } = await chrome.storage.session.get(enableIntentKey);
  if (!intent) return;
  if (intent.until <= Date.now()) {
    await chrome.storage.session.remove(enableIntentKey);
    return;
  }
  if (grant && !grant.origins?.includes(permission(intent.origin).origins[0])) return;
  if (!await chrome.permissions.contains(permission(intent.origin))) return;
  try {
    return await enableWorkbench(intent.tabId, intent.origin);
  } finally {
    const current = (await chrome.storage.session.get(enableIntentKey))[enableIntentKey];
    if (current?.until === intent.until && current?.tabId === intent.tabId && current?.origin === intent.origin) {
      await chrome.storage.session.remove(enableIntentKey);
    }
  }
}

async function prepareWorkbenchEnable(tabId, url) {
  const { origin } = httpURL(url);
  if (!sameOriginTab(await chrome.tabs.get(tabId).catch(() => null), origin)) throw new Error('工作台页面已更改');
  await chrome.storage.session.set({ [enableIntentKey]: { tabId, origin, until: Date.now() + 60_000 } });
  // Handles the case where Chrome grants access before the intent reaches the worker.
  return await finishWorkbenchIntent() ?? { pending: true };
}

async function popupWorkbenchStatus(tabId) {
  const { workbench: origin } = await chrome.storage.local.get('workbench');
  if (!origin || !Number.isInteger(tabId)) return { connected: false };
  return verifyWorkbenchTab(tabId, origin);
}

async function disconnected() {
  await chrome.storage.local.remove('workbench');
  await chrome.storage.session.remove(enableIntentKey);
  await chrome.scripting.unregisterContentScripts({ ids: [workbenchScriptId] }).catch(() => {});
  return {};
}

const privateCatalogKey = (scope) => 'private-data-catalog:' + JSON.stringify(scope);

async function privateCatalog(scope) {
  if (!scope) return null;
  const key = privateCatalogKey(scope);
  const stored = await sessionStorageRequest('readonly', (store) => store.get(key), 'catalogs');
  if (stored) return stored;
  // Keep legacy values readable across an in-place extension update.
  return (await chrome.storage.local.get(key))[key] ?? null;
}

function validatePrivateCatalog(scope, catalog) {
  if (!Array.isArray(catalog?.platforms) || catalog.platforms.length > 12 ||
      !Array.isArray(catalog.tools) || catalog.tools.length > 32) throw new Error('平台或工具定义无效');
  const encoded = new TextEncoder().encode(stableJSON([scope, catalog]));
  if (encoded.byteLength > 512 * 1024) throw new Error('工具配置超过 512 KiB');
  const validId = (value) => typeof value === 'string' && /^[a-z][a-z0-9_]{0,27}$/.test(value);
  const platforms = new Map();
  for (const platform of catalog.platforms) {
    if (!validId(platform.id) || platforms.has(platform.id)) throw new Error('平台标识无效或重复');
    const rules = connectionRules(platform);
    if (rules.origin === scope[0]) throw new Error('数据工具不能访问工作台自身的接口');
    platforms.set(platform.id, rules.origin);
  }
  const ids = new Set();
  for (const tool of catalog.tools) {
    const url = httpURL(tool.url);
    if (!validId(tool.id) || ids.has(tool.id) || !['GET', 'POST'].includes(tool.method) ||
        platforms.get(tool.platform_id) !== url.origin || containsCredentials(tool.body) ||
        catalog.platforms.some((platform) => platform.api_login && endpointMatches(platform.api_login.url, url.href))) {
      throw new Error('请检查业务工具的地址、标识和请求正文');
    }
    ids.add(tool.id);
  }
  return encoded;
}

async function savePrivateCatalog(scope, catalog) {
  if (!scope) return { pending: true };
  const encoded = validatePrivateCatalog(scope, catalog);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const key = privateCatalogKey(scope);
  const baseline = await privateCatalog(scope) ?? await configReady;
  const next = { platforms: catalog.platforms, tools: catalog.tools, fingerprint };
  await sessionStorageRequest('readwrite', (store) => store.put(next, key), 'catalogs');
  await Promise.all((baseline.platforms || []).filter((platform) => platform.api_login).map(async (previous) => {
    const replacement = catalog.platforms.find((platform) => platform.id === previous.id);
    const oldKey = await rememberedLoginKey(previous, scope);
    const newKey = replacement ? await rememberedLoginKey(replacement, scope) : null;
    if (oldKey !== newKey) await forgetLogin(oldKey).catch(() => {});
  }));
  return { saved: true };
}

async function remoteCatalog(scope, tabId) {
  const [origin, [tenantId, userId]] = scope;
  const tab = await currentWorkbenchTab(origin, tabId);
  if (!tab) throw new Error('请在 Chrome 中保留已登录的工作台标签页');
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: 'ISOLATED', func: requestWorkbenchCatalog, args: [origin],
  });
  if (result?.error) throw new Error(result.error);
  if (result?.account?.[0] !== tenantId || result.account?.[1] !== userId) {
    throw new Error('工作台账号已切换，请重新打开扩展配置页');
  }
  return { catalog: result.catalog, description: result.description, updatedAt: result.updated_at, revision: result.revision, nextVersion: result.next_version };
}

function privateToolContract(bundle) {
  if (!bundle) return null;
  return {
    revision: bundle.fingerprint,
    tools: bundle.tools.map(({ id, name, description, parameters }) => ({
      id, name, description,
      parameters: parameters.map((parameter) => typeof parameter === 'string' ? { name: parameter } : parameter),
    })),
  };
}

async function runRequest(platform, tool, arguments_, { preview = false, transform = true, windowId, scope = null, catalog = null } = {}) {
  const url = httpURL(tool.url);
  if (!['GET', 'POST'].includes(tool.method) || url.origin !== httpURL(platform.login_url, true).origin ||
      !Array.isArray(tool.dynamic_headers) || tool.dynamic_headers.some((name) => name !== 'x-client') ||
      Object.keys(tool.headers).some((name) => !['accept', 'accept-language', 'content-type'].includes(name))) {
    return { error: '工具定义无效' };
  }
  const bundle = await configReady;
  const loginEndpoints = [platform, ...(bundle.platforms || []), ...(catalog?.platforms || [])].map((item) => item.api_login?.url).filter(Boolean);
  if (loginEndpoints.some((endpoint) => endpointMatches(endpoint, url.href))) return { error: '登录接口不能作为业务工具执行' };
  if (!await chrome.permissions.contains(permission(url.origin))) return { error: '请在 Chrome 中授予此平台站点访问权限' };
  if (activePlatformConnections.has(url.origin)) return { error: '该平台正在连接，请稍后重试' };
  let session = await connectedSession(platform, scope);
  if (platform.api_login && !session.saved?.verified) {
    const restored = await restoreRememberedPlatform(platform, scope, windowId, session);
    if (restored?.status !== 'connected') {
      return { error: restored?.error || '请先在数据接口扩展的「平台接入」中连接此平台' };
    }
    session = await connectedSession(platform, scope);
    if (!session.saved?.verified) return { error: '平台会话已经变更，请重试' };
  }
  const bearer = session?.saved?.bearer;
  const tabId = bearer ? undefined : await platformRequestTab(platform, windowId);
  if (!tabId && !bearer) return { login: true, error: '请先在 Chrome 打开并登录目标平台' };
  if (containsCredentials(tool.body)) return { error: '固定正文不能包含凭据' };
  const request = applyRequestParameters(url, tool.parameters, arguments_, tool.method, tool.body);
  if (!request) return { error: '请求参数无效，请检查参数值和正文路径' };
  const result = await fetchPlatformJSON(tabId, {
    url: url.href, method: tool.method, headers: tool.headers, dynamic_headers: tool.dynamic_headers, body: request.body,
  }, url.origin, bearer);
  if (!result || result.error) {
    if (session.saved?.verified && result?.login) {
      const { [session.key]: current } = await chrome.storage.session.get(session.key);
      if (current?.verified === session.saved.verified && current?.bearer === bearer) {
        await clearPlatformSession(session.key);
      }
      return { error: result.error + '。请重试，或在数据接口扩展中重新连接。' };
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
  if (action?.action !== 'data_call') return { error: '数据工具任务无效' };
  const scope = [workbenchOrigin, action.account];
  // Reuse the same tenant/user scope used to verify a platform session.
  consentKey(workbenchOrigin, action.account, workbenchOrigin);
  const local = await privateCatalog(scope);
  const bundle = local ?? await configReady;
  if (action.catalog !== bundle.fingerprint) {
    throw new Error(local ? '本机工具配置已变更，请重新发送消息' : '数据工具版本已变更，请安装工作台发布的最新版');
  }
  const tool = bundle.tools.find((item) => item.id === action.tool_id);
  const platform = tool && bundle.platforms.find((item) => item.id === tool.platform_id);
  if (!platform) throw new Error('当前扩展没有此工具');
  const { origin } = httpURL(platform.login_url, true);
  if (origin === workbenchOrigin) throw new Error('数据工具不能访问工作台自身的接口');
  const { saved } = await connectedSession(platform, scope);
  if (!await chrome.permissions.contains(permission(origin))) {
    return { error: '请在数据接口扩展的「平台接入」中连接 ' + platform.name + '，并允许站点访问' };
  }
  if (!saved?.verified && !platform.api_login) {
    const key = consentKey(workbenchOrigin, action.account, origin);
    const { [key]: approved } = await chrome.storage.local.get(key);
    if (!approved || saved?.disconnected) {
      return { error: '请在数据接口扩展的「平台接入」中连接 ' + platform.name + ' 后重试' };
    }
  }
  if (activeCalls.has(origin)) return { error: '该平台正在处理另一项查询，请稍后重试' };
  activeCalls.add(origin);
  try {
    const result = await runRequest(platform, tool, action.arguments, { windowId, scope, catalog: bundle });
    return result.error ? { error: result.error } : result;
  } finally {
    activeCalls.delete(origin);
  }
}

function qualifyStudioConnection(scope, result) {
  if (result.status !== 'connected') return result;
  if (!scope) return { status: 'pending', error: '请先在已登录的工作台启用扩展，再回到这里连接。' };
  return result;
}

async function connectStudioPlatform(platform, scope, windowId, credentials, remember) {
  const login = httpURL(platform.login_url, true);
  if (typeof platform.id !== 'string' || !/^[a-z][a-z0-9_]{0,27}$/.test(platform.id)) throw new Error('平台标识无效');
  const { workbench: connected } = await chrome.storage.local.get('workbench');
  if (connected === login.origin) throw new Error('数据工具不能连接工作台自身的接口');
  if (activeCalls.has(login.origin)) return { error: '该平台有查询正在执行，请稍后重试' };
  return qualifyStudioConnection(scope, await connectPlatform(platform, scope, windowId, credentials, remember));
}

async function dispatch(message, sender) {
  if (sender.id !== chrome.runtime.id) return;
  if (sender.url === chrome.runtime.getURL('popup.html')) {
    if (message.type === 'prepare-enable') return prepareWorkbenchEnable(message.tabId, message.url);
    if (message.type === 'connect') return await finishWorkbenchIntent() ?? enableWorkbench(message.tabId, httpURL(message.url).origin);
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
      ['studio-request', 'studio-connect', 'studio-status', 'studio-forget-login', 'studio-save-catalog', 'studio-load-catalog', 'studio-remote-catalog', 'studio-import-catalog'].includes(message.type)) {
    const scope = await studioScope(sender.tab.id);
    if (message.type === 'studio-load-catalog') {
      const saved = await privateCatalog(scope);
      return { scopeKey: scope ? JSON.stringify(scope) : null,
        catalog: saved ? { platforms: saved.platforms, tools: saved.tools } : null };
    }
    if (message.type === 'studio-save-catalog') {
      if (!scope || message.scopeKey !== JSON.stringify(scope)) throw new Error('请登录当前工作台后重新读取本机配置');
      return savePrivateCatalog(scope, message.catalog);
    }
    if (['studio-remote-catalog', 'studio-import-catalog'].includes(message.type)) {
      if (!scope) throw new Error('请先登录工作台，并在工作台页面启用扩展');
      if (message.scopeKey !== JSON.stringify(scope)) throw new Error('工作台账号已切换，请重新打开扩展配置页');
      if (message.type === 'studio-import-catalog') {
        const remote = await remoteCatalog(scope, sender.tab.id);
        if (!remote.catalog) throw new Error('当前租户尚未发布工具配置');
        if (remote.revision !== message.revision) throw new Error('远程配置已更新，请重新打开导入弹窗');
        await savePrivateCatalog(scope, remote.catalog);
        return remote;
      }
      return remoteCatalog(scope, sender.tab.id);
    }
    if (message.type === 'studio-forget-login') {
      if (!scope) throw new Error('请先启用当前工作台');
      await forgetLogin(await rememberedLoginKey(message.platform, scope));
      return { cleared: true };
    }
    if (message.type === 'studio-status') {
      const rows = [];
      const platforms = message.platforms.slice(0, 12);
      for (let start = 0; start < platforms.length; start += 4) {
        const batch = await Promise.all(platforms.slice(start, start + 4).map(async (platform) => {
          try {
            const result = await (message.verify
              ? refreshPlatformVerification(platform, scope, sender.tab.windowId)
              : connectionStatus(platform, scope));
            return [platform.id, qualifyStudioConnection(scope, result)];
          } catch {
            return [platform.id, { status: 'unconfigured', error: '连接配置无效或检测未完成' }];
          }
        }));
        rows.push(...batch);
      }
      return { statuses: Object.fromEntries(rows) };
    }
    const { platform, tool, transform } = message;
    const login = httpURL(platform.login_url, true);
    if (typeof platform.id !== 'string' || !/^[a-z][a-z0-9_]{0,27}$/.test(platform.id)) throw new Error('平台标识无效');
    if (!await chrome.permissions.contains(permission(login.origin))) throw new Error('请允许扩展访问目标平台');
    if (message.type === 'studio-connect') {
      if (message.scopeKey !== undefined && message.scopeKey !== (scope ? JSON.stringify(scope) : null)) {
        throw new Error('工作台账号已切换，请重新读取本机配置');
      }
      if (message.catalog && scope) await savePrivateCatalog(scope, message.catalog);
      return connectStudioPlatform(platform, scope, sender.tab.windowId, message.credentials, message.remember);
    }
    if (!tool) {
      await openPlatformLogin(platform);
      return { opened: true };
    }
    if (JSON.stringify(tool).length > 40_000) throw new Error('请求定义过长');
    if (containsCredentials(tool.body)) throw new Error('接口测试正文不能包含密码或验证码');
    return runRequest(platform, tool, {}, { preview: true, transform, windowId: sender.tab.windowId, scope });
  }
  if (message.type === 'status') {
    if (!await workbench(sender, true)) return { connected: false };
    const bundle = await configReady;
    return { version: bundle.version, fingerprint: bundle.fingerprint ?? null,
      packageRevision: bundle.package_revision ?? null, privateCatalog: true };
  }
  const workbenchOrigin = await workbench(sender);
  if (message.type === 'catalog') {
    const account = await currentWorkbenchAccount(workbenchOrigin, sender.tab.id);
    return { catalog: account ? privateToolContract(await privateCatalog([workbenchOrigin, account])) : null };
  }
  if (message.type === 'execute') return execute(workbenchOrigin, message.action, sender.tab.windowId);

}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 'transform-data') return;
  void dispatch(message, sender).then(respond, (error) => respond({ error: error.message || '数据接口扩展操作失败' }));
  return true;
});

chrome.permissions.onAdded?.addListener((grant) => {
  void finishWorkbenchIntent(grant).catch(() => {});
});
