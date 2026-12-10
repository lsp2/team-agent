const title = document.querySelector('#title');
const target = document.querySelector('#target');
const explanation = document.querySelector('#explanation');
const button = document.querySelector('#confirm');
const status = document.querySelector('#status');
const id = location.hash.slice(1);
let task;

chrome.runtime.sendMessage({ type: 'read-setup', id }).then((result) => {
  if (!result?.permission) throw new Error(result?.error || '操作不可用');
  task = result;
  const { tool, platform } = task;
  title.textContent = tool ? '测试数据接口' : '启用平台会话';
  target.textContent = tool ? tool.method + ' ' + tool.url : platform.login_url;
  explanation.textContent = tool
    ? '此次请求使用你当前浏览器的站点登录状态。测试结果将显示在工作台工具配置。'
    : task.draft ? '请允许扩展在该平台打开登录页，完成登录后可返回配置页测试接口。'
    : '允许工作台中已启用数据接口扩展的智能体使用你在此站点的登录状态查询已发布的接口。';
  button.textContent = tool ? '发送测试请求' : '授权并打开登录页';
  button.disabled = false;
}).catch((error) => { status.textContent = error.message; });

button.addEventListener('click', async () => {
  button.disabled = true;
  try {
    if (!await chrome.permissions.request(task.permission)) throw new Error('未授予该站点访问权限');
    const result = await chrome.runtime.sendMessage({ type: 'confirm-setup', id });
    if (result?.error) throw new Error(result.error);
    status.textContent = result?.opened ? '请在新打开的标签页完成登录。' : '测试完成，结果已返回工作台。';
    window.close();
  } catch (error) {
    status.textContent = error.message;
    button.disabled = false;
  }
});
