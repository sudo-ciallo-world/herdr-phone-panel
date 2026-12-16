// Dedicated existing debug browser only. No launching windows or user-tab changes.
export async function connectCDP(url, { timeoutMs = 15000 } = {}) {
  const ws = new WebSocket(url), pending = new Map(); let sequence = 0;
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  ws.addEventListener('message', ({ data }) => {
    const result = JSON.parse(data), task = pending.get(result.id);
    if (!task) return;
    pending.delete(result.id); clearTimeout(task.timer);
    result.error ? task.reject(new Error(result.error.message)) : task.resolve(result.result);
  });
  return { close: () => ws.close(), send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error(method)); }, timeoutMs);
      pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }));
    });
  } };
}

export async function mobilePage(base, cookie, options) {
  const version = await (await fetch('http://127.0.0.1:9222/json/version')).json();
  const browser = await connectCDP(version.webSocketDebuggerUrl, options);
  const context = (await browser.send('Target.createBrowserContext')).browserContextId;
  let page;
  try {
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId: context, background: true });
    const tabs = await (await fetch('http://127.0.0.1:9222/json/list')).json();
    page = await connectCDP(tabs.find(t => t.id === targetId).webSocketDebuggerUrl, options);
    await page.send('Page.enable');
    const index = cookie.indexOf('=');
    await page.send('Network.setCookie', { url: base, name: cookie.slice(0, index), value: cookie.slice(index + 1),
      httpOnly: true, sameSite: 'Strict', path: '/' });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.__errors=[]; window.addEventListener('error', e=>window.__errors.push(e.message));
      window.__writes=[]; const original=fetch.bind(window); window.fetch=async(...args)=>{
        const r=await original(...args); if(args[1]?.method==='POST')
          window.__writes.push({url:args[0],status:r.status}); return r; };` });
    await page.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 1, mobile: true });
    await page.send('Page.navigate', { url: base });
    return { page, async close() {
      page.close(); await browser.send('Target.disposeBrowserContext', { browserContextId: context }); browser.close();
    } };
  } catch (error) {
    page?.close(); await browser.send('Target.disposeBrowserContext', { browserContextId: context }); browser.close();
    throw error;
  }
}
