const toggle = document.getElementById('toggle');
const state = document.getElementById('state');

async function initialize() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || !['http:', 'https:'].includes(new URL(tab.url).protocol)) {
    state.textContent = '请打开配置的工作台地址';
    return;
  }
  let { enabled, workspaceOrigin } = await chrome.storage.local.get(['enabled', 'workspaceOrigin']);
  enabled = enabled === true && workspaceOrigin === new URL(tab.url).origin;
  function render() {
    state.textContent = enabled ? '已连接当前工作台' : '未连接';
    toggle.textContent = enabled ? '停用扩展' : '在当前页启用扩展';
  }
  render();
  toggle.disabled = false;
  toggle.addEventListener('click', async () => {
    toggle.disabled = true;
    try {
      await chrome.storage.local.set({ enabled: !enabled, workspaceOrigin: new URL(tab.url).origin });
      enabled = !enabled;
      render();
    } finally {
      toggle.disabled = false;
    }
  });
}

void initialize();
