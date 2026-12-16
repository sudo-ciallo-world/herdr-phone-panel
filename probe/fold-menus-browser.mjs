// Isolated fixture check for the folded child list, Alt+P quick model and the
// Claude/agy effort row. Background tab in the dedicated 9222 browser only;
// the mock Herdr never reaches a real agent.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startTestPanel, FIXTURES } from '../test/helpers.mjs';

const test = await startTestPanel({ label: 'fold-menus', pollMs: 300 });
const snap = structuredClone(test.mock.snapshot);
const rowsFor = (s, id) => [s.panes.find(p => p.pane_id === id), s.agents.find(a => a.pane_id === id)];
for (const row of rowsFor(snap, 'w1:p1')) row.agent_session = { value: 'sess-main' };
for (const id of ['w1:p2', 'w1:p3']) for (const row of rowsFor(snap, id)) {
  row.tokens = { ...(row.tokens ?? {}), spawned_by: 'sess-main' };
  row.agent_status = 'idle';
}
test.mock.setSnapshot(snap);
const menu = name => fs.readFileSync(path.join(FIXTURES, 'menus', `${name}.txt`), 'utf8');
test.mock.setPaneText(menu('claude-5-esc'));

const fixture = new URL(test.base);
fixture.hostname = 'localhost';
const version = await (await fetch('http://127.0.0.1:9222/json/version')).json();
const browser = new WebSocket(version.webSocketDebuggerUrl);
await new Promise(r => browser.addEventListener('open', r, { once: true }));
let bseq = 0;
const bsend = (method, params) => new Promise((resolve, reject) => {
  const id = ++bseq;
  const on = e => {
    const m = JSON.parse(e.data);
    if (m.id !== id) return;
    browser.removeEventListener('message', on);
    m.error ? reject(new Error(m.error.message)) : resolve(m.result);
  };
  browser.addEventListener('message', on);
  browser.send(JSON.stringify({ id, method, params }));
});
const { targetId } = await bsend('Target.createTarget', { url: 'about:blank', background: true });
const target = (await (await fetch('http://127.0.0.1:9222/json/list')).json()).find(t => t.id === targetId);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const waiting = new Map();
const errors = [];
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  const w = waiting.get(m.id);
  if (!w) return;
  waiting.delete(m.id);
  m.error ? w.reject(new Error(JSON.stringify(m.error))) : w.resolve(m.result);
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  waiting.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const wait = async (expr, label) => {
  const end = Date.now() + 9000;
  do { if (await evaluate(expr)) { console.log('PASS', label); return; } await sleep(150); } while (Date.now() < end);
  throw new Error('timeout: ' + label);
};
const dir = path.resolve('.impeccable/review');
fs.mkdirSync(dir, { recursive: true });
const shot = async f => fs.writeFileSync(path.join(dir, f), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
const keysSince = n => test.mock.requests.slice(n).filter(r => r.method === 'pane.send_keys').map(r => r.params.keys);
const $ = id => `document.getElementById(${JSON.stringify(id)})`;

try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  const login = await fetch(`${fixture.origin}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: test.token }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const at = cookie.indexOf('=');
  await send('Network.setCookie', { url: fixture.origin, name: cookie.slice(0, at), value: cookie.slice(at + 1), httpOnly: true, sameSite: 'Strict', path: '/' });
  await send('Page.navigate', { url: `${fixture.origin}/` });
  await wait(`document.querySelectorAll('.card').length > 0`, 'list');
  await wait(`!document.querySelector('.card[data-pane="w1:p2"]') && !document.querySelector('.card[data-pane="w1:p3"]')`, 'children folded by default');
  await wait(`document.querySelector('.card[data-pane="w1:p1"] .card-children')?.textContent.includes('子任务 2')`, 'badge on main task');
  await wait(`/主任务 2/.test(document.body.textContent) && !${$('fold-toggle')}.hidden`, 'main count + fold toggle');
  await shot('fold-collapsed.png');
  await evaluate(`document.querySelector('.card-children').click()`);
  await wait(`document.querySelectorAll('.card.child-card').length === 2 && document.querySelector('.card-children').getAttribute('aria-expanded')==='true'`, 'badge expands this parent');
  await sleep(300);
  assert.equal(await evaluate(`${$('quick-model')}.offsetParent === null`), true, 'badge click stays on the list');
  await shot('fold-expanded.png');
  await evaluate(`${$('fold-toggle')}.click()`);
  await wait(`document.querySelectorAll('.card.child-card').length === 0`, 'fold toggle collapses all');
  await evaluate(`${$('fold-toggle')}.click()`);
  await wait(`document.querySelectorAll('.card.child-card').length === 2`, 'fold toggle expands all');

  // Claude child: quick model button, Alt+P keeps a draft, effort row.
  await evaluate(`document.querySelector('.card[data-pane="w1:p2"]').click()`);
  await wait(`!${$('quick-model')}.hidden && !${$('quick-model')}.disabled`, 'claude quick model visible');
  await shot('claude-chat.png');
  await evaluate(`${$('keyboard-toggle')}.click()`);
  await sleep(400);
  assert.equal(await evaluate(`!${$('quick-model')}.hidden && ${$('quick-model')}.offsetParent !== null`), true, 'quick model visible with keyboard');
  await shot('claude-keyboard.png');
  await evaluate(`${$('keyboard-toggle')}.click()`);
  await evaluate(`${$('input')}.value='TEST DRAFT'; ${$('input')}.dispatchEvent(new Event('input'))`);
  await sleep(300);
  let before = test.mock.requests.length;
  await evaluate(`${$('quick-model')}.click()`);
  await sleep(700);
  assert.deepEqual(keysSince(before).at(-1), ['alt+p'], 'claude Alt+P with draft');
  console.log('PASS claude Alt+P sent while draft present');
  test.mock.setPaneText(menu('claude-2-altp'));
  await wait(`!${$('menu-directions')}.hidden && ${$('menu-effort')}.textContent.includes('High')`, 'claude effort row shows High');
  await shot('claude-effort.png');
  before = test.mock.requests.length;
  await evaluate(`${$('menu-right')}.click()`);
  await sleep(700);
  assert.deepEqual(keysSince(before).at(-1), ['right'], 'claude right arrow');
  test.mock.setPaneText(menu('claude-3-right'));
  await wait(`${$('menu-effort')}.textContent.includes('xHigh')`, 'claude effort follows to xHigh');
  test.mock.setPaneText(menu('claude-5-esc'));
  await wait(`${$('menu-directions')}.hidden`, 'claude row hides after esc');

  // agy: same pane, harness switched.
  const s2 = structuredClone(test.mock.snapshot);
  for (const row of rowsFor(s2, 'w1:p2')) row.agent = 'agy';
  test.mock.setSnapshot(s2);
  test.mock.setPaneText(menu('agy-5-esc'));
  await sleep(1200);
  await wait(`!${$('quick-model')}.hidden && !${$('quick-model')}.disabled`, 'agy quick model visible');
  before = test.mock.requests.length;
  await evaluate(`${$('quick-model')}.click()`);
  await sleep(700);
  assert.deepEqual(keysSince(before).at(-1), ['alt+p'], 'agy Alt+P');
  console.log('PASS agy Alt+P');
  test.mock.setPaneText(menu('agy-2-altp'));
  await wait(`!${$('menu-directions')}.hidden && ${$('menu-effort')}.textContent.includes('medium')`, 'agy effort row shows medium');
  await shot('agy-effort.png');
  test.mock.setPaneText(menu('agy-3-right'));
  await wait(`${$('menu-effort')}.textContent.includes('high')`, 'agy effort follows to high');
  test.mock.setPaneText(menu('agy-6-slashmodel-typed'));
  await wait(`${$('menu-directions')}.hidden`, 'agy slash completion is not a menu');

  // agy started before the Alt+P wrapper: no picker after Alt+P.
  const textsSince = n => test.mock.requests.slice(n).filter(r => r.method === 'pane.send_text').map(r => r.params.text);
  test.mock.setPaneText(menu('agy-6-slashmodel-typed'));
  await sleep(1500);
  before = test.mock.requests.length;
  await evaluate(`${$('quick-model')}.click()`);
  await wait(`document.getElementById('term-note').textContent.includes('不支持 Alt+P')`, 'typed agy box explains old session');
  assert.deepEqual(textsSince(before), [], 'typed agy box: no fallback text');
  console.log('PASS agy old session with typed box: nothing typed, note shown');
  test.mock.setPaneText(menu('agy-5-esc'));
  await wait(`!${$('quick-model')}.disabled`, 'agy button ready again');
  await sleep(1500);
  before = test.mock.requests.length;
  await evaluate(`${$('quick-model')}.click()`);
  await wait(`document.getElementById('term-note').textContent.includes('已改发 /model')`, 'empty agy box note');
  assert.deepEqual(textsSince(before), ['/model'], 'empty agy box: /model fallback once');
  assert.deepEqual(keysSince(before).slice(-1), [['enter']], 'fallback submitted');
  assert.deepEqual(keysSince(before)[0], ['alt+p'], 'Alt+P tried first');
  console.log('PASS agy old session with empty box: /model fallback');
  test.mock.setPaneText(menu('agy-2-altp'));
  await wait(`!${$('menu-directions')}.hidden`, 'agy picker after fallback');
  test.mock.setPaneText(menu('agy-5-esc'));
  await wait(`${$('menu-directions')}.hidden`, 'agy picker closed');

  // Codex: the same quick button sends /model through the command endpoint.
  const s3 = structuredClone(test.mock.snapshot);
  for (const row of rowsFor(s3, 'w1:p2')) row.agent = 'codex';
  test.mock.setSnapshot(s3);
  await wait(`!${$('quick-model')}.hidden && ${$('quick-model')}.title.includes('/model') && ${$('open-model')}.hidden`, 'codex quick model visible');
  await shot('codex-chat.png');
  await evaluate(`window.__posts = []; const f0 = window.fetch; window.fetch = (u, o) => { window.__posts.push([String(u), o?.body ?? '']); return f0(u, o); }`);
  await evaluate(`${$('quick-model')}.click()`);
  await sleep(1500);
  const posts = await evaluate(`window.__posts.filter(([u]) => u.includes('/commands'))`);
  assert.equal(posts.length, 1, 'codex button posts one command');
  assert.equal(JSON.parse(posts[0][1]).command, '/model');
  console.log('PASS codex button -> /commands /model');
  assert.deepEqual(errors, [], 'no page exceptions');
  console.log('ALL PASS');
} catch (error) {
  console.log('FAIL', error.message);
  console.log('page errors', errors);
  await shot('fold-menus-fail.png').catch(() => {});
  process.exitCode = 1;
} finally {
  await bsend('Target.closeTarget', { targetId }).catch(() => {});
  browser.close();
  ws.close();
  await test.stop();
}
