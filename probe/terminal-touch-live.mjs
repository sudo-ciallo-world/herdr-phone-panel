// Real installed TUI, disposable CODEX_HOME, localhost-only model responses.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RAW_PIPE, sleep, waitForAsync, withLiveHerdr } from '../test/live-helpers.mjs';
import { codexContext, plainTerminal } from '../public/terminal-context.js';
import { terminalActions } from '../public/terminal-actions.js';
import { mobilePage } from './cdp-client.mjs';

const exe = 'C:/Users/user/AppData/Local/CodexCLI/versions/0.163.0/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/model-fast-defaults-hook-direct-20261018/bin/codex.exe';
assert.match(execFileSync(exe, ['--version'], { windowsHide: true, encoding: 'utf8' }), /0\.163\.0/);
const requests = [];
const provider = http.createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    if (req.method !== 'POST' || !req.url.endsWith('/responses')) { res.writeHead(404); res.end(); return; }
    const payload = JSON.parse(body), number = requests.length + 1;
    const auxiliary = (payload.tools?.length ?? 0) < 3;
    const record = { res, closed: false };
    if (!auxiliary) requests.push(record);
    console.log('TEST provider request', auxiliary ? 'auxiliary' : number);
    res.on('close', () => { record.closed = true; });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (type, value) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
    const text = auxiliary ? 'TEST phone touch' : Array.from({ length: 120 }, (_, n) => `TEST transcript row ${number}-${n + 1}: phone touch verification.\n`).join('');
    const item = { id: `msg_touch_${number}`, type: 'message', role: 'assistant',
      content: [{ type: 'output_text', text, annotations: [] }] };
    event('response.created', { response: { id: `resp_touch_${number}`, status: 'in_progress', output: [] } });
    if (number > 1 && !auxiliary) return;
    event('response.output_item.added', { output_index: 0, item: { ...item, content: [] } });
    event('response.content_part.added', { item_id: item.id, output_index: 0, content_index: 0,
      part: { type: 'output_text', text: '', annotations: [] } });
    event('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: text });
    if (number === 1 || auxiliary) {
      event('response.output_text.done', { item_id: item.id, output_index: 0, content_index: 0, text });
      event('response.output_item.done', { output_index: 0, item });
      event('response.completed', { response: { id: `resp_touch_${number}`, status: 'completed',
        model: payload.model, output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
      res.end();
    }
  });
});
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${provider.address().port}/v1`;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-touch-codex-'));
const catalog = JSON.parse(fs.readFileSync('C:/Users/user/.codex/codex-model-catalog.json', 'utf8'));
const testModel = structuredClone(catalog.models.find(model => model.slug === 'gpt-6.1-sol'));
assert.ok(testModel);
testModel.slug = 'phone-probe'; testModel.display_name = 'phone-probe';
fs.writeFileSync(path.join(home, 'models.json'), JSON.stringify({ models: [testModel] }));
fs.writeFileSync(path.join(home, 'config.toml'), [
  'approval_policy = "never"', `model_catalog_json = '${path.join(home, 'models.json')}'`,
  '[projects."X:\\\\projects\\\\debug+dev"]', 'trust_level = "trusted"',
  '[tui]', 'status_line = ["model-with-reasoning", "context-remaining"]',
  '[tui.keymap.composer]', 'submit = "ctrl-shift-enter"',
].join('\n'));
const pipe = RAW_PIPE();
let workspaceId, browser;
try {
  await withLiveHerdr({ skip: reason => { throw new Error(reason); } }, async ({ api, base, cookie }) => {
    const made = await pipe.call('workspace.create', {
      label: 'TEST-phone-terminal-touch', cwd: 'X:\\projects\\debug+dev', focus: false,
    });
    workspaceId = (made.workspace ?? made).workspace_id;
    const pane = await waitForAsync(async () => {
      const result = await pipe.call('session.snapshot', {});
      return (result.snapshot ?? result).panes.find(p => p.workspace_id === workspaceId);
    }, 10000, 'owned test pane');
    const read = async () => {
      const result = await pipe.call('pane.read', { pane_id: pane.pane_id, source: 'visible',
        lines: 1000, format: 'ansi', strip_ansi: false });
      return (result.read ?? result).text;
    };
    const post = async (kind, body) => {
      const response = await api(`/api/panes/${encodeURIComponent(pane.pane_id)}/${kind}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, terminalId: pane.terminal_id }),
      });
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result));
      return result;
    };
    try {
      await waitForAsync(async () => (await read()).includes('>'), 10000, 'shell ready');
      const launcher = fileURLToPath(new URL('./isolated-codex.mjs', import.meta.url));
      await pipe.call('pane.send_text', { pane_id: pane.pane_id,
        text: `& '${process.execPath}' '${launcher}' '${home}' '${endpoint}' '${exe}' --fullscreen` });
      await pipe.call('pane.send_keys', { pane_id: pane.pane_id, keys: ['enter'] });
      const start = await waitForAsync(async () => {
        const raw = await read();
        return raw.includes('Hooks need review') || codexContext(raw).state === 'empty' ? raw : null;
      }, 35000, 'Codex ready');
      if (start.includes('Hooks need review')) await pipe.call('pane.send_keys', { pane_id: pane.pane_id, keys: ['down', 'down', 'enter'] });
      await waitForAsync(async () => codexContext(await read()).state === 'empty', 12000, 'empty test composer');
      await waitForAsync(async () => (await (await api('/api/session')).json()).view.agents.some(
        card => card.paneId === pane.pane_id && card.harness === 'codex'), 15000, 'Codex identity');
      await post('text', { text: 'TEST FIRST TRANSCRIPT' });
      await post('keys', { keys: ['ctrl+shift+enter'] });
      await waitForAsync(async () => {
        const raw = await read();
        return requests.length >= 1 && /row 1-120/.test(plainTerminal(raw)) && !codexContext(raw).running;
      }, 15000, 'completed first response');
      await post('text', { text: 'TEST SECOND KEEP RUNNING' });
      await post('keys', { keys: ['ctrl+shift+enter'] });
      await waitForAsync(async () => requests.length >= 2 && !requests.at(-1).closed, 15000, 'open second response');
      await sleep(700);
      await pipe.call('pane.send_text', { pane_id: pane.pane_id, text: 'TEST DESKTOP DRAFT PRESERVED' });
      await sleep(800);
      browser = await mobilePage(base(), await cookie(), { timeoutMs: 60000 });
      const evaluate = async expression => {
        const result = await browser.page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result.value;
      };
      await waitForAsync(() => evaluate(`!!document.querySelector('[data-pane="${pane.pane_id}"]')`), 10000, 'owned mobile card');
      await evaluate(`document.querySelector('[data-pane="${pane.pane_id}"]').click()`);
      await waitForAsync(() => evaluate(`!document.getElementById('stage').disabled`), 10000, 'live terminal ready');
      await evaluate(`document.getElementById('input').value='TEST PHONE DRAFT PRESERVED';
        document.getElementById('term-wrap').scrollTop=0;
        document.getElementById('term-wrap').dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true,cancelable:true}))`);
      const paused = await waitForAsync(async () => {
        const raw = await read(); return terminalActions(raw, 'codex').latest ? raw : null;
      }, 10000, 'real Back to bottom control');
      fs.mkdirSync('probe/evidence', { recursive: true });
      fs.writeFileSync('probe/evidence/terminal-touch-live-before.txt', plainTerminal(paused));
      await waitForAsync(() => evaluate(`!document.getElementById('terminal-latest').hidden && !document.getElementById('terminal-latest').disabled`), 10000, 'real mobile latest action');
      await evaluate(`document.getElementById('input').value='TEST PHONE DRAFT PRESERVED'`);
      await evaluate(`document.getElementById('terminal-latest').click()`);
      const after = await waitForAsync(async () => {
        const raw = await read();
        return !terminalActions(raw, 'codex').latest && /row 1-120/.test(plainTerminal(raw)) ? raw : null;
      }, 12000, 'actual TUI returned to latest');
      assert.equal(codexContext(after).running, true, 'latest action must not interrupt the turn');
      assert.equal(codexContext(after).draft, 'TEST DESKTOP DRAFT PRESERVED');
      assert.equal(requests.length, 2);
      assert.equal(requests[1].closed, false, 'stream remains open after touching latest');
      await waitForAsync(() => evaluate(`document.getElementById('terminal-latest').hidden
        && document.getElementById('term').textContent.includes('row 1-120')`), 12000, 'mobile latest frame synchronized');
      assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST PHONE DRAFT PRESERVED');
      assert.deepEqual(await evaluate('window.__errors'), []);
      fs.writeFileSync('probe/evidence/terminal-touch-live-after.txt', plainTerminal(after));
      const screenshot = await browser.page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync('probe/evidence/terminal-touch-live.png', Buffer.from(screenshot.data, 'base64'));
      const evidence = { pass: true, realCodex: '0.163.0', realHerdr: true, mobileButton: true,
        wheelToEarlierRecords: true, returnedToLatest: true, runningRequestPreserved: true, desktopDraftPreserved: true, phoneDraftPreserved: true };
      fs.writeFileSync('probe/evidence/terminal-touch-live.json', JSON.stringify(evidence, null, 2));
      console.log(JSON.stringify(evidence));
    } catch (error) {
      const raw = await read();
      console.error('OWNED TEST STATE:', JSON.stringify({ requests: requests.length, context: codexContext(raw) }));
      console.error('OWNED TEST VIEW:', plainTerminal(raw));
      throw error;
    }
  });
} finally {
  if (browser) await browser.close();
  if (workspaceId) await pipe.call('workspace.close', { workspace_id: workspaceId });
  provider.closeAllConnections();
  await new Promise(resolve => provider.close(resolve));
}
