import assert from 'node:assert/strict';
import test from 'node:test';
import { startTestPanel } from './helpers.mjs';

const question = answer => `Working\n\n  Any details?\n\n  ${answer}\n\n  ctrl+shift+enter submit   ctrl+] skip   shift+→ main prompt\n`;
test('question answers verify the live menu and preserve existing desktop answer drafts', async t => {
  const p = await startTestPanel({ label: 'question-answer' }); t.after(() => p.stop());
  const { cookie } = await p.login();
  const post = (text, terminalId = 'term_a') => p.get('/api/panes/w1:p1/question-answer', {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, terminalId }),
  });
  p.mock.setPaneText('› regular composer\nContext 100% left');
  assert.equal((await post('answer')).status, 409);
  p.mock.setPaneText(question('existing desktop answer'));
  const conflict = await post('answer');
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error, 'question_has_draft');
  assert.equal(p.mock.callsTo('pane.send_text').length, 0);
  p.mock.setPaneText(question('\x1b[2mType your answer\x1b[0m'));
  assert.equal((await post('answer', 'replaced')).status, 409);
  assert.equal((await post('answer\u001b')).status, 400);
  assert.equal((await post('TEST-MOBILE-ANSWER')).status, 200);
  assert.deepEqual(p.mock.callsTo('pane.send_text').map(r => r.params.text), ['TEST-MOBILE-ANSWER']);
  assert.equal(p.nativeSubmissions.length, 1);
});

test('long question answers are split losslessly before one submit', async t => {
  const p = await startTestPanel({ label: 'long-question-answer' }); t.after(() => p.stop());
  const { cookie } = await p.login();
  p.mock.setPaneText(question('\x1b[2mType your answer\x1b[0m'));
  const text = 'TEST 中文🙂\n'.repeat(60000);
  const response = await p.get('/api/panes/w1:p1/question-answer', {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ terminalId: 'term_a', text }),
  });
  assert.equal(response.status, 200);
  const chunks = p.mock.callsTo('pane.send_text').map(r => r.params.text);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every(chunk => Buffer.byteLength(chunk) <= 512 * 1024));
  assert.equal(chunks.map(chunk => Buffer.from(chunk).toString('utf8')).join(''), text);
  assert.equal(p.nativeSubmissions.length, 1);
});
