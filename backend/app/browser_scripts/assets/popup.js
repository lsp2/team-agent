const status = document.querySelector('#status');
const enable = document.querySelector('#enable');
const disconnect = document.querySelector('#disconnect');
let tab;
let url;

function show(result) {
  status.textContent = result?.error || (result?.connected ? '已连接当前工作台' : '当前工作台未连接');
}

void chrome.tabs.query({ active: true, currentWindow: true }).then(async ([current]) => {
  if (!current?.url || current.incognito || !/^https?:/.test(current.url)) {
    status.textContent = '请先打开工作台标签页';
    return;
  }
  tab = current;
  url = new URL(tab.url);
  enable.disabled = false;
  show(await chrome.runtime.sendMessage({ type: 'status', origin: url.origin }));
}).catch(() => { status.textContent = '无法检查工作台'; });

enable.addEventListener('click', async () => {
  enable.disabled = true;
  try {
    const intent = chrome.runtime.sendMessage({ type: 'prepare', origin: url.origin, tabId: tab.id });
    const allowed = await chrome.permissions.request({ origins: [url.protocol + '//' + url.hostname + '/*'] });
    if (!allowed) throw new Error('请允许访问工作台');
    await intent;
    show(await chrome.runtime.sendMessage({ type: 'enable', origin: url.origin }));
  } catch (error) {
    show({ error: error.message });
  } finally {
    enable.disabled = false;
  }
});
disconnect.addEventListener('click', async () => show(await chrome.runtime.sendMessage({ type: 'disconnect' })));
