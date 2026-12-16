import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/login.js', import.meta.url), 'utf8');
async function loginPage(status = 200, fail = false) {
  const elements = new Map(['form', 'error', 'submit', 'token', 'session-status', 'retry-session'].map(id =>
    [id, { hidden: id === 'form' || id === 'retry-session', disabled: true, textContent: '', addEventListener() {} }]));
  const requests = [], redirects = [];
  vm.runInNewContext(source, {
    document: { getElementById: id => elements.get(id) },
    location: { replace: url => redirects.push(url) },
    fetch: async (url, options) => {
      requests.push({ url, options });
      if (fail) throw new Error('offline');
      return { status, ok: status === 200 };
    },
    AbortSignal, setTimeout, clearTimeout,
  });
  await new Promise(resolve => setImmediate(resolve));
  return { elements, requests, redirects };
}
test('login page silently resumes a valid cookie instead of asking for token', async () => {
  const result = await loginPage();
  assert.deepEqual(result.redirects, ['/']);
  assert.equal(result.elements.get('form').hidden, true);
  assert.equal(result.requests[0].options.credentials, 'same-origin');
  assert.equal(result.requests[0].options.cache, 'no-store');
});
test('only an actual unauthorized response asks for the token', async () => {
  const result = await loginPage(401);
  assert.equal(result.elements.get('form').hidden, false);
  assert.equal(result.elements.get('submit').disabled, false);
  assert.deepEqual(result.redirects, []);
});
test('network failure or server failure is not presented as session expiry', async () => {
  for (const result of [await loginPage(503), await loginPage(0, true)]) {
    assert.equal(result.elements.get('form').hidden, true);
    assert.equal(result.elements.get('retry-session').hidden, false);
    assert.deepEqual(result.redirects, []);
  }
});
