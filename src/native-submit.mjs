import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { ROOT } from './config.mjs';
const run = promisify(execFile);

export function needsNativeSubmit(harness, keys, platform = process.platform) {
  return platform === 'win32' && harness === 'codex'
    && keys.length === 1 && keys[0] === 'ctrl+shift+enter';
}

export async function sendNativeSubmit(pipe, paneId, terminalId, execute = run, key = 'ctrl+shift+enter', expectedHarness = null) {
  if (!['enter', 'ctrl+shift+enter'].includes(key)) throw new Error('unsupported_native_key');
  if (!terminalId) throw Object.assign(new Error('native_submit_identity_required'), { code: 'native_submit_identity_required' });
  const result = await pipe.call('pane.process_info', { pane_id: paneId });
  const info = result.process_info ?? result.info ?? result;
  const pid = info.shell_pid;
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('native_submit_target_unknown');
  const got = await pipe.call('pane.get', { pane_id: paneId });
  if ((got.pane ?? got).terminal_id !== terminalId) {
    throw Object.assign(new Error('pane_replaced'), { code: 'pane_replaced' });
  }
  if (expectedHarness && (got.pane ?? got).agent !== expectedHarness) {
    throw Object.assign(new Error('pane_not_parked'), { code: 'pane_not_parked', status: 409 });
  }
  await execute(path.join(ROOT, 'runtime', 'submit-key.exe'), [String(pid), ...(key === 'enter' ? ['enter'] : [])], {
    windowsHide: true, timeout: 5000,
  });
}
