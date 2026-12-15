const activePlatformConnections = new Set();
const credentialField = /^[A-Za-z][A-Za-z0-9_.-]{0,48}$/;
const jsonPointer = /^(?:\/(?:[^/~\x00-\x1f]|~[01])*){1,12}$/;

function probeForPlatform(platform) {
  return platform.probe || (platform.probe_url && {
    url: platform.probe_url, method: 'GET', body: null, headers: {}, dynamic_headers: [],
  });
}

function endpointMatches(left, right) {
  const a = httpURL(left);
  const b = httpURL(right);
  return a.origin === b.origin && a.pathname === b.pathname;
}

function loginFields(api) {
  const fields = api.fields ?? [
    { name: api.username_field, required: true },
    { name: api.password_field, required: true },
    ...(api.code_field ? [{ name: api.code_field, required: false, one_time: true }] : []),
  ];
  return fields.map((field) => ({ ...field, one_time: field.one_time === true ||
    /(?:^|[_-])(?:otp|totp|mfa)(?:$|[_-])|code.?2fa|captcha|verification.?code|one.?time/i.test(field.name) }));
}

async function rememberedLoginKey(platform, scope) {
  if (!scope || !platform.api_login) return null;
  const api = platform.api_login;
  const signature = stableJSON([scope, platform.id, httpURL(api.url).href,
    loginFields(api).map(({ name, required, one_time }) => ({ name, required, one_time }))]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature));
  return 'login:' + Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function connectionRules(platform) {
  const origin = httpURL(platform.login_url, true).origin;
  const probe = probeForPlatform(platform);
  const api = platform.api_login;
  const success = platform.probe_success;
  const validPointer = (value) => typeof value === 'string' && value.length <= 160 && jsonPointer.test(value);
  if (probe && (httpURL(probe.url).origin !== origin || !['GET', 'POST'].includes(probe.method) ||
      !Array.isArray(probe.dynamic_headers) || probe.dynamic_headers.some((name) => name !== 'x-client') ||
      Object.keys(probe.headers || {}).some((name) => !['accept', 'accept-language', 'content-type'].includes(name)) ||
      containsCredentials(probe.body) || (probe.method === 'GET' && probe.body != null))) {
    throw new Error('登录验证接口定义无效');
  }
  if (success && (!probe || !validPointer(success.pointer) || sensitiveField.test(success.pointer) ||
      !['number', 'boolean', 'string'].includes(typeof success.value) ||
      (typeof success.value === 'string' && success.value.length > 200))) {
    throw new Error('请配置有效的验证返回路径和匹配值');
  }
  if (api) {
    const fields = loginFields(api).map(({ name }) => name);
    if (!probe || !success || httpURL(api.url).origin !== origin || endpointMatches(api.url, probe.url) ||
        fields.length < 1 || fields.length > 16 || new Set(fields).size !== fields.length || fields.some((field) => typeof field !== 'string' ||
          !credentialField.test(field) || prototypeField.test(field)) ||
        (api.token_pointer != null && !validPointer(api.token_pointer)) ||
        (api.dynamic_headers || []).some((name) => name !== 'x-client')) {
      throw new Error('登录接口和同源验证规则配置不完整');
    }
  }
  return { origin, probe, api, success };
}

function readJSONPointer(value, pointer) {
  for (const part of pointer.slice(1).split('/')) {
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
    if (prototypeField.test(key) || value == null || typeof value !== 'object' || !Object.hasOwn(value, key)) return;
    value = value[key];
  }
  return value;
}

function matchesProbe(data, expected) {
  if (expected) return readJSONPointer(data, expected.pointer) === expected.value;
  if (data === null || typeof data !== 'object' || data.success === false || data.ok === false) return false;
  if (!Object.hasOwn(data, 'code')) return true;
  return [0, 200, '0', '200', 'OK', 'SUCCESS'].includes(data.code);
}

function stableJSON(value) {
  return JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : item);
}

function platformDefinition(platform, rules = connectionRules(platform)) {
  const { api, probe, success } = rules;
  return {
    id: platform.id,
    login_url: httpURL(platform.login_url, true).href,
    api: api ? {
      url: httpURL(api.url).href,
      fields: loginFields(api).map(({ name, required }) => ({ name, required })),
      token: api.token_pointer || null, dynamic: api.dynamic_headers || [],
    } : null,
    probe: probe ? {
      ...probe, url: httpURL(probe.url).href, headers: probe.headers || {},
      body: probe.body ?? null, dynamic_headers: probe.dynamic_headers || [],
    } : null,
    success: success || null,
  };
}

async function sessionKey(platform, scope) {
  const config = stableJSON([scope, platformDefinition(platform)]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(config));
  return 'connect:' + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function studioScope(tabId) {
  const { workbench } = await chrome.storage.local.get('workbench');
  const account = await currentWorkbenchAccount(workbench, tabId);
  return account ? [workbench, account] : null;
}

const cookieOwner = (origin) => 'cookie-owner:' + origin;

async function connectedSession(platform, scope) {
  const key = await sessionKey(platform, scope);
  const { [key]: saved } = await chrome.storage.session.get(key);
  if (platform.api_login && !platform.api_login.token_pointer && saved?.verified) {
    const ownerKey = cookieOwner(httpURL(platform.login_url, true).origin);
    const { [ownerKey]: owner } = await chrome.storage.session.get(ownerKey);
    if (owner !== key) return { key };
  }
  return { key, saved };
}

async function connectionStatus(platform, scope) {
  const { origin, probe } = connectionRules(platform);
  if (!probe) return { status: 'unconfigured' };
  if (!await chrome.permissions.contains(permission(origin))) return { status: 'pending' };
  const { saved } = await connectedSession(platform, scope);
  const remembered = await hasRememberedLogin(await rememberedLoginKey(platform, scope)).catch(() => false);
  if (!saved?.verified) return { status: saved?.disconnected ? 'expired' : 'pending', remembered };
  return { status: 'connected', verified: saved.verified, remembered };
}

async function waitForPlatformTab(tabId, origin) {
  return new Promise((resolve) => {
    const finish = (ready) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
      resolve(ready);
    };
    const updated = (id, _change, tab) => {
      if (id === tabId && tab.status === 'complete') finish(sameOriginTab(tab, origin));
    };
    const removed = (id) => { if (id === tabId) finish(false); };
    const timer = setTimeout(() => finish(false), 6000);
    chrome.tabs.onUpdated.addListener(updated);
    chrome.tabs.onRemoved.addListener(removed);
    chrome.tabs.get(tabId).then((tab) => updated(tabId, {}, tab), () => finish(false));
  });
}

async function verifyPlatformTab(tabId, rules, bearer) {
  const reply = await fetchPlatformJSON(tabId, rules.probe, rules.origin, bearer).catch(() => null);
  if (!reply || !Object.hasOwn(reply, 'data')) return reply || { error: '未收到验证接口结果' };
  if (!matchesProbe(reply.data, rules.success)) {
    const message = '接口响应未达到配置的登录成功条件';
    if (!rules.success) return { error: message + '。请检查验证接口的业务状态。', login: true };
    const { pointer, value } = rules.success;
    const actual = readJSONPointer(reply.data, pointer);
    const typeName = (item) => item === null ? 'null' : Array.isArray(item) ? '数组' :
      ({ boolean: '布尔值', number: '数字', string: '字符串', object: '对象' })[typeof item];
    const expected = typeName(value) + (typeof value === 'string' ? '' : ' ' + String(value));
    let detail = '响应中没有 ' + pointer;
    if (actual !== undefined) {
      const type = typeName(actual);
      const actualValue = typeof actual === 'number' || typeof actual === 'boolean' ? ' ' + String(actual) : '';
      detail = pointer + ' 期望 ' + expected + '，实际为 ' + type + actualValue;
      if (typeof actual === 'string' && typeof value === 'string') detail = pointer + ' 的字符串与期望值不同';
    }
    return { error: message + '。' + detail + '。', login: true };
  }
  return { verified: Date.now() };
}

async function clearPlatformSession(key, manualOnly = false) {
  await chrome.storage.session.set({ [key]: { disconnected: true, manualOnly } });
}

async function restoreRememberedPlatform(platform, scope, windowId, session) {
  if (!scope || !platform.api_login || session.saved?.manualOnly) return null;
  const rememberKey = await rememberedLoginKey(platform, scope);
  if (!await hasRememberedLogin(rememberKey)) return null;
  if (session.saved?.retryAfter > Date.now()) {
    return { status: 'pending', remembered: true, error: '自动登录暂未完成，请稍后重试或在扩展中连接平台。' };
  }
  const result = await connectPlatform(platform, scope, windowId);
  if (result.status !== 'connected' && !result.needsOneTime) {
    const latest = (await chrome.storage.session.get(session.key))[session.key];
    if (!latest?.verified) {
      await chrome.storage.session.set({ [session.key]: { ...latest, retryAfter: Date.now() + 60_000 } });
    }
  }
  return result;
}

async function refreshPlatformVerification(platform, scope, windowId) {
  const rules = connectionRules(platform);
  const { origin, probe } = rules;
  if (!await chrome.permissions.contains(permission(origin))) {
    return { status: 'pending', error: '尚未授权访问此平台' };
  }
  if (activePlatformConnections.has(origin)) return connectionStatus(platform, scope);
  const session = await connectedSession(platform, scope);
  const { key, saved } = session;
  const remembered = await hasRememberedLogin(await rememberedLoginKey(platform, scope)).catch(() => false);
  if (!probe) {
    const address = httpURL(platform.login_url, true);
    address.hash = '';
    const result = await fetchPlatformJSON(undefined, {
      url: address.href, method: 'GET', body: null, headers: {}, dynamic_headers: [],
    }, origin);
    if (result?.unreachable) return { status: 'unreachable', remembered, error: result.error };
    return { status: 'unconfigured', remembered, error: '请配置登录验证接口' };
  }

  const tabId = saved?.bearer ? undefined : await platformRequestTab(platform, windowId);
  const canVerifySession = !!scope && (!!saved?.bearer || tabId != null) && (!platform.api_login || !!saved?.verified);
  const result = await verifyPlatformTab(canVerifySession ? tabId : undefined, rules, canVerifySession ? saved?.bearer : undefined);
  const current = (await chrome.storage.session.get(key))[key];
  if (current?.verified !== saved?.verified || activePlatformConnections.has(origin)) return connectionStatus(platform, scope);
  if (result.unreachable) return { status: 'unreachable', remembered, error: result.error };
  if (canVerifySession && result.verified) {
    await chrome.storage.session.set({ [key]: { ...saved, verified: result.verified } });
    return { status: 'connected', verified: result.verified, remembered };
  }
  if (canVerifySession && (result.login || result.forbidden)) {
    await clearPlatformSession(key, result.forbidden === true);
    return { status: 'expired', remembered, error: result.error };
  }
  return { status: 'pending', remembered, error: canVerifySession ? result.error : '请先连接此平台' };
}

async function connectPlatform(platform, scope, windowId, credentials, remember) {
  const rules = connectionRules(platform);
  const { api, probe, origin } = rules;
  if (!probe) return { status: 'unconfigured', error: '请先配置一个需要登录的验证接口' };
  if (!await chrome.permissions.contains(permission(origin))) throw new Error('请允许扩展访问目标平台');
  if (activePlatformConnections.has(origin)) return { error: '该平台正在连接，请稍后再试' };
  activePlatformConnections.add(origin);
  try {
    const { key, saved } = await connectedSession(platform, scope);
    const rememberKey = await rememberedLoginKey(platform, scope);
    const stored = api && await recallLogin(rememberKey).catch(() => null);
    let bearer = saved?.bearer;
    let tabId = api?.token_pointer ? undefined : await platformRequestTab(platform, windowId);
    if (!tabId && !api?.token_pointer) {
      const opened = await openPlatformLogin(platform, !api);
      if (!api || !await waitForPlatformTab(opened, origin)) {
        return { status: 'pending', opened: true, remembered: !!stored,
          error: api ? '目标站点的后台页面尚未就绪，请稍后重试。需要人工验证时可点打开登录页。' : '请在目标网页完成登录，再回到扩展验证' };
      }
      tabId = opened;
    }

    let checked;
    let loginInput;
    if (!credentials && (!api?.token_pointer || bearer)) checked = await verifyPlatformTab(tabId, rules, bearer);
    // Saved fields are used only for the scoped platform, and never to retry a rejected verification.
    if (api && (credentials || (!checked?.verified && (!checked || checked.login) && stored))) {
      const fields = loginFields(api);
      loginInput = { ...(stored || {}), ...(credentials || {}) };
      const missing = fields.filter(({ name, required }) => required && !String(loginInput[name] ?? '').trim());
      if (missing.some(({ one_time }) => one_time)) {
        await clearPlatformSession(key);
        return { status: 'pending', remembered: !!stored, needsOneTime: !!stored,
          error: '请填写本次登录所需的一次性验证码。' };
      }
      const body = Object.fromEntries(fields.map(({ name }) => {
        const value = Object.hasOwn(loginInput, name) ? loginInput[name] : '';
        if (typeof value !== 'string' || value.length > 1024) throw new Error('请填写有效的登录字段');
        return [name, value];
      }));
      if (missing.length) return { status: 'pending', remembered: !!stored, error: '请填写必填登录字段' };
      const login = await fetchPlatformJSON(tabId, {
        url: api.url, method: 'POST', headers: {}, body, dynamic_headers: api.dynamic_headers || [],
        cookieLogin: !api.token_pointer,
      }, origin).catch(() => null);
      if (!login || !Object.hasOwn(login, 'data') || (!api.token_pointer && login.data !== null && !matchesProbe(login.data))) {
        if (checked?.login) await clearPlatformSession(key);
        return { status: 'pending', remembered: !!stored,
          error: login?.error || '登录接口未建立会话，请检查登录字段并重试。' };
      }
      if (api.token_pointer) {
        bearer = readJSONPointer(login.data, api.token_pointer);
        if (typeof bearer !== 'string' || bearer.length > 8192 || !/^[A-Za-z0-9._~+\/-]+=*$/.test(bearer)) {
          return { status: 'pending', remembered: !!stored, error: '登录响应未返回可用的 Bearer，请检查令牌路径' };
        }
      }
      loginInput = body;
      checked = await verifyPlatformTab(tabId, rules, bearer);
    }
    if (!checked?.verified) {
      if (checked?.login || checked?.forbidden) await clearPlatformSession(key, checked.forbidden === true);
      if (!api && checked?.login) {
        await openPlatformLogin(platform);
        return { status: 'pending', opened: true, error: '请在目标网页完成登录，再回到扩展验证。' };
      }
      return { status: checked?.login || checked?.forbidden ? 'expired' : 'pending', remembered: !!stored,
        error: checked?.error || '请在扩展中输入个人账号并连接' };
    }
    const verified = checked.verified;
    await chrome.storage.session.set({
      [key]: { verified, ...(bearer ? { bearer } : {}) },
      ...(api && !api.token_pointer ? { [cookieOwner(origin)]: key } : {}),
    });
    let remembered = !!stored;
    let notice;
    if (rememberKey && credentials && remember === false) {
      try { await forgetLogin(rememberKey); remembered = false; }
      catch { notice = '浏览器未能移除保存的登录信息。'; }
    } else if (rememberKey && loginInput && credentials && remember === true) {
      const fields = Object.fromEntries(loginFields(api).filter(({ one_time }) => !one_time)
        .map(({ name }) => [name, loginInput[name]]));
      try { await rememberLogin(rememberKey, fields); remembered = true; }
      catch { notice = '已连接，但浏览器未能保存登录信息。'; }
    }
    return { status: 'connected', verified, remembered, ...(notice ? { notice } : {}) };
  } finally {
    activePlatformConnections.delete(origin);
  }
}
