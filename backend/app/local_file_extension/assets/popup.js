const host = 'com.team_agent.local_files';
const script = 'team-agent-local-file-bridge';
const status = document.getElementById('status');
const enable = document.getElementById('enable');
const settings = document.getElementById('settings');
let enabled = false;
let busy = false;

const currentTab = chrome.tabs.query({ active: true, currentWindow: true }).then(tabs => tabs[0]);

async function readWorkspace(tab) {
  const url = new URL(tab.url);
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('请先打开并登录工作台');
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: async () => {
    const response = await fetch('/api/v1/auth/me', { credentials: 'same-origin', redirect: 'error' });
    return response.ok ? response.json() : null;
  } });
  if (typeof result?.tenant_id !== 'string' || typeof result?.user_id !== 'string') throw Error('请先登录工作台');
  return { tab, workspace: { origin: url.origin, account: [result.tenant_id, result.user_id] } };
}

async function update() {
  const { workspace } = await chrome.storage.local.get('workspace');
  enabled = Boolean(workspace);
  settings.disabled = busy || !enabled;
  enable.textContent = enabled ? '停用扩展' : '在当前页启用扩展';
  enable.classList.toggle('secondary', enabled);
  enable.disabled = busy;
  if (workspace) {
    status.textContent = '工作台已启用，可管理授权目录';
  } else {
    status.textContent = '请打开工作台并启用扩展';
  }
}

async function clearScript() {
  const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: [script] });
  if (scripts.length) await chrome.scripting.unregisterContentScripts({ ids: [script] });
}

enable.onclick = async () => {
  if (busy) return;
  busy = true;
  enable.disabled = settings.disabled = true;
  try {
    if (enabled) {
      await clearScript();
      await chrome.storage.local.remove('workspace');
      await update();
      return;
    }
    const tab = await currentTab;
    const origin = new URL(tab.url);
    if (!['http:', 'https:'].includes(origin.protocol)) throw Error('请先打开并登录工作台');
    const pattern = origin.protocol + '//' + origin.hostname + '/*';
    if (!await chrome.permissions.request({ origins: [pattern] })) throw Error('未授予当前工作台访问权限');
    const { workspace } = await readWorkspace(tab);
    const reply = await chrome.runtime.sendNativeMessage(host, { type: 'settings', ...workspace }).catch(() => null);
    if (!reply || reply.error) throw Error(reply?.error || '请先安装本机文件客户端');
    await clearScript();
    await chrome.scripting.registerContentScripts([{
      id: script, matches: [pattern], js: ['bridge.js'], runAt: 'document_idle', persistAcrossSessions: true,
    }]);
    await chrome.storage.local.set({ workspace });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['bridge.js'] });
    await update();
  } catch (error) {
    status.textContent = error.message || '启用失败';
  } finally {
    busy = false;
    enable.disabled = false;
    settings.disabled = !enabled;
  }
};

settings.onclick = async () => {
  const { workspace } = await chrome.storage.local.get('workspace');
  const reply = await chrome.runtime.sendNativeMessage(host, { type: 'settings', ...workspace }).catch(() => null);
  if (!reply || reply.error) status.textContent = reply?.error || '请先安装本机文件客户端';
};
void update().catch(() => { status.textContent = '无法读取扩展状态，请重新打开菜单。'; });
