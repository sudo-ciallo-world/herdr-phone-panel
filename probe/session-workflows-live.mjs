// Dedicated CDP browser, owned workspaces only; never sends a model prompt.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from '../src/config.mjs';
import { RAW_PIPE } from '../test/live-helpers.mjs';
import { codexContext, plainTerminal } from '../public/terminal-context.js';
const config = loadConfig(), base = `http://localhost:${config.port}`, pipe = RAW_PIPE();
const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }) });
assert.equal(login.status, 200);
const cookie = login.headers.get('set-cookie').split(';')[0];
const api = async route => (await fetch(`${base}${route}`, { headers: { cookie } })).json();
async function connect(url) {
  const socket = new WebSocket(url), pending = new Map(); let seq = 0;
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', ({ data }) => {
    const value = JSON.parse(data), p = pending.get(value.id);
    if (!p) return;
    pending.delete(value.id); clearTimeout(p.timer);
    value.error ? p.reject(new Error(value.error.message)) : p.resolve(value.result);
  });
  return { close: () => socket.close(), send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++seq, timer = setTimeout(() => { pending.delete(id); reject(new Error(method)); }, 20000);
      pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
    });
  } };
}
const version = await (await fetch('http://127.0.0.1:9222/json/version')).json();
const browser = await connect(version.webSocketDebuggerUrl);
let context, page, lastPane;
const owned = new Set();
const ownedTerminals = new Map();
const remoteOwned = [];
const evaluate = async expression => {
  const r = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
try {
  context = (await browser.send('Target.createBrowserContext')).browserContextId;
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId: context, background: true });
  const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
  page = await connect(targets.find(t => t.id === targetId).webSocketDebuggerUrl);
  await page.send('Page.enable');
  const wait = async (check, label, ms = 45000) => {
    const until = Date.now() + ms;
    do { if (await check()) return; await sleep(300); } while (Date.now() < until);
    throw new Error(`Timeout ${label}`);
  };
  const click = id => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
  const fill = (id, value) => evaluate(`document.getElementById(${JSON.stringify(id)}).value=${JSON.stringify(value)};
    document.getElementById(${JSON.stringify(id)}).dispatchEvent(new Event('input',{bubbles:true}))`);
  const split = cookie.indexOf('=');
  await page.send('Network.setCookie', { url: base, name: cookie.slice(0, split), value: cookie.slice(split + 1),
    httpOnly: true, sameSite: 'Strict', path: '/' });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__created=[]; window.__errors=[];
    window.addEventListener('error', e=>window.__errors.push(e.message));
    window.__writes=[];
    const original=window.fetch.bind(window);
    window.fetch=async (...args)=>{ const r=await original(...args);
      if(args[0]==='/api/sessions' && args[1]?.method==='POST') window.__created.push(await r.clone().json());
      if(args[1]?.method==='POST' && String(args[0]).startsWith('/api/panes/')) {
        const data=await r.clone().json(); window.__writes.push({route:args[0],status:r.status,
          error:data.error,reason:data.reason,phase:data.phase,outcome:data.outcome});
      }
      return r; };` });
  await page.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 1, mobile: true });
  await page.send('Page.navigate', { url: base });
  await wait(() => evaluate(`document.querySelectorAll('.card').length>0`), 'list');
  if (!process.argv.includes('--inventory-only')) {
  await click('new-session');
  await wait(() => evaluate(`document.getElementById('new-session-dialog').open &&
    !document.getElementById('new-session-submit').disabled`), 'new form');
  await fill('new-cwd', config.root);
  await fill('new-label', 'PHONE-WORKFLOW-TEST');
  await fill('new-harness', 'codex');
  fs.mkdirSync('probe/evidence', { recursive: true });
  const capture = async name => {
    const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(`probe/evidence/${name}.png`, Buffer.from(shot.data, 'base64'));
  };
  await capture('session-create-mobile');
  await click('new-session-submit');
  await wait(() => evaluate(`window.__created.length===1`), 'create result', 65000);
  let result = await evaluate(`window.__created[0]`);
  if (result.paneId) { owned.add(result.paneId.split(':')[0]); ownedTerminals.set(result.paneId, result.terminalId); }
  await wait(async () => {
    result = await api(`/api/sessions/${result.operationId}`);
    return !['creating', 'terminal-created', 'starting-agent'].includes(result.phase);
  }, 'background startup', 120000);
  console.log('CREATE', JSON.stringify({ operationId: result.operationId, paneId: result.paneId, phase: result.phase }));
  assert.equal(result.phase, 'ready');
  await click('new-session-result');
  const paneId = result.paneId;
  lastPane = paneId;
  const read = async () => {
    const r = await pipe.call('pane.read', { pane_id: paneId, source: 'visible', lines: 1000, format: 'ansi', strip_ansi: false });
    return r.read ?? r;
  };
  let skippedUpdate = false;
  await wait(async () => {
    const r = await read();
    const plain = plainTerminal(r.text);
    if (!skippedUpdate && /Update available/.test(plain) && /esc skip/.test(plain)) {
      skippedUpdate = true;
      await pipe.call('pane.send_keys', { pane_id: paneId, keys: ['esc'] });
    }
    return codexContext(r.text, r).state === 'empty';
  }, 'Codex ready');
  await wait(() => evaluate(`!document.getElementById('send').disabled && !document.getElementById('pane-view').hidden`), 'composer');
  // /status produces a visible marker which /new must clear, without a model call.
  await fill('input', '/status'); await click('send');
  await wait(async () => /Session:|Session ID|session id/i.test(plainTerminal((await read()).text)), 'status rendered');
  await wait(() => evaluate(`!document.getElementById('send').disabled`), 'status settled');
  await fill('input', '/new'); await click('send');
  await wait(async () => {
    const r = await read();
    return codexContext(r.text, r).state === 'empty' && !/Session:|Session ID|session id/i.test(plainTerminal(r.text));
  }, 'new chat clears prior status');
  console.log('PASS real /status -> /new with no model prompt');
  await wait(() => evaluate(`!document.getElementById('open-model').disabled`), 'model available');
  await click('open-model');
  await wait(() => evaluate(`document.getElementById('term').textContent.includes('Select Model')`), 'model menu');
  await click('menu-down');
  await wait(() => evaluate(`!document.getElementById('menu-up').disabled`), 'down settled');
  await click('menu-up');
  await wait(() => evaluate(`!document.getElementById('menu-cancel').disabled`), 'up settled');
  await click('menu-cancel');
  await wait(() => evaluate(`!document.getElementById('send').disabled`), 'menu returned');
  await capture('session-new-chat-mobile');
  await click('menu-done');
  await wait(() => evaluate(`document.getElementById('terminal-settings').open`), 'More');
  assert.equal(await evaluate(`!!document.querySelector('[data-quick-command="/resume"]')`), true);
  await click('new-session-more');
  await wait(() => evaluate(`!document.getElementById('new-session-again').hidden`), 'previous operation');
  await click('new-session-again');
  await wait(() => evaluate(`!document.getElementById('new-session-submit').disabled`), 'new form');
  await fill('new-harness', 'terminal');
  await fill('new-label', 'PHONE-WORKFLOW-TAB');
  await click('new-session-submit');
  await wait(() => evaluate(`window.__created.length===2`), 'second tab');
  const tab = await evaluate(`window.__created[1]`);
  assert.equal(tab.phase, 'ready');
  await click('new-session-result');
  assert.equal(tab.paneId.split(':')[0], paneId.split(':')[0]);
  assert.equal(tab.target.cwd, config.root);
  const view = await api('/api/session');
  const actualTab = view.view.agents.find(c => c.paneId === tab.paneId);
  assert.ok(actualTab);
  assert.equal(path.win32.resolve(actualTab.cwd).toLowerCase(), path.win32.resolve(config.root).toLowerCase());
  assert.equal(await evaluate(`document.documentElement.scrollWidth>innerWidth`), false);
  assert.deepEqual(await evaluate(`window.__errors`), []);
  console.log(JSON.stringify({ pass: true, newWorkspace: true, chosenDirectory: true,
    newTabInWorkspace: true, codexStarted: true, slashNew: true, modelNavigation: true }));
  if (process.argv.includes('--cloud')) {
    const machine = view.view.sources.find(source => source.connected);
    assert.ok(machine, 'connected saved remote machine');
    await click('menu-done'); await click('new-session-more');
    await click('new-session-again');
    await wait(() => evaluate(`!document.getElementById('new-session-submit').disabled`), 'cloud form');
    await fill('new-machine', machine.id);
    await evaluate(`document.getElementById('new-machine').dispatchEvent(new Event('change'))`);
    await fill('new-workspace', '');
    await fill('new-cwd', '/tmp');
    await fill('new-harness', 'terminal');
    await fill('new-label', 'PHONE-REMOTE-WORKFLOW-TEST');
    await click('new-session-submit');
    await wait(() => evaluate(`window.__created.length===3`), 'remote create', 65000);
    const remote = await evaluate(`window.__created[2]`);
    if (remote.paneId) remoteOwned.push({ machine: machine.id, workspace: remote.paneId.split(':')[2] });
    assert.equal(remote.phase, 'ready', JSON.stringify(remote));
    await click('new-session-result');
    const remoteView = await api('/api/session');
    assert.equal(remoteView.view.agents.find(c => c.paneId === remote.paneId)?.cwd, '/tmp');
    await wait(() => evaluate(`!document.getElementById('send').disabled`), 'remote composer');
    await fill('input', `printf '\\n%s\\n' 'PHONE_CLOUD_'\"WORKFLOW_OK\"`);
    await click('send');
    await wait(() => evaluate(`document.getElementById('term').textContent.includes('PHONE_CLOUD_WORKFLOW_OK')`), 'remote input');
    console.log('PASS cloud workspace, actual /tmp directory and phone input via saved machine');
    await click('back');
  }
  }
  if (process.argv.includes('--cloud') || process.argv.includes('--inventory-only')) {
    const remoteView = await api('/api/session');
    for (const harness of ['codex', 'omp']) {
      const card = remoteView.view.agents.find(c => c.remote && c.harness === harness);
      if (!card) {
        console.log(`NOT RUN live cloud ${harness}: no active pane of this harness`);
        continue;
      }
      await evaluate(`document.querySelector('[data-pane="${card.paneId}"]').click()`);
      await wait(() => evaluate(`document.getElementById('term').textContent.length>40 &&
        !document.getElementById('menu-controls').hidden && !document.getElementById('open-model').hidden`), `remote ${harness} controls`);
      await click('back');
      console.log(`PASS live cloud ${harness} output and controls (read-only check)`);
    }
  }
} catch (error) {
  if (page) console.error('OWNED TEST UI', await evaluate(`({
    note:document.getElementById('term-note')?.textContent,
    context:document.getElementById('terminal-context')?.textContent,
    draftVisible:!document.getElementById('draft-resolution')?.hidden,
    input:document.getElementById('input')?.value,
    modelDisabled:document.getElementById('open-model')?.disabled,
    errors:window.__errors,writes:window.__writes
  })`));
  if (lastPane) {
    const frame = await pipe.call('pane.read', { pane_id: lastPane, source: 'visible', lines: 100, format: 'text' });
    console.error('OWNED TEST VIEWPORT', (frame.read ?? frame).text);
  }
  throw error;
} finally {
  page?.close();
  if (context) await browser.send('Target.disposeBrowserContext', { browserContextId: context });
  browser.close();
  for (const workspace_id of owned) {
    const raw = await pipe.call('session.snapshot', {}), snapshot = raw.snapshot ?? raw;
    assert.equal(snapshot.workspaces.find(w => w.workspace_id === workspace_id)?.label, 'PHONE-WORKFLOW-TEST');
    for (const [paneId, terminalId] of ownedTerminals) {
      if (paneId.split(':')[0] === workspace_id) assert.equal(snapshot.panes.find(p => p.pane_id === paneId)?.terminal_id, terminalId);
    }
    await pipe.call('workspace.close', { workspace_id });
  }
  for (const entry of remoteOwned) {
    const raw = JSON.parse((await promisify(execFile)(config.herdrExecutable,
      ['--machine', entry.machine, 'api', 'snapshot'], { windowsHide: true, timeout: 15000 })).stdout);
    const snapshot = raw.result?.snapshot ?? raw.result ?? raw.snapshot ?? raw;
    assert.equal(snapshot.workspaces.find(w => w.workspace_id === entry.workspace)?.label, 'PHONE-REMOTE-WORKFLOW-TEST');
    await promisify(execFile)(config.herdrExecutable,
      ['--machine', entry.machine, 'workspace', 'close', entry.workspace], { windowsHide: true, timeout: 15000 });
  }
}
