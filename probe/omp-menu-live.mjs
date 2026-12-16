import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RAW_PIPE, sleep, waitForAsync } from '../test/live-helpers.mjs';
import { plainTerminal } from '../public/terminal-context.js';

const pipe = RAW_PIPE();
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-omp-'));
fs.writeFileSync(path.join(home, 'config.yml'), 'setupVersion: 999\n');
fs.writeFileSync(path.join(home, 'models.yml'), JSON.stringify({ providers: {
  'phone-test': { baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'local-probe-not-a-secret', api: 'openai-completions',
    models: ['phone-alpha', 'phone-beta'].map(id => ({ id, name: id, reasoning: false,
      input: ['text'], contextWindow: 32000, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })) },
} }));
let workspace;
try {
  const created = await pipe.call('workspace.create', { label: 'TEST-phone-OMP-model-menu', cwd: home, focus: false });
  workspace = (created.workspace ?? created).workspace_id;
  const pane = await waitForAsync(async () => {
    const s = await pipe.call('session.snapshot', {});
    return (s.snapshot ?? s).panes.find(p => p.workspace_id === workspace);
  }, 10000, 'owned OMP pane');
  const read = async () => {
    const r = await pipe.call('pane.read', { pane_id: pane.pane_id, source: 'visible', lines: 1000, format: 'ansi', strip_ansi: false });
    return (r.read ?? r).text;
  };
  const keys = (...keys) => pipe.call('pane.send_keys', { pane_id: pane.pane_id, keys });
  const text = text => pipe.call('pane.send_text', { pane_id: pane.pane_id, text });
  await sleep(2000);
  const launcher = fileURLToPath(new URL('./isolated-omp.mjs', import.meta.url));
  await text(`& '${process.execPath}' '${launcher}' '${home}'`);
  await keys('enter');
  await sleep(12000);
  console.log('START', plainTerminal(await read()));
  if (/ENOENT|Unknown option|Model.*not found/.test(plainTerminal(await read()))) throw new Error('OMP startup failed');
  await text('/switch'); await keys('enter'); await sleep(1200);
  console.log('SWITCH', plainTerminal(await read()));
  await keys('esc'); await sleep(500);
  await text('/model'); await keys('enter'); await sleep(1200);
  console.log('MODEL', plainTerminal(await read()));
  fs.mkdirSync('probe/evidence', { recursive: true });
  fs.writeFileSync('probe/evidence/omp-menu-fixture.json', JSON.stringify({ pane, home, workspace, raw: await read() }));
  if (process.argv.includes('--keep')) workspace = null;
} finally {
  if (workspace) await pipe.call('workspace.close', { workspace_id: workspace });
}
