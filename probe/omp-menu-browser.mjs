// Real installed OMP, isolated settings, real mobile buttons in the dedicated CDP browser.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.mjs';
import { RAW_PIPE, sleep, waitForAsync } from '../test/live-helpers.mjs';
import { plainTerminal } from '../public/terminal-context.js';
const fixture = JSON.parse(fs.readFileSync('probe/evidence/omp-menu-fixture.json'));
const { pane } = fixture;
const pipe = RAW_PIPE();
const config = loadConfig(), base = `http://localhost:${config.port}`;
async function connect(url) {
  const ws = new WebSocket(url), pending = new Map(); let sequence = 0;
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true });
  });
  ws.addEventListener('message', ({ data }) => {
    const result = JSON.parse(data), task = pending.get(result.id);
    if (!task) return;
    pending.delete(result.id); clearTimeout(task.timer);
    result.error ? task.reject(new Error(result.error.message)) : task.resolve(result.result);
  });
  return { close: () => ws.close(), send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error(method)); }, 15000);
      pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }));
    });
  } };
}
const version = await (await fetch('http://127.0.0.1:9222/json/version')).json();
const browser = await connect(version.webSocketDebuggerUrl);
let context, page;
const evaluate = async expression => {
  const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
};
const wait = (expression, label) => waitForAsync(() => evaluate(expression), 15000, label);
const click = async id => {
  await wait(`!document.getElementById(${JSON.stringify(id)}).disabled`, `${id} enabled`);
  await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
  await sleep(450);
};
const fill = (id, value) => evaluate(`document.getElementById(${JSON.stringify(id)}).value=${JSON.stringify(value)}`);
const shot = async name => {
  const result = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(`probe/evidence/${name}.png`, Buffer.from(result.data, 'base64'));
};
const term = () => evaluate(`document.getElementById('term').textContent`);
try {
  context = (await browser.send('Target.createBrowserContext')).browserContextId;
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId: context, background: true });
  const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  page = await connect(targets.find(t => t.id === targetId).webSocketDebuggerUrl);
  await page.send('Page.enable');
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0], index = cookie.indexOf('=');
  await page.send('Network.setCookie', { url: base, name: cookie.slice(0, index), value: cookie.slice(index + 1),
    httpOnly: true, sameSite: 'Strict', path: '/' });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__errors=[]; window.addEventListener('error', e=>window.__errors.push(e.message));
    window.__writes=[]; const original=fetch.bind(window); window.fetch=async(...args)=>{
      const r=await original(...args); if(args[1]?.method==='POST' && String(args[0]).includes('/api/panes/'))
      window.__writes.push({url:args[0],status:r.status,body:await r.clone().json()}); return r; };` });
  await page.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 1, mobile: true });
  await page.send('Page.navigate', { url: base });
  await wait(`!!document.querySelector('[data-pane="${pane.pane_id}"]')`, 'owned OMP card');
  await evaluate(`document.querySelector('[data-pane="${pane.pane_id}"]').click()`);
  if (process.argv.includes('--finish')) {
    await wait(`document.getElementById('desktop-statusline').textContent.includes('phone-beta')`, 'actual switched statusline');
    assert.equal(await evaluate(`document.getElementById('statusline-state').textContent`), '原色 · 实时');
    await shot('omp-switched-mobile');
    await click('open-model');
    await wait(`!document.getElementById('omp-menu-state').hidden`, 'session picker detected');
    assert.equal(await evaluate(`document.getElementById('term-note').hidden`), true, 'opening notice cleared');
    await shot('omp-picker-mobile-final');
    for (const [width, height] of [[320, 568], [393, 600], [1024, 768]]) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      await sleep(200);
      const layout = await evaluate(`(() => {
        const term=document.getElementById('term-wrap').getBoundingClientRect();
        const controls=document.getElementById('menu-controls').getBoundingClientRect();
        const footer=document.getElementById('desktop-status').getBoundingClientRect();
        return {overflow:document.documentElement.scrollWidth>innerWidth,termHeight:term.height,
          overlap:term.bottom>controls.top+1,footerBottom:footer.bottom,height:innerHeight};
      })()`);
      assert.equal(layout.overflow, false, JSON.stringify(layout));
      assert.ok(layout.termHeight > 60, JSON.stringify(layout));
      assert.equal(layout.overlap, false, JSON.stringify(layout));
      assert.ok(layout.footerBottom <= layout.height + 1, JSON.stringify(layout));
      await shot(`omp-picker-${width}x${height}`);
    }
    await click('menu-cancel');
    await wait(`!document.getElementById('composer').hidden`, 'cancel returns to composer');
    assert.deepEqual(await evaluate('window.__errors'), []);
    console.log(JSON.stringify({ pass: true, statusline: 'phone-beta', nativeColors: true,
      layouts: ['393x852', '320x568', '393x600', '1024x768'], cancel: true }));
  } else {
  await wait(`!document.getElementById('omp-menu-state').hidden`, 'detect actual /model hub');
  assert.equal(await evaluate(`document.getElementById('composer').hidden`), true);
  await click('menu-right');
  await fill('menu-search-input', 'phone-beta'); await click('menu-search-send');
  await wait(`document.getElementById('omp-menu-selection').textContent.includes('phone-beta')`, 'search selected beta');
  await click('menu-select');
  await wait(`document.getElementById('omp-menu-footer').textContent.includes('[ default ]')`, 'Enter opens role chips');
  assert.equal(await evaluate(`document.getElementById('menu-search-form').hidden`), true);
  await click('menu-right');
  await wait(`document.getElementById('omp-menu-footer').textContent.includes('[ smol ]')`, 'right selects next chip');
  await click('menu-left');
  await wait(`document.getElementById('omp-menu-footer').textContent.includes('[ default ]')`, 'left selects previous chip');
  await shot('omp-role-mobile');
  await click('menu-cancel'); // role chips
  await click('menu-cancel'); // query
  await click('menu-cancel'); // hub
  await wait(`!document.getElementById('composer').hidden`, 'return to composer');
  await click('open-model');
  await wait(`document.getElementById('term').textContent.includes('Switch Model')`, 'session-only picker');
  await click('menu-down');
  await wait(`document.getElementById('omp-menu-selection').textContent.includes('phone-beta')`, 'down selects beta');
  await click('menu-up');
  await wait(`document.getElementById('omp-menu-selection').textContent.includes('phone-alpha')`, 'up selects alpha');
  await fill('menu-search-input', 'phone-beta'); await click('menu-search-send');
  await wait(`document.getElementById('omp-menu-selection').textContent.includes('phone-beta')`, 'picker search beta');
  await shot('omp-picker-mobile');
  await click('menu-select');
  await wait(`document.getElementById('term').textContent.includes('Session-only model: phone-test/phone-beta')`, 'actual model switch receipt');
  await wait(`!document.getElementById('composer').hidden`, 'picker closed');
  const result = await pipe.call('pane.read', { pane_id: pane.pane_id, source: 'visible', lines: 1000, format: 'ansi', strip_ansi: false });
  assert.match(plainTerminal((result.read ?? result).text), /π >.*phone-beta/);
  assert.equal(fs.readFileSync(`${fixture.home}/config.yml`, 'utf8').includes('phone-beta'), false, 'session switch does not persist role');
  await shot('omp-switched-mobile');
  assert.deepEqual(await evaluate('window.__errors'), []);
  assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false);
  const writes = await evaluate('window.__writes');
  assert.ok(writes.length > 10 && writes.every(w => w.status === 200), JSON.stringify(writes));
  console.log(JSON.stringify({ pass: true, pane: pane.pane_id, realOMP: true, hubSearch: true,
    roleChips: true, directions: true, pickerSearch: true, switched: 'phone-test/phone-beta', globalRoleUnchanged: true }));
  }
} catch (error) {
  if (page) {
    console.log('BROWSER', await evaluate(`({hint:document.getElementById('menu-hint')?.textContent,note:document.getElementById('term-note')?.textContent,errors:window.__errors,writes:window.__writes})`).catch(() => null));
    console.log('TERM', await term().catch(() => 'unavailable'));
    await shot('omp-failed-mobile').catch(() => {});
  }
  throw error;
} finally {
  if (page) page.close();
  if (context) await browser.send('Target.disposeBrowserContext', { browserContextId: context });
  browser.close();
  if (!process.argv.includes('--keep')) await pipe.call('workspace.close', { workspace_id: fixture.workspace });
}
