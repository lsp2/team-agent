const status = document.querySelector('#status');
let currentTab;
const actions = [...document.querySelectorAll('button')];
actions.forEach(button => { button.disabled = true; });
chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  currentTab = tab;
  actions.forEach(button => { button.disabled = false; });
}, () => { status.textContent = '无法读取当前标签页'; });
function bind(id, type) {
  document.querySelector('#' + id).addEventListener('click', async () => {
    status.textContent = '';
    try {
      const url = new URL(currentTab.url);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('请选择 HTTP 或 HTTPS 网页');
      if (type === 'set-workbench') {
        const pattern = url.protocol + '//' + url.hostname + '/*';
        if (!await chrome.permissions.request({ origins: [pattern] })) throw new Error('尚未授予工作台连接权限');
      }
      const result = await chrome.runtime.sendMessage({ type, tabId: currentTab.id, origin: url.origin });
      if (!result || result.error) throw new Error(result?.error || '扩展未响应');
      status.textContent = { 'set-workbench': '工作台已连接，请返回工作台刷新状态。', allow: '此标签页已授权。', revoke: '此标签页已撤销授权。' }[type];
    } catch (error) {
      status.textContent = error.message;
    }
  });
}
bind('workbench', 'set-workbench');
bind('allow', 'allow');
bind('revoke', 'revoke');
