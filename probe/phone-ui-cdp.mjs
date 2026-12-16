// Creates only a background fixture tab in the existing dedicated CDP 9222 browser.
// Never launches/activates a browser, uses global input, or touches real agents.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startControlsFixture } from './phone-controls-fixture.mjs';

const fixtureArg = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const ownedPanel = fixtureArg ? null : await startControlsFixture();
const url = fixtureArg ?? ownedPanel.base;
const fixture = new URL(url);
assert.equal(fixture.hostname, '127.0.0.1');
assert.notEqual(fixture.port, '8787', 'UI mutations are forbidden against the real panel');
// A unique localhost port isolates storage from the real 127.0.0.1 panel.
// Browser cookies ignore ports, so any pre-existing localhost cookie is restored.
fixture.hostname = 'localhost';
const version = await (await fetch('http://127.0.0.1:9222/json/version')).json();
const browserSocket = new WebSocket(version.webSocketDebuggerUrl);
await new Promise(resolve => browserSocket.addEventListener('open', resolve, { once: true }));
let browserSeq = 0;
function browserSend(method, params) {
  const id = ++browserSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { browserSocket.removeEventListener('message', listener); reject(new Error(method)); }, 10000);
    const listener = event => {
      const message = JSON.parse(event.data);
      if (message.id !== id) return;
      clearTimeout(timer);
      browserSocket.removeEventListener('message', listener);
      message.error ? reject(new Error(message.error.message)) : resolve(message.result);
    };
    browserSocket.addEventListener('message', listener);
    browserSocket.send(JSON.stringify({ id, method, params }));
  });
}
const { targetId } = await browserSend('Target.createTarget', { url: 'about:blank', background: true });
const targets = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const target = targets.find(t => t.id === targetId);
assert.ok(target);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});
let sequence = 0;
const waiting = new Map();
const errors = [];
let priorCookie, cookieName;
ws.addEventListener('message', event => {
  const message = JSON.parse(event.data);
  if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
  const entry = waiting.get(message.id);
  if (!entry) return;
  waiting.delete(message.id);
  clearTimeout(entry.timer);
  message.error ? entry.reject(new Error(`${entry.method}: ${JSON.stringify(message.error)}`)) : entry.resolve(message.result);
});
function send(method, params = {}) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 10000);
    waiting.set(id, { resolve, reject, timer, method });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    .catch(error => { error.message += ` (${expression.slice(0, 180)})`; throw error; });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function wait(expression, label) {
  const end = Date.now() + 9000;
  do { if (await evaluate(expression)) { console.log('PASS UI', label); return; } await sleep(150); } while (Date.now() < end);
  throw new Error(`UI wait timed out: ${label}`);
}
const click = id => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
const dir = path.resolve('.impeccable/review');
fs.mkdirSync(dir, { recursive: true });
async function capture(file) {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(dir, file), Buffer.from(r.data, 'base64'));
}
try {
  await send('Runtime.enable');
  await send('Page.enable');
  console.log('CDP owned page enabled', targetId);
  const login = await fetch(`${fixture.origin}/api/login`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: ownedPanel?.token ?? 'test-token-0123456789abcdef' }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const split = cookie.indexOf('=');
  cookieName = cookie.slice(0, split);
  priorCookie = (await send('Network.getCookies', { urls: [fixture.origin] })).cookies.find(c => c.name === cookieName);
  await send('Network.setCookie', { url: fixture.origin, name: cookie.slice(0, split),
    value: cookie.slice(split + 1), httpOnly: true, sameSite: 'Strict', path: '/' });
  await send('Page.navigate', { url: `${fixture.origin}/` });
  console.log('CDP navigation issued');
  await sleep(1000);
  await wait(`document.querySelectorAll('.card').length > 0`, 'session list');
  await evaluate(`document.querySelector('.card').click()`);
  await wait(`document.getElementById('desktop-statusline').textContent.includes('TEST-SESSION')`, 'colored footer');
  const colors = await evaluate(`Array.from(document.querySelectorAll('#desktop-statusline span'),e=>getComputedStyle(e).color)`);
  for (const color of ['rgb(246, 226, 183)', 'rgb(200, 169, 238)', 'rgb(171, 223, 167)',
    ...(process.argv.includes('--custom-footer') ? [] : ['rgb(242, 181, 144)'])]) {
    assert.ok(colors.includes(color), `real ANSI segment ${color}`);
  }
  if (ownedPanel) {
    const selected = await evaluate(`(() => {
      const range=document.createRange(); range.selectNodeContents(document.getElementById('term'));
      const selection=getSelection(); selection.removeAllRanges(); selection.addRange(range);
      return selection.toString();
    })()`);
    ownedPanel.setRunning(true);
    await sleep(3200);
    assert.equal(await evaluate(`getSelection().toString()`), selected, 'selection survives changing output across polls');
    await evaluate(`getSelection().removeAllRanges()`);
    await wait(`document.getElementById('term').textContent.includes('Working (')`, 'working fixture');
    await wait(`!document.getElementById('queue-send').hidden && document.getElementById('send').hidden`, 'queue replaces send while running');
    const beforeQueue = ownedPanel.mock.requests.length;
    await evaluate(`document.getElementById('input').value='TEST QUEUED'; document.getElementById('input').dispatchEvent(new Event('input'));`);
    await click('queue-send');
    await wait(`document.getElementById('term-note').textContent.includes('原生排队键') && !document.getElementById('queue-send').disabled`, 'queue acknowledged');
    assert.deepEqual(ownedPanel.mock.requests.slice(beforeQueue).filter(r=>r.method==='pane.send_keys').map(r=>r.params.keys), [['tab']]);
    await wait(`!document.getElementById('term').textContent.includes('TEST QUEUED')`, 'queued composer clears');
    const beforeShortcut = ownedPanel.mock.requests.length;
    await evaluate(`document.getElementById('input').value='TEST KEYBOARD QUEUE';
      document.getElementById('input').dispatchEvent(new Event('input'));
      document.getElementById('input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));`);
    await wait(`document.getElementById('input').value==='' && !document.getElementById('queue-send').disabled`, 'keyboard uses queue too');
    assert.deepEqual(ownedPanel.mock.requests.slice(beforeShortcut).filter(r=>r.method==='pane.send_keys').map(r=>r.params.keys), [['tab']]);
    await send('Emulation.setDeviceMetricsOverride', { width:390,height:844,deviceScaleFactor:1,mobile:true });
    await capture('queue-mobile.png');
    await click('menu-done'); await click('copy-output');
    assert.equal(await evaluate(`document.getElementById('copy-dialog').open`), true);
    const copyText = await evaluate(`document.getElementById('copy-text').value`);
    await sleep(1800);
    assert.equal(await evaluate(`document.getElementById('copy-text').value`), copyText);
    await click('copy-select');
    assert.equal(await evaluate(`document.getElementById('copy-text').selectionEnd`), copyText.length);
    await capture('copy-output.png');
    await click('copy-close');
    assert.equal(await evaluate(`document.getElementById('open-model').disabled`), false);
    assert.equal(await evaluate(`document.getElementById('open-plan').disabled`), false);
  }
  await click('open-model');
  await wait(`document.getElementById('term').textContent.includes('Select Model and Effort')`, 'model menu');
  assert.equal(await evaluate(`document.getElementById('desktop-status').dataset.stale`), 'true');
  await click('menu-down');
  await wait(`/[>›]\\s*2\\./.test(document.getElementById('term').textContent)`, 'down selects second');
  await click('menu-up');
  await wait(`/[>›]\\s*1\\./.test(document.getElementById('term').textContent)`, 'up selects first');
  await click('menu-select');
  await wait(`document.getElementById('term').textContent.includes('Select Effort')`, 'effort submenu');
  await click('menu-down');
  await wait(`/[>›]\\s*2\\./.test(document.getElementById('term').textContent)`, 'effort down');
  await click('menu-cancel');
  await wait(`document.getElementById('term').textContent.includes('Select Model and Effort')`, 'Esc back');
  await click('menu-cancel');
  await wait(`!document.getElementById('composer').hidden && !document.getElementById('open-plan').disabled`, 'return to chat');
  if (ownedPanel) {
    await click('open-plan');
    await wait(`document.getElementById('term-note').textContent.includes('本机 Codex 已收到命令')`, 'explicit busy Plan rejection');
    assert.equal(await evaluate(`document.getElementById('open-model').disabled || document.getElementById('menu-down').disabled`), false);
    await click('open-model');
    await wait(`document.getElementById('term').textContent.includes('Select Model and Effort')`, 'model still usable after Plan rejection');
    await click('menu-cancel');
    await wait(`!document.getElementById('composer').hidden`, 'return after rejection');
    ownedPanel.setRunning(false);
    await wait(`!document.getElementById('term').textContent.includes('Working (')`, 'idle fixture');
    await sleep(500);
  }
  await evaluate(`fetch('/api/panes/w1%3Ap1/text',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({terminalId:'term_a',text:'TEST PRESERVED DRAFT\\nsecond line'})})`);
  await wait(`document.getElementById('terminal-context').textContent.includes('终端已有草稿')`, 'desktop draft');
  await click('open-plan');
  await wait(`!document.getElementById('draft-resolution').hidden`, 'actionable draft resolution');
  assert.equal(await evaluate(`document.getElementById('draft-preview').textContent`), 'TEST PRESERVED DRAFT\nsecond line');
  await click('draft-cancel');
  assert.equal(await evaluate(`document.getElementById('draft-resolution').hidden`), true);
  await click('open-plan');
  await wait(`!document.getElementById('draft-resolution').hidden`, 'second explicit preview');
  await click('draft-confirm');
  await wait(`document.getElementById('open-plan').getAttribute('aria-pressed')==='true' && !document.getElementById('open-plan').disabled && document.getElementById('term-note').textContent.includes('本机已确认')`, 'actual Plan mode');
  assert.equal(await evaluate(`!!document.getElementById('settings-toggle')`), false);
  await click('menu-done');
  await wait(`document.getElementById('terminal-settings').open`, 'tools drawer');
  await click('restore-draft');
  assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST PRESERVED DRAFT\nsecond line');
  assert.equal(await evaluate(`document.getElementById('terminal-settings').open`), false);
  // Restore is local only. Erase this synthetic phone text without a send.
  await evaluate(`document.getElementById('input').value=''; document.getElementById('input').dispatchEvent(new Event('input'));`);
  await click('menu-done');
  await click('keys-help');
  assert.equal(await evaluate(`document.getElementById('terminal-settings').open`), false);
  assert.equal(await evaluate(`document.getElementById('slash-palette').hidden`), false);
  await evaluate(`document.getElementById('slash-palette').hidden=true`);
  const beforeUpload = ownedPanel?.mock.requests.filter(r => r.method.startsWith('pane.send')).length;
  await evaluate(`(() => {
    const input=document.getElementById('image-input');
    input.click=()=>{window.__filePickerDirect=true};
    document.getElementById('attach-image').click();
    const bytes=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII='), c=>c.charCodeAt(0));
    const dt=new DataTransfer();dt.items.add(new File([bytes],'TEST-only.png',{type:'image/png'}));
    input.files=dt.files;input.dispatchEvent(new Event('change'));
  })()`);
  await wait(`document.getElementById('input').value.includes('请读取这张图片文件')`, 'upload populates unsent phone draft');
  assert.equal(await evaluate(`window.__filePickerDirect && !document.getElementById('terminal-settings').open`), true);
  if (ownedPanel) assert.equal(ownedPanel.mock.requests.filter(r => r.method.startsWith('pane.send')).length, beforeUpload);
  await evaluate(`document.getElementById('input').value=''; document.getElementById('input').dispatchEvent(new Event('input'));`);
  await click('menu-done');
  await evaluate(`document.querySelector('.terminal-key-details').open=true`);
  await evaluate(`document.querySelector('[data-terminal-key="tab"]').click()`);
  assert.equal(await evaluate(`document.getElementById('terminal-settings').open`), false);
  for (const [width, height, file] of [[390,844,'mobile.png'], [320,568,'user-320.png'], [1280,800,'desktop.png'], [390,420,'keyboard-390.png']]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 720 });
    await sleep(250);
    await capture(file);
    const layout = await evaluate(`(() => {
      const footer=document.getElementById('desktop-status').getBoundingClientRect();
      const term=document.getElementById('term-wrap').getBoundingClientRect();
      return {width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth>innerWidth,
        footerBottom:footer.bottom,termHeight:term.height,
        controls:['menu-up','menu-down','menu-select','menu-cancel','send','open-plan','menu-done','attach-image','commands-open'].map(id=>{
          const e=document.getElementById(id),r=e.getBoundingClientRect();return {id,h:r.height,right:r.right,bottom:r.bottom};})};
    })()`);
    assert.equal(layout.overflow, false, `${width}px horizontal overflow`);
    assert.ok(Math.abs(layout.footerBottom-height)<2, `${width}px footer is pinned`);
    assert.ok(layout.termHeight >= 60, `${width}px leaves usable terminal space`);
    assert.ok(layout.controls.every(c=>c.h>=44 && c.right<=width+1 && c.bottom<=height), `${width}px tappable visible controls`);
    await capture(file);
    console.log('PASS layout', JSON.stringify(layout));
    await click('menu-done');
    await sleep(200);
    await capture(`more-${file}`);
    const sheet = await evaluate(`(() => {
      const s=document.getElementById('terminal-settings'),r=s.getBoundingClientRect();
      return {top:r.top,bottom:r.bottom,overflow:s.scrollWidth>s.clientWidth,
        groups:s.querySelectorAll('.tool-section').length,
        imageOutside:!s.contains(document.getElementById('attach-image'))};
    })()`);
    assert.ok(sheet.top>=0 && sheet.bottom<=height+1 && !sheet.overflow && sheet.groups===4 && sheet.imageOutside, JSON.stringify(sheet));
    await click('tools-close');
  }
  await send('Emulation.setDeviceMetricsOverride', { width:390,height:844,deviceScaleFactor:1,mobile:true });
  assert.deepEqual(errors, [], 'no frontend exceptions');
  console.log('PASS ANSI segment colors, model/effort up/down/Enter/Esc, dirty-draft cancel+preserve+/plan, local-only restore and fixed footer');
} finally {
  if (cookieName) {
    await send('Network.deleteCookies', { name: cookieName, url: fixture.origin });
    if (priorCookie) {
      const { name, value, domain, path: cookiePath, secure, httpOnly, sameSite, expires } = priorCookie;
      await send('Network.setCookie', { name, value, domain, path: cookiePath, secure, httpOnly, sameSite,
        ...(expires > 0 ? { expires } : {}) });
    }
  }
  for (const entry of waiting.values()) clearTimeout(entry.timer);
  ws.close();
  await browserSend('Target.closeTarget', { targetId });
  browserSocket.close();
  await ownedPanel?.stop();
}
