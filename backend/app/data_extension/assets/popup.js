const connect = document.querySelector('#connect');
const status = document.querySelector('#status');
let current;
let address;
let enabled = false;
let busy = false;
function render() {
  connect.textContent = enabled ? '停用扩展' : '在当前页启用扩展';
  connect.classList.toggle('secondary', enabled);
  connect.disabled = busy || (!enabled && (!address || !['http:', 'https:'].includes(address.protocol) || current?.incognito));
}
function showConnection(result) {
  if (result?.connected) {
    status.textContent = result.fingerprint ? '已连接当前工作台。' : '已连接当前工作台，请安装工作台发布的版本以使用业务工具。';
  } else {
    status.textContent = result?.error || '当前工作台未连接。';
  }
}

async function initialize() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  current = tab;
  address = tab?.url ? new URL(tab.url) : null;
  const { workbench } = await chrome.storage.local.get('workbench');
  enabled = Boolean(workbench);
  status.textContent = enabled ? '工作台已启用，可调用已配置的数据接口工具。' : '在工作台页面启用后，智能体即可调用数据接口。';
  render();
}
void initialize().catch(() => { status.textContent = '无法读取扩展状态，请重新打开菜单。'; });

connect.addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  render();
  status.textContent = enabled ? '正在停用…' : '正在启用…';
  try {
    if (enabled) {
      const result = await chrome.runtime.sendMessage({ type: 'disconnect' });
      if (!result || result.error) throw new Error(result?.error || '扩展未响应');
      enabled = false;
      status.textContent = '扩展已停用，工具配置仍保留。';
      return;
    }
    // Record intent before the native permissions dialog can close this popup.
    const intent = chrome.runtime.sendMessage({ type: 'prepare-enable', url: address.origin, tabId: current.id }).catch(() => null);
    const allowed = await chrome.permissions.request({ origins: [address.protocol + '//' + address.hostname + '/*'] });
    if (!allowed) throw new Error('请允许工作台站点访问');
    const prepared = await intent;
    const result = prepared?.connected ? prepared :
      await chrome.runtime.sendMessage({ type: 'connect', url: address.origin, tabId: current.id });
    if (!result?.connected) throw new Error(result?.error || '扩展未响应');
    enabled = true;
    showConnection(result);
  } catch (error) {
    status.textContent = error.message;
  } finally {
    busy = false;
    render();
  }
});
