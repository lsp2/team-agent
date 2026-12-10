const workerSource = `
  self.onmessage = ({ data: { data, script } }) => {
    const send = self.postMessage.bind(self);
    try {
      const process = new Function('data', '"use strict";\\n' + script);
      const json = JSON.stringify(process(data));
      if (!json || json.length > 1048576) throw new Error();
      send({ data: JSON.parse(json) });
    } catch {
      send({ error: '数据处理脚本必须在时限内返回有效的 JSON 值' });
    }
  };
`;

addEventListener('message', function receive(event) {
  if (event.source !== parent || !event.ports[0]) return;
  removeEventListener('message', receive);
  const [port] = event.ports;
  const url = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
  const worker = new Worker(url);
  function finish(result) {
    clearTimeout(timer);
    worker.terminate();
    URL.revokeObjectURL(url);
    port.postMessage(result);
    port.close();
  }
  const timer = setTimeout(() => finish({ error: '数据处理脚本超时' }), 1500);
  worker.onmessage = ({ data }) => finish(data);
  worker.onerror = () => finish({ error: '数据处理脚本无法执行' });
  worker.postMessage(event.data);
});
