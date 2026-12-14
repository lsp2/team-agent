const browserScripts = new Map([
  ['page_headings', { run: pageHeadings, parameters: [] }],
  ['table_rows', { run: tableRows, parameters: ['table_number'] }],
]);

async function runBrowserScript(url, tool, arguments_, { preview, windowId, bearer }) {
  const script = browserScripts.get(tool.browser_script);
  if (!script || !Array.isArray(tool.parameters) ||
      tool.parameters.map((parameter) => parameter.name).join(',') !== script.parameters.join(',')) {
    return { error: '当前扩展不支持这个浏览器脚本或参数定义' };
  }
  if (Object.keys(arguments_).some((name) => !script.parameters.includes(name))) {
    return { error: '脚本参数无效' };
  }
  const parameters = script.parameters.map((name) =>
    Object.hasOwn(arguments_, name) ? arguments_[name] : preview ? tool.parameters[0]?.default : undefined);
  if (parameters.some((value) => !Number.isInteger(value) || value < 1 || value > 20)) {
    return { error: '表格序号须为 1 至 20 的整数' };
  }

  const matches = (await readyPlatformTabs(url.origin)).filter((tab) => tab.url === url.href);
  const tab = matches.find((candidate) => candidate.windowId === windowId && candidate.active) ??
    matches.find((candidate) => candidate.windowId === windowId) ?? matches[0];
  if (!tab) return { error: '请在 Chrome 中打开配置的目标页面后重试' };
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, world: 'ISOLATED', func: script.run, args: [url.href, ...parameters],
  }).catch(() => []);
  if (!result || result.error || !result.data) return { error: result?.error || '无法读取目标页面，请检查站点访问权限' };
  const data = publicJSON(result.data, bearer);
  if (preview) return { fields: exampleFields(data), preview: JSON.stringify(data, null, 2).slice(0, 6000) };
  return { name: tool.name, text: project(data, tool.fields) };
}
