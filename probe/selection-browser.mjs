import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { startTestPanel } from '../test/helpers.mjs';
import { focusState, RAW_PIPE, waitForAsync, sleep } from '../test/live-helpers.mjs';
import { loadConfig } from '../src/config.mjs';
import { terminalStatusline } from '../public/terminal-statusline.js';
import { mobilePage } from './cdp-client.mjs';

const live = process.argv.includes('--live');
const regressions = process.argv.includes('--regressions');
const nativePress = process.argv.includes('--native');
const fixture = live ? null : await startTestPanel({ label: 'selection-browser' });
const sample = 'TEST 单字复制，单行也能复制。\nSECOND line with  two spaces.\n'
  + Array.from({ length: 45 }, (_, n) => `TEST scroll row ${n + 1}`).join('\n')
  + '\n\x1b[36mX:\\projects\\debug+dev\x1b[0m · \x1b[32mTEST model\x1b[0m · context 83%';
fixture?.mock.setPaneText(sample);
const config = live ? loadConfig() : fixture.config;
const base = live ? `http://127.0.0.1:${config.port}` : fixture.base;
let browser;
const evidence = { pass: false, live, viewports: [], cases: [], noSystemClipboardAccess: true };
try {
  // The launcher is audited for no-window children and the dedicated profile only.
  // Keep it under this probe's lifetime rather than launching a visible window.
  try {
    assert.equal((await fetch('http://127.0.0.1:9222/json/version')).status, 200);
  } catch {
    const result = spawnSync('C:/Python314/python.exe',
      ['C:/Users/user/.codex/mcp-launchers/start-debug-browser.py'],
      { windowsHide: true, timeout: 60000, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  }
  const before = live ? await focusState(RAW_PIPE()) : null;
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: config.token || (await fs.readFile(config.tokenFile, 'utf8')).trim() }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  const publicBase = live ? config.publicUrl || base : base;
  for (const asset of ['terminal-selection.js', 'app.js', 'phone-ui.css', 'index.html']) {
    const response = await fetch(`${publicBase.replace(/\/$/, '')}/${asset}`, { headers: { cookie } });
    assert.equal(response.status, 200);
    const hash = data => createHash('sha256').update(data).digest('hex');
    assert.equal(hash(Buffer.from(await response.arrayBuffer())), hash(await fs.readFile(`public/${asset}`)));
  }
  evidence.servedAssetsMatch = true;
  const session = await (await fetch(`${base}/api/session`, { headers: { cookie } })).json();
  const candidates = session.view.agents.filter(card => !card.remote && card.terminalId && !card.isSeparator);
  const liveAgents = candidates.filter(card => !card.readOnly && ['codex', 'claude', 'omp'].includes(card.harness));
  liveAgents.sort((a, b) => Number(!['idle', 'done'].includes(a.status)) - Number(!['idle', 'done'].includes(b.status)));
  const first = live ? liveAgents.find(card => card.harness === 'codex') ?? liveAgents[0] : candidates.find(card => card.paneId === 'w1:p2');
  const second = candidates.find(card => card.paneId !== first?.paneId && ['codex', 'claude', 'omp'].includes(card.harness));
  assert.ok(first && second, 'two selectable Agents');
  evidence.agent = { paneId: first.paneId, harness: first.harness };
  browser = await mobilePage(publicBase, cookie, { timeoutMs: 20000 });
  const { page } = browser;
  const evaluate = async expression => {
    const response = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    return response.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 15000, label, 60);
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await wait(`document.querySelector('[data-pane=${JSON.stringify(first.paneId)}]')`, 'Agent card');
  await evaluate(`document.querySelector('[data-pane=${JSON.stringify(first.paneId)}]').click()`);
  await wait(`!document.getElementById('term').textContent.includes('正在加载输出')`, 'actual output');
  await evaluate(`(() => {
    window.__clipboardWrites=[]; window.__legacyWrites=[]; window.__copyMode='modern';
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText(text) {
      if(window.__copyMode==='pending') return new Promise((resolve,reject)=>{window.__rejectCopy=reject});
      if(window.__copyMode==='modern') {window.__clipboardWrites.push(text);return Promise.resolve();}
      return Promise.reject(new Error('TEST clipboard denied'));
    }}});
    document.execCommand=command=>{
      if(command!=='copy') throw new Error('unexpected command');
      const transfer=new DataTransfer(),event=new ClipboardEvent('copy',{clipboardData:transfer,cancelable:true});
      document.dispatchEvent(event);
      window.__legacyWrites.push(transfer.getData('text/plain'));
      return window.__copyMode==='legacy';
    };
    window.__selectText=(text,id='term')=>{
      const root=document.getElementById(id),offset=root.textContent.indexOf(text);
      if(offset<0) throw new Error('missing selected text');
      const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
      let node,total=0,start,end;
      while(node=walker.nextNode()) {
        if(!start&&total+node.length>offset) start={node,offset:offset-total};
        if(total+node.length>=offset+text.length) {end={node,offset:offset+text.length-total};break;}
        total+=node.length;
      }
      const range=document.createRange();range.setStart(start.node,start.offset);range.setEnd(end.node,end.offset);
      const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
    };
  })()`);
  const tap = async id => {
    const point = await evaluate(`(() => {const r=document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const select = async (text, id = 'term') => {
    await evaluate(`window.__selectText(${JSON.stringify(text)},${JSON.stringify(id)})`);
    await wait(`!document.getElementById('selection-tools').hidden`, 'direct copy toolbar');
  };
  const longPress = async (text, id, moving = false) => {
    const point = await evaluate(`(() => {
      window.__selectText(${JSON.stringify(text)},${JSON.stringify(id)});
      const selection=window.getSelection(),range=selection.getRangeAt(0);
      const root=document.getElementById(${JSON.stringify(id)}),wrap=document.getElementById('term-wrap');
      if(root.id==='term') {
        const r=range.getBoundingClientRect(),w=wrap.getBoundingClientRect();
        wrap.scrollTop+=r.top-w.top-wrap.clientHeight/2;
      }
      const bounds=(root.id==='term'?wrap:root).getBoundingClientRect();
      const rect=[...range.getClientRects()].find(r=>r.width>2&&r.height>2
        &&r.right>bounds.left+2&&r.left<bounds.right-2&&r.bottom>bounds.top&&r.top<bounds.bottom);
      if(!rect) throw new Error('no visible long-press text');
      const point={x:Math.min(Math.max(rect.left,bounds.left)+6,bounds.right-3),
        y:Math.min(Math.max(rect.top+rect.height/2,bounds.top+3),bounds.bottom-3)};
      selection.removeAllRanges();
      return point;
    })()`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    if (moving) await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x + 35, y: point.y }] });
    await sleep(850);
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    if (moving) {
      await sleep(100);
      assert.equal(await evaluate(`window.getSelection().isCollapsed`), true, 'moving a finger must cancel the long-press fallback');
      assert.equal(await evaluate(`document.getElementById('selection-tools').hidden`), true);
      return;
    }
    await wait(`!window.getSelection().isCollapsed&&!document.getElementById('selection-tools').hidden`, `native long press ${id}`);
    const selected = await evaluate(`window.getSelection().toString()`);
    assert.ok(selected.length);
    if (id === 'term') {
      await fs.mkdir('probe/evidence', { recursive: true });
      const capture = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      await fs.writeFile(`probe/evidence/selection-${live ? 'live' : 'browser'}-native-statusline.png`, Buffer.from(capture.data, 'base64'));
    }
    await tap('selection-copy');
    await wait(`window.__clipboardWrites.at(-1)===${JSON.stringify(selected)}`, `native long-press copy ${id}`);
    await tap('selection-dismiss');
  };
  const text = await evaluate(`document.getElementById('term').textContent`);
  const cases = live
    ? [text.match(/\S/u)[0], text.split('\n').find(line => line.trim().length >= 4).slice(0, 40),
      text.slice(0, text.indexOf('\n', text.indexOf('\n') + 1) + 1)]
    : ['字', '单字复制，单行也能复制。', 'SECOND line with  two spaces.', '复制。\nSECOND line'];
  const draft = 'TEST selection draft - never submitted';
  await evaluate(`document.getElementById('input').value=${JSON.stringify(draft)};
    document.getElementById('input').dispatchEvent(new Event('input'))`);
  if (regressions) {
    const identified = terminalStatusline(text, first.harness).text;
    if (live && first.harness === 'codex') assert.ok(identified, 'identify the actual native model/path footer, not shortcut hints');
    const footer = identified ?? text.trimEnd().split('\n').at(-1);
    evidence.identifiedNativeStatusline = Boolean(identified);
    if (nativePress) {
      await longPress(footer, 'term');
      const context = await evaluate(`document.getElementById('terminal-context').textContent`);
      await longPress(context, 'terminal-context');
      await longPress(footer, 'term', true);
      evidence.nativeTouchLongPressCopy = true;
      evidence.swipesDoNotStartSelection = true;
    }
    await select(footer);
    await tap('selection-copy');
    await wait(`window.__clipboardWrites.at(-1)===${JSON.stringify(footer)}`, 'native footer copy');
    await evaluate(`(() => {
      window.__removedRanges=[];const original=Selection.prototype.removeAllRanges;
      Selection.prototype.removeAllRanges=function() {
        window.__removedRanges.push({active:document.activeElement.id,stack:new Error().stack});
        return original.call(this);
      };
    })()`);
    for (const context of ['after-copy', 'after-selection', 'without-selection']) {
      if (context === 'after-selection') await select(cases[0]);
      if (context === 'without-selection') await evaluate(`window.getSelection().removeAllRanges()`);
      await evaluate(`window.__removedRanges=[]`);
      await tap('input');
      await wait(`document.activeElement.id==='input'`, `real touch focus ${context}`);
      await page.send('Input.insertText', { text: 'TEST' });
      const focus = await evaluate(`(() => {const input=document.getElementById('input');
        return {active:document.activeElement.id,disabled:input.disabled,readOnly:input.readOnly,
          caret:input.selectionStart,end:input.selectionEnd,length:input.value.length,
          hasText:input.value.includes('TEST'),ranges:window.__removedRanges.length,
          toolsHidden:document.getElementById('selection-tools').hidden};})()`);
      assert.equal(focus.active, 'input', JSON.stringify(focus));
      assert.equal(focus.disabled, false);
      assert.equal(focus.readOnly, false);
      assert.equal(focus.caret, focus.end);
      assert.ok(focus.hasText);
      assert.equal(focus.ranges, 0, 'focusing the composer must not clear native selection or caret');
      assert.equal(focus.toolsHidden, true);
      await evaluate(`document.getElementById('input').blur()`);
    }
    await tap('input');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 430, deviceScaleFactor: 1, mobile: true });
    await sleep(120);
    const keyboardLayout = await evaluate(`(() => {const input=document.getElementById('input'),r=input.getBoundingClientRect();
      return {active:document.activeElement.id,top:r.top,bottom:r.bottom};})()`);
    assert.equal(keyboardLayout.active, 'input');
    assert.ok(keyboardLayout.top >= 0 && keyboardLayout.bottom <= 431, JSON.stringify(keyboardLayout));
    await page.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 1, mobile: true });
    await evaluate(`document.getElementById('input').blur()`);
    evidence.keyboardViewportKeepsInputFocus = true;
    // Safari can retain the output range while delivering the input's focusin.
    await evaluate(`(() => {
      const input=document.getElementById('input');input.focus();
      window.__selectText(${JSON.stringify(cases[0])});window.__removedRanges=[];
      input.dispatchEvent(new FocusEvent('focusin',{bubbles:true}));
    })()`);
    assert.equal(await evaluate(`window.__removedRanges.length`), 0, 'focusin must never remove a retained output range');
    assert.equal(await evaluate(`document.activeElement.id`), 'input');
    await evaluate(`document.getElementById('input').blur()`);
    evidence.composerTouchFocusAndTyping = true;
    evidence.noRangeMutationOnFocus = true;
    await evaluate(`window.getSelection().removeAllRanges()`);
    const statusText = await evaluate(`document.getElementById('terminal-context').textContent`);
    await select(statusText, 'terminal-context');
    await tap('selection-copy');
    await wait(`window.__clipboardWrites.at(-1)===${JSON.stringify(statusText)}`, 'status text direct copy');
    await sleep(650);
    assert.equal(await evaluate(`window.getSelection().toString()`), statusText, 'status refresh must not rewrite the selection');
    evidence.statusTextCopy = true;
    evidence.nativeFooterCopy = true;
    await tap('selection-dismiss');
    await evaluate(`document.getElementById('input').value=${JSON.stringify(draft)};
      document.getElementById('input').dispatchEvent(new Event('input'))`);
  }
  for (const selected of cases) {
    assert.ok(selected.length);
    const beforeRect = await evaluate(`document.getElementById('term-wrap').getBoundingClientRect().top`);
    await select(selected);
    await tap('selection-copy');
    await wait(`document.getElementById('selection-status').textContent==='已复制'
      &&window.__clipboardWrites.at(-1)===${JSON.stringify(selected)}`, 'exact copy acknowledgement');
    assert.equal(await evaluate(`window.__clipboardWrites.at(-1)`), selected);
    assert.equal(await evaluate(`window.getSelection().toString()`), selected, 'touch copy retains the exact range');
    assert.equal(await evaluate(`document.getElementById('term-wrap').getBoundingClientRect().top`), beforeRect, 'no output layout jump');
    assert.equal(await evaluate(`document.getElementById('input').value`), draft);
    evidence.cases.push({ length: selected.length, exactTouchCopy: true });
  }
  if (fixture) {
    await select('单字复制');
    const reads = fixture.mock.callsTo('pane.read').length;
    fixture.mock.setPaneText(`${sample}\nTEST refreshed after selection`);
    await waitForAsync(() => fixture.mock.callsTo('pane.read').length > reads, 6000, 'real poll while selected', 80);
    await sleep(100);
    assert.equal(await evaluate(`window.getSelection().toString()`), '单字复制');
    assert.equal(await evaluate(`document.getElementById('term').textContent.includes('refreshed after selection')`), false);
    await tap('selection-dismiss');
    await wait(`document.getElementById('term').textContent.includes('refreshed after selection')`, 'refresh resumes after dismiss');
    evidence.pollingPreservesSelection = true;
  }
  for (const [width, height] of [[320, 568], [393, 852], [430, 932], [852, 393]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
    await select(cases[0]);
    const layout = await evaluate(`(() => {
      const ids=['selection-tools','selection-copy','selection-dismiss'];
      return ids.map(id=>{const e=document.getElementById(id),r=e.getBoundingClientRect();
        return {id,left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height,
          hit: id==='selection-tools'||e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};});
    })()`);
    for (const rect of layout) {
      assert.ok(rect.left >= 0 && rect.right <= width + 1 && rect.top >= 0 && rect.bottom <= height, JSON.stringify(rect));
      assert.ok(rect.hit);
      if (rect.id !== 'selection-tools') assert.ok(rect.width >= 44 && rect.height >= 44);
    }
    evidence.viewports.push({ width, height, fits: true, buttonsTouchable: true });
  }
  await page.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 1, mobile: true });
  await select(cases[1]);
  await fs.mkdir('probe/evidence', { recursive: true });
  const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const name = `${live ? 'selection-live' : 'selection-browser'}${regressions ? '-regressions' : ''}`;
  await fs.writeFile(`probe/evidence/${name}.png`, Buffer.from(shot.data, 'base64'));
  await evaluate(`window.__copyMode='legacy'`);
  await tap('selection-copy');
  await wait(`document.getElementById('selection-status').textContent==='已复制'`, 'legacy copy acknowledgement');
  assert.equal(await evaluate(`window.__legacyWrites.at(-1)`), cases[1]);
  assert.equal(await evaluate(`window.getSelection().toString()`), cases[1]);
  evidence.legacyFallback = true;

  await evaluate(`window.__copyMode='denied'`);
  await select(cases[0]);
  await tap('selection-copy');
  await wait(`document.getElementById('copy-dialog').open`, 'selected text recovery');
  assert.equal(await evaluate(`document.getElementById('copy-text').value`), cases[0], 'failure fallback contains only the selection');
  assert.equal(await evaluate(`document.getElementById('selection-tools').hidden`), true);
  await tap('copy-close');
  evidence.deniedClipboardKeepsOnlySelection = true;

  await evaluate(`document.getElementById('input').blur();window.__copyMode='pending'`);
  await select(cases[0]);
  await tap('selection-copy');
  await wait(`Boolean(window.__rejectCopy)`, 'pending clipboard request');
  const legacyCount = await evaluate(`window.__legacyWrites.length`);
  await tap('back');
  assert.equal(await evaluate(`document.getElementById('selection-tools').hidden`), true);
  await evaluate(`document.querySelector('[data-pane=${JSON.stringify(second.paneId)}]').click()`);
  await wait(`!document.getElementById('term').textContent.includes('正在加载输出')`, 'second Agent');
  await evaluate(`window.__rejectCopy(new Error('TEST delayed denial'))`);
  await sleep(120);
  assert.equal(await evaluate(`document.getElementById('selection-tools').hidden`), true);
  assert.equal(await evaluate(`document.getElementById('copy-dialog').open`), false);
  assert.equal(await evaluate(`window.__legacyWrites.length`), legacyCount);
  evidence.noOldAgentCopyOrDialog = true;

  await evaluate(`document.getElementById('back').click();document.querySelector('[data-pane=${JSON.stringify(first.paneId)}]').click()`);
  await wait(`!document.getElementById('term').textContent.includes('正在加载输出')`, 'original Agent');
  assert.equal(await evaluate(`document.getElementById('input').value`), draft);
  await select(cases[0]);
  await evaluate(`document.getElementById('input').focus({preventScroll:true})`);
  assert.equal(await evaluate(`document.getElementById('selection-tools').hidden`), true, 'typing clears the terminal selection');
  await evaluate(`document.getElementById('input').blur()`);
  await select(cases[0]);
  await tap('selection-dismiss');
  assert.equal(await evaluate(`window.getSelection().isCollapsed`), true);
  await wait(`document.getElementById('selection-tools').hidden`, 'dismissed toolbar');
  await tap('output-mode');
  await wait(`document.querySelector('.history-page')`, 'history output');
  const historyText = await evaluate(`document.getElementById('term').textContent`);
  assert.ok(historyText.length);
  await evaluate(`window.__copyMode='modern'`);
  const historyCase = historyText.slice(0, Math.min(12, historyText.length));
  await select(historyCase);
  await tap('selection-copy');
  await wait(`document.getElementById('selection-status').textContent==='已复制'`, 'history copy');
  assert.equal(await evaluate(`window.__clipboardWrites.at(-1)`), historyCase);
  evidence.historyCopy = true;
  await tap('selection-dismiss');
  await tap('output-mode');
  await wait(`!document.querySelector('.history-page')`, 'native viewport');
  assert.deepEqual(await evaluate(`window.__errors`), []);
  assert.deepEqual(await evaluate(`window.__writes`), [], 'no terminal or session writes');
  evidence.noTerminalWrites = true;
  if (live) {
    const after = await focusState(RAW_PIPE());
    assert.deepEqual(after, before, 'desktop focus, sessions and layout preserved');
    evidence.desktopPreserved = true;
    evidence.https = publicBase.startsWith('https://');
  } else {
    for (const method of ['pane.send_input', 'pane.send_keys', 'pane.send_text', 'pane.scroll']) {
      assert.equal(fixture.mock.callsTo(method).length, 0, method);
    }
  }
  evidence.pass = true;
  await fs.writeFile(`probe/evidence/${name}.json`, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  await browser?.close();
  await fixture?.stop();
}
