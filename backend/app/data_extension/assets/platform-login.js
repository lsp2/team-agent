const openingLogins = new Map();

function permission(origin) {
  const { protocol, hostname } = new URL(origin);
  return { origins: [protocol + '//' + hostname + '/*'] };
}

function consentKey(workbench, account, origin) {
  if (!Array.isArray(account) || account.length !== 2 ||
      account.some((part) => typeof part !== 'string' || !part || part.length > 64)) {
    throw new Error('数据接口调用缺少工作台账号信息');
  }
  return 'consent:' + JSON.stringify([workbench, account, origin]);
}

function tabKey(platform, login) {
  return 'tab:' + platform.id + ':' + login.origin;
}

function sameOriginTab(tab, origin) {
  return !!tab && !tab.incognito && tab.url && new URL(tab.url).origin === origin;
}

async function managedPlatformTab(platform, login) {
  const key = tabKey(platform, login);
  const { [key]: entry } = await chrome.storage.session.get(key);
  if (!entry) {
    const legacyKey = 'tab:' + login.origin;
    const { [legacyKey]: id } = await chrome.storage.session.get(legacyKey);
    const tab = id && await chrome.tabs.get(id).catch(() => null);
    return sameOriginTab(tab, login.origin) ? { tab, owned: false } : null;
  }
  const tab = await chrome.tabs.get(entry.id).catch(() => null);
  return tab?.incognito || !tab ? null : { tab, owned: entry.owned, openedAt: entry.openedAt };
}

async function openPlatformLogin(platform, active = true) {
  const login = httpURL(platform.login_url, true);
  const key = tabKey(platform, login);
  let opening = openingLogins.get(key);
  if (!opening) {
    opening = (async () => {
      const previous = await managedPlatformTab(platform, login);
      const tab = previous?.tab;
      const stillLoggingIn = previous?.owned && Date.now() - previous.openedAt < 120_000 &&
        (tab.status === 'loading' || !sameOriginTab(tab, login.origin));
      if (tab?.url === login.href || tab?.pendingUrl === login.href || stillLoggingIn) return tab.id;
      const created = await chrome.tabs.create({ url: login.href, active: false });
      await chrome.storage.session.set({ [key]: { id: created.id, owned: true, openedAt: Date.now() } });
      return created.id;
    })().finally(() => openingLogins.delete(key));
    openingLogins.set(key, opening);
  }
  const id = await opening;
  if (active) await chrome.tabs.update(id, { active: true });
  return id;
}

async function fetchPlatformJSON(tabId, plan, expectedOrigin, bearer = null) {
  if (tabId == null) return requestJSON(plan, expectedOrigin, bearer, true);
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId }, world: 'ISOLATED', func: requestJSON,
    args: [plan, expectedOrigin, bearer],
  });
  return result;
}

/* Chrome serializes this function when executing it in the workbench tab. */
async function readWorkbenchAccount(expectedOrigin) {
  if (location.origin !== expectedOrigin) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch('/api/v1/auth/me', {
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
    });
    if (!response.ok) return null;
    const { tenant_id, user_id, permissions } = await response.json();
    if (!permissions?.includes('agents.read') && !permissions?.includes('*')) return null;
    return [tenant_id, user_id];
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function currentWorkbenchTab(origin, currentTabId) {
  if (!origin || !await chrome.permissions.contains(permission(origin))) return null;
  const tabs = (await chrome.tabs.query({ url: permission(origin).origins })).filter((tab) => sameOriginTab(tab, origin));
  return tabs.find((tab) => tab.id === currentTabId) ?? tabs.find((tab) => tab.active) ?? tabs[0];
}

async function currentWorkbenchAccount(origin, currentTabId) {
  const workbench = await currentWorkbenchTab(origin, currentTabId);
  if (!workbench) return null;
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId: workbench.id }, world: 'ISOLATED', func: readWorkbenchAccount, args: [origin],
  }).catch(() => []);
  return Array.isArray(result) && result.length === 2 &&
    result.every((part) => typeof part === 'string' && part.length && part.length <= 64) ? result : null;
}

/* Executed in the isolated world of the already enabled workbench tab. */
async function requestWorkbenchCatalog(origin, update) {
  if (location.origin !== origin) return { error: '工作台页面已更改' };
  const path = '/api/v1/connectors/data-extension/catalog.json';
  const options = { credentials: 'same-origin', cache: 'no-store', redirect: 'error' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(path + (update ? '?' + new URLSearchParams(update.query) : ''), {
      ...options, signal: controller.signal,
      ...(update ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(update.catalog) } : {}),
    });
    const data = await response.json();
    return response.ok ? data : { error: typeof data.detail === 'string' ? data.detail : '无法访问远程配置' };
  } catch {
    return { error: '无法读取工作台配置，请检查工作台与版本' };
  } finally {
    clearTimeout(timer);
  }
}

async function requestBrowserScriptDraft(origin, task) {
  if (location.origin !== origin) return { error: '工作台页面已更改' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const response = await fetch('/api/v1/connectors/data-extension/script-draft', {
      method: 'POST', credentials: 'same-origin', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ task }),
    });
    const data = await response.json();
    return response.ok ? data : { error: typeof data.detail === 'string' ? data.detail : '无法生成脚本工具草稿' };
  } catch {
    return { error: '脚本工具草稿模型暂时未响应' };
  } finally {
    clearTimeout(timer);
  }
}

function loginTargets(platforms, drafts, workbench) {
  const targets = platforms
    .filter((platform) => httpURL(platform.login_url, true).origin !== workbench)
    .map((platform) => ({ platform, published: true }));
  const seen = new Set(targets.map(({ platform }) => httpURL(platform.login_url, true).href));
  if (!Array.isArray(drafts)) return targets;
  for (const draft of drafts.slice(0, 12)) {
    if (typeof draft?.id !== 'string' || typeof draft.login_url !== 'string' || draft.login_url.length > 2048 ||
        !/^[a-z][a-z0-9_]{0,27}$/.test(draft.id)) continue;
    let login;
    try { login = httpURL(draft.login_url, true); } catch { continue; }
    if (login.origin === workbench || seen.has(login.href)) continue;
    seen.add(login.href);
    targets.push({ platform: { ...draft, login_url: login.href }, published: false });
  }
  return targets;
}

function loginPermissions(platforms) {
  return [...new Set(platforms.map((platform) => permission(httpURL(platform.login_url, true).origin).origins[0]))];
}

async function readyPlatformTabs(origin) {
  return (await chrome.tabs.query({ url: permission(origin).origins }))
    .filter((tab) => sameOriginTab(tab, origin) && tab.status !== 'loading');
}

async function pickPlatformPage(login, windowId, managed) {
  const tabs = await readyPlatformTabs(login.origin);
  const local = tabs.filter((tab) => windowId != null && tab.windowId === windowId && tab.url !== login.href);
  const tracked = sameOriginTab(managed?.tab, login.origin) && managed.tab.status !== 'loading' ? managed.tab : null;
  return local.find((tab) => tab.active) ?? local[0] ??
    (tracked?.url !== login.href ? tracked : null) ??
    tabs.find((tab) => tab.url !== login.href) ?? tracked ?? tabs[0];
}

async function platformRequestTab(platform, windowId) {
  const login = httpURL(platform.login_url, true);
  const managed = await managedPlatformTab(platform, login);
  const tab = await pickPlatformPage(login, windowId, managed);
  return tab?.id;
}

async function preparePlatformLogin({ platform, published }, windowId, scope) {
  if (platform.api_login) {
    const { origin } = connectionRules(platform);
    if (!await chrome.permissions.contains(permission(origin))) return { status: 'failed', origin, published };
    const { saved } = await connectedSession(platform, scope);
    if (!saved?.verified) return { status: 'pending', origin, published, interactive: true };
    const reply = await connectPlatform(platform, scope, windowId);
    return { status: reply.status === 'connected' ? 'verified' : 'pending', origin, published, interactive: reply.status !== 'connected' };
  }
  const login = httpURL(platform.login_url, true);
  const origin = login.origin;
  if (!await chrome.permissions.contains(permission(origin))) return { status: 'failed', origin, published };
  const managed = await managedPlatformTab(platform, login);
  const candidate = await pickPlatformPage(login, windowId, managed);
  const probe = platform.probe || (platform.probe_url && {
    url: platform.probe_url, method: 'GET', body: null, headers: {}, dynamic_headers: [],
  });
  let verified = false;
  if (candidate && probe && httpURL(probe.url).origin === origin) {
    const result = await fetchPlatformJSON(candidate.id, probe, origin).catch(() => null);
    verified = !!result && Object.hasOwn(result, 'data') &&
      matchesProbe(result.data, platform.probe_success);
  }
  const known = candidate && (candidate.id === managed?.tab.id || candidate.url === login.href);
  if (candidate && (verified || !probe && (known || !published))) {
    const owned = candidate.id === managed?.tab.id && managed.owned;
    await chrome.storage.session.set({
      [tabKey(platform, login)]: { id: candidate.id, owned, openedAt: owned ? managed.openedAt ?? 0 : 0 },
    });
  } else {
    await openPlatformLogin(platform, false);
  }
  if (verified) {
    const key = await sessionKey(platform, scope);
    await chrome.storage.session.set({ [key]: { verified: Date.now() } });
  }
  return { status: verified ? 'verified' : 'pending', origin, published };
}

async function loginPublishedPlatforms(platforms, workbench, currentTabId, drafts = [], windowId) {
  const targets = loginTargets(platforms, drafts, workbench);
  const published = targets.filter((target) => target.published).length;
  const account = workbench ? await currentWorkbenchAccount(workbench, currentTabId) : null;
  const scope = account ? [workbench, account] : null;
  const outcomes = await Promise.allSettled(targets.map((target) => preparePlatformLogin(target, windowId, scope)));
  const counts = { verified: 0, pending: 0, failed: 0, connected: !!account, published, drafts: targets.length - published };
  const approvals = {};
  for (const outcome of outcomes) {
    if (outcome.status === 'rejected') { counts.failed++; continue; }
    const { status, origin, published, interactive } = outcome.value;
    counts[status]++;
    if (interactive) counts.interactive = (counts.interactive || 0) + 1;
    if (account && published && status !== 'failed' && !interactive) approvals[consentKey(workbench, account, origin)] = true;
  }
  if (Object.keys(approvals).length) await chrome.storage.local.set(approvals);
  return counts;
}
