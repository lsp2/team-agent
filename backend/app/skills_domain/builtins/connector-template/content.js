(() => {
  const CONNECTOR_ID = '__CONNECTOR_ID__';
  const CONNECTOR_BUILD = '__BUILD_ID__';

  const protocol = 'team-agent-connector/1';
  const post = (data) => window.postMessage({ protocol, slug: CONNECTOR_ID, ...data }, location.origin);
  async function status() {
    const { enabled, workspaceOrigin } = await chrome.storage.local.get(['enabled', 'workspaceOrigin']);
    post({ type: 'status', version: chrome.runtime.getManifest().version, build_id: CONNECTOR_BUILD, enabled: enabled === true && workspaceOrigin === location.origin });
  }

  window.addEventListener('message', async (event) => {
    const request = event.data;
    if (event.source !== window || event.origin !== location.origin || request?.protocol !== protocol) return;
    if (request.type === 'probe') void status();
    if (request.type !== 'invoke' || request.slug !== CONNECTOR_ID || request.build_id !== CONNECTOR_BUILD) return;

    const { enabled, workspaceOrigin } = await chrome.storage.local.get(['enabled', 'workspaceOrigin']);
    if (!enabled || workspaceOrigin !== location.origin || window.top !== window) return;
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
    if (area === 'local' && (changes.enabled || changes.workspaceOrigin)) void status();
  });
  void status();
})();
