const executions = new Map();
let creatingOffscreen;

async function ensureOffscreen() {
  if (!creatingOffscreen) creatingOffscreen = (async () => {
    const url = chrome.runtime.getURL('offscreen.html');
    if (!(await clients.matchAll({ includeUncontrolled: true })).some((client) => client.url === url)) {
      await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['IFRAME_SCRIPTING'],
        justification: '在隔离的脚本环境中运行已配置的业务工具' });
    }
  })().finally(() => { creatingOffscreen = undefined; });
  await creatingOffscreen;
}

async function runProgram(action, tabId) {
  await ensureOffscreen();
  const { program, arguments: args } = action;
  if (!program?.source || program.source.length > 12000 || !args ||
      Object.keys(args).length !== Object.keys(program.parameters).length ||
      !Object.keys(program.parameters).every((key) => Object.hasOwn(args, key) && typeof args[key] === 'string' && args[key].length <= 512)) {
    throw new Error('脚本或测试参数无效');
  }
  const id = crypto.randomUUID();
  executions.set(id, { tabId, url: action.page_url, program, args, remaining: 16, deadline: Date.now() + 10000 });
  try {
    const result = await chrome.runtime.sendMessage({ type: 'run-isolated', id, source: program.source, args, runtime: program.runtime });
    if (typeof result?.text !== 'string' || result.text.length > 7000) throw new Error(result?.error || '脚本未返回有效结果');
    return { text: result.text };
  } finally {
    executions.delete(id);
  }
}

async function handleOperation(message, sender) {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('offscreen.html')) throw new Error('无效的脚本调用');
  const run = executions.get(message.id);
  if (!run || run.deadline <= Date.now() || --run.remaining < 0) throw new Error('已达到本次脚本的执行限制');
  if (run.program.runtime === 'sandbox') {
    const isTable = message.op === 'table' && Number.isInteger(message.query) && message.query >= 1 && message.query <= 20;
    if (!isTable && message.op !== 'snapshot') throw new Error('当前脚本只能读取授权页面快照');
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId: run.tabId }, world: 'ISOLATED', func: isTable ? tableRows : pageHeadings,
      args: isTable ? [run.url, message.query] : [run.url],
    });
    return result ?? { error: '业务页面已关闭' };
  }
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId: run.tabId }, world: 'ISOLATED', func: businessOperation,
    args: [run.url, run.program.endpoint, run.program.selector, message.op, message.query ?? null, Object.values(run.args), run.program.method ?? 'GET'],
  });
  return result ?? { error: '业务页面已关闭' };
}

// Runs as packaged code in the isolated world of the exact business tab.
async function businessOperation(expected, path, selector, op, query, allowedValues, method) {
  try {
    if (location.href !== expected) throw new Error('目标页面已变化');
    if (op === 'get' || op === 'post') {
      if (op.toUpperCase() !== method) throw new Error('请求方式与工具配置不符');
      if (!path || !path.startsWith('/') || /[\\?#\s]/.test(path) || path.startsWith('//')) throw new Error('请配置同源接口路径');
      const url = new URL(path, location.origin);
      if (url.origin !== location.origin || url.username || url.password) throw new Error('接口地址无效');
      if (!query || typeof query !== 'object' || Array.isArray(query) || Object.keys(query).length > 16) throw new Error('查询参数无效');
      for (const [key, value] of Object.entries(query)) {
        if (!/^[\w.-]{1,64}$/.test(key) || !allowedValues.includes(value)) throw new Error('查询值须取自本次工具入参');
        if (method === 'GET') url.searchParams.set(key, value);
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      try {
        const response = await fetch(url, { credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
          method, ...(method === 'POST' ? { body: JSON.stringify(query), headers: { Accept: 'application/json', 'Content-Type': 'application/json' } } : { headers: { Accept: 'application/json' } }),
          cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('业务接口返回 HTTP ' + response.status);
        if (!response.headers.get('content-type')?.toLowerCase().includes('json')) throw new Error('业务接口未返回 JSON');
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let size = 0, body = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 262144) { await reader.cancel(); throw new Error('接口响应超过 256 KiB'); }
          body += decoder.decode(value, { stream: true });
        }
        const sensitive = /password|passwd|secret|token|authorization|cookie|api.?key|credential/i;
        const data = JSON.parse(body + decoder.decode(), (key, value) => sensitive.test(key) ? undefined : value);
        return { data };
      } finally { clearTimeout(timer); }
    }
    if (!selector || selector.length > 300) throw new Error('请配置页面元素选择器');
    const element = document.querySelector(selector);
    if (!element || !element.getClientRects().length || getComputedStyle(element).visibility !== 'visible') throw new Error('未找到可见的目标元素');
    if (op === 'activate') {
      if (!(element instanceof HTMLElement) || element.getAttribute('role') !== 'tab' || element.matches(':disabled,[aria-disabled=true]')) throw new Error('请选择可用的页签元素');
      element.click();
      return { data: true };
    }
    if (op === 'scroll') { element.scrollIntoView({ block: 'center' }); return { data: true }; }
    if (op === 'expand' && element instanceof HTMLDetailsElement) { element.open = true; return { data: true }; }
    if (op === 'expand') throw new Error('展开操作需要 details 元素');
    if (op !== 'text' || !(element instanceof HTMLElement) || element.closest('input,textarea,select,[contenteditable]') ||
        element.querySelector('input,textarea,select,[contenteditable]')) throw new Error('请选择可见的文本区域');
    return { data: element.innerText.slice(0, 12000) };
  } catch (error) { return { error: error.message || '页面操作失败' }; }
}
