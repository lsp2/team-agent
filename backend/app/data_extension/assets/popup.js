const connect = document.querySelector('#connect');
const loginAll = document.querySelector('#login-all');
const disconnect = document.querySelector('#disconnect');
const status = document.querySelector('#status');
let current;
let address;
let loginOptions;

chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  current = tab;
  address = tab?.url && new URL(tab.url);
  connect.disabled = !address || !['http:', 'https:'].includes(address.protocol) || tab.incognito;
}).catch(() => { status.textContent = '无法读取当前标签页'; });

chrome.storage.local.get('workbench').then(({ workbench }) => {
  if (workbench) status.textContent = '工作台已连接。';
}).catch(() => {});

connect.addEventListener('click', async () => {
  status.textContent = '';
  connect.disabled = true;
  try {
    const allowed = await chrome.permissions.request({ origins: [address.protocol + '//' + address.hostname + '/*'] });
    if (!allowed) throw new Error('请允许工作台站点访问');
    const result = await chrome.runtime.sendMessage({ type: 'connect', url: address.origin, tabId: current.id });
    if (!result?.connected) throw new Error(result?.error || '扩展未响应');
    status.textContent = '工作台已连接。';
    await refreshLoginOptions();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    connect.disabled = false;
  }
});

async function refreshLoginOptions() {
  loginAll.disabled = true;
  const result = await chrome.runtime.sendMessage({ type: 'login-options' }).catch(() => null);
  loginOptions = result;
  loginAll.disabled = !result;
  loginAll.title = result?.count ? '打开已发布平台的登录页' : '当前版本没有已发布的平台';
}

void refreshLoginOptions();

loginAll.addEventListener('click', async () => {
  if (!loginOptions?.count) {
    status.textContent = '当前版本暂无已发布的平台。';
    return;
  }
  loginAll.disabled = true;
  status.textContent = '正在打开各平台…';
  try {
    const allowed = await chrome.permissions.request({ origins: loginOptions.origins });
    if (!allowed) throw new Error('请允许访问目标平台');
    const result = await chrome.runtime.sendMessage({ type: 'login-all', tabId: current?.id });
    if (!result || result.error) throw new Error(result?.error || '扩展未响应');
    const summary = ['已验证 ' + result.verified + ' 个', '待完成登录或确认 ' + result.pending + ' 个'];
    if (result.failed) summary.push('无法打开 ' + result.failed + ' 个');
    status.textContent = summary.join(' · ') + (result.connected ? '。' : '。请先登录并连接工作台，随后再次点击一键登录。');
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
