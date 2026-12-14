(() => {
  if (window.__teamAgentScriptBridge) return;
  window.__teamAgentScriptBridge = true;
  function announce(connection) {
    const signal = { type: 'connection-change', connection };
    document.documentElement.setAttribute('data-agent-script-extension', JSON.stringify(signal));
    window.postMessage({ source: 'team-agent-script-extension', ...signal }, location.origin);
  }
  void chrome.runtime.sendMessage({ type: 'status' }).then((status) => announce(status?.version ? status : null), () => announce(null));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.workbench) return;
    if (changes.workbench.newValue === location.origin) {
      void chrome.runtime.sendMessage({ type: 'status' }).then((status) => announce(status?.version ? status : null), () => announce(null));
    } else if (changes.workbench.oldValue === location.origin) announce(null);
  });
  window.addEventListener('message', (event) => {
    const message = event.data;
    if (event.source !== window || event.origin !== location.origin || message?.source !== 'team-agent-script-web' ||
        typeof message.id !== 'string' || !['status', 'execute'].includes(message.type)) return;
    const reply = (result) => window.postMessage({ source: 'team-agent-script-extension', id: message.id, result }, location.origin);
    async function run() {
      if (message.type === 'status') return chrome.runtime.sendMessage({ type: 'status' });
      const { job_id, client_id } = message.payload ?? {};
      if (!/^[a-f0-9]{32}$/.test(job_id ?? '') || !/^[a-f0-9-]{36}$/.test(client_id ?? '')) throw new Error('浏览器脚本任务无效');
      const response = await fetch('/api/v1/connectors/browser-extension/jobs/' + job_id + '/authorize', {
        method: 'POST', credentials: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id, script_connector: true }),
      });
      if (!response.ok) throw new Error('浏览器脚本任务已结束或无权执行');
      return chrome.runtime.sendMessage({ type: 'execute', action: await response.json() });
    }
    void run().then(reply, (error) => reply({ error: error.message }));
  });
})();
