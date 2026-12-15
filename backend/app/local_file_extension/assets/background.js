const host = 'com.team_agent.local_files';
const sameAccount = (first, second) => Array.isArray(first) && Array.isArray(second) &&
  first.length === 2 && first[0] === second[0] && first[1] === second[1];

async function handle(message, sender) {
  const { workspace } = await chrome.storage.local.get('workspace');
  if (!workspace || sender.frameId !== 0 || !sender.url || new URL(sender.url).origin !== workspace.origin) {
    return { connected: false, error: '请在当前工作台页启用本地文件连接器' };
  }
  if (message.type === 'status') {
    try {
      const reply = await chrome.runtime.sendNativeMessage(host, { type: 'status', ...workspace });
      return { connected: reply?.connected !== false && typeof reply?.version === 'string', clientInstalled: true, account: workspace.account,
        version: reply?.version, extensionVersion: chrome.runtime.getManifest().version };
    } catch {
      return { connected: false, clientInstalled: false };
    }
  }
  const command = message.command;
  if (command?.action !== 'local_file' || !sameAccount(command.account, workspace.account) ||
      !/^[0-9a-f]{32}$/.test(command.job_id) || !(Date.parse(command.expires_at) > Date.now())) {
    return { error: '任务已经失效或与本机连接账号不一致' };
  }
  return chrome.runtime.sendNativeMessage(host, {
    type: 'execute', origin: workspace.origin, account: workspace.account,
    action: command.action, tool: command.tool, arguments: command.arguments,
    job_id: command.job_id, expires_at: command.expires_at,
  });
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !['status', 'execute'].includes(message?.type)) return;
  void handle(message, sender).then(respond, () => respond({ error: '本机客户端未安装、未配对或未响应' }));
  return true;
});
