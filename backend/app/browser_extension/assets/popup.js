const status = document.querySelector('#status');
const toggle = document.querySelector('#workbench');
let currentTab;
let enabled = false;
let busy = false;

function render() {
  toggle.textContent = enabled ? '停用扩展' : '在当前页启用扩展';
  toggle.classList.toggle('secondary', enabled);
  let supported = false;
  try { supported = ['http:', 'https:'].includes(new URL(currentTab?.url).protocol) && !currentTab.incognito; } catch {}
  toggle.disabled = busy || (!enabled && !supported);
}

async function update() {
  const { workbench } = await chrome.storage.local.get('workbench');
  enabled = Boolean(workbench);
  status.textContent = enabled ? '已启用，智能体将在独立窗口操作网页。' : '在工作台页面启用后，智能体即可操作浏览器。';
  render();
}

async function initialize() {
  [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await update();
}

toggle.addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  render();
  try {
    const message = enabled ? { type: 'disconnect' } : {
      type: 'set-workbench', tabId: currentTab.id, origin: new URL(currentTab.url).origin,
    };
    const result = await chrome.runtime.sendMessage(message);
    if (!result || result.error) throw new Error(result?.error || '扩展未响应');
    await update();
  } catch (error) {
    status.textContent = error.message || '操作失败，请重试';
  } finally {
    busy = false;
    render();
  }
});

void initialize().catch(() => { status.textContent = '无法读取扩展状态，请重新打开菜单。'; });
