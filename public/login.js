/* External so the panel's Content-Security-Policy (script-src 'self') is enough. */
(() => {
  'use strict';

  const form = document.getElementById('form');
  const error = document.getElementById('error');
  const button = document.getElementById('submit');
  const status = document.getElementById('session-status');
  const retry = document.getElementById('retry-session');

  // A bookmarked login page or a cross-site entry can arrive here while the
  // persistent Strict cookie is still valid. Check from this same-origin
  // document before asking for a credential. Do not weaken cookie protections.
  async function restoreSession() {
    form.hidden = true;
    button.disabled = true;
    retry.hidden = true;
    status.hidden = false;
    status.textContent = '正在恢复已保存的登录…';
    try {
      const res = await fetch('/api/config', {
        credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        location.replace('/');
        return;
      }
      if (res.status === 401) {
        status.hidden = true;
        form.hidden = false;
        button.disabled = false;
        return;
      }
      status.textContent = res.status === 403
        ? '当前入口或设备未获授权。请确认使用原来的 Tailscale 手机入口。'
        : '暂时无法检查登录状态，无需重新输入令牌，请重试连接。';
    } catch {
      status.textContent = '暂时连接不上面板，请检查 Tailscale 或网络后重试；这不代表登录已过期。';
    }
    retry.hidden = false;
  }
  retry.addEventListener('click', restoreSession);
  restoreSession();

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    button.disabled = true;
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: document.getElementById('token').value }),
      });
      if (res.ok) {
        // Verify the browser actually returns the HttpOnly cookie before
        // navigating. A rejected cookie must not create a silent login loop.
        const check = await fetch('/api/config', { credentials: 'same-origin', cache: 'no-store' });
        if (check.ok) location.replace('/');
        else error.textContent = check.status === 401
          ? '浏览器未保留登录凭证。请允许此网站使用 Cookie，并使用普通浏览窗口重试。'
          : '令牌已验证，但连接检查失败。请稍后重试。';
        return;
      }
      error.textContent = res.status === 429 ? '尝试次数过多，请稍后再试。' : '令牌不正确。';
    } catch {
      error.textContent = '无法连接面板服务。';
    } finally {
      button.disabled = false;
    }
  });
})();
