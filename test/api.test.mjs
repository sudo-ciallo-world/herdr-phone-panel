import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ALLOWED_METHODS } from '../src/snapshot.mjs';
import { readLog, startTestPanel, TEST_TOKEN, waitFor } from './helpers.mjs';
import { createMockHerdr } from './mock-herdr.mjs';

test('unauthenticated API requests are rejected with 401', async (t) => {
  const panel = await startTestPanel({ label: 'auth' });
  t.after(() => panel.stop());

  for (const [route, options] of [
    ['/api/session', {}],
    ['/api/config', {}],
    ['/api/panes/w1:p1/read', {}],
    ['/api/panes/w1:p1/text', { method: 'POST', body: '{"text":"hi"}' }],
    ['/api/panes/w1:p1/keys', { method: 'POST', body: '{"keys":["enter"]}' }],
    ['/api/panes/w1:p1/image?terminalId=term_a', { method: 'POST', body: 'image' }],
  ]) {
    const res = await panel.get(route, options);
    assert.equal(res.status, 401, `${route} must require auth`);
  }
  assert.equal((await panel.get('/api/health')).status, 200);
});

test('login rejects a wrong token and accepts the real one', async (t) => {
  const panel = await startTestPanel({ label: 'login' });
  t.after(() => panel.stop());

  const bad = await fetch(`${panel.base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'nope-nope-nope-nope' }),
  });
  assert.equal(bad.status, 401);

  const { res, cookie } = await panel.login();
  assert.equal(res.status, 200);
  assert.match(cookie, /^herdr_panel=/);
  assert.match(res.headers.get('set-cookie'), /HttpOnly/);
  assert.match(res.headers.get('set-cookie'), /SameSite=Strict/);

  const session = await fetch(`${panel.base}/api/session`, { headers: { cookie } });
  assert.equal(session.status, 200);
});

test('login attempts are rate limited', async (t) => {
  const panel = await startTestPanel({ label: 'ratelimit' });
  t.after(() => panel.stop());
  for (let i = 0; i < panel.config.loginMaxAttempts; i += 1) {
    const res = await fetch(`${panel.base}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: `wrong-${i}` }),
    });
    assert.equal(res.status, 401);
  }
  const limited = await fetch(`${panel.base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: TEST_TOKEN }),
  });
  assert.equal(limited.status, 429);
});

test('a valid older session is renewed via HTTP without logging in again', async (t) => {
  const panel = await startTestPanel({ label: 'session-renewal' });
  t.after(() => panel.stop());
  const { createAuth } = await import('../src/auth.mjs');
  const shortAuth = createAuth({
    stateDir: panel.stateDir, tokenFile: panel.config.tokenFile,
    sessionKeyFile: panel.config.sessionKeyFile, token: panel.token, ttlHours: 24,
  });
  const cookie = shortAuth.issueSession().cookie.split(';')[0];
  const renewed = await fetch(`${panel.base}/api/session`, { headers: { cookie } });
  assert.equal(renewed.status, 200);
  const newCookie = renewed.headers.getSetCookie()[0];
  assert.match(newCookie, /Max-Age=15811200/);
  const fresh = await fetch(`${panel.base}/api/session`, { headers: { cookie: newCookie.split(';')[0] } });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.headers.getSetCookie().length, 0);
  const rejected = await fetch(`${panel.base}/api/session`, { headers: { cookie: 'herdr_panel=invalid' } });
  assert.equal(rejected.status, 401);
  assert.equal(rejected.headers.getSetCookie().length, 0);
});

test('session view mirrors the Herdr snapshot', async (t) => {
  const panel = await startTestPanel({ label: 'view' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();

  const res = await fetch(`${panel.base}/api/session`, { headers: { cookie } });
  assert.equal(res.status, 200);
  const { view, status } = await res.json();

  assert.equal(view.herdr.connected, true);
  assert.equal(view.herdr.version, '0.0.0-test');
  assert.deepEqual(view.counts, { workspaces: 2, tabs: 3, panes: 4, agents: 4 });
  assert.equal(view.focused.paneId, 'w1:p1');
  assert.equal(status.connected, true);

  const byId = Object.fromEntries(view.agents.map((card) => [card.paneId, card]));
  assert.equal(byId['w1:p1'].harness, 'codex');
  assert.equal(byId['w1:p1'].color, '#10A37F');
  assert.equal(byId['w1:p1'].status, 'working');
  assert.equal(byId['w1:p1'].title, '修复 herdr 手机端功能问题');
  assert.equal(byId['w1:p1'].harnessLabel, 'Codex');
  assert.equal(byId['w1:p2'].color, '#D97757');
  assert.equal(byId['w1:p3'].color, '#a6e3a1');
  assert.equal(byId['w1:p3'].status, 'blocked');
  assert.equal(byId['w2:p1'].color, '#b4a0e5');
  assert.equal(byId['w2:p1'].harnessLabel, 'OMP');
  assert.equal(byId['w2:p1'].tabNumber, 1);
  assert.equal(byId['w2:p1'].workspaceLabel, 'osint');

  // Titles always come from terminal_title_stripped.
  assert.equal(byId['w1:p2'].title, 'Claude Code');

  // Order follows the Herdr desktop: workspaces → tabs → panes.
  assert.deepEqual(view.agents.map((card) => card.paneId), ['w1:p1', 'w1:p2', 'w1:p3', 'w2:p1']);

  // Only model/harness_* tokens may reach the browser.
  assert.deepEqual(byId['w2:p1'].tokens, { model: 'deepseek-flash', harness_omp: 'omp' });
  assert.equal(JSON.stringify(view).includes('sk-should-never-be-exposed'), false);

  // Workspace tree carries tab numbers and agent counts.
  const workspace = view.workspaces.find((entry) => entry.id === 'w1');
  assert.deepEqual(workspace.tabs.map((tab) => tab.number), [1, 2]);
  assert.equal(workspace.agentCount, 3);
});

test('config endpoint exposes colours and the key whitelist', async (t) => {
  const panel = await startTestPanel({ label: 'config' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  const res = await fetch(`${panel.base}/api/config`, { headers: { cookie } });
  const config = await res.json();
  assert.equal(config.colors.codex, '#10A37F');
  assert.equal(config.defaultColor, '#89b4fa');
  assert.equal(config.colorSource, 'config');
  assert.ok(config.keys.includes('ctrl+c'));
  assert.equal(config.read.maxLines, 1000);
  assert.equal(config.upload.maxImageBytes, 8 * 1024 * 1024);
  assert.ok(['spaces', 'priority'].includes(config.agentPanelSort));
});

test('pane.read clamps lines and requires a known pane', async (t) => {
  const panel = await startTestPanel({ label: 'read' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();

  const ok = await fetch(`${panel.base}/api/panes/w1:p1/read?lines=50`, { headers: { cookie } });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).text, 'line 1\nline 2\nline 3\n');
  assert.equal(panel.mock.callsTo('pane.read')[0].params.lines, 50);
  assert.equal(panel.mock.callsTo('pane.read')[0].params.source, 'recent');
  assert.equal(panel.mock.callsTo('pane.read')[0].params.strip_ansi, true, 'plain text by default');
  assert.equal(panel.mock.callsTo('pane.read')[0].params.format, 'text');
  const visible = await fetch(`${panel.base}/api/panes/w1:p1/read?source=visible&ansi=1`, { headers: { cookie } });
  assert.equal(visible.status, 200);
  assert.equal(panel.mock.callsTo('pane.read').at(-1).params.source, 'visible');

  const clamped = await fetch(`${panel.base}/api/panes/w1:p1/read?lines=99999`, { headers: { cookie } });
  assert.equal(clamped.status, 200);
  assert.equal(panel.mock.callsTo('pane.read').at(-1).params.lines, 1000);

  const badSource = await fetch(`${panel.base}/api/panes/w1:p1/read?source=../etc`, { headers: { cookie } });
  assert.equal(badSource.status, 400);

  const unknown = await fetch(`${panel.base}/api/panes/w1:p999/read`, { headers: { cookie } });
  assert.equal(unknown.status, 404);

  const badId = await fetch(`${panel.base}/api/panes/..%2F..%2Fetc/read`, { headers: { cookie } });
  assert.equal(badId.status, 400);
});

test('image upload is bounded, authenticated, pane-bound and stores only generated names', async (t) => {
  const panel = await startTestPanel({ label: 'image' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const url = `${panel.base}/api/panes/w1:p2/image?terminalId=term_b`;
  const post = (body, headers = {}, target = url) => fetch(target, {
    method: 'POST',
    headers: { cookie, 'Content-Type': 'image/png', 'X-Herdr-Panel-Upload': '1', ...headers },
    body,
  });

  assert.equal((await post(png, { cookie: '' })).status, 401);
  assert.equal((await post(png, { 'X-Herdr-Panel-Upload': '' })).status, 415);
  assert.equal((await post(png, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(png, {}, `${panel.base}/api/panes/w1:p2/image?terminalId=stale`)).status, 409);
  assert.equal((await post(png, {}, `${panel.base}/api/panes/w9:p9/image?terminalId=term_b`)).status, 404);
  assert.equal((await post(Buffer.from('not a png'))).status, 415);
  assert.equal((await post(png, { 'Content-Type': 'image/svg+xml' })).status, 415);
  assert.equal((await post(Buffer.alloc(8 * 1024 * 1024 + 1))).status, 413);
  assert.equal(fs.existsSync(panel.config.uploadDir), false, 'rejected uploads leave no files');

  const uploaded = await post(png);
  assert.equal(uploaded.status, 200);
  const data = await uploaded.json();
  assert.equal(data.bytes, png.length);
  assert.match(path.basename(data.path), /^[0-9a-f-]{36}\.png$/);
  assert.equal(path.dirname(data.path), panel.config.uploadDir);
  assert.deepEqual(fs.readFileSync(data.path), png);
  assert.equal(panel.mock.callsTo('pane.send_text').length, 0, 'upload never types into an agent');
  assert.equal(panel.mock.callsTo('pane.send_keys').length, 0, 'upload never submits anything');
  const log = readLog(panel.config.logFile);
  assert.equal(log.includes(data.path), false, 'upload path is not logged');
  assert.equal(log.includes(png.toString('hex')), false, 'upload bytes are not logged');
});

test('ansi=1 keeps terminal colours for the phone renderer', async (t) => {
  const panel = await startTestPanel({ label: 'ansi' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();

  panel.mock.setPaneText('\u001b[38;2;16;163;127mgreen\u001b[0m plain\n');
  const res = await fetch(`${panel.base}/api/panes/w1:p1/read?lines=20&ansi=1`, { headers: { cookie } });
  assert.equal(res.status, 200);
  const payload = await res.json();
  assert.equal(payload.ansi, true);
  assert.equal(payload.text, '\u001b[38;2;16;163;127mgreen\u001b[0m plain\n');
  const call = panel.mock.callsTo('pane.read').at(-1);
  assert.equal(call.params.format, 'ansi');
  assert.equal(call.params.strip_ansi, false);
});

test('Windows Codex submit preserves Ctrl+Shift through the native console transport', { skip: process.platform !== 'win32' }, async (t) => {
  const panel = await startTestPanel({ label: 'native-submit' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  const res = await fetch(`${panel.base}/api/panes/w1:p1/keys`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ keys: ['ctrl+shift+enter'], terminalId: 'term_a' }),
  });
  assert.equal(res.status, 200);
  assert.deepEqual(panel.nativeSubmissions, [{ paneId: 'w1:p1', terminalId: 'term_a' }]);
  assert.equal(panel.mock.callsTo('pane.send_keys').length, 0, 'do not send an extra plain Enter');
  assert.equal(panel.mock.callsTo('pane.send_text').length, 0, 'submission must not become bracketed paste');

  const forbidden = await fetch(`${panel.base}/api/panes/w1:p1/text`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ text: '\x1b[13;28;13;1;24;1_', terminalId: 'term_a' }),
  });
  assert.equal(forbidden.status, 400, 'client text still cannot inject control sequences');
});

test('send_text and send_keys only reach an explicit, verified pane', async (t) => {
  const panel = await startTestPanel({ label: 'send' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  const post = (route, body) =>
    fetch(`${panel.base}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify(body),
    });
  // w1:p2 is the Claude pane with terminal_id term_b in the fixture snapshot.
  const TERM = 'term_b';

  const text = await post('/api/panes/w1:p2/text', { text: 'hello from phone', terminalId: TERM });
  assert.equal(text.status, 200);
  assert.deepEqual(panel.mock.callsTo('pane.send_text').at(-1).params, {
    pane_id: 'w1:p2',
    text: 'hello from phone',
  });

  const accepted = [
    ['enter'],
    ['esc'],
    ['ctrl+c'],
    ['C-c'],
    ['shift+tab'],
    ['up'],
    ['ctrl+shift+enter'],
    ['ctrl+enter'],
    ['shift+enter'],
    ['ctrl+j'],
    ['ctrl+o'],
    ['ctrl+t'],
    ['ctrl+l'],
    ['alt+enter'],
    ['space'],
  ];
  for (const keys of accepted) {
    const res = await post('/api/panes/w1:p2/keys', { keys, terminalId: TERM });
    assert.equal(res.status, 200, JSON.stringify(keys));
  }
  assert.deepEqual(
    panel.mock.callsTo('pane.send_keys').map((entry) => entry.params.keys),
    accepted.map(([key]) => [key === 'C-c' ? 'ctrl+c' : key]),
    'aliases are normalised, real keys pass through',
  );

  // These have no supported panel representation.
  for (const keys of [['rm -rf /'], ['delete'], ['cmd+enter'], ['ctrl+'], ['ctrl+ctrl+left'], ['']]) {
    const res = await post('/api/panes/w1:p2/keys', { keys, terminalId: TERM });
    assert.equal(res.status, 400, JSON.stringify(keys));
  }
  const tooMany = await post('/api/panes/w1:p2/keys', {
    keys: Array(9).fill('enter'),
    terminalId: TERM,
  });
  assert.equal(tooMany.status, 400);

  assert.equal((await post('/api/panes/w1:p2/text', { text: 'a\u0000b', terminalId: TERM })).status, 400);
  const longText = '长文本🙂'.repeat(180000);
  const beforeLong = panel.mock.callsTo('pane.send_text').length;
  assert.equal((await post('/api/panes/w1:p2/text', { text: longText, terminalId: TERM })).status, 200);
  const longCalls = panel.mock.callsTo('pane.send_text').slice(beforeLong).map(entry => entry.params.text);
  assert.ok(longCalls.length > 1, 'large text is split into transport-safe frames');
  assert.equal(longCalls.join(''), longText, 'large text reaches Herdr without loss or reordering');
  assert.equal((await post('/api/panes/w1:p2/text', { text: '', terminalId: TERM })).status, 400);

  // The pane identity must be proven, not assumed.
  assert.equal((await post('/api/panes/w1:p2/text', { text: 'no id' })).status, 400);
  const replaced = await post('/api/panes/w1:p2/text', { text: 'stale', terminalId: 'term_other' });
  assert.equal(replaced.status, 409);
  assert.equal(replaced.status === 409 ? (await replaced.json()).error : '', 'pane_replaced');
  assert.equal(panel.mock.callsTo('pane.send_text').length, beforeLong + longCalls.length,
    'rejected writes never reach Herdr');

  const before = panel.mock.callsTo('pane.send_text').length;
  const unknown = await post('/api/panes/w9:p9/text', { text: 'nope', terminalId: TERM });
  assert.equal(unknown.status, 404);
  assert.equal(panel.mock.callsTo('pane.send_text').length, before, 'unknown panes must not be written to');
});

test('writes fail closed when Herdr is unreachable, keeping the last view', async (t) => {
  const panel = await startTestPanel({ label: 'herdr-down' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  const first = await (await fetch(`${panel.base}/api/session`, { headers: { cookie } })).json();
  assert.equal(first.view.herdr.connected, true);
  const agentCount = first.view.counts.agents;

  await panel.mock.close(); // Herdr goes away

  const down = await (await fetch(`${panel.base}/api/session`, { headers: { cookie } })).json();
  assert.equal(down.view.herdr.connected, false, 'the view must report the outage');
  assert.equal(down.view.counts.agents, agentCount, 'the last good data is preserved');
  assert.equal(down.status.connected, false);

  for (const [route, body] of [
    ['/api/panes/w1:p2/text', { text: 'should not be sent', terminalId: 'term_b' }],
    ['/api/panes/w1:p2/keys', { keys: ['enter'], terminalId: 'term_b' }],
  ]) {
    const res = await fetch(`${panel.base}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 503, `${route} must fail closed`);
    assert.equal((await res.json()).error, 'herdr_unavailable');
  }

  const health = await (await fetch(`${panel.base}/api/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.herdr.ping, false);

  const history = await fetch(`${panel.base}/api/panes/w1:p1/read`, { headers: { cookie } });
  assert.equal(history.status, 502, 'reads surface the outage instead of pretending');
});

test('writes and logins require a JSON content type and a same-origin request', async (t) => {
  const panel = await startTestPanel({ label: 'content-type' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();

  const form = await fetch(`${panel.base}/api/panes/w1:p2/text`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', cookie },
    body: 'text=hello',
  });
  assert.equal(form.status, 415);
  assert.equal(panel.mock.callsTo('pane.send_text').length, 0);

  const formLogin = await fetch(`${panel.base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'token=whatever',
  });
  assert.equal(formLogin.status, 415);

  const crossOrigin = await fetch(`${panel.base}/api/session`, {
    headers: { cookie, Origin: 'http://evil.example' },
  });
  assert.equal(crossOrigin.status, 403);
  assert.equal((await crossOrigin.json()).error, 'cross_origin_rejected');

  const sameOrigin = await fetch(`${panel.base}/api/session`, {
    headers: { cookie, Origin: panel.base },
  });
  assert.equal(sameOrigin.status, 200);
  assert.equal(sameOrigin.headers.get('x-frame-options'), 'DENY');
  assert.match(sameOrigin.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(sameOrigin.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(sameOrigin.headers.get('referrer-policy'), 'no-referrer');
});

test('no Herdr method outside the allowlist is ever called', async (t) => {
  const panel = await startTestPanel({ label: 'allowlist' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  await fetch(`${panel.base}/api/session`, { headers: { cookie } });
  await fetch(`${panel.base}/api/panes/w1:p1/read`, { headers: { cookie } });
  await fetch(`${panel.base}/api/panes/w1:p1/text`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ text: 'x', terminalId: 'term_a' }),
  });
  await fetch(`${panel.base}/api/panes/w1:p1/keys`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ keys: ['enter'], terminalId: 'term_a' }),
  });
  for (const method of panel.mock.methods()) {
    assert.ok(ALLOWED_METHODS.has(method), `${method} is not on the allowlist`);
  }
  assert.ok(!panel.mock.methods().some((method) => /focus|resize|zoom|close|create|split|move/.test(method)));
});

test('SSE pushes fresh session views and never replaces them with empty data', async (t) => {
  const panel = await startTestPanel({ label: 'sse' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();

  const controller = new AbortController();
  t.after(() => controller.abort());
  const res = await fetch(`${panel.base}/api/stream`, { headers: { cookie }, signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);

  const decoder = new TextDecoder();
  let text = '';
  const reader = res.body.getReader();
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  })();
  t.after(() => reader.cancel().catch(() => {}));

  await waitFor(() => text.includes('event: session'), 3000, 'initial session event');
  assert.ok(text.includes('"agents"'), 'initial payload carries the agent list');

  const snapshot = panel.mock.snapshot;
  panel.mock.setSnapshot({
    ...snapshot,
    agents: snapshot.agents.map((agent) =>
      agent.pane_id === 'w1:p2' ? { ...agent, agent_status: 'working' } : agent,
    ),
    panes: snapshot.panes.map((pane) =>
      pane.pane_id === 'w1:p2' ? { ...pane, agent_status: 'working' } : pane,
    ),
  });

  const before = (text.match(/event: session/g) ?? []).length;
  await fetch(`${panel.base}/api/session`, { headers: { cookie } });
  await waitFor(() => (text.match(/event: session/g) ?? []).length > before, 4000, 'updated session event');
  assert.ok(text.includes('"status":"working"'), 'updated status is pushed');

  controller.abort();
  await pump.catch(() => {});
});

test('logs never contain the token or terminal output', async (t) => {
  const panel = await startTestPanel({ label: 'logs' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  await fetch(`${panel.base}/api/panes/w1:p1/read`, { headers: { cookie } });
  await fetch(`${panel.base}/api/panes/w1:p1/text`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ text: 'super-secret-input', terminalId: 'term_a' }),
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const log = readLog(panel.config.logFile);
  assert.ok(log.length > 0, 'log file is written');
  assert.equal(log.includes(TEST_TOKEN), false, 'token must not be logged');
  assert.equal(log.includes('line 1'), false, 'terminal output must not be logged');
  assert.equal(log.includes('super-secret-input'), false, 'user input must not be logged');
  assert.ok(log.includes('pane send_text'), 'operations are still logged');
});

test('static entry points are served and / redirects to login when unauthenticated', async (t) => {
  const panel = await startTestPanel({ label: 'static' });
  t.after(() => panel.stop());
  const root = await fetch(`${panel.base}/`, { redirect: 'manual' });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get('location'), '/login.html');
  assert.match(root.headers.get('cache-control') ?? '', /no-store/);
  assert.match(root.headers.get('vary') ?? '', /Cookie/i);
  assert.equal((await fetch(`${panel.base}/login.html`)).status, 200);
  assert.equal((await fetch(`${panel.base}/app.js`)).status, 200);
  assert.equal((await fetch(`${panel.base}/style.css`)).status, 200);
  assert.equal((await fetch(`${panel.base}/../package.json`)).status, 404);
});

test('HTML entry pages cannot cache authentication state', async (t) => {
  const panel = await startTestPanel({ label: 'entry-cache' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  for (const page of ['/', '/index.html', '/login.html']) {
    const res = await fetch(`${panel.base}${page}`, { headers: { cookie } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control') ?? '', /no-store/);
    assert.match(res.headers.get('vary') ?? '', /Cookie/i);
  }
});

test('a replaced pane (same id, new terminal) is refused and the client is told', async (t) => {
  const panel = await startTestPanel({ label: 'identity' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  const post = (body) =>
    fetch(`${panel.base}/api/panes/w1:p2/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify(body),
    });

  const view = await (await fetch(`${panel.base}/api/session`, { headers: { cookie } })).json();
  const opened = view.view.agents.find((card) => card.paneId === 'w1:p2');
  assert.equal(opened.terminalId, 'term_b');

  // The pane keeps its id but now hosts a different terminal.
  const snapshot = panel.mock.snapshot;
  panel.mock.setSnapshot({
    ...snapshot,
    panes: snapshot.panes.map((pane) =>
      pane.pane_id === 'w1:p2' ? { ...pane, terminal_id: 'term_replaced' } : pane,
    ),
    agents: snapshot.agents.map((agent) =>
      agent.pane_id === 'w1:p2' ? { ...agent, terminal_id: 'term_replaced' } : agent,
    ),
  });

  const stale = await post({ text: 'goes nowhere', terminalId: 'term_b' });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error, 'pane_replaced');
  assert.equal(panel.mock.callsTo('pane.send_text').length, 0, 'nothing was written');

  // The refreshed list reports the new identity so the client can stop trusting it.
  const refreshed = await (await fetch(`${panel.base}/api/session`, { headers: { cookie } })).json();
  assert.equal(refreshed.view.agents.find((card) => card.paneId === 'w1:p2').terminalId, 'term_replaced');

  const correct = await post({ text: 'goes to the new terminal', terminalId: 'term_replaced' });
  assert.equal(correct.status, 200);
});

test('SSE clients do not leak watchers, and recovery is broadcast even without data changes', async (t) => {
  const panel = await startTestPanel({ label: 'sse-leak' });
  t.after(() => panel.stop());
  const { cookie } = await panel.login();
  const pipePath = panel.mock.pipePath;

  // Client 1 connects and disconnects.
  const first = new AbortController();
  await fetch(`${panel.base}/api/stream`, { headers: { cookie }, signal: first.signal });
  await waitFor(() => panel.mock.subscriptionCount() === 1, 3000, 'first subscription');
  first.abort();
  await waitFor(() => panel.mock.subscriptionCount() === 0, 3000, 'subscription released');

  // With no client attached the watcher must stop polling.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const idle = panel.mock.callsTo('session.snapshot').length;
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal(
    panel.mock.callsTo('session.snapshot').length,
    idle,
    'no polling without an SSE client',
  );

  // Client 2 stays for the recovery check.
  const second = new AbortController();
  const res = await fetch(`${panel.base}/api/stream`, { headers: { cookie }, signal: second.signal });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  t.after(() => second.abort());
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    } catch {
      /* aborted */
    }
  })();

  await waitFor(() => text.includes('event: session'), 3000, 'initial frame');
  const framesBefore = (text.match(/event: session/g) ?? []).length;

  // Herdr goes away, then comes back with exactly the same data.
  await panel.mock.close();
  await waitFor(() => text.includes('"connected":false'), 4000, 'outage to be reported');
  const replacement = await createMockHerdr({ pipePath });
  t.after(() => replacement.close().catch(() => {}));

  await waitFor(
    () => (text.match(/event: session/g) ?? []).length > framesBefore && text.includes('"connected":true'),
    6000,
    'recovery to be broadcast',
  );
  assert.equal(
    (await (await fetch(`${panel.base}/api/session`, { headers: { cookie } })).json()).view.herdr.connected,
    true,
  );

  second.abort();
  await pump.catch(() => {});
  await waitFor(() => panel.mock.subscriptionCount() + replacement.subscriptionCount() === 0, 3000, 'no leftover subscriptions');
});
