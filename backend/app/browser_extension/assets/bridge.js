(() => {
  if (window.__teamAgentExtensionBridge) return;
  window.__teamAgentExtensionBridge = true;
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin ||
        data?.source !== 'team-agent-web' || typeof data.id !== 'string' ||
        !['status', 'execute', 'preview-watch', 'preview-stop', 'preview-focus'].includes(data.type)) return;
    chrome.runtime.sendMessage({ type: data.type, action: data.action, preview: data.preview === true }, (result) => {
      const error = chrome.runtime.lastError;
      window.postMessage({ source: 'team-agent-extension', id: data.id,
        result: error ? { error: '扩展连接已断开，请重新连接工作台' } : result }, location.origin);
    });
  });
})();
