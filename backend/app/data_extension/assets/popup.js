const connect = document.querySelector('#connect');
const disconnect = document.querySelector('#disconnect');
const status = document.querySelector('#status');
let current;
let address;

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
