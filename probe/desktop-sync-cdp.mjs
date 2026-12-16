// Creates only a background target in an isolated context on the existing
// dedicated CDP 9222 browser. Live mode only reads; fixtures never contact SSH.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from '../src/config.mjs';
import { startTestPanel } from '../test/helpers.mjs';
import { fixtureSnapshot } from '../test/mock-herdr.mjs';

const live = process.argv.includes('--live-read-only');
const config = loadConfig();
const machine = '16427ed4b26de74dae5b14e86691dd42';
const footer = '\x1b[33mGPT-6.1-Sol high\x1b[0m · \x1b[32m/srv/TEST/workspace\x1b[0m · TEST SESSION';
const ompFooter = '\x1b[35m π ▶ TEST Model · high ▶─41%────1M─◀ TPS -- ◀ ⤵ 3.4M\x1b[0m\n╰─';
let panel, browser, page, contextId, offline = false;
const errors = [];

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') errors.push(message.params.entry.text);
    const task = pending.get(message.id);
    if (!task) return;
    pending.delete(message.id);
    clearTimeout(task.timer);
    message.error ? task.reject(new Error(message.error.message)) : task.resolve(message.result);
  });
  return {
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++seq;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout ${method}`)); }, 20000);
        pending.set(id, { resolve, reject, timer });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    close() { for (const task of pending.values()) clearTimeout(task.timer); ws.close(); },
  };
}
async function evaluate(expression) {
  const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function wait(expression, label) {
  const deadline = Date.now() + 25000;
  do {
    try { if (await evaluate(expression)) return; } catch { /* navigation */ }
    await sleep(200);
  } while (Date.now() < deadline);
  throw new Error(`UI timeout: ${label}`);
}
const click = id => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);

try {
  if (!live) {
    const snapshot = fixtureSnapshot();
    Object.assign(snapshot.agents[0], { title: 'TEST 自定义标题，桌面名称与手机同步', display_agent: 'vhr-123',
      tokens: { harness_vhr_codex: 'VHR Codex', vhr_task: 'TEST 任务队列' } });
    snapshot.tabs[0].label = 'vhr-123';
    Object.assign(snapshot.agents[1], { agent: 'maki', display_agent: '━━━━━ TEST 保留分隔 ━━━━━', title: '━━━━━━━━━━━━━━━━━━━━━━' });
    Object.assign(snapshot.agents[3], { title: 'TEST OMP 标题', tokens: { harness_omp: 'OMP', short_model: 'deepseek' } });
    for (let n = 5; n <= 25; n++) {
      const title = `TEST ${n} 手机布局长标题 ${'wordWithoutBreak'.repeat(4)}`;
      const pane = { ...snapshot.panes[0], pane_id: `w1:p${n}`, terminal_id: `test_${n}`, title };
      snapshot.panes.push(pane);
      snapshot.agents.push({ ...pane });
    }
    panel = await startTestPanel({ label: 'desktop-sync-ui', herdrConfigPath: config.herdrConfigPath,
      remoteMachineIds: [machine], remoteRunner: async args => {
        if (offline) throw new Error('TEST offline');
        if (args[0] === 'machine') return JSON.stringify([{ id: machine, label: 'TEST Azure-Agent', enabled: true }]);
        if (args[2] === 'api') return JSON.stringify({ result: snapshot });
        assert.equal(args[2], 'pane');
        assert.equal(args[3], 'read');
        return args[4] === 'w2:p1' ? `TEST remote OMP output\n${ompFooter}` : `TEST remote Codex output\n› \x1b[2mAsk Codex\x1b[0m\n\n${footer}`;
      } });
    panel.mock.setSnapshot(snapshot);
    panel.mock.setPaneText(`TEST local output\n› \x1b[2mAsk Codex\x1b[0m\n\n${footer}`);
  }
  const base = panel?.base ?? `http://127.0.0.1:${config.port}`;
  const token = panel?.token ?? config.token ?? fs.readFileSync(config.tokenFile, 'utf8').trim();
  const version = await (await fetch('http://127.0.0.1:9222/json/version')).json();
  browser = await connect(version.webSocketDebuggerUrl);
  ({ browserContextId: contextId } = await browser.send('Target.createBrowserContext', { disposeOnDetach: true }));
  const { targetId } = await browser.send('Target.createTarget', {
    url: 'about:blank', browserContextId: contextId, background: true,
  });
  const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  page = await connect(targets.find(target => target.id === targetId).webSocketDebuggerUrl);
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await page.send('Log.enable');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__probeReads=[];
    const originalFetch=window.fetch.bind(window);
    window.fetch=async (...args)=>{
      const response=await originalFetch(...args);
      if(String(args[0]).includes('/read?') && response.ok){
        const r=await response.clone().json();
        window.__probeReads.push({id:r.paneId,source:r.source,footer:!!r.desktopStatus});
      }
      return response;
    };` });
  const login = await fetch(`${base}/api/login`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const split = cookie.indexOf('=');
  await page.send('Network.setCookie', { url: base, name: cookie.slice(0, split),
    value: cookie.slice(split + 1), httpOnly: true, sameSite: 'Strict', path: '/' });
  await page.send('Page.navigate', { url: `${base}/?probe=desktop-sync` });
  await wait('document.querySelectorAll(".card[data-pane^=\'r:\']").length>=2', 'remote cards');

  for (const [width, height] of [[320, 568], [393, 852], [1280, 800]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 720 });
    await sleep(300);
    const result = await evaluate(`(async () => {
      const {view}=await fetch('/api/session').then(r=>r.json());
      const cards=Array.from(document.querySelectorAll('.card'));
      let mismatch=0,overflow=0,overlap=0;
      for(const node of cards){
        const card=view.agents.find(c=>c.paneId===node.dataset.pane),rect=node.getBoundingClientRect();
        const expected=card.sidebarRows.flat(),actual=Array.from(node.querySelectorAll('[data-token]'));
        if(actual.length!==expected.length) mismatch++;
        actual.forEach((e,i)=>{
          const s=expected[i]; if(!s || e.dataset.token!==s.token || (s.token!=='state_icon' && e.textContent!==s.text))mismatch++;
          if(s?.fg && e.style.color){
            const tmp=document.createElement('span');tmp.style.color=s.fg;
            if(tmp.style.color!==e.style.color)mismatch++;
          }
          const r=e.getBoundingClientRect();
          if(r.right>rect.right+1 || r.bottom>rect.bottom+1)overflow++;
        });
      }
      for(let i=0;i<cards.length;i++)for(let j=i+1;j<cards.length;j++){
        const a=cards[i].getBoundingClientRect(),b=cards[j].getBoundingClientRect();
        if(a.left<b.right-1&&a.right>b.left+1&&a.top<b.bottom-1&&a.bottom>b.top+1)overlap++;
      }
      return {cards:cards.length,mismatch,overflow,overlap,horizontalOverflow:document.documentElement.scrollWidth>innerWidth,
        sources:document.querySelectorAll('.source-state').length,
        divider:document.querySelectorAll('.separator').length};
    })()`);
    assert.equal(result.mismatch, 0, 'rendered rows match server style values');
    assert.equal(result.overflow, 0, `${width}: card text stays inside its row`);
    assert.equal(result.overlap, 0, `${width}: cards do not overlap`);
    assert.equal(result.horizontalOverflow, false);
    assert.ok(result.sources >= 2);
    if (!live) assert.equal(result.divider, 2);
    if (!live) {
      fs.mkdirSync('probe/evidence', { recursive: true });
      const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.resolve(`probe/evidence/desktop-sync-${width}.png`), Buffer.from(shot.data, 'base64'));
    }
    console.log(JSON.stringify({ pass: true, live, width, ...result }));
  }
  await page.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 1, mobile: true });
  // Force a render of our background target after emulated resize, without
  // activating the tab. Chromium otherwise defers resize events/animation frames.
  await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await sleep(300);
  for (const remote of [true, false]) for (const harness of ['codex', 'omp']) {
    const selector = remote ? '.card[data-pane^="r:"]' : '.card:not([data-pane^="r:"])';
    const id = await evaluate(`document.querySelector('${selector}[data-harness="${harness}"]').dataset.pane`);
    if (panel && !remote) panel.mock.setPaneText(harness === 'omp'
      ? `TEST local OMP output\n${ompFooter}` : `TEST local output\n› \x1b[2mAsk Codex\x1b[0m\n\n${footer}`);
    await evaluate(`document.querySelector('[data-pane="${id}"]').click()`);
    await wait(`document.getElementById('desktop-status').dataset.stale==='false'`, `${harness} live footer`);
    const result = await evaluate(`(() => {
      const status=document.getElementById('desktop-status'), term=document.getElementById('term-wrap');
      return {footerChars:document.getElementById('desktop-statusline').textContent.length,
        colors:document.querySelectorAll('#desktop-statusline span').length,
        pinned:Math.abs(status.getBoundingClientRect().bottom-innerHeight)<2,
        footerBottom:status.getBoundingClientRect().bottom,windowHeight:innerHeight,
        viewportHeight:visualViewport.height,viewportScale:visualViewport.scale,
        termHeight:term.getBoundingClientRect().height,
        readOnly:document.getElementById('composer').hidden&&document.getElementById('menu-controls').hidden&&document.getElementById('open-model').hidden&&document.getElementById('open-plan').hidden&&document.getElementById('attach-image').disabled};
    })()`);
    assert.equal(result.readOnly, remote);
    assert.ok(result.pinned && result.termHeight > 100 && result.colors > 0, JSON.stringify(result));
    if (!live) {
      const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.resolve(`probe/evidence/desktop-sync-${remote ? '' : 'local-'}${harness}.png`), Buffer.from(shot.data, 'base64'));
    }
    await click('output-mode');
    await wait(`window.__probeReads.some(r=>r.id===${JSON.stringify(id)}&&r.source==='recent'&&r.footer) && document.getElementById('desktop-status').dataset.stale==='false'`, `${harness} history with current footer`);
    console.log(JSON.stringify({ pass: true, live, remote, harness, ...result, historyFooter: true }));
    await click('back');
  }
  if (!live) {
    offline = true;
    panel.panel.remotes.entries.get(machine).nextAt = 0;
    await panel.panel.remotes.refresh();
    await wait(`document.querySelector('.card-source.source-offline')`, 'cloud offline cache badge');
    assert.equal(await evaluate(`document.getElementById('sources').firstElementChild.textContent.includes('已连接')`), true);
    console.log(JSON.stringify({ pass: true, cloudOfflineLabel: true, localUnaffected: true }));
  }
  await evaluate(`document.querySelector('.card:not([data-pane^="r:"]):not(.separator)').click()`);
  await wait(`!document.getElementById('composer').hidden && !document.getElementById('menu-controls').hidden`, 'local controls restored');
  await click('back');
  await page.send('Page.reload');
  await wait('document.querySelectorAll(".card").length>0', 'cookie survives refresh');
  assert.deepEqual(errors, []);
  if (panel) {
    assert.equal(panel.mock.callsTo('pane.send_text').length, 0);
    assert.equal(panel.mock.callsTo('pane.send_keys').length, 0);
  }
  console.log(JSON.stringify({ pass: true, live, localControlsRestored: true, refreshWithoutToken: true, browserErrors: 0 }));
} finally {
  page?.close();
  if (contextId) await browser?.send('Target.disposeBrowserContext', { browserContextId: contextId });
  browser?.close();
  await panel?.stop();
}
