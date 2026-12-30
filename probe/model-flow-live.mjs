// Exercise the installed live Codex build in an owned terminal and disposable home.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { RAW_PIPE, PIPE_PATH, withLiveHerdr, waitForAsync, sleep } from '../test/live-helpers.mjs';
import { HerdrPipe } from '../src/herdr-pipe.mjs';
import { plainTerminal, codexContext } from '../public/terminal-context.js';
import { terminalActions } from '../public/terminal-actions.js';
import { mobilePage } from './cdp-client.mjs';
import { parseToml } from '../src/toml.mjs';
import { loadConfig } from '../src/config.mjs';

const pipe = RAW_PIPE(), baseline = process.argv.includes('--baseline');
const productionTui = process.argv.includes('--production-tui');
const snapshot = (await pipe.call('session.snapshot', {})).snapshot;
const priorPanes = new Set(snapshot.panes.map(row => row.pane_id));
const priorWorkspaces = new Set(snapshot.workspaces.map(row => row.workspace_id));
const sourcePane = snapshot.panes.find(row => row.agent === 'codex');
assert.ok(sourcePane, 'a running Codex build is required');
const info = await pipe.call('pane.process_info', { pane_id: sourcePane.pane_id });
const executable = info.process_info.foreground_processes.find(row => /codex\.exe$/i.test(row.argv0))?.argv0;
assert.ok(executable);
const version = execFileSync(executable, ['--version'], { windowsHide: true, encoding: 'utf8' }).trim();
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-model-flow-'));
const catalog = JSON.parse(fs.readFileSync('C:/Users/user/.codex/codex-model-catalog.json', 'utf8'));
const template = catalog.models.find(model => model.slug === 'gpt-6.1-sol');
const astra = catalog.models.find(model => model.slug === 'gpt-6-astra');
const localTui = parseToml(fs.readFileSync('C:/Users/user/.codex/config.toml', 'utf8')).tui;
assert.ok(template);
fs.writeFileSync(path.join(home, 'models.json'), JSON.stringify({ models: ['phone-probe', 'phone-probe-b'].map(slug =>
  ({ ...(productionTui && slug.endsWith('-b') ? astra : template), slug, display_name: slug })) }));
fs.writeFileSync(path.join(home, 'config.toml'), [
  'approval_policy = "never"', 'model_reasoning_effort = "xhigh"',
  `model_catalog_json = '${path.join(home, 'models.json')}'`,
  '[projects."X:\\\\projects\\\\debug+dev"]', 'trust_level = "trusted"',
  '[tui]', 'status_line = ["model-with-reasoning", "context-remaining"]', 'disable_paste_burst = true',
  ...(productionTui ? ['animations = false', 'fullscreen_transcript = true'] : []),
  '[tui.keymap.composer]', 'submit = "ctrl-shift-enter"',
  ...(productionTui ? ['[tui.keymap.editor]', `insert_newline = ${JSON.stringify(localTui.keymap.editor.insert_newline)}`] : []),
].join('\n'));
const requests = [];
const auxiliary = [];
const provider = http.createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    if (req.method !== 'POST' || !req.url.endsWith('/responses')) { res.writeHead(404); res.end(); return; }
    const payload = JSON.parse(body);
    console.log(JSON.stringify({ localProviderRequest: true, tools: payload.tools?.length ?? 0,
      hasPrompt: JSON.stringify(payload.input).includes('TEST PHONE SUBMIT'),
      hasQueue: JSON.stringify(payload.input).includes('TEST PHONE QUEUED') }));
    if ((payload.tools?.length ?? 0) < 3) {
      auxiliary.push({ model: payload.model, tools: payload.tools?.length ?? 0 });
      res.writeHead(503); res.end(); return;
    }
    const record = { payload, res, closed: false };
    requests.push(record);
    res.on('close', () => { record.closed = true; });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    res.write(`event: response.created\ndata: ${JSON.stringify({
      type: 'response.created', response: { id: `resp_test_${requests.length}`, object: 'response', status: 'in_progress', output: [] },
    })}\n\n`);
  });
});
const finish = record => record.res.end(`event: response.completed\ndata: ${JSON.stringify({
  type: 'response.completed', response: { id: 'resp_test', object: 'response', status: 'completed',
    model: record.payload.model, output: [], usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 } },
})}\n\n`);
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${provider.address().port}/v1`;
const deployed = process.argv.includes('--deployed');
const evidence = { version, baseline, productionTui, deployed, steps: [], trace: [], modelRequests: 0 };
const evidenceName = `model-flow-${deployed ? 'deployed' : baseline ? 'baseline' : 'live'}${productionTui ? '-production-tui' : ''}${process.argv.includes('--extended') ? '-extended' : ''}-${Date.now()}`;
const evidenceFile = `probe/evidence/${evidenceName}.json`;
let workspaceId, browser, read;
fs.mkdirSync('probe/evidence', { recursive: true });
const withPanel = deployed ? async run => {
  const config = loadConfig(), base = `http://127.0.0.1:${config.port}`;
  const response = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }) });
  assert.equal(response.status, 200);
  const cookie = response.headers.getSetCookie()[0].split(';')[0];
  return run({ base: () => base, cookie: async () => cookie,
    api: (route, options = {}) => fetch(`${base}${route}`, { ...options, headers: { ...options.headers, cookie } }) });
} : run => withLiveHerdr({ skip: reason => { throw new Error(reason); } }, run);
try {
  await withPanel(async ({ panel, api, base, cookie }) => {
    const created = await pipe.call('workspace.create', { label: 'TEST-phone-model-flow', cwd: 'X:\\projects\\debug+dev', focus: false });
    const id = (created.workspace ?? created).workspace_id;
    assert.ok(id && !priorWorkspaces.has(id), 'created workspace must be new');
    workspaceId = id;
    evidence.ownedWorkspace = id;
    const pane = await waitForAsync(async () => {
      const value = await pipe.call('session.snapshot', {});
      const panes = (value.snapshot ?? value).panes.filter(row => row.workspace_id === id);
      const createdPane = created.root_pane ?? created.pane;
      if (createdPane?.pane_id) return panes.find(row => row.pane_id === createdPane.pane_id);
      assert.ok(panes.length <= 1, 'cannot infer ownership from a shared workspace');
      return panes[0];
    }, 10000, 'owned pane');
    assert.ok(!priorPanes.has(pane.pane_id));
    evidence.ownedPane = pane.pane_id;
    evidence.ownedTerminal = pane.terminal_id;
    read = async () => {
      const result = await pipe.call('pane.read', { pane_id: pane.pane_id, source: 'visible', lines: 1000, format: 'ansi', strip_ansi: false });
      return (result.read ?? result).text;
    };
    await waitForAsync(async () => (await read()).includes('>'), 10000, 'owned shell ready');
    const launcher = path.resolve('probe/isolated-codex.mjs');
    await pipe.call('pane.send_text', { pane_id: pane.pane_id,
      text: `& '${process.execPath}' '${launcher}' '${home}' '${endpoint}' '${executable}' --fullscreen` });
    await pipe.call('pane.send_keys', { pane_id: pane.pane_id, keys: ['enter'] });
    await waitForAsync(async () => codexContext(await read()).state === 'empty', 30000, 'isolated Codex ready');
    await waitForAsync(async () => (await (await api('/api/session')).json()).view.agents.some(row =>
      row.paneId === pane.pane_id && row.harness === 'codex'), 10000, 'Codex detected');
    if (panel) {
      const originalCall = panel.pipe.call.bind(panel.pipe);
      panel.pipe.call = async (method, params) => {
      const started = performance.now();
      const result = await originalCall(method, params);
      if (params?.pane_id === pane.pane_id && ['pane.read', 'pane.send_keys'].includes(method)) {
        const menu = method === 'pane.read' ? terminalActions((result.read ?? result).text, 'codex').menu : null;
        evidence.trace.push({ method, ms: Math.round(performance.now() - started), keys: params.keys,
          menu: menu && { selected: menu.selected, labels: menu.options.map(row => row.label) } });
      }
      return result;
      };
    }
    browser = await mobilePage(base(), await cookie(), { timeoutMs: 30000 });
    const { page } = browser;
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    const evaluate = async expression => {
      const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    };
    const wait = expression => waitForAsync(() => evaluate(expression), 15000, expression, 100);
    const tap = async selector => {
      await wait(`!!document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`);
      await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);
      const point = await evaluate(`(() => {const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
      await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point, id: 1 }] });
      await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const shot = async name => {
      const screenshot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(`probe/evidence/${evidenceName}-${name}.png`, Buffer.from(screenshot.data, 'base64'));
    };
    await wait(`!!document.querySelector('[data-pane="${pane.pane_id}"]')`);
    await tap(`[data-pane="${pane.pane_id}"]`);
    await wait(`!document.getElementById('open-model').disabled`);
    const openedAt = performance.now();
    await tap('#open-model');
    await wait(`document.querySelectorAll('#term [data-terminal-action="select"]').length >= 2`);
    evidence.steps.push({ action: 'open-model', ms: Math.round(performance.now() - openedAt) });
    const choose = async label => {
      const key = await evaluate(`(() => {
        const buttons=[...document.querySelectorAll('#term [data-terminal-action="select"]')];
        const index=buttons.findIndex(e=>e.textContent.includes(${JSON.stringify(label)}));
        if(index<0) throw Error('missing option '+${JSON.stringify(label)});
        return '#term .terminal-hit:nth-of-type('+(index+1)+')';
      })()`);
      const before = await evaluate('window.__writes.filter(w=>w.url.endsWith("/action")).length'), started = performance.now();
      await tap(key);
      await wait(`window.__writes.filter(w=>w.url.endsWith("/action")).length>${before}`);
      const write = await evaluate('window.__writes.filter(w=>w.url.endsWith("/action")).at(-1)');
      const raw = await read();
      evidence.steps.push({ action: `choose ${label}`, ms: Math.round(performance.now() - started),
        status: write.status, frame: plainTerminal(raw).split('\n').slice(-22).map(line => line.trimEnd()).join('\n') });
      console.log(JSON.stringify({ action: `choose ${label}`, ms: Math.round(performance.now() - started), status: write.status }));
      fs.writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2));
      assert.equal(write.status, 200, JSON.stringify(evidence.steps.at(-1)));
    };
    await choose('phone-probe-b');
    await wait(`document.getElementById('term').textContent.includes('Select Reasoning') && !document.getElementById('menu-up').disabled`);
    await choose('High');
    await wait(`!document.getElementById('composer').hidden && !document.getElementById('open-model').disabled
      && document.getElementById('desktop-statusline').textContent.includes('phone-probe-b high')`);
    evidence.steps.push({ action: 'model-and-effort-visible', frame: plainTerminal(await read()).slice(-1500) });
    await shot('high');
    if (process.argv.includes('--extended')) {
      const effortMenu = async () => {
        await tap('#open-model');
        await wait(`document.getElementById('term').textContent.includes('Select Model') && document.querySelectorAll('#term [data-terminal-action="select"]').length >= 2`);
        await choose('phone-probe-b');
        await wait(`document.getElementById('term').textContent.includes('Select Reasoning') && !document.getElementById('menu-up').disabled`);
      };
      const effortVisible = effort => wait(`!document.getElementById('composer').hidden && !document.getElementById('open-model').disabled
        && document.getElementById('desktop-statusline').textContent.includes('phone-probe-b ${effort}')`);
      for (const [label, effort] of [['Low', 'low'], ['Medium', 'medium'], ['Extra high', 'xhigh'], ['Max', 'max'], ['Ultra', 'ultra']]) {
        await effortMenu();
        if (['Max', 'Ultra'].includes(label)) {
          await choose('More reasoning');
          await wait(`document.getElementById('term').textContent.includes('Advanced Reasoning') && document.querySelectorAll('#term [data-terminal-action="select"]').length===2`);
          await shot('advanced');
        }
        if (label === 'Ultra') await tap('#menu-session');
        const started = performance.now();
        await choose(label);
        await effortVisible(effort);
        evidence.steps.push({ action: `visible ${effort}`, ms: Math.round(performance.now() - started) });
        if (label === 'Ultra') assert.equal(parseToml(fs.readFileSync(path.join(home, 'config.toml'), 'utf8')).model_reasoning_effort, 'max',
          'session-only selection must not replace persisted effort');
      }
      evidence.sessionOnly = true;
      await effortMenu();
      await choose('More reasoning');
      await wait(`document.getElementById('term').textContent.includes('Advanced Reasoning')`);
      await tap('#menu-cancel');
      await wait(`document.getElementById('term').textContent.includes('Select Reasoning')`);
      await tap('#menu-cancel');
      await wait(`document.getElementById('term').textContent.includes('Select Model')`);
      await tap('#menu-cancel');
      await effortVisible('ultra');
      evidence.cancelPreservesSelection = true;
      // The bottom confirmation button follows the same verified path as a row tap.
      await effortMenu();
      await tap('#menu-select');
      await wait(`document.getElementById('term').textContent.includes('Advanced Reasoning')`);
      await tap('#menu-select');
      await effortVisible('ultra');
      evidence.bottomConfirm = true;
    }
    assert.equal(requests.length + auxiliary.length, 0, 'model navigation does not make provider calls');
    if (process.argv.includes('--messages')) {
      const fill = text => evaluate(`document.getElementById('input').value=${JSON.stringify(text)};
        document.getElementById('input').dispatchEvent(new Event('input',{bubbles:true}))`);
      await fill('TEST PHONE SUBMIT');
      const sentAt = performance.now();
      await tap('#send');
      await waitForAsync(() => requests.length === 1, 12000, 'actual configured submit reached local provider', 100);
      evidence.sendMs = Math.round(performance.now() - sentAt);
      assert.ok(JSON.stringify(requests[0].payload.input).includes('TEST PHONE SUBMIT'));
      await wait(`!document.getElementById('queue-send').hidden && !document.getElementById('queue-send').disabled`);
      await fill('TEST PHONE QUEUED');
      const queuedAt = performance.now();
      await tap('#queue-send');
      await wait(`!document.getElementById('input').disabled && document.getElementById('input').value===''`);
      evidence.queueMs = Math.round(performance.now() - queuedAt);
      await sleep(300);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].closed, false, 'queue must not interrupt the active response');
      finish(requests[0]);
      await waitForAsync(() => requests.length === 2, 15000, 'queued prompt starts next turn');
      assert.ok(JSON.stringify(requests[1].payload.input).includes('TEST PHONE QUEUED'));
      finish(requests[1]);
      await waitForAsync(async () => !codexContext(await read()).running, 12000, 'queue completed');
      await tap('#open-plan');
      await wait(`document.getElementById('open-plan').getAttribute('aria-pressed')==='true' && !document.getElementById('open-plan').disabled`);
      assert.equal(codexContext(await read()).planActive, true);
      assert.equal(requests.length, 2, 'Plan command is not sent as a prompt');
      evidence.plan = true;
      evidence.queueDeliveredAfterCompletion = true;
      await shot('plan');
    }
    assert.deepEqual(await evaluate('window.__errors'), []);
    evidence.pass = true;
    await sleep(200);
    const screenshot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(`probe/evidence/${evidenceName}.png`, Buffer.from(screenshot.data, 'base64'));
  });
} catch (error) {
  evidence.pass = false;
  evidence.error = error.stack;
  if (read) evidence.failureFrame = plainTerminal(await read()).split('\n').slice(-28).map(line => line.trimEnd()).join('\n');
  if (browser) {
    const screenshot = await browser.page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(`probe/evidence/${evidenceName}.png`, Buffer.from(screenshot.data, 'base64'));
  }
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  const beforeCleanup = (await pipe.call('session.snapshot', {})).snapshot;
  evidence.missingBeforeCleanup = [...priorPanes].filter(id => !beforeCleanup.panes.some(row => row.pane_id === id));
  const owned = beforeCleanup.panes.find(row => row.pane_id === evidence.ownedPane);
  evidence.unownedInTestWorkspace = beforeCleanup.panes
    .filter(row => row.workspace_id === workspaceId && row.pane_id !== evidence.ownedPane).map(row => row.pane_id);
  if (owned) {
    assert.equal(owned.terminal_id, evidence.ownedTerminal, 'cleanup must not close a replacement terminal');
    const cleanup = new HerdrPipe({ pipePath: PIPE_PATH, extraMethods: ['pane.close'] });
    await cleanup.call('pane.close', { pane_id: owned.pane_id });
  }
  provider.closeAllConnections();
  await new Promise(resolve => provider.close(resolve));
  const after = (await pipe.call('session.snapshot', {})).snapshot;
  evidence.missingOriginalPanes = [...priorPanes].filter(id => !after.panes.some(row => row.pane_id === id));
  evidence.focusPreserved = after.focused_pane_id === snapshot.focused_pane_id;
  evidence.modelRequests = requests.length;
  evidence.auxiliaryRequests = auxiliary;
  evidence.cleanupRemovedUnownedPanes = beforeCleanup.panes.filter(row => row.pane_id !== evidence.ownedPane)
    .filter(row => !after.panes.some(p => p.pane_id === row.pane_id)).map(row => row.pane_id);
  if (evidence.cleanupRemovedUnownedPanes.length) { evidence.pass = false; process.exitCode = 1; }
  fs.writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ pass: evidence.pass, error: evidence.error, steps: evidence.steps,
    missingOriginalPanes: evidence.missingOriginalPanes, focusPreserved: evidence.focusPreserved, modelRequests: requests.length,
    sendMs: evidence.sendMs, queueMs: evidence.queueMs }));
}
