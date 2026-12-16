const fail = code => Object.assign(new Error(code), { code, status: code === 'pane_replaced' ? 409 : 502 });

// Saved-machine forwarding preserves the profile's SSH target AND named
// session, rather than accidentally closing an identically named default pane.
export async function closeRemotePane(invoke, machineId, paneId, terminalId) {
  let response;
  try { response = JSON.parse(await invoke(['--machine', machineId, 'pane', 'get', paneId])); }
  catch { throw fail('close_unconfirmed'); }
  const pane = response.result?.pane ?? response.result ?? response.pane ?? response;
  if (pane.terminal_id !== terminalId) throw fail('pane_replaced');
  try { await invoke(['--machine', machineId, 'pane', 'close', paneId]); }
  catch { throw fail('close_unconfirmed'); }
}
