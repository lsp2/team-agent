function isolatedTransform(data, script) {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    const { port1, port2 } = new MessageChannel();
    function finish(result) {
      clearTimeout(timer);
      frame.remove();
      port1.close();
      resolve(result);
    }
    const timer = setTimeout(() => finish({ error: '数据处理脚本超时' }), 3500);
    frame.src = 'sandbox.html';
    frame.onload = () => frame.contentWindow.postMessage({ data, script }, '*', [port2]);
    port1.onmessage = (event) => finish(event.data);
    document.body.append(frame);
  });
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== 'transform-data' || sender.id !== chrome.runtime.id || sender.tab ||
      (sender.url && sender.url !== chrome.runtime.getURL('background.js'))) return;
  void isolatedTransform(message.data, message.script).then(respond);
  return true;
});
