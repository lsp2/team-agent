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

async function platformTab(platform) {
  const login = httpURL(platform.login_url, true);
  const managed = await managedPlatformTab(platform, login);
  return sameOriginTab(managed?.tab, login.origin) && managed.tab.status !== 'loading' ? managed.tab.id : null;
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

async function fetchPlatformJSON(tabId, plan, expectedOrigin) {
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId }, world: 'ISOLATED', func: requestJSON,
    args: [plan, expectedOrigin],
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

async function currentWorkbenchAccount(origin, currentTabId) {
  if (!origin || !await chrome.permissions.contains(permission(origin))) return null;
  const tabs = (await chrome.tabs.query({ url: permission(origin).origins })).filter((tab) => sameOriginTab(tab, origin));
  const workbench = tabs.find((tab) => tab.id === currentTabId) ?? tabs.find((tab) => tab.active) ?? tabs[0];
  if (!workbench) return null;
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId: workbench.id }, world: 'ISOLATED', func: readWorkbenchAccount, args: [origin],
  }).catch(() => []);
  return Array.isArray(result) && result.length === 2 &&
    result.every((part) => typeof part === 'string' && part.length && part.length <= 64) ? result : null;
}

function publishedLoginPlatforms(platforms, workbench) {
  return platforms.filter((platform) => httpURL(platform.login_url, true).origin !== workbench);
}

function loginPermissions(platforms) {
  return [...new Set(platforms.map((platform) => permission(httpURL(platform.login_url, true).origin).origins[0]))];
}

async function preparePlatformLogin(platform) {
  const login = httpURL(platform.login_url, true);
  const origin = login.origin;
  if (!await chrome.permissions.contains(permission(origin))) return { status: 'failed', origin };
  const managed = await managedPlatformTab(platform, login);
  const tabs = (await chrome.tabs.query({ url: permission(origin).origins }))
    .filter((tab) => sameOriginTab(tab, origin) && tab.status !== 'loading');
  const tracked = sameOriginTab(managed?.tab, origin) ? managed.tab : null;
  const candidate = tracked ?? tabs.find((tab) => tab.url === login.href) ?? tabs[0];
  const probe = platform.probe || (platform.probe_url && {
    url: platform.probe_url, method: 'GET', body: null, headers: {}, dynamic_headers: [],
  });
  if (candidate && candidate.status !== 'loading' && !probe && (tracked || candidate.url === login.href)) {
    await chrome.storage.session.set({
      [tabKey(platform, login)]: { id: candidate.id, owned: managed?.tab.id === candidate.id && managed.owned, openedAt: managed?.openedAt ?? 0 },
    });
    return { status: 'pending', origin };
  }
  if (candidate && candidate.status !== 'loading' && probe && httpURL(probe.url).origin === origin) {
    const result = await fetchPlatformJSON(candidate.id, probe, origin).catch(() => null);
    if (result && Object.hasOwn(result, 'data')) {
      await chrome.storage.session.set({
        [tabKey(platform, login)]: { id: candidate.id, owned: managed?.tab.id === candidate.id && managed.owned, openedAt: managed?.openedAt ?? 0 },
      });
      return { status: 'verified', origin };
    }
  }
  await openPlatformLogin(platform, false);
  return { status: 'pending', origin };
}

async function loginPublishedPlatforms(platforms, workbench, currentTabId) {
  const targets = publishedLoginPlatforms(platforms, workbench);
  const [account, outcomes] = await Promise.all([
    currentWorkbenchAccount(workbench, currentTabId),
    Promise.allSettled(targets.map(preparePlatformLogin)),
  ]);
  const counts = { verified: 0, pending: 0, failed: 0, connected: !!account };
  const approvals = {};
  for (const outcome of outcomes) {
    if (outcome.status === 'rejected') { counts.failed++; continue; }
    const { status, origin } = outcome.value;
    counts[status]++;
    if (account && status !== 'failed') approvals[consentKey(workbench, account, origin)] = true;
  }
  if (Object.keys(approvals).length) await chrome.storage.local.set(approvals);
  return counts;
}
