// Owned unfocused Codex console; a held localhost response keeps a real turn busy.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { RAW_PIPE, focusState, sleep, waitForAsync, withLiveHerdr } from '../test/live-helpers.mjs';
import { codexContext } from '../public/terminal-context.js';

const requests = [];
const provider = http.createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    if (req.method === 'POST' && req.url.endsWith('/responses')) {
      const payload = JSON.parse(body);
      const record = { model: payload.model, input: payload.input, generate: payload.generate, closed: false, response: res };
      requests.push(record);
      res.on('close', () => { record.closed = true; });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(`event: response.created\ndata: ${JSON.stringify({
        type: 'response.created', response: { id: `resp_test_${requests.length}`, object: 'response', status: 'in_progress', output: [] },
      })}\n\n`);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
});
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${provider.address().port}/v1`;
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-running-codex-'));
fs.writeFileSync(path.join(configDir, 'config.toml'), [
  'approval_policy = "never"',
  "model_catalog_json = 'C:\\Users\\user\\.codex\\codex-model-catalog.json'",
  '[projects."X:\\\\projects\\\\debug+dev"]',
  'trust_level = "trusted"',
  '[tui]',
  'status_line = ["model-with-reasoning", "context-remaining", "context-window-size"]',
  '[tui.keymap.composer]',
  'submit = "ctrl-shift-enter"',
].join('\n'));
const modelSettings = () => fs.readFileSync('C:/Users/user/.codex/config.toml', 'utf8')
  .split(/\r?\n/).filter(line => /^(model|model_reasoning_effort)\s*=/.test(line)).join('\n');
const originalModelSettings = modelSettings();
const pipe = RAW_PIPE();
const before = await focusState(pipe);
let workspaceId;
try {
  await withLiveHerdr({ skip: reason => { throw new Error(reason); } }, async ({ api }) => {
    const created = await pipe.call('workspace.create', {
      label: 'TEST-phone-running-controls', cwd: 'X:\\projects\\debug+dev', focus: false,
    });
    workspaceId = (created.workspace ?? created).workspace_id;
    const pane = await waitForAsync(async () => {
      const snapshot = await pipe.call('session.snapshot', {});
      return (snapshot.snapshot ?? snapshot).panes.find(p => p.workspace_id === workspaceId);
    }, 15000, 'owned pane');
    const paneId = pane.pane_id;
    const read = async () => {
      const result = await pipe.call('pane.read', {
        pane_id: paneId, source: 'visible', lines: 1000, format: 'ansi', strip_ansi: false,
      });
      return (result.read ?? result).text;
    };
    const post = async (route, body) => {
      const result = await api(`/api/panes/${encodeURIComponent(paneId)}/${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, terminalId: pane.terminal_id }),
      });
      return { status: result.status, body: await result.json() };
    };
    const keys = async (...values) => {
      const result = await post('keys', { keys: values });
      assert.equal(result.status, 200, JSON.stringify(result));
    };
    const executable = process.env.PHONE_TEST_CODEX_EXE ??
      'C:\\Users\\user\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe';
    await sleep(2000);
    const launcher = fileURLToPath(new URL('./isolated-codex.mjs', import.meta.url));
    await pipe.call('pane.send_text', { pane_id: paneId, text:
      `& '${process.execPath}' '${launcher}' '${configDir}' '${endpoint}' '${executable}'`,
    });
    await pipe.call('pane.send_keys', { pane_id: paneId, keys: ['enter'] });
    try {
      const start = await waitForAsync(async () => {
        const raw = await read();
        return raw.includes('Hooks need review') || codexContext(raw).state === 'empty' ? raw : null;
      }, 25000, 'Codex startup');
      if (start.includes('Hooks need review')) await keys('down', 'down', 'enter');
      await waitForAsync(async () => codexContext(await read()).state === 'empty', 15000, 'composer');
      await waitForAsync(async () => {
        const session = await (await api('/api/session')).json();
        return session.view.agents.find(card => card.paneId === paneId && card.harness === 'codex');
      }, 12000, 'recognized owned Codex');
      assert.equal((await post('text', { text: 'TEST-HELD-LOCAL-TURN' })).status, 200);
      await keys('ctrl+shift+enter');
      await waitForAsync(async () => requests.length > 0 && codexContext(await read()).running, 10000, 'actual working turn');
      console.log('PASS actual running composer', JSON.stringify(codexContext(await read())));
      await sleep(1000);
      const requestCount = requests.length;
      if (process.argv.includes('--queue-only')) {
        const result = await post('queue', { text: 'TEST-QUEUED-NEXT-TURN' });
        assert.equal(result.status, 200, JSON.stringify(result));
        await sleep(1600);
        assert.equal(requests.length, requestCount, 'queue cannot start another request during the held turn');
        assert.ok(requests.every(r => !r.closed), 'queue cannot cancel the active turn');
        const finish = (request, index) => request.response.end(`event: response.completed\ndata: ${JSON.stringify({
          type: 'response.completed', response: { id: `resp_test_${index + 1}`, object: 'response',
            status: 'completed', model: request.model, output: [], usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 } },
        })}\n\n`);
        requests.slice(0, requestCount).forEach(finish);
        await waitForAsync(() => requests.length > requestCount, 15000, 'queued turn starts after completion');
        assert.ok(JSON.stringify(requests.at(-1).input).includes('TEST-QUEUED-NEXT-TURN'));
        requests.slice(requestCount).forEach(finish);
        await waitForAsync(async () => !codexContext(await read()).running, 10000, 'queue completed');
        console.log('PASS native queue waits for active turn, then starts next message; no steering or cancellation');
        return;
      }
      for (const command of ['/model', '/plan']) {
        if (command === '/plan' && process.argv.includes('--shortcut-observe')) {
          await keys('shift+tab');
          await sleep(700);
          console.log('SHORTCUT CONTEXT', JSON.stringify(codexContext(await read())));
          console.log('SHORTCUT OWNED VIEWPORT', await read());
          return;
        }
        const result = await post('commands', { command, operationId: `running_${Date.now()}` });
        console.log('COMMAND', command, JSON.stringify(result));
        if (command === '/model') {
          assert.equal(result.status, 200);
          assert.equal(result.body.phase, 'confirmed');
          assert.equal(result.body.outcome, 'model-menu');
          await keys('down');
          await sleep(400);
          assert.match(await read(), /›\s*2\./);
          await keys('enter');
          await sleep(400);
          assert.match(await read(), /Select.*(?:effort|reasoning)/i);
          await keys('enter');
        } else {
          assert.equal(result.status, 409);
          assert.equal(result.body.phase, 'rejected');
          assert.equal(result.body.reason, 'cli_command_disabled_running');
          assert.equal(codexContext(await read()).planActive, false);
        }
        await waitForAsync(async () => codexContext(await read()).running, 5000, 'turn continues');
        console.log('LOCAL REQUESTS', requests.map(r => ({
          model: r.model, generate: r.generate, closed: r.closed, inputCount: r.input?.length,
          testPrompt: JSON.stringify(r.input).includes('TEST-HELD-LOCAL-TURN'),
          slashPrompt: r.input?.some(item => item.role === 'user' && item.content?.some(c => ['/model', '/plan'].includes(c.text))),
        })));
        assert.ok(requests.every(r => !r.input?.some(item => item.role === 'user' &&
          item.content?.some(c => ['/model', '/plan'].includes(c.text)))), 'commands never become user prompts');
        assert.equal(requests.length, requestCount, 'switching sends no additional provider request');
        assert.ok(requests.every(r => !r.closed), 'switching does not cancel the current turn');
      }
      await post('text', { text: 'TEST RUNNING DRAFT' });
      await sleep(500);
      const draft = await post('commands/draft', {});
      assert.equal(draft.status, 409);
      assert.equal(draft.body.reason ?? draft.body.error, 'running_draft');
      assert.equal(codexContext(await read()).draft, 'TEST RUNNING DRAFT');
      for (const [index, request] of requests.entries()) {
        request.response.end(`event: response.completed\ndata: ${JSON.stringify({
          type: 'response.completed', response: { id: `resp_test_${index + 1}`, object: 'response',
            status: 'completed', model: request.model, output: [], usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 } },
        })}\n\n`);
      }
      await waitForAsync(async () => !codexContext(await read()).running, 10000, 'local turn completed');
      await keys('ctrl+c');
      await waitForAsync(async () => codexContext(await read()).state === 'empty', 5000, 'owned test draft cleared after turn');
      const idlePlan = await post('commands', { command: '/plan', operationId: `idle_plan_${Date.now()}` });
      assert.equal(idlePlan.body.outcome, 'plan-active', JSON.stringify(idlePlan));
      console.log('PASS actual running model selection; explicit busy /plan rejection without lock; idle /plan confirmed; draft protected');
    } catch (error) {
      console.error('OWNED TEST VIEWPORT', await read());
      throw error;
    }
  });
} finally {
  if (workspaceId) await pipe.call('workspace.close', { workspace_id: workspaceId });
  provider.closeAllConnections();
  await new Promise(resolve => provider.close(resolve));
  const after = await focusState(pipe);
  const snapshot = await pipe.call('session.snapshot', {});
  assert.ok(!(snapshot.snapshot ?? snapshot).workspaces.some(w => (w.workspace_id ?? w.id) === workspaceId),
    'owned workspace removed');
  if (!process.argv.includes('--queue-only')) assert.match(fs.readFileSync(path.join(configDir, 'config.toml'), 'utf8'),
    /^model_reasoning_effort = /m, 'model selection was persisted only to the disposable home');
  console.log('PASS owned workspace removed; no focus APIs used; disposable config home',
    { sameUserPane: after.pane === before.pane, globalModelSettingsUnchanged: modelSettings() === originalModelSettings });
  // Retain diagnostic state: this host denies recursive cleanup of Codex homes.
  console.log('TEST CONFIG RETAINED', configDir);
}
