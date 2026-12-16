// Formal phone entry + real Herdr shell processes. Only owned test workspace is mutated.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { HerdrPipe } from '../src/herdr-pipe.mjs';
import { loadConfig } from '../src/config.mjs';
import { mobilePage } from './cdp-client.mjs';
import { sleep, waitForAsync } from '../test/live-helpers.mjs';

const config = loadConfig(), base = config.publicUrl || `http://127.0.0.1:${config.port}`;
const pipe = new HerdrPipe({ pipePath: config.herdrPipe, extraMethods:
  ['workspace.create', 'workspace.close', 'tab.create', 'pane.report_agent', 'pane.report_metadata'] });
const snapshot = async () => { const result = await pipe.call('session.snapshot', {}); return result.snapshot ?? result; };
const before = await snapshot();
let workspace, browser, evaluate;
try {
  const created = await pipe.call('workspace.create', { label: 'TEST-phone-swipe-actions', focus: false });
  workspace = created.workspace.workspace_id;
  const marker = created.root_pane;
  await pipe.call('pane.report_metadata', { pane_id: marker.pane_id, source: 'custom:phone-swipe-test',
    title: '────────────────────', display_agent: '━━━━ 保留分隔 ━━━━',
    tokens: { sidebar_separator: 'workspace-retention' } });
  await pipe.call('pane.report_agent', { pane_id: marker.pane_id,
    source: 'custom:phone-swipe-test', agent: 'maki', state: 'idle' });
  const panes = [];
  for (const label of ['TEST-swipe-sleep', 'TEST-swipe-close']) {
    const tab = await pipe.call('tab.create', { workspace_id: workspace, label, focus: false });
    const pane = tab.root_pane;
    panes.push(pane);
    await pipe.call('pane.report_metadata', { pane_id: pane.pane_id, source: 'custom:phone-swipe-test', title: label });
    // Explicit test classification: these are disposable real shell processes,
    // not a production Codex session and no prompt is submitted.
    await pipe.call('pane.report_agent', { pane_id: pane.pane_id,
      source: 'custom:phone-swipe-test', agent: 'codex', state: 'idle' });
  }
  const login = await fetch(new URL('/api/login', base), { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }) });
  assert.equal(login.status, 200);
  browser = await mobilePage(base, login.headers.getSetCookie()[0].split(';')[0]);
  const { page } = browser;
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 12000, label, 100);
  const touch = (type, x, y) => page.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }],
  });
  const point = selector => evaluate(`(() => {
    const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return {x:r.x+r.width/2,y:r.y+r.height/2};
  })()`);
  const selector = pane => `.card[data-pane="${pane.pane_id}"]`;
  const tap = async selector => {
    const p = await point(selector);
    await touch('touchStart', p.x, p.y); await sleep(35); await touch('touchEnd'); await sleep(160);
  };
  const swipe = async (pane, dx) => {
    const p = await point(selector(pane));
    await touch('touchStart', p.x, p.y);
    for (let n = 1; n <= 8; n++) { await touch('touchMove', p.x + dx * n / 8, p.y); await sleep(20); }
    await touch('touchEnd'); await sleep(400);
  };
  await wait(`document.getElementById('chips').textContent.includes('TEST-phone-swipe-actions')`, 'test workspace visible');
  await evaluate(`[...document.querySelectorAll('#chips button')].find(n=>n.textContent.includes('TEST-phone-swipe-actions')).click()`);
  // Desktop layout controllers may insert an additional local/cloud divider.
  await wait(panes.map(pane => `!!document.querySelector('${selector(pane)}')`).join(' && ')
    + ` && !!document.querySelector('${selector(marker)}')`, 'owned target identities and retention marker');
  for (const [url, local] of [['/card-swipe.js', 'public/card-swipe.js'], ['/app.js', 'public/app.js'],
    ['/phone-ui.css', 'public/phone-ui.css']]) {
    const served = await evaluate(`fetch('${url}').then(r=>r.text())`);
    assert.equal(served, fs.readFileSync(local, 'utf8'), `${url} loaded current source`);
  }
  await swipe(panes[0], 120);
  await tap(`${selector(panes[0])} .card-swipe-park`);
  await wait(`document.getElementById('card-action-message').textContent.includes('已移入休眠栏')`, 'live move complete');
  const afterMove = await snapshot();
  const order = afterMove.tabs.filter(tab => tab.workspace_id === workspace).map(tab => tab.tab_id);
  assert.ok(order.indexOf(panes[0].tab_id) < order.indexOf(marker.tab_id), 'desktop shows target above its own marker');
  await swipe(panes[1], -120);
  await tap(`${selector(panes[1])} .card-swipe-close`);
  await wait(`document.getElementById('agent-action-dialog').open`, 'live close confirmation');
  await tap('#agent-action-confirm');
  await wait(`!document.querySelector('${selector(panes[1])}')`, 'live close complete');
  const afterClose = await snapshot();
  assert.ok(!afterClose.panes.some(pane => pane.terminal_id === panes[1].terminal_id));
  assert.ok(afterClose.panes.some(pane => pane.terminal_id === panes[0].terminal_id), 'other test process remains');
  assert.equal(afterClose.focused_pane_id, before.focused_pane_id, 'desktop focus remains unchanged');
  for (const pane of before.panes) assert.ok(afterClose.panes.some(current => current.terminal_id === pane.terminal_id),
    'original business terminals remain');
  assert.deepEqual(await evaluate('window.__errors'), []);
  assert.ok((await evaluate('window.__writes')).every(write => write.status === 200));
  const image = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync('probe/evidence/card-swipe-deployed.png', Buffer.from(image.data, 'base64'));
  const evidence = { passed: true, formalHttpsEntry: base.startsWith('https:'),
    realDesktopOrderVerified: true, actualTestTerminalClosed: true, originalTerminalsPreserved: true,
    desktopFocusPreserved: true, servedAssetsMatch: true, physicalSafariTested: false,
    nativeAgentParkingTested: false, note: 'Tests owned real shell processes; parking safety stays with existing watcher.' };
  fs.writeFileSync('probe/evidence/card-swipe-deployed.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} catch (error) {
  console.error('LIVE SWIPE', await evaluate?.(`({
    errors:window.__errors,writes:window.__writes,
    feedback:document.getElementById('card-action-message')?.textContent,
    cards:[...document.querySelectorAll('#cards>.card')].map(n=>({pane:n.dataset.pane,harness:n.dataset.harness,title:n.title})),
    chips:[...document.querySelectorAll('#chips button.active')].map(n=>n.textContent)
  })`).catch(() => null));
  const current = await snapshot();
  console.error('OWNED TEST STATE', JSON.stringify({
    panes: current.panes.filter(pane => pane.workspace_id === workspace),
    tabs: current.tabs.filter(tab => tab.workspace_id === workspace),
  }));
  throw error;
} finally {
  await browser?.close();
  if (workspace) await pipe.call('workspace.close', { workspace_id: workspace });
}
