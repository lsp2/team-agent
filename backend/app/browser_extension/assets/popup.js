const status = document.querySelector('#status');
const connect = document.querySelector('#workbench');
const disconnect = document.querySelector('#disconnect');
let currentTab;
connect.disabled = true;
chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  currentTab = tab;
  connect.disabled = !tab?.url || tab.incognito;
}, () => { status.textContent = '无法读取当前标签页'; });

connect.addEventListener('click', async () => {
  status.textContent = '';
  connect.disabled = true;
  try {
    const url = new URL(currentTab.url);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('请在工作台页面连接');
    if (!await chrome.permissions.request({ origins: ['http://*/*', 'https://*/*'] })) {
      throw new Error('请允许扩展访问网页以完成连接');
    }
    const result = await chrome.runtime.sendMessage({ type: 'set-workbench', tabId: currentTab.id, origin: url.origin });
    if (!result || result.error) throw new Error(result?.error || '扩展未响应');
    status.textContent = '工作台已连接，可操作同一窗口中的网页。';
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
    status.textContent = '已断开连接并撤销网页访问权限。';
  } catch (error) {
    status.textContent = error.message;
  }
});
