import assert from 'node:assert/strict';
import test from 'node:test';
import { startTestPanel } from './helpers.mjs';

for (const [route, body] of [
  ['text', { text: 'a'.repeat(530000) }],
  ['keys', { keys: ['up', 'home'] }],
]) {
  test(`stop ${route} after first write when the pane is replaced`, async t => {
    const p = await startTestPanel({ label: `replace-${route}` });
    t.after(() => p.stop());
    const { cookie } = await p.login();
    const pipe = p.panel.pipe, call = pipe.call.bind(pipe);
    let writes = 0;
    pipe.call = async (method, ...rest) => {
      const result = await call(method, ...rest);
      if (['pane.send_text', 'pane.send_keys'].includes(method) && ++writes === 1) {
        const next = structuredClone(p.mock.snapshot);
        for (const a of [...next.panes, ...next.agents]) {
          if (a.pane_id === 'w1:p2') a.terminal_id = 'term_new';
        }
        p.mock.setSnapshot(next);
      }
      return result;
    };
    const res = await p.get(`/api/panes/w1:p2/${route}`, {
      method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, terminalId: 'term_b' }),
    });
    assert.equal(writes, 1);
    assert.equal(res.status, 409);
  });
}

test('healthz reports loss of Herdr independently of web process liveness', async t => {
  const p = await startTestPanel({ label: 'ready' });
  t.after(() => p.stop());
  assert.equal((await p.get('/healthz')).status, 200);
  await p.mock.close();
  const down = await p.get('/healthz');
  assert.equal(down.status, 503);
  assert.equal((await down.json()).ok, false);
  assert.equal((await (await p.get('/api/health')).json()).ready, false);
});
