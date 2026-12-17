const handlers = Object.freeze({
  echo: async ({ text }) => text,
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.protocol !== 'team-agent-connector/1' || sender.frameId !== 0 || !sender.url) return false;

  chrome.storage.local.get(['enabled', 'workspaceOrigin'], async ({ enabled, workspaceOrigin }) => {
    if (new URL(sender.url).origin !== workspaceOrigin) { respond({ error: '工作台未启用' }); return; }
    if (!enabled) {
      respond({ error: '请在扩展菜单启用扩展' });
      return;
    }
    try {
      if (!Object.prototype.hasOwnProperty.call(handlers, message.tool)) {
        respond({ error: '扩展未实现此工具' });
        return;
      }
      const result = await handlers[message.tool](message.arguments);
      respond({ text: String(typeof result === 'string' ? result : JSON.stringify(result)).slice(0, 8000) });
    } catch {
      respond({ error: '扩展工具执行失败' });
    }
  });
  return true;
});
