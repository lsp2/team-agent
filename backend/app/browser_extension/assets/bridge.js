(() => {
  if (window.__teamAgentExtensionBridge) return;
  window.__teamAgentExtensionBridge = true;
  let checkingWindows = false;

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

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin ||
        data?.source !== 'team-agent-web' || typeof data.id !== 'string' ||
        !['status', 'execute'].includes(data.type)) return;
    chrome.runtime.sendMessage({ type: data.type, action: data.action }, (result) => {
      const error = chrome.runtime.lastError;
      window.postMessage({ source: 'team-agent-extension', id: data.id,
        result: error ? { error: '扩展连接已断开，请重新连接工作台' } : result }, location.origin);
      if (!error && data.type === 'execute' && data.action?.action === 'open') void monitorWindows();
    });
  });

  void monitorWindows();
})();
