const target = document.querySelector('#target');
const button = document.querySelector('#confirm');
const status = document.querySelector('#status');
const id = location.hash.slice(1);
let permission;

chrome.runtime.sendMessage({ type: 'read-setup', id }).then((result) => {
  if (!result?.permission) throw new Error(result?.error || '操作不可用');
  permission = result.permission;
  target.textContent = result.platform.login_url;
  button.disabled = false;
}).catch((error) => { status.textContent = error.message; });

button.addEventListener('click', async () => {
  button.disabled = true;
  try {
    if (!await chrome.permissions.request(permission)) throw new Error('未授予该站点访问权限');
    const result = await chrome.runtime.sendMessage({ type: 'confirm-setup', id });
    if (!result?.opened) throw new Error(result?.error || '无法打开登录页');
    status.textContent = '请在新打开的标签页完成登录。';
    window.close();
  } catch (error) {
    status.textContent = error.message;
    button.disabled = false;
  }
});
