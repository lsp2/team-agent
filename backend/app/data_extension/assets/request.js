/* This function is serialized by chrome.scripting; it cannot use worker globals. */
async function requestJSON(plan, expectedOrigin, bearer, extensionFetch = false) {
  if (extensionFetch ? location.protocol !== 'chrome-extension:' : location.origin !== expectedOrigin) return { error: '登录页尚未返回目标平台，请完成登录后重试' };
  const uri = new URL(plan.url);
  if (uri.origin !== expectedOrigin || uri.username || uri.password || !['GET', 'POST'].includes(plan.method)) {
    return { error: '目标地址与已授权的平台不一致' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8500);
  let receivedResponse = false;
  try {
    const headers = new Headers(plan.headers);
    if (bearer) headers.set('Authorization', 'Bearer ' + bearer);
    if (plan.dynamic_headers.includes('x-client')) {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      const value = Array.from(bytes, (part) => part.toString(16).padStart(2, '0')).join('');
      headers.set('x-client', value.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'));
    }
    if (plan.body !== null) headers.set('content-type', 'application/json');
    const response = await fetch(uri.href, {
      method: plan.method, headers, credentials: bearer || extensionFetch ? 'omit' : 'same-origin', mode: extensionFetch ? 'cors' : 'same-origin', redirect: 'manual',
      cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal,
      body: plan.body === null ? undefined : JSON.stringify(plan.body),
    });
    receivedResponse = true;
    if (plan.cookieLogin && response.status === 204) return { data: null };
    if (response.type === 'opaqueredirect') {
      return { login: true, error: '接口返回了重定向，请填写最终接口地址并检查会话是否仍有效' };
    }
    if (response.status === 401) {
      return { login: true, error: '接口需要登录或当前账号无访问权限' };
    }
    if (response.status === 403) return { forbidden: true, error: '当前登录账号无权访问此接口（HTTP 403）' };
    if (!response.ok) return { unreachable: response.status >= 500, error: '接口请求失败（HTTP ' + response.status + '）' };
    if (!/^application\/(?:json|[\w.+-]+\+json)(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
      return { error: '接口未返回 JSON，请确认已登录且地址正确' };
    }
    if (!response.body) return { error: '接口返回为空' };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let raw = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1024 * 1024) {
        controller.abort();
        return { error: '接口返回超过 1 MiB，请缩小查询范围' };
      }
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
    let data;
    try { data = JSON.parse(raw); }
    catch { return { error: '接口已响应，但返回正文不是有效 JSON' }; }
    if (data?.code === 401 || data?.code === '401') {
      return { login: true, error: '目标接口未接受当前请求的会话凭据（业务码 401）。如果已登录，请检查接口是否需要 Authorization 请求头。' };
    }
    if (data?.code === 403 || data?.code === '403') {
      return { forbidden: true, error: '当前账号无权访问此接口（业务码 403）。' };
    }
    return { data };
  } catch {
    return { unreachable: !receivedResponse, error: controller.signal.aborted ? '接口请求超时' : '未能读取接口响应，请检查目标地址、端口和浏览器站点访问权限' };
  } finally {
    clearTimeout(timer);
  }
}

const sensitiveField = /password|passwd|^passcode$|^totp$|code.?2fa|two.?factor|(^|_)otp($|_)|secret|credential|authorization|cookie|token|session.?id|api.?key|csrf|signature|^sid$|^jwt$/i;
const prototypeField = /^(?:__proto__|constructor|prototype)$/;

function httpURL(value, allowFragment = false) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error('请输入有效的 HTTP(S) 地址'); }
  const hash = url.hash.slice(1);
  const queryStart = hash.indexOf('?');
  const fragmentQuery = queryStart >= 0 ? hash.slice(queryStart + 1) : hash.includes('=') ? hash : '';
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || (!allowFragment && hash) ||
      [...url.searchParams.keys(), ...new URLSearchParams(fragmentQuery).keys()].some((key) => sensitiveField.test(key))) {
    throw new Error(allowFragment ? '登录页地址不能包含凭据' : '接口地址须为不含凭据和片段的 HTTP(S) 地址');
  }
  return url;
}

function containsCredentials(data) {
  if (data === null || typeof data !== 'object') return false;
  return Object.entries(data).some(([key, value]) => sensitiveField.test(key) || containsCredentials(value));
}


function writeBodyParameter(body, path, value) {
  let node = body;
  for (let index = 0; index < path.length; index++) {
    const key = path[index];
    if (!node || typeof node !== 'object') return false;
    if (Array.isArray(node) && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= node.length)) return false;
    if (index === path.length - 1) {
      node[key] = value;
      return true;
    }
    if (!Object.hasOwn(node, key)) node[key] = {};
    node = node[key];
  }
  return false;
}

function applyRequestParameters(url, definitions, arguments_, method = 'GET', template = null) {
  if (!Array.isArray(definitions) || definitions.length > 32) return null;
  const parameters = new Map(definitions.map((item) => {
    const parameter = typeof item === 'string' ? { name: item, type: 'string' } : item;
    return [parameter.name, parameter];
  }));
  if (Object.keys(arguments_).some((key) => !parameters.has(key))) return null;
  if (parameters.size !== definitions.length) return null;
  let body = template;
  let copied = false;
  const paths = [];
  for (const [key, parameter] of parameters) {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,48}$/.test(key) || sensitiveField.test(key) || prototypeField.test(key)) return null;
    const pointer = parameter.body_pointer;
    let path;
    if (pointer != null) {
      if (method !== 'POST' || typeof pointer !== 'string' || pointer.length > 160 ||
          !/^(?:\/(?:[^/~\x00-\x1f]|~[01])+){1,12}$/.test(pointer)) return null;
      path = pointer.slice(1).split('/').map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
      if (path.some((part) => prototypeField.test(part) || sensitiveField.test(part)) ||
          paths.some((existing) => existing.slice(0, Math.min(existing.length, path.length)).every((part, index) => part === path[index]))) return null;
      paths.push(path);
    }
    const present = Object.hasOwn(arguments_, key);
    const value = present ? arguments_[key] : parameter.default;
    if (parameter.required && (!present || value == null || value === '')) return null;
    if (value == null) continue;
    const checkType = parameter.type === 'integer' ? Number.isSafeInteger(value) : typeof value === parameter.type;
    if (!checkType ||
        (typeof value === 'string' && value.length > 500) ||
        (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))))) return null;
    if (!path) {
      url.searchParams.set(key, String(value));
      continue;
    }
    if (!copied) {
      body = template == null ? {} : JSON.parse(JSON.stringify(template));
      copied = true;
    }
    if (!writeBodyParameter(body, path, value)) return null;
  }
  return { body };
}

function project(data, fields) {
  const pick = Object.create(null);
  let remaining = 6000;
  for (const field of fields) {
    const pointer = typeof field === 'string' ? field : field.pointer;
    const name = typeof field === 'string' ? pointer : field.name || pointer;
    if (sensitiveField.test(name) || prototypeField.test(name)) continue;
    const path = pointer.slice(1).split('/').map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
    let value = data;
    for (const key of path) {
      if (sensitiveField.test(key) || prototypeField.test(key) || value === null ||
          typeof value !== 'object' || !Object.hasOwn(value, key)) {
        value = undefined;
        break;
      }
      value = value[key];
    }
    if (value === undefined) continue;
    const result = JSON.stringify(value, (key, item) => sensitiveField.test(key) || prototypeField.test(key) ? undefined : item);
    if (result.length > remaining) throw new Error('选中的返回字段过大，请缩小范围或先用脚本裁剪');
    remaining -= result.length + name.length;
    pick[name] = JSON.parse(result);
  }
  if (!Object.keys(pick).length) throw new Error('返回值没有匹配的字段，请检查 JSON 路径');
  return JSON.stringify(pick);
}

function publicJSON(value, bearer) {
  return JSON.parse(JSON.stringify(value, (key, item) => {
    if (sensitiveField.test(key) || prototypeField.test(key) || (bearer && key.includes(bearer))) return undefined;
    return bearer && typeof item === 'string' ? item.split(bearer).join('[已隐藏]') : item;
  }));
}

function exampleFields(value, path = '', result = [], depth = 0) {
  if (!value || typeof value !== 'object' || depth >= 5 || result.length >= 60) return result;
  for (const [key, child] of Object.entries(value).slice(0, 30)) {
    if (result.length >= 60 || sensitiveField.test(key) || prototypeField.test(key)) continue;
    const pointer = path + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1');
    if (pointer.length > 160) continue;
    result.push(pointer);
    if (!Array.isArray(value) || key === '0') exampleFields(child, pointer, result, depth + 1);
  }
  return result;
}

if (typeof module !== 'undefined') module.exports = { httpURL, requestJSON, applyRequestParameters, project, publicJSON, exampleFields };
