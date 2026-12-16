import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtureSnapshot } from './mock-herdr.mjs';
import { startTestPanel, waitFor } from './helpers.mjs';
import { RemoteMachines } from '../src/remote-machines.mjs';

const machine = '16427ed4b26de74dae5b14e86691dd42';
const remotePane = `r:${machine}:w1:p1`;
function remoteFixture() {
  const calls = [];
  let offline = false;
  const snapshot = fixtureSnapshot();
  snapshot.agents[0].agent_status = 'idle';
  const runner = async args => {
    calls.push(args);
    if (offline) throw Object.assign(new Error('DO NOT LOG PRIVATE SSH OUTPUT'), { code: 'ETIMEDOUT' });
    if (args.join(' ') === 'machine list --json') return JSON.stringify([{ id: machine, label: 'Azure-Agent', target: 'Azure-Agent', enabled: true }]);
    assert.deepEqual(args.slice(0, 2), ['--machine', machine]);
    if (args[2] === 'api') return JSON.stringify({ result: snapshot });
    assert.equal(args[2], 'pane');
    if (['send-text', 'send-keys'].includes(args[3])) return '';
    assert.equal(args[3], 'read');
    return '\x1b[32mTEST REMOTE OUTPUT\x1b[0m\n';
  };
  return { calls, runner, snapshot, setOffline: () => { offline = true; } };
}

test('remote queue uses remote keymap, waits for paste and rechecks identity without local fallback', async () => {
  const fixture = remoteFixture();
  const remotes = new RemoteMachines({ ids: [machine],
    colorMap: { colors: {}, defaultColor: '#ffffff' },
    keymapReader: async () => ({ codex: 'ctrl+q' }),
    runner: async args => {
      if (args[3] === 'read') return 'Working (5s • esc to interrupt)\n\n› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  probe · Context 100% left';
      return fixture.runner(args);
    } });
  try {
    const result = await remotes.write(remotePane, `r:${machine}:term_a`, 'queue', 'TEST NEXT');
    assert.equal(result.mode, 'queue');
    assert.deepEqual(fixture.calls.filter(a => a[3] === 'send-text' || a[3] === 'send-keys'), [
      ['--machine', machine, 'pane', 'send-text', 'w1:p1', 'TEST NEXT'],
      ['--machine', machine, 'pane', 'send-keys', 'w1:p1', 'ctrl+q'],
    ]);
    assert.ok(fixture.calls.filter(a => a[2] === 'api').length >= 2);
  } finally { remotes.close(); }
});

test('remote queue refuses unavailable keymaps before writing', async () => {
  const fixture = remoteFixture();
  const remotes = new RemoteMachines({ ids: [machine], runner: fixture.runner,
    colorMap: { colors: {}, defaultColor: '#ffffff' },
    keymapReader: async () => { throw new Error('unavailable'); } });
  try {
    await assert.rejects(remotes.write(remotePane, `r:${machine}:term_a`, 'queue', 'TEST'),
      { code: 'remote_keymap_unavailable', status: 409 });
    assert.equal(fixture.calls.filter(a => ['send-text', 'send-keys'].includes(a[3])).length, 0);
  } finally { remotes.close(); }
});

test('remote question controls use the remote keymap and freeform answer submit key', async () => {
  const fixture = remoteFixture();
  const raw = 'Working\n\nAny details?\n\n\x1b[2mType your answer\x1b[0m\n\nctrl+enter submit ctrl+] skip shift+→ main prompt';
  const remotes = new RemoteMachines({ ids: [machine], colorMap: { colors: {}, defaultColor: '#ffffff' },
    keymapReader: async () => ({ codexSubmit: 'ctrl+enter', codexQuestion: 'shift+q', codexQuestionBack: 'alt+down' }),
    runner: async args => args[3] === 'read' ? raw : fixture.runner(args) });
  try {
    await remotes.write(remotePane, `r:${machine}:term_a`, 'question', 'forward');
    await remotes.write(remotePane, `r:${machine}:term_a`, 'question', 'back');
    await remotes.write(remotePane, `r:${machine}:term_a`, 'answer', 'TEST REMOTE ANSWER');
    assert.deepEqual(fixture.calls.filter(a => a[3] === 'send-keys').map(a => a.at(-1)), ['shift+q', 'alt+down', 'ctrl+enter']);
    assert.equal(fixture.calls.filter(a => a[3] === 'send-text').at(-1).at(-1), 'TEST REMOTE ANSWER');
  } finally { remotes.close(); }
});

test('authenticated remote queue endpoint reaches only remote transport', async t => {
  const fixture = remoteFixture();
  const panel = await startTestPanel({ label: 'remote-queue', remoteMachineIds: [machine], remoteRunner: async args => {
    if (args[3] === 'read') return '› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  probe · Context 100% left';
    return fixture.runner(args);
  } });
  t.after(() => panel.stop());
  panel.panel.remotes.keymapReader = async () => ({ codex: 'tab' });
  const { cookie } = await panel.login();
  const response = await fetch(`${panel.base}/api/panes/${encodeURIComponent(remotePane)}/queue`, {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ terminalId: `r:${machine}:term_a`, text: 'TEST NEXT' }),
  });
  assert.equal(response.status, 200);
  assert.equal(panel.mock.callsTo('pane.send_text').length, 0);
  assert.equal(panel.nativeSubmissions.length, 0);
});

test('saved Azure machine is listed without colliding with local IDs and read via its own transport', async t => {
  const remote = remoteFixture();
  const panel = await startTestPanel({ label: 'remote-view', remoteMachineIds: [machine], remoteRunner: remote.runner });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  const get = route => fetch(`${panel.base}${route}`, { headers: { cookie } });
  await get('/api/session');
  await waitFor(() => panel.panel.watcher.view.agents.some(c => c.paneId === remotePane), 1500, 'remote source in view');
  const { view } = await (await get('/api/session')).json();
  const card = view.agents.find(c => c.paneId === remotePane);
  assert.equal(card.harness, 'codex');
  assert.equal(card.readOnly, false);
  assert.equal(card.submitKey, 'remote-submit');
  assert.equal(card.machineLabel, 'Azure-Agent');
  assert.notEqual(card.terminalId, view.agents.find(c => c.paneId === 'w1:p1').terminalId);
  assert.equal(view.agents.length, 8);
  const read = await get(`/api/panes/${encodeURIComponent(remotePane)}/read?source=visible&ansi=1`);
  assert.equal(read.status, 200);
  assert.equal((await read.json()).text, '\x1b[32mTEST REMOTE OUTPUT\x1b[0m\n');
  assert.equal(panel.mock.callsTo('pane.read').length, 0, 'remote reads never fall back to local');
  const calls = remote.calls.length;
  await get('/api/session');
  await get('/api/session');
  assert.equal(remote.calls.length, calls, 'rapid local polling does not spawn SSH repeatedly');
});

test('remote write surfaces and forged machine/pane IDs fail closed without local writes', async t => {
  const remote = remoteFixture();
  const panel = await startTestPanel({ label: 'remote-block', remoteMachineIds: [machine], remoteRunner: remote.runner });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  for (const suffix of ['commands', 'commands/draft', 'commands/recover']) {
    const response = await fetch(`${panel.base}/api/panes/${encodeURIComponent(remotePane)}/${suffix}`, {
      method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ terminalId: 'term_a', text: 'NEVER WRITE', keys: ['enter'], command: '/plan', operationId: 'test-remote-command' }),
    });
    assert.equal(response.status, 403, suffix);
    assert.equal((await response.json()).error, 'remote_operation_unavailable');
  }
  for (const id of [`r:${'0'.repeat(32)}:w1:p1`, `r:${machine}:--help`, `${remotePane}:forged`]) {
    const response = await fetch(`${panel.base}/api/panes/${encodeURIComponent(id)}/read`, { headers: { cookie } });
    assert.ok([400, 404].includes(response.status));
  }
  assert.equal(panel.mock.callsTo('pane.send_text').length, 0);
  assert.equal(panel.mock.callsTo('pane.send_keys').length, 0);
  assert.equal(panel.nativeSubmissions.length, 0);
});

test('remote image upload stays on the saved machine and never writes the local pipe', async t => {
  const remote = remoteFixture();
  const uploads = [];
  const panel = await startTestPanel({
    label: 'remote-image',
    remoteMachineIds: [machine],
    remoteRunner: remote.runner,
    remoteUploadRunner: async (target, paneId, terminalId, image) => {
      uploads.push({ target, paneId, terminalId, bytes: image.bytes.length, ext: image.ext });
      return { path: '/home/azure/.herdr-phone-panel/uploads/test.png', bytes: image.bytes.length };
    },
  });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const response = await fetch(`${panel.base}/api/panes/${encodeURIComponent(remotePane)}/image?terminalId=${encodeURIComponent(`r:${machine}:term_a`)}`, {
    method: 'POST',
    headers: { cookie, 'Content-Type': 'image/png', 'X-Herdr-Panel-Upload': '1' },
    body: png,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(uploads, [{ target: 'Azure-Agent', paneId: 'w1:p1', terminalId: 'term_a', bytes: png.length, ext: 'png' }]);
  assert.equal((await response.json()).path, '/home/azure/.herdr-phone-panel/uploads/test.png');
  assert.equal(panel.mock.callsTo('pane.send_text').length, 0);
  assert.equal(panel.mock.callsTo('pane.send_keys').length, 0);
});

test('remote ordering uses scoped IDs and the remote transport only', async () => {
  const remote = remoteFixture();
  const moves = [];
  const remotes = new RemoteMachines({
    ids: [machine], runner: remote.runner, colorMap: { colors: {}, defaultColor: '#ffffff' },
    orderRunner: async (target, body) => {
      moves.push({ target, body });
      return { ok: true, order: ['w1:t2', 'w1:t1'] };
    },
  });
  try {
    const result = await remotes.moveOrder({
      scope: 'tabs',
      workspaceId: `r:${machine}:w1`,
      id: `r:${machine}:w1:t1`,
      beforeId: null,
      expectedOrder: [`r:${machine}:w1:t1`, `r:${machine}:w1:t2`],
    });
    assert.deepEqual(moves, [{
      target: 'Azure-Agent',
      body: { scope: 'tabs', workspaceId: 'w1', id: 'w1:t1', beforeId: null, expectedOrder: ['w1:t1', 'w1:t2'] },
    }]);
    assert.deepEqual(result.order, [`r:${machine}:w1:t2`, `r:${machine}:w1:t1`]);
    assert.equal(remote.calls.filter(args => args[2] === 'pane').length, 0);
  } finally {
    remotes.close();
  }
});

test('remote ordinary submit resolves the actual remote binding, never the local one', async () => {
  const fixture = remoteFixture();
  const remotes = new RemoteMachines({
    ids: [machine], runner: fixture.runner, colorMap: { colors: {}, defaultColor: '#fff' },
    keymapReader: async () => ({ codexSubmit: 'ctrl+enter' }),
  });
  try {
    await remotes.write(remotePane, `r:${machine}:term_a`, 'text', 'TEST');
    await remotes.write(remotePane, `r:${machine}:term_a`, 'keys', ['remote-submit']);
    assert.deepEqual(fixture.calls.filter(args => args[3] === 'send-keys').map(args => args.at(-1)), ['ctrl+enter']);
    await assert.rejects(remotes.write(remotePane, `r:${machine}:term_a`, 'keys', ['remote-submit', 'enter']), { code: 'unsupported_key' });
    remotes.keymapReader = async () => { throw new Error('unavailable'); };
    await assert.rejects(remotes.write(remotePane, `r:${machine}:term_a`, 'keys', ['remote-submit']), { code: 'remote_keymap_unavailable' });
    assert.equal(fixture.calls.filter(args => args[3] === 'send-keys').length, 1);
  } finally { remotes.close(); }
});

for (const kind of ['keys', 'question', 'queue']) {
  test(`remote ${kind} stops if the pane changes while resolving its keymap`, async () => {
    const fixture = remoteFixture();
    const remotes = new RemoteMachines({
      ids: [machine], runner: fixture.runner, colorMap: { colors: {}, defaultColor: '#fff' },
      keymapReader: async (_target, { signal }) => {
        assert.equal(signal, remotes.controller.signal);
        fixture.snapshot.panes[0].terminal_id = 'replacement';
        fixture.snapshot.agents[0].terminal_id = 'replacement';
        return { codex: 'tab', codexSubmit: 'ctrl+shift+enter', codexQuestion: 'alt+up' };
      },
    });
    try {
      await assert.rejects(remotes.write(remotePane, `r:${machine}:term_a`, kind,
        kind === 'keys' ? ['remote-submit'] : kind === 'question' ? 'forward' : 'TEST NEXT'),
      { code: 'pane_replaced' });
      assert.equal(fixture.calls.filter(args => ['send-text', 'send-keys'].includes(args[3])).length, 0);
    } finally { remotes.close(); }
  });
}

test('cross-machine order and stale upload identities stop before remote capability execution', async () => {
  const fixture = remoteFixture();
  let writes = 0;
  const remotes = new RemoteMachines({
    ids: [machine], runner: fixture.runner, colorMap: { colors: {}, defaultColor: '#fff' },
    orderRunner: async () => { writes++; }, uploadRunner: async () => { writes++; },
  });
  try {
    await assert.rejects(remotes.moveOrder({ scope: 'tabs', id: `r:${machine}:w1:t1`,
      workspaceId: `r:${machine}:w1`, beforeId: null, expectedOrder: [`r:${'b'.repeat(32)}:w1:t1`] }),
    { code: 'invalid_order' });
    await assert.rejects(remotes.upload(remotePane, 'stale', { ext: 'png', bytes: Buffer.from('never') }),
      { code: 'pane_replaced' });
    assert.equal(writes, 0);
  } finally { remotes.close(); }
});

test('remote text and submit use the saved machine and fresh terminal identity only', async t => {
  const remote = remoteFixture();
  const panel = await startTestPanel({ label: 'remote-input', remoteMachineIds: [machine], remoteRunner: remote.runner });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  const terminalId = `r:${machine}:term_a`;
  const post = (suffix, body) => fetch(`${panel.base}/api/panes/${encodeURIComponent(remotePane)}/${suffix}`, {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const text = '--help 中文 "quoted" $(no-shell)\nsecond line';
  assert.equal((await post('text', { terminalId, text })).status, 200);
  assert.equal((await post('keys', { terminalId, keys: ['enter'] })).status, 200);
  assert.deepEqual(remote.calls.filter(args => args[3] === 'send-text'), [
    ['--machine', machine, 'pane', 'send-text', 'w1:p1', text],
  ]);
  assert.deepEqual(remote.calls.filter(args => args[3] === 'send-keys'), [
    ['--machine', machine, 'pane', 'send-keys', 'w1:p1', 'enter'],
  ]);
  assert.equal((await post('text', { terminalId: 'term_a', text })).status, 409);
  assert.equal((await post('keys', { terminalId, keys: ['not-a-key'] })).status, 400);
  remote.snapshot.panes[0].terminal_id = 'replacement';
  remote.snapshot.agents[0].terminal_id = 'replacement';
  assert.equal((await post('text', { terminalId, text })).status, 409);
  remote.setOffline();
  assert.equal((await post('keys', { terminalId, keys: ['enter'] })).status, 503);
  assert.equal(remote.calls.filter(args => ['send-text', 'send-keys'].includes(args[3])).length, 2);
  assert.equal(panel.mock.callsTo('pane.send_text').length, 0);
  assert.equal(panel.mock.callsTo('pane.send_keys').length, 0);
  assert.equal(panel.nativeSubmissions.length, 0);
});

test('offline Azure retains labelled stale cards, backs off and does not block local reads', async t => {
  const remote = remoteFixture();
  const panel = await startTestPanel({ label: 'remote-offline', remoteMachineIds: [machine], remoteRunner: remote.runner });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  await panel.panel.watcher.refresh();
  await panel.panel.remotes.refresh();
  const entry = panel.panel.remotes.entries.get(machine);
  remote.setOffline();
  entry.nextAt = 0;
  await panel.panel.remotes.refresh();
  const card = panel.panel.watcher.view.agents.find(c => c.paneId === remotePane);
  assert.equal(card.sourceConnected, false);
  assert.equal(card.status, 'unknown');
  const response = await fetch(`${panel.base}/api/panes/${encodeURIComponent(remotePane)}/read`, { headers: { cookie } });
  assert.equal(response.status, 503);
  const calls = remote.calls.length;
  for (let n = 0; n < 5; n++) await panel.panel.watcher.refresh();
  assert.equal(remote.calls.length, calls, 'failure cooldown suppresses SSH churn');
  const local = await fetch(`${panel.base}/api/panes/w1:p1/read`, { headers: { cookie } });
  assert.equal(local.status, 200, 'local source stays usable while Azure is down');
  assert.ok(panel.panel.watcher.view.sources[0].error);
  // No raw SSH message is exposed in metadata or API errors.
  assert.equal(JSON.stringify(panel.panel.watcher.view).includes('PRIVATE SSH OUTPUT'), false);
});

test('remote reads coalesce, expire and remain bounded to saved enabled profiles', async () => {
  let now = 100000;
  const fixture = remoteFixture();
  const remotes = new RemoteMachines({ ids: [machine], runner: fixture.runner,
    colorMap: { colors: {}, defaultColor: '#ffffff' }, now: () => now });
  await remotes.refresh();
  const options = { source: 'visible', lines: 120, ansi: true };
  const result = await Promise.all([remotes.read(remotePane, options), remotes.read(remotePane, options)]);
  assert.equal(result[0], result[1]);
  assert.equal(fixture.calls.filter(args => args[2] === 'pane').length, 1);
  await remotes.read(remotePane, options);
  assert.equal(fixture.calls.filter(args => args[2] === 'pane').length, 1);
  now += 2000;
  await remotes.read(remotePane, options);
  assert.equal(fixture.calls.filter(args => args[2] === 'pane').length, 2);
  await assert.rejects(remotes.read(`r:${machine}:w1:p99`, options), { code: 'unknown_remote_pane' });
  await assert.rejects(remotes.read(remotePane, { ...options, source: '--help' }), { code: 'bad_remote_read' });
  await assert.rejects(remotes.read(`r:${machine}:--help`, options), { code: 'unknown_remote_pane' });
  remotes.close();
  const disabledCalls = [];
  const disabled = new RemoteMachines({ ids: [machine], runner: async args => {
    disabledCalls.push(args);
    return JSON.stringify([{ id: machine, enabled: false }]);
  } });
  await disabled.refresh();
  await assert.rejects(disabled.read(remotePane, options), { code: 'remote_profile_disabled' });
  assert.equal(disabledCalls.length, 1, 'disabled profiles never execute a remote CLI command');
  disabled.close();
});

test('SSH slot saturation preserves a connected source and retries only a later read', async () => {
  let now = 100000;
  const fixture = remoteFixture();
  const remotes = new RemoteMachines({ ids: [machine], runner: fixture.runner,
    colorMap: { colors: {}, defaultColor: '#fff' }, now: () => now });
  try {
    await remotes.refresh();
    const entry = remotes.entries.get(machine);
    remotes.active = 2;
    entry.nextAt = 0;
    await remotes.refreshEntry(entry);
    assert.equal(entry.connected, true);
    assert.equal(entry.failures, 0);
    assert.equal(entry.error, null);
    await assert.rejects(remotes.read(remotePane, { source: 'visible', lines: 120, ansi: true }),
      { code: 'remote_busy' });
    remotes.active = 0;
    now += 1100;
    const frame = await remotes.read(remotePane, { source: 'visible', lines: 120, ansi: true });
    assert.match(frame.text, /TEST REMOTE OUTPUT/);
    assert.equal(entry.connected, true);
  } finally { remotes.close(); }
});

test('uncertain remote writes are reported without retry or local fallback', async () => {
  const fixture = remoteFixture();
  let attempts = 0;
  const remotes = new RemoteMachines({ ids: [machine],
    colorMap: { colors: {}, defaultColor: '#ffffff' },
    runner: async args => {
      if (args[3] === 'send-text') { attempts++; throw new Error('transport lost after write'); }
      return fixture.runner(args);
    } });
  await assert.rejects(remotes.write(remotePane, `r:${machine}:term_a`, 'text', 'TEST'), {
    code: 'remote_write_unconfirmed', status: 502,
  });
  assert.equal(attempts, 1);
  assert.equal(remotes.writes.size, 0);
  remotes.close();
});

for (const kind of ['text', 'queue', 'answer']) {
  test(`remote ${kind} splits long Unicode text before submission`, async () => {
    const fixture = remoteFixture();
    const raw = kind === 'answer'
      ? 'Working\n\nAny details?\n\n\x1b[2mType your answer\x1b[0m\n\nctrl+enter submit ctrl+] skip shift+→ main prompt'
      : 'Working\n\n› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  probe · Context 100% left';
    const remotes = new RemoteMachines({ ids: [machine], colorMap: { colors: {}, defaultColor: '#ffffff' },
      keymapReader: async () => ({ codex: 'tab', codexSubmit: 'ctrl+enter' }),
      runner: async args => args[3] === 'read' ? raw : fixture.runner(args) });
    try {
      const text = 'TEST 中文🙂 "quoted" \\\n'.repeat(1200);
      await remotes.write(remotePane, `r:${machine}:term_a`, kind, text);
      const writes = fixture.calls.filter(args => args[3] === 'send-text' || args[3] === 'send-keys');
      const chunks = writes.filter(args => args[3] === 'send-text').map(args => args.at(-1));
      assert.ok(chunks.length > 1);
      assert.ok(chunks.every(chunk => Buffer.byteLength(chunk, 'utf8') <= 8192));
      assert.equal(chunks.map(chunk => Buffer.from(chunk).toString('utf8')).join(''), text);
      assert.equal(writes.filter(args => args[3] === 'send-keys').length, kind === 'text' ? 0 : 1);
      if (kind !== 'text') assert.equal(writes.at(-1)[3], 'send-keys', 'submit follows every text chunk');
    } finally { remotes.close(); }
  });
}

test('a failed remote long-text chunk stops without retrying or submitting', async () => {
  const fixture = remoteFixture();
  let attempts = 0;
  const remotes = new RemoteMachines({ ids: [machine], colorMap: { colors: {}, defaultColor: '#ffffff' },
    keymapReader: async () => ({ codex: 'tab' }),
    runner: async args => {
      if (args[3] === 'read') return '› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  probe · Context 100% left';
      if (args[3] === 'send-text' && ++attempts === 2) throw new Error('connection lost after partial input');
      return fixture.runner(args);
    } });
  try {
    await assert.rejects(remotes.write(remotePane, `r:${machine}:term_a`, 'queue', 'TEST'.repeat(10000)),
      { code: 'queue_unconfirmed', status: 502 });
    assert.equal(attempts, 2);
    assert.equal(fixture.calls.filter(args => args[3] === 'send-keys').length, 0);
  } finally { remotes.close(); }
});
