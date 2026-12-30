// A real Codex TUI against a localhost-only provider: no paid model calls.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { RAW_PIPE, focusState, sleep, waitForAsync, withLiveHerdr } from '../test/live-helpers.mjs';
import { codexContext, plainTerminal } from '../public/terminal-context.js';

const requests = [];
const provider = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    if (req.method !== 'POST' || !req.url.endsWith('/responses')) { res.writeHead(404); res.end(); return; }
    const payload = JSON.parse(body), number = requests.length + 1;
    const record = { payload, res, closed: false };
    requests.push(record);
    res.on('close', () => { record.closed = true; });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (type, value) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
    event('response.created', { response: { id: `resp_question_${number}`, status: 'in_progress', output: [] } });
    if (number === 1) {
      console.log('TEST QUESTION TOOLS', payload.tools?.filter(t => /request_user_input/.test(t.name)).map(t => t.name));
      const item = { id: 'fc_phone_question', type: 'function_call', name: 'request_user_input_async',
        call_id: 'phone_question_call', arguments: JSON.stringify({ questions: [
          { title: 'TEST-PHONE-QUESTION: Choose a route?', options: ['Route Alpha', 'Route Beta'] },
          { title: 'TEST-PHONE-DETAIL: Any details?' },
        ] }) };
      event('response.output_item.added', { output_index: 0, item: { ...item, arguments: '' } });
      event('response.function_call_arguments.delta', { item_id: item.id, output_index: 0, delta: item.arguments });
      event('response.function_call_arguments.done', { item_id: item.id, output_index: 0, arguments: item.arguments });
      event('response.output_item.done', { output_index: 0, item });
      event('response.completed', { response: { id: `resp_question_${number}`, status: 'completed',
        model: payload.model, output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
      res.end();
    }
  });
});
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${provider.address().port}/v1`;
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-question-codex-'));
const catalog = JSON.parse(fs.readFileSync('C:/Users/user/.codex/codex-model-catalog.json', 'utf8'));
const testModel = structuredClone(catalog.models.find(m => m.slug === 'gpt-6.1-sol'));
testModel.slug = 'phone-probe'; testModel.display_name = 'phone-probe';
fs.writeFileSync(path.join(configDir, 'models.json'), JSON.stringify({ models: [testModel] }));
fs.writeFileSync(path.join(configDir, 'config.toml'), [
  'approval_policy = "never"',
  `model_catalog_json = '${path.join(configDir, 'models.json')}'`,
  '[projects."X:\\\\projects\\\\debug+dev"]', 'trust_level = "trusted"',
  '[tui]',
  'status_line = ["model-with-reasoning", "context-remaining", "context-window-size"]',
  '[tui.keymap.composer]', 'submit = "ctrl-shift-enter"',
].join('\n'));
const pipe = RAW_PIPE(), before = await focusState(pipe);
let workspaceId;
try {
  await withLiveHerdr({ skip: reason => { throw new Error(reason); } }, async ({ api, base, cookie }) => {
    const made = await pipe.call('workspace.create', {
      label: 'TEST-phone-questions', cwd: 'X:\\projects\\debug+dev', focus: false,
    });
    workspaceId = (made.workspace ?? made).workspace_id;
    const pane = await waitForAsync(async () => {
      const r = await pipe.call('session.snapshot', {});
      return (r.snapshot ?? r).panes.find(p => p.workspace_id === workspaceId);
    }, 10000, 'owned pane');
    const read = async () => {
      const r = await pipe.call('pane.read', { pane_id: pane.pane_id, source: 'visible',
        lines: 1000, format: 'ansi', strip_ansi: false });
      return (r.read ?? r).text;
    };
    const post = async (kind, body) => {
      const r = await api(`/api/panes/${encodeURIComponent(pane.pane_id)}/${kind}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, terminalId: pane.terminal_id }),
      });
      assert.equal(r.status, 200, JSON.stringify(await r.json()));
    };
    const keys = (...keys) => post('keys', { keys });
    await sleep(1800);
    const exe = 'C:\\Users\\user\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe';
    const launcher = fileURLToPath(new URL('./isolated-codex.mjs', import.meta.url));
    await pipe.call('pane.send_text', { pane_id: pane.pane_id,
      text: `& '${process.execPath}' '${launcher}' '${configDir}' '${endpoint}' '${exe}'` });
    await pipe.call('pane.send_keys', { pane_id: pane.pane_id, keys: ['enter'] });
    try {
      const start = await waitForAsync(async () => {
        const raw = await read(); return raw.includes('Hooks need review') || codexContext(raw).state === 'empty' ? raw : null;
      }, 25000, 'Codex ready');
      if (start.includes('Hooks need review')) await keys('down', 'down', 'enter');
      await waitForAsync(async () => codexContext(await read()).state === 'empty', 12000, 'empty composer');
      await waitForAsync(async () => (await (await api('/api/session')).json()).view.agents.some(
        c => c.paneId === pane.pane_id && c.harness === 'codex'), 12000, 'Codex identity');
      await post('text', { text: 'TEST-PHONE-QUESTION-START' }); await keys('ctrl+shift+enter');
      await waitForAsync(async () => requests.length >= 2 && /to answer/.test(plainTerminal(await read())), 15000, 'real retained question');
      fs.writeFileSync('probe/evidence/question-collapsed.txt', plainTerminal(await read()));
      console.log('COLLAPSED TEST VIEW', plainTerminal(await read()));
      await keys('alt+up'); await sleep(700);
      fs.writeFileSync('probe/evidence/question-expanded.txt', plainTerminal(await read()));
      console.log('EXPANDED TEST VIEW', plainTerminal(await read()));
      if (process.argv.includes('--browser')) {
        const { questionBrowser } = await import('./question-browser.mjs');
        await questionBrowser({ base: base(), cookie: await cookie(), pane, read, requests });
      }
      assert.equal((await focusState(pipe)).pane, before.pane);
    } catch (error) { console.error('OWNED QUESTION VIEW', plainTerminal(await read())); throw error; }
  });
} finally {
  if (workspaceId) await pipe.call('workspace.close', { workspace_id: workspaceId });
  provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve));
  console.log('TEST question workspace removed; disposable config:', configDir);
}
