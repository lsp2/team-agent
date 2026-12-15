(() => {
  if (window.__teamAgentLocalFileBridge) {
    window.__teamAgentLocalFileBridge();
    return;
  }
  const origin = location.origin;
  const attribute = 'data-agent-local-files';
  const source = 'team-agent-local-file-extension';
  async function status() {
    const reply = await chrome.runtime.sendMessage({ type: 'status' }).catch(() => null);
    document.documentElement.setAttribute(attribute, JSON.stringify(reply));
    window.postMessage({ source, type: 'connection-change', result: reply }, origin);
    return reply;
  }
  window.__teamAgentLocalFileBridge = status;

  async function execute(data) {
    const { job_id, client_id } = data.payload ?? {};
    if (!/^[0-9a-f]{32}$/.test(job_id) || !/^[0-9a-f-]{36}$/i.test(client_id)) throw Error();
    const response = await fetch('/api/v1/connectors/browser-extension/jobs/' + job_id + '/authorize', {
      method: 'POST', credentials: 'same-origin', redirect: 'error',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id }),
    });
    if (!response.ok) throw Error();
    return chrome.runtime.sendMessage({ type: 'execute', command: await response.json() });
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || event.origin !== origin || data?.source !== 'team-agent-local-file-web' ||
        typeof data.id !== 'string' || !['status', 'execute'].includes(data.type)) return;
    const post = (result) => window.postMessage({ source, id: data.id, result }, origin);
    void (data.type === 'status' ? status() : execute(data)).then(post,
      () => post({ error: '当前任务不可用或本机文件连接已断开' }));
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.workspace) void status();
  });
  void status();
})();
