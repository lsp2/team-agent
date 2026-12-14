(() => {
  if (window.__teamAgentDataBridgeReady) {
    window.__teamAgentDataBridgeReady();
    return;
  }
  window.__teamAgentDataBridgeReady = refreshConnection;
  const source = 'team-agent-data-web';
  const responseSource = 'team-agent-data-extension';

  async function authorize(action) {
    const { job_id, client_id } = action ?? {};
    if (typeof job_id !== 'string' || !/^[a-f0-9]{32}$/.test(job_id) ||
        typeof client_id !== 'string' || !/^[a-f0-9-]{36}$/i.test(client_id)) throw new Error('数据接口任务无效');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    try {
      const response = await fetch('/api/v1/connectors/browser-extension/jobs/' + job_id + '/authorize', {
        method: 'POST', credentials: 'same-origin', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id }),
      });
      if (!response.ok) throw new Error('数据接口任务已结束或当前账号无权执行');
      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin ||
        data?.source !== source || typeof data.id !== 'string' ||
        !['status', 'execute', 'catalog'].includes(data.type)) return;
    const send = async () => {
      const payload = data.type === 'execute'
        ? { type: 'execute', action: await authorize(data.payload) }
        : { type: data.type };
      return chrome.runtime.sendMessage(payload);
    };
    const post = (result) => window.postMessage({ source: responseSource, id: data.id, result }, location.origin);
    void send().then(post, () => post({ error: '数据接口扩展未连接、无权执行或已断开，请检查任务状态' }));
  });

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== 'data-bridge-status' || message.origin !== location.origin ||
        sender.id !== chrome.runtime.id) return;
    // Probe the service worker over the same route used by the workbench.
    const revision = ++statusRevision;
    chrome.runtime.sendMessage({ type: 'status' }).then((status) => {
      if (revision === statusRevision && typeof status?.version === 'string') announceConnection(status);
      respond(status);
    }, () => respond(null));
    return true;
  });

  function announceConnection(connection) {
    const signal = { type: 'connection-change', connection };
    document.documentElement.setAttribute('data-agent-data-extension', JSON.stringify(signal));
    window.postMessage({ source: responseSource, ...signal }, location.origin);
  }

  let statusRevision = 0;
  function refreshConnection() {
    const revision = ++statusRevision;
    void chrome.runtime.sendMessage({ type: 'status' }).then((status) => {
      if (revision !== statusRevision) return;
      if (typeof status?.version === 'string') announceConnection(status);
      else if (status?.connected === false) announceConnection(null);
    }, () => {});
  }

  chrome.storage?.onChanged.addListener((changes, area) => {
    const change = changes.workbench;
    if (area !== 'local' || !change) return;
    if (change.newValue === location.origin) refreshConnection();
    else if (change.oldValue === location.origin) {
      statusRevision++;
      announceConnection(null);
    }
  });
  refreshConnection();
})();
