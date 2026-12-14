(() => {
  if (window.__announceAgentBrowserConnection) {
    window.__announceAgentBrowserConnection();
    return;
  }
  window.__announceAgentBrowserConnection = announceConnection;
  let checkingWindows = false;
  let statusRevision = 0;

  async function monitorWindows() {
    if (checkingWindows) return;
    checkingWindows = true;
    let retry = false;
    try {
      const { turn_ids: turns } = await chrome.runtime.sendMessage({ type: 'window-turns' }) ?? {};
      if (!turns?.length) return;
      retry = true;
      for (let index = 0; index < turns.length; index += 50) {
        const checked = turns.slice(index, index + 50);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        try {
          const response = await fetch('/api/v1/connectors/browser-extension/jobs/active-turns', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ turn_ids: checked }),
            signal: controller.signal,
          });
          const active = response.ok ? await response.json() : [401, 403].includes(response.status) ? [] : null;
          if (Array.isArray(active)) {
            await chrome.runtime.sendMessage({ type: 'sync-windows', action: { checked, active } });
          }
        } finally {
          clearTimeout(timeout);
        }
      }
    } catch {
      // The extension alarm closes stale windows when the workbench cannot reach the server.
    } finally {
      if (retry) setTimeout(() => {
        checkingWindows = false;
        void monitorWindows();
      }, 2500);
      else checkingWindows = false;
    }
  }

  async function authorize(action) {
    const { job_id, client_id } = action ?? {};
    if (typeof job_id !== 'string' || !/^[a-f0-9]{32}$/.test(job_id) ||
        typeof client_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(client_id)) {
      throw new Error('缺少有效的浏览器任务，请更新工作台和扩展');
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    try {
      const response = await fetch('/api/v1/connectors/browser-extension/jobs/' + job_id + '/authorize', {
        method: 'POST', credentials: 'same-origin', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id }),
      });
      if (!response.ok) throw new Error('浏览器任务已结束、已领取执行或无权操作');
      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin ||
        data?.source !== 'team-agent-web' || typeof data.id !== 'string' ||
        !['status', 'execute'].includes(data.type)) return;
    const post = (result) => window.postMessage({ source: 'team-agent-extension', id: data.id, result }, location.origin);
    const dispatch = async () => {
      const action = data.type === 'execute' ? await authorize(data.action) : undefined;
      chrome.runtime.sendMessage({ type: data.type, action }, (result) => {
        const error = chrome.runtime.lastError;
        post(error ? { error: '扩展连接已断开，请重新连接工作台' } : result);
        if (!error && action?.action === 'open') void monitorWindows();
      });
    };
    void dispatch().catch((error) => post({ error: error.message || '浏览器任务授权失败' }));
  });

  function publishConnection(connection) {
    const signal = { type: 'connection-change', connection };
    document.documentElement.setAttribute('data-agent-browser-extension', JSON.stringify(signal));
    window.postMessage({ source: 'team-agent-extension', ...signal }, location.origin);
  }

  function announceConnection() {
    const revision = ++statusRevision;
    chrome.runtime.sendMessage({ type: 'status' }, (result) => {
      if (chrome.runtime.lastError || revision !== statusRevision) return;
      if (typeof result?.version === 'string') publishConnection(result);
      else if (result?.connected === false) publishConnection(null);
    });
  }

  chrome.storage?.onChanged.addListener((changes, area) => {
    const change = changes.workbench;
    if (area !== 'local' || !change) return;
    if (change.newValue === location.origin) announceConnection();
    else if (change.oldValue === location.origin) {
      statusRevision++;
      publishConnection(null);
    }
  });
  announceConnection();
  void monitorWindows();
})();
