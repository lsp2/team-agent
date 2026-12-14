// The worker has an opaque origin, no network and no Chrome extension APIs.
function runWorker() {
  const pending = new Map();
  let sequence = 0;
  function call(op, query) {
    if (++sequence > 16) throw new Error('单次脚本最多执行 16 次浏览器操作');
    const seq = sequence;
    return new Promise((resolve, reject) => { pending.set(seq, { resolve, reject }); postMessage({ type: 'call', seq, op, query }); });
  }
  self.onmessage = async ({ data }) => {
    if (data.seq) {
      const promise = pending.get(data.seq);
      if (!promise) return;
      pending.delete(data.seq);
      if (data.reply?.error) promise.reject(new Error(data.reply.error));
      else promise.resolve(data.reply?.data);
      return;
    }
    const finish = (result) => postMessage({ type: 'finish', result });
    try {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      const fn = new AsyncFunction('args', 'api', 'page', '"use strict";\n' + data.source);
      if (data.runtime === 'sandbox') {
        const script = new AsyncFunction('args', 'page', '"use strict";\n' + data.source);
        const text = JSON.stringify(await script(data.args, {
          snapshot: () => call('snapshot'),
          table: (number = 1) => call('table', number),
        }));
        if (!text || text.length > 7000) throw new Error('请返回 7000 字符以内的 JSON 结果');
        finish({ text });
        return;
      }
      const result = await fn(data.args, { get: (query = {}) => call('get', query), post: (body = {}) => call('post', body) },
        { activate: () => call('activate'), text: () => call('text'), expand: () => call('expand'), scroll: () => call('scroll') });
      const text = JSON.stringify(result);
      if (!text || text.length > 7000) throw new Error('请返回 7000 字符以内的 JSON 结果');
      finish({ text });
    } catch (error) { finish({ error: String(error.message || '脚本执行失败').slice(0, 300) }); }
  };
}
addEventListener('message', function start(event) {
  if (event.source !== parent || !event.ports[0]) return;
  removeEventListener('message', start);
  const port = event.ports[0];
  const url = URL.createObjectURL(new Blob(['(' + runWorker.toString() + ')()'], { type: 'text/javascript' }));
  const worker = new Worker(url);
  function finish(result) {
    clearTimeout(timer);
    worker.terminate();
    URL.revokeObjectURL(url);
    port.postMessage({ type: 'finish', result });
    port.close();
  }
  const timer = setTimeout(() => finish({ error: '脚本执行超时' }), 10000);
  worker.onerror = () => finish({ error: '脚本执行失败' });
  worker.onmessage = ({ data }) => data.type === 'finish' ? finish(data.result) : port.postMessage(data);
  port.onmessage = ({ data }) => worker.postMessage(data);
  worker.postMessage(event.data);
});
