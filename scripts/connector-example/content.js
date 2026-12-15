(() => {
  if (location.origin !== WORKSPACE_ORIGIN) return;

  const protocol = 'team-agent-connector/1';
  const post = (data) => window.postMessage({ protocol, slug: CONNECTOR_ID, ...data }, location.origin);
  async function status() {
    const { enabled } = await chrome.storage.local.get('enabled');
    post({ type: 'status', version: chrome.runtime.getManifest().version, build_id: CONNECTOR_BUILD, enabled: enabled === true });
  }

  window.addEventListener('message', async (event) => {
    const request = event.data;
    if (event.source !== window || event.origin !== location.origin || request?.protocol !== protocol) return;
    if (request.type === 'probe') void status();
    if (request.type !== 'invoke' || request.slug !== CONNECTOR_ID || request.build_id !== CONNECTOR_BUILD) return;

    const { id, tool, arguments: args, version } = request;
    if (typeof id !== 'string' || typeof tool !== 'string' || version !== chrome.runtime.getManifest().version) return;
    try {
      const result = await chrome.runtime.sendMessage({ protocol, tool, arguments: args });
      post({ type: 'result', id, result });
    } catch {
      post({ type: 'result', id, result: { error: '扩展已断开，请重新启用' } });
    }
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.enabled) void status();
  });
  void status();
})();
