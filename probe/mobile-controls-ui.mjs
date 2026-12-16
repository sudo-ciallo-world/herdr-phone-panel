// Owned fixture and background context in the existing CDP 9222 browser only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestPanel } from '../test/helpers.mjs';
import { waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const fixture = await startTestPanel({ label: 'touch-controls', pollMs: 400 });
const idle = 'TEST OUTPUT alpha\nTEST OUTPUT beta\n\n› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  phone-probe high · Context 100% left';
fixture.mock.snapshot.panes.forEach(pane => { pane.agent_status = 'idle'; });
fixture.mock.snapshot.agents.forEach(agent => { agent.agent_status = 'idle'; });
fixture.mock.setPaneText(idle);
let browser;
const evidence = { directImages: false };
try {
  browser = await mobilePage(fixture.base, (await fixture.login()).cookie);
  const { page } = browser;
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label = expression) => waitForAsync(() => evaluate(expression), 12000, label, 100);
  const tap = async selector => {
    await wait(`!!document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`);
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'nearest'})`);
    await wait(`(() => { const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return r.height>0 && r.top>=0 && r.bottom<=innerHeight+1; })()`, `touch target in viewport: ${selector}`);
    const point = await evaluate(`(() => {
      const e=document.querySelector(${JSON.stringify(selector)}),r=e.getBoundingClientRect();
      if(!r.height||r.top<0||r.bottom>innerHeight+1) throw Error('not visible: '+${JSON.stringify(selector)});
      return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point, id: 1 }] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const fill = (id, value) => evaluate(`(() => {
    const e=document.getElementById(${JSON.stringify(id)}); e.value=${JSON.stringify(value)};
    e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  const open = async id => {
    await tap(`[data-pane="${id}"]`);
    await wait(`!document.getElementById('menu-cancel').disabled`, 'pane ready');
  };
  const shot = async name => {
    const image = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(`probe/evidence/controls-${name}.png`, Buffer.from(image.data, 'base64'));
  };
  fs.mkdirSync('probe/evidence', { recursive: true });
  await wait(`document.querySelectorAll('#cards>.card').length>0`);
  await open('w1:p1');
  assert.equal(await evaluate(`document.getElementById('terminal-settings').contains(document.getElementById('attach-image'))`), false);
  const beforeUploads = fixture.mock.requests.filter(r => r.method.startsWith('pane.send')).length;
  await fill('input', 'TEST A DRAFT');
  await evaluate(`window.__uploadPaths=[]; window.__uploadTargets=[];
    const originalUploadFetch=fetch.bind(window); window.fetch=async(...args)=>{
      const response=await originalUploadFetch(...args);
      if(String(args[0]).includes('/image?')) {
        window.__uploadTargets.push(args[0]); window.__uploadPaths.push((await response.clone().json()).path);
        if(window.__uploadPaths.length===1) await new Promise(resolve=>window.__releaseUpload=resolve);
      } return response;
    };`);
  await tap('#attach-image');
  const files = `const png=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6l9sAAAAASUVORK5CYII='),c=>c.charCodeAt(0));
    const dt=new DataTransfer(); dt.items.add(new File([png],'TEST-A.png',{type:'image/png'}));`;
  await evaluate(`(() => {${files} dt.items.add(new File([png],'TEST-B.png',{type:'image/png'}));
    const input=document.getElementById('image-input');input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await wait(`typeof window.__releaseUpload==='function'`);
  assert.equal(await evaluate(`document.getElementById('send').disabled`), true);
  await tap('#back'); await open('w1:p2');
  await fill('input', 'TEST B DRAFT');
  await tap('#back'); await open('w1:p1');
  await evaluate('window.__releaseUpload()');
  await wait(`window.__uploadPaths.length===2 && !document.getElementById('attach-image').disabled`);
  const aDraft = await evaluate(`document.getElementById('input').value`);
  assert.ok(aDraft.startsWith('TEST A DRAFT\n'));
  assert.equal(aDraft.match(/请读取这张图片文件：/g)?.length, 2);
  assert.ok((await evaluate('window.__uploadTargets')).every(target => target.includes('w1%3Ap1')));
  await tap('#back'); await open('w1:p2');
  assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST B DRAFT');
  assert.equal(fixture.mock.requests.filter(r => r.method.startsWith('pane.send')).length, beforeUploads);
  await tap('#back'); await open('w1:p1');
  await fill('input', '');
  await evaluate(`(() => {${files} dt.setData('text/plain','TEST PASTED CAPTION');
    document.getElementById('input').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));})()`);
  await wait(`document.getElementById('input').value.includes('TEST PASTED CAPTION\\n请读取这张图片文件：') && !document.getElementById('attach-image').disabled`);
  evidence.directImages = { multiSelect: true, paste: true, serial: true, draftIsolation: true, noAutoSend: true };
  console.log('PASS first-level image picker, multiple images, clipboard and Agent isolation');

  await fill('input', 'TEST KEEP DRAFT');
  await tap('#commands-open');
  await fill('commands-filter', '恢复');
  assert.equal(await evaluate(`document.querySelectorAll('#commands-list button').length`), 1);
  await tap('#commands-list button');
  assert.equal(await evaluate(`document.getElementById('commands-dialog').open`), true);
  assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST KEEP DRAFT');
  await tap('#commands-close');
  await fill('input', '');
  await tap('#commands-open'); await fill('commands-filter', '/resume'); await tap('#commands-list button');
  assert.equal(await evaluate(`document.getElementById('input').value`), '/resume');
  assert.equal(fixture.mock.callsTo('pane.send_text').length, 0);
  await fill('input', 'TEST MENU DRAFT');
  fixture.mock.setPaneText('Select Model and Effort\n\n› 1. TEST-A\n  2. TEST-B\n\nenter select · esc cancel');
  await wait(`!document.getElementById('menu-text-form').hidden`);
  const keysBefore = fixture.mock.callsTo('pane.send_keys').length;
  await fill('menu-text', 'TEST MENU FILTER');
  await tap('#menu-text-form button');
  await waitForAsync(() => fixture.mock.callsTo('pane.send_text').some(call => call.params.text === 'TEST MENU FILTER'), 6000, 'menu text delivered');
  await wait(`document.getElementById('menu-text').value===''`);
  assert.equal(fixture.mock.callsTo('pane.send_keys').length, keysBefore);
  assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST MENU DRAFT');
  evidence.commandsAndMenu = { searchable: true, preserveDraft: true, menuTextOnly: true };

  fixture.mock.setPaneText(idle);
  await wait(`!document.getElementById('composer').hidden`);
  await tap('#menu-done'); await tap('.terminal-key-details summary');
  await tap('#custom-key-form input[value="shift"]');
  await fill('custom-key', 'q');
  await tap('#custom-key-send');
  await waitForAsync(() => fixture.mock.callsTo('pane.send_keys').some(call => call.params.keys[0] === 'shift+q'), 6000, 'Shift+Q reaches terminal');
  await wait(`!document.getElementById('stage').disabled`);
  await tap('#menu-done'); await fill('terminal-type', 'TEST RAW INPUT'); await tap('#terminal-type-form button');
  await waitForAsync(() => fixture.mock.callsTo('pane.send_text').some(call => call.params.text === 'TEST RAW INPUT'), 6000, 'direct text');
  await wait(`!document.getElementById('stage').disabled`);
  await tap('#question-shortcut');
  await waitForAsync(() => fixture.mock.callsTo('pane.send_keys').length > keysBefore + 1, 6000, 'question shortcut');
  evidence.terminalControls = { customShiftQ: true, directText: true, firstLevelQuestion: true };
  await wait(`!document.getElementById('stage').disabled`);
  await tap('#menu-done'); await tap('#copy-output');
  await fill('copy-search', 'TEST OUTPUT');
  assert.equal(await evaluate(`document.getElementById('copy-matches').textContent`), '1 / 2');
  await tap('#copy-next');
  assert.equal(await evaluate(`document.getElementById('copy-matches').textContent`), '2 / 2');
  assert.equal(await evaluate(`(() => {const e=document.getElementById('copy-text');return e.value.slice(e.selectionStart,e.selectionEnd)})()`), 'TEST OUTPUT');
  await tap('#copy-prev'); await tap('#copy-close');
  await tap('#menu-done'); await tap('#wrap-output');
  assert.equal(await evaluate(`document.getElementById('term').classList.contains('nowrap')`), false);
  await tap('#wrap-output'); await tap('#tools-close');
  evidence.outputTools = { search: true, selection: true, wrapping: true };
  await fill('input', '');
  for (const [width, height] of [[320, 568], [393, 852], [390, 420], [1280, 800]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, mobile: width < 720, deviceScaleFactor: 1 });
    await sleep(120);
    const layout = await evaluate(`(() => {
      const ids=['attach-image','commands-open','question-shortcut','menu-done','send','queue-send'];
      return {overflow:document.documentElement.scrollWidth>innerWidth,
        termHeight:document.getElementById('term-wrap').getBoundingClientRect().height,
        composerBottom:document.getElementById('composer').getBoundingClientRect().bottom,
        duplicateFooter:!!document.getElementById('desktop-status'),
        controls:ids.map(id=>{const r=document.getElementById(id).getBoundingClientRect();
          return {id,x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom}})};
    })()`);
    assert.equal(layout.overflow, false, JSON.stringify(layout));
    assert.ok(layout.termHeight >= 50 && layout.composerBottom <= height + 1, JSON.stringify(layout));
    assert.equal(layout.duplicateFooter, false);
    assert.ok(layout.controls.every(r => r.width >= 44 && r.height >= 44 && r.x >= 0 && r.right <= width + 1 && r.bottom <= height + 1), JSON.stringify(layout));
    await shot(`${width}x${height}`);
    await tap('#menu-done'); await shot(`more-${width}x${height}`);
    assert.equal(await evaluate(`document.getElementById('terminal-settings').scrollWidth>document.getElementById('terminal-settings').clientWidth`), false);
    await tap('#tools-close');
  }
  assert.deepEqual(await evaluate('window.__errors'), []);
  evidence.viewports = ['320x568', '393x852', '390x420', '1280x800'];
  evidence.pass = true;
  fs.writeFileSync('probe/evidence/mobile-controls-ui.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} catch (error) {
  if (browser) {
    const image = await browser.page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync('probe/evidence/controls-failure.png', Buffer.from(image.data, 'base64'));
  }
  throw error;
} finally {
  if (browser) await browser.close();
  await fixture.stop();
}
