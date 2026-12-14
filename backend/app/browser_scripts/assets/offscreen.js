chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== 'run-isolated' || sender.id !== chrome.runtime.id || sender.tab ||
      (sender.url && sender.url !== chrome.runtime.getURL('background.js'))) return;
  const frame = document.createElement('iframe');
  const { port1, port2 } = new MessageChannel();
  let closed = false;
  function finish(value) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    port1.close();
    frame.remove();
    respond(value);
  }
  const timer = setTimeout(() => finish({ error: '脚本执行超时' }), 11500);
  port1.onmessage = async ({ data }) => {
    if (data.type === 'finish') { finish(data.result); return; }
    if (data.type !== 'call') return;
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'program-operation', id: message.id, op: data.op, query: data.query });
      if (!closed) port1.postMessage({ seq: data.seq, reply });
    } catch { if (!closed) port1.postMessage({ seq: data.seq, reply: { error: '操作中断' } }); }
  };
  frame.src = 'sandbox.html';
  frame.onload = () => frame.contentWindow.postMessage({ source: message.source, args: message.args, runtime: message.runtime }, '*', [port2]);
  document.body.append(frame);
  return true;
});
