const connect = document.querySelector('#connect');
const disconnect = document.querySelector('#disconnect');
const status = document.querySelector('#status');
let current;
let address;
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
    // Record intent before the native permissions dialog can close this popup.
    const intent = chrome.runtime.sendMessage({ type: 'prepare-enable', url: address.origin, tabId: current.id }).catch(() => null);
    const allowed = await chrome.permissions.request({ origins: [address.protocol + '//' + address.hostname + '/*'] });
    if (!allowed) throw new Error('请允许工作台站点访问');
    const prepared = await intent;
    const result = prepared?.connected ? prepared :
      await chrome.runtime.sendMessage({ type: 'connect', url: address.origin, tabId: current.id });
    if (!result?.connected) throw new Error(result?.error || '扩展未响应');
    showConnection(result);
  } catch (error) {
    status.textContent = error.message;
  } finally {
    connect.disabled = false;
  }
});

disconnect.addEventListener('click', async () => {
  status.textContent = '';
  try {
    const result = await chrome.runtime.sendMessage({ type: 'disconnect' });
    if (!result || result.error) throw new Error(result?.error || '扩展未响应');
    status.textContent = '已断开工作台连接。';
  } catch (error) {
    status.textContent = error.message;
  }
});
