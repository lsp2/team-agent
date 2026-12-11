const connect = document.querySelector('#connect');
const loginAll = document.querySelector('#login-all');
const disconnect = document.querySelector('#disconnect');
const status = document.querySelector('#status');
let current;
let address;
let loginOptions;
const installedCatalog = fetch(chrome.runtime.getURL('tools.json')).then((response) => response.json()).catch(() => null);

async function savedPlatforms() {
  const catalog = await installedCatalog;
  if (!catalog) return [];
  const prefix = 'data-extension-draft:1.0.';
  const patch = Number(catalog.version.split('.')[2]);
  try {
    let saved = localStorage.getItem(prefix + patch);
    if (!saved && catalog.starter) {
      const earlier = Object.keys(localStorage).filter((key) => key.startsWith(prefix))
        .map((key) => Number(key.slice(prefix.length)))
        .filter((number) => Number.isInteger(number) && number >= 0 && number < patch)
        .sort((left, right) => right - left)[0];
      if (earlier != null) saved = localStorage.getItem(prefix + earlier);
    }
    const platforms = JSON.parse(saved || 'null')?.platforms;
    return Array.isArray(platforms) ? platforms.slice(0, 12).map(({ id, login_url, probe, probe_url, api_login, probe_success }) => ({ id, login_url, probe, probe_url, api_login, probe_success })) : [];
  } catch {
    return [];
  }
}

function showConnection(result) {
  if (result?.connected) {
    status.textContent = result.fingerprint ? '已连接当前工作台。' : '已连接当前工作台，请安装工作台发布的版本以使用业务工具。';
  } else {
    status.textContent = result?.error || '当前工作台未连接。';
  }
}

chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
  current = tab;
  address = tab?.url && new URL(tab.url);
  const supported = address && ['http:', 'https:'].includes(address.protocol) && !tab.incognito;
  if (!supported) {
    status.textContent = '请先打开工作台标签页。';
    return;
  }
  try {
    showConnection(await chrome.runtime.sendMessage({ type: 'popup-workbench-status', tabId: tab.id }));
  } finally {
    connect.disabled = false;
  }
}).catch(() => { status.textContent = '无法检查当前标签页的连接。'; });

connect.addEventListener('click', async () => {
  status.textContent = '';
  connect.disabled = true;
  try {
    const allowed = await chrome.permissions.request({ origins: [address.protocol + '//' + address.hostname + '/*'] });
    if (!allowed) throw new Error('请允许工作台站点访问');
    const result = await chrome.runtime.sendMessage({ type: 'connect', url: address.origin, tabId: current.id });
    if (!result?.connected) throw new Error(result?.error || '扩展未响应');
    showConnection(result);
    await refreshLoginOptions();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    connect.disabled = false;
  }
});

async function refreshLoginOptions() {
  loginAll.disabled = true;
  const drafts = await savedPlatforms();
  const result = await chrome.runtime.sendMessage({ type: 'login-options', drafts }).catch(() => null);
  loginOptions = result && { ...result, drafts };
  loginAll.disabled = !result;
  loginAll.title = result?.count ? '打开已保存和已发布平台的登录页' : '暂无可登录的平台';
}

void refreshLoginOptions();

loginAll.addEventListener('click', async () => {
  if (!loginOptions?.count) {
    status.textContent = '暂无已保存或已发布的平台。';
    return;
  }
  loginAll.disabled = true;
  status.textContent = '正在打开各平台…';
  try {
    const allowed = await chrome.permissions.request({ origins: loginOptions.origins });
    if (!allowed) throw new Error('请允许访问目标平台');
    const result = await chrome.runtime.sendMessage({
      type: 'login-all', tabId: current?.id, windowId: current?.windowId, drafts: loginOptions.drafts,
    });
    if (!result || result.error) throw new Error(result?.error || '扩展未响应');
    if (result.interactive) {
      const address = chrome.runtime.getURL('studio/extension-studio.html');
      const tabs = await chrome.tabs.query({ currentWindow: true });
      const existing = tabs.find((tab) => tab.url?.split('#')[0] === address);
      if (existing) await chrome.tabs.update(existing.id, { active: true, url: address + '#platforms/connect-all' });
      else await chrome.tabs.create({ url: address + '#platforms/connect-all' });
    }
    const summary = ['已验证 ' + result.verified + ' 个', '待完成登录或确认 ' + result.pending + ' 个'];
    if (result.failed) summary.push('无法打开 ' + result.failed + ' 个');
    if (result.drafts) summary.push('已保存平台 ' + result.drafts + ' 个');
    status.textContent = summary.join(' · ') + (result.published && !result.connected
      ? '。登录并连接工作台后，可再次一键登录以启用已发布工具。' : '。');
  } catch (error) {
    status.textContent = error.message;
  } finally {
    await refreshLoginOptions();
  }
});

disconnect.addEventListener('click', async () => {
  status.textContent = '';
  try {
    const result = await chrome.runtime.sendMessage({ type: 'disconnect' });
    if (!result || result.error) throw new Error(result?.error || '扩展未响应');
    status.textContent = '已断开工作台连接。';
    await refreshLoginOptions();
  } catch (error) {
    status.textContent = error.message;
  }
});
