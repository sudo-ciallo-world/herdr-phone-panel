// Read-only production acceptance; composer edits stay in an isolated browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadConfig } from '../src/config.mjs';
import { mobilePage } from './cdp-client.mjs';
import { waitForAsync } from '../test/live-helpers.mjs';

const config = loadConfig(), base = `http://localhost:${config.port}`;
const login = await fetch(`${base}/api/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }),
});
assert.equal(login.status, 200);
const cookie = login.headers.get('set-cookie').split(';')[0];
const browser = await mobilePage(base, cookie);
const evaluate = async expression => {
  const result = await browser.page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
};
const wait = (expression, label) => waitForAsync(() => evaluate(expression), 15000, label);
try {
  await wait(`document.querySelectorAll('#cards>.card').length>=2`, 'production Agent cards');
  const cards = await evaluate(`[...document.querySelectorAll('#cards>.card')].slice(0,2).map(card=>card.dataset.pane)`);
  const open = async id => {
    await evaluate(`document.querySelector('[data-pane='+CSS.escape(${JSON.stringify(id)})+']').click()`);
    await wait(`!document.getElementById('pane-view').hidden`, 'production Agent open');
  };
  await open(cards[0]);
  await evaluate(`document.getElementById('input').value='TEST-LOCAL-ONLY-DRAFT';
    document.getElementById('input').dispatchEvent(new Event('input',{bubbles:true}));
    document.getElementById('back').click()`);
  await open(cards[1]);
  assert.equal(await evaluate(`document.getElementById('input').value`), '');
  await evaluate(`document.getElementById('back').click()`);
  await open(cards[0]);
  assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST-LOCAL-ONLY-DRAFT');
  const health = await waitForAsync(async () => {
    const response = await fetch(`${base}/api/health`);
    const data = await response.json();
    return data.herdr.subscribed ? data : null;
  }, 10000, 'Herdr subscription while a browser is connected');
  assert.equal(health.herdr.ping, true);
  assert.equal(health.pipe.errors, 0);
  const response = await fetch(`${base}/api/session`, { headers: { cookie } });
  const { view } = await response.json();
  assert.ok((view.sources ?? []).every(source => source.connected));
  assert.deepEqual(await evaluate('window.__errors'), []);
  assert.deepEqual(await evaluate('window.__writes'), [], 'no terminal writes or notifications');
  const script = await (await fetch(`${base}/app.js`)).text();
  assert.ok(script.includes('composerDrafts.delete(operation.terminalId)'));
  console.log(JSON.stringify({ pass: true, production: true, draftIsolation: true,
    retainedOwnDraft: true, herdrSubscribedWithBrowser: true, remoteSources: view.sources?.length ?? 0,
    terminalWrites: 0, notificationSent: false }));
} finally { await browser.close(); }
