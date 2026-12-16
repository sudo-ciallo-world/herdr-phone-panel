// Authenticated read-only check of real remote panes via the deployed panel.
// Never prints credentials, terminal contents or arbitrary server error text.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from '../src/config.mjs';

const config = loadConfig();
const base = `http://127.0.0.1:${config.port}`;
const token = config.token || fs.readFileSync(config.tokenFile, 'utf8').trim();
const login = await fetch(`${base}/api/login`, { method: 'POST',
  headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
assert.equal(login.status, 200);
const cookie = login.headers.get('set-cookie').split(';')[0];
const get = route => fetch(`${base}${route}`, { headers: { cookie } });
let view;
const deadline = Date.now() + 20000;
do {
  view = (await (await get('/api/session')).json()).view;
  if (view.sources?.some(source => source.connected)) break;
  await sleep(300);
} while (Date.now() < deadline);
const cards = view.agents.filter(card => card.remote && ['codex', 'omp'].includes(card.harness));
assert.ok(cards.some(c => c.harness === 'codex') && cards.some(c => c.harness === 'omp'), 'Azure Codex and OMP visible');
for (const card of cards) {
  for (const source of ['visible', 'recent']) {
    const response = await get(`/api/panes/${encodeURIComponent(card.paneId)}/read?source=${source}&ansi=1&lines=160`);
    assert.equal(response.status, 200, `${card.harness} ${source}`);
    const result = await response.json();
    assert.ok(result.text.length > 30);
    assert.equal(result.readOnly, false);
    console.log(JSON.stringify({ pass: true, harness: card.harness, pane: card.paneId,
      source: result.source, chars: result.text.length, ansi: /\x1b\[/.test(result.text) }));
  }
}
console.log(JSON.stringify({ pass: true, remoteAgents: cards.length,
  sources: view.sources.map(s => ({ label: s.label, connected: s.connected })) }));
