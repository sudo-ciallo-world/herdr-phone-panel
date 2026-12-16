import assert from 'node:assert/strict';
import { RAW_PIPE, focusState, sleep, waitForAsync } from '../test/live-helpers.mjs';

const pipe = RAW_PIPE();
const before = await focusState(pipe);
let workspaceId;
try {
  const created = await pipe.call('workspace.create', {
    label: 'phone-submit-observer', cwd: process.cwd(), focus: false,
  });
  workspaceId = (created.workspace ?? created).workspace_id;
  const pane = await waitForAsync(async () => {
    const result = await pipe.call('session.snapshot', {});
    return (result.snapshot ?? result).panes.find(p => p.workspace_id === workspaceId);
  }, 15000, 'observer pane');
  const paneId = pane.pane_id;
  const read = async () => {
    const result = await pipe.call('pane.read', { pane_id: paneId, source: 'visible', lines: 80 });
    return result.read?.text ?? result.text ?? result.content ?? JSON.stringify(result);
  };
  await sleep(2500);
  await pipe.call('pane.send_text', { pane_id: paneId, text: 'powershell -NoProfile -File probe/submit-observer.ps1' });
  await pipe.call('pane.send_keys', { pane_id: paneId, keys: ['enter'] });
  await waitForAsync(async () => (await read()).includes('SUBMIT-OBSERVER-READY'), 20000, 'observer ready');
  for (const key of ['enter', 'ctrl+shift+enter', 'shift+enter', 'ctrl+enter']) {
    await pipe.call('pane.send_keys', { pane_id: paneId, keys: [key] });
    await sleep(600);
    console.log(key, (await read()).split('\n').filter(line => line.includes('SUBMIT-OBSERVED')).slice(-1).join(''));
  }
  await pipe.call('pane.send_keys', { pane_id: paneId, keys: ['esc'] });
} finally {
  if (workspaceId) await pipe.call('workspace.close', { workspace_id: workspaceId });
  assert.deepEqual(await focusState(pipe), before, 'existing focus and layout preserved');
}
