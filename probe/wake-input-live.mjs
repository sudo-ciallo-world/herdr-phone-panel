import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { RAW_PIPE, sleep } from '../test/live-helpers.mjs';
import { ROOT } from '../src/config.mjs';
import { sendNativeSubmit } from '../src/native-submit.mjs';

const pipe = RAW_PIPE(), results = [];
for (const mode of ['kitty', 'win32', 'modify']) {
  let owned;
  try {
    const made = await pipe.call('workspace.create', { label: 'PHONE-WORKFLOW-TEST', cwd: ROOT, focus: false });
    const workspace = made.workspace ?? made, pane = made.root_pane ?? made.pane;
    assert.ok(pane?.terminal_id);
    owned = { workspace: workspace.workspace_id, pane: pane.pane_id, terminal: pane.terminal_id };
    const output = path.join(ROOT, 'runtime', `TEST-wake-${mode}-${Date.now()}.json`);
    const command = `python "${path.join(ROOT, 'probe/wake-input-fixture.py')}" ${mode} "${output}"${process.argv.includes('--reset') ? ' --reset' : ''}`;
    await sleep(1200);
    await pipe.call('pane.send_text', { pane_id: owned.pane, text: command });
    await pipe.call('pane.send_keys', { pane_id: owned.pane, keys: ['enter'] });
    for (let i = 0; i < 40 && !fs.existsSync(`${output}.ready`); i++) await sleep(250);
    assert.ok(fs.existsSync(`${output}.ready`), 'fixture ready');
    if (process.argv.includes('--native')) await sendNativeSubmit(pipe, owned.pane, owned.terminal, undefined, 'enter');
    else await pipe.call('pane.send_keys', { pane_id: owned.pane, keys: ['enter'] });
    await sleep(1200);
    const keys = fs.existsSync(output);
    if (!keys) {
      await pipe.call('pane.send_text', { pane_id: owned.pane, text: '\r' });
      await sleep(1200);
    }
    results.push({ mode, transport: process.argv.includes('--native') ? 'native' : 'keys', keys, textCR: keys ? null : fs.existsSync(output),
      result: fs.existsSync(output) ? JSON.parse(fs.readFileSync(output, 'utf8')) : null });
    console.log(JSON.stringify(results.at(-1)));
  } finally {
    if (owned) {
      const raw = await pipe.call('session.snapshot', {}), snapshot = raw.snapshot ?? raw;
      const workspace = snapshot.workspaces.find(w => w.workspace_id === owned.workspace);
      const pane = snapshot.panes.find(p => p.pane_id === owned.pane);
      assert.equal(workspace?.label, 'PHONE-WORKFLOW-TEST');
      assert.equal(pane?.terminal_id, owned.terminal);
      await pipe.call('workspace.close', { workspace_id: owned.workspace });
    }
  }
}
fs.writeFileSync(`runtime/TEST-wake-modes${process.argv.includes('--native') ? '-native' : process.argv.includes('--reset') ? '-reset' : ''}.json`, JSON.stringify(results, null, 2));
