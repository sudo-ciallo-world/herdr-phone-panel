import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestPanel } from '../test/helpers.mjs';
import { waitForAsync } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const fixture = await startTestPanel({ label: 'upload-failure', pollMs: 400 });
fixture.mock.setPaneText('› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  phone-probe high · Context 100% left');
let browser;
try {
  browser = await mobilePage(fixture.base, (await fixture.login()).cookie);
  const { page } = browser;
  await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 10000, label ?? expression, 100);
  await wait(`!!document.querySelector('[data-pane="w1:p1"]')`);
  await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
  await wait(`!document.getElementById('attach-image').disabled`);
  const png = `Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6l9sAAAAASUVORK5CYII='),c=>c.charCodeAt(0))`;
  const upload = async list => evaluate(`(() => {
    document.getElementById('attach-image').click();
    const dt=new DataTransfer();for(const file of ${list})dt.items.add(file);
    const e=document.getElementById('image-input');e.files=dt.files;e.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await upload(`[new File([${png}],'TEST-good.png',{type:'image/png'}),new File(['TEST'],'TEST-bad.heic',{type:'image/heic'})]`);
  await wait(`document.getElementById('term-note').textContent.includes('本批未上传')`);
  assert.equal(await evaluate(`window.__writes.filter(w=>w.url.includes('/image?')).length`), 0);
  assert.equal(await evaluate(`document.getElementById('image-input').value`), '');
  await upload(`[new File([${png}],'TEST-first.png',{type:'image/png'}),new File(['BAD'],'TEST-corrupt.png',{type:'image/png'}),new File([${png}],'TEST-never.png',{type:'image/png'})]`);
  await wait(`document.getElementById('term-note').textContent.includes('已上传 1/3') && !document.getElementById('attach-image').disabled`);
  const writes = await evaluate(`window.__writes.filter(w=>w.url.includes('/image?')).map(w=>w.status)`);
  assert.equal(writes.length, 2);
  assert.equal(writes[0], 200);
  assert.ok(writes[1] >= 400);
  assert.equal((await evaluate(`document.getElementById('input').value`)).match(/请读取这张图片文件：/g)?.length, 1);
  assert.equal(fixture.mock.callsTo('pane.send_text').length, 0);

  // A pending terminal write blocks a second attachment operation.
  await evaluate(`const earlierFetch=fetch.bind(window);window.fetch=async(...args)=>{
    const r=await earlierFetch(...args);
    if(String(args[0]).endsWith('/keys'))await new Promise(resolve=>window.__releaseKey=resolve);
    return r;
  };document.getElementById('menu-up').click();`);
  await wait(`typeof window.__releaseKey==='function'`);
  assert.equal(await evaluate(`document.getElementById('attach-image').disabled`), true);
  await evaluate('window.__releaseKey()');
  await wait(`!document.getElementById('attach-image').disabled`);
  assert.deepEqual(await evaluate('window.__errors'), []);
  const evidence = { pass: true, unsupportedBatchRejectedBeforeUpload: true, partialFailureKeepsFirst: true,
    laterFilesNotAttempted: true, noAutoSend: true, pendingWriteBlocksUpload: true };
  fs.writeFileSync('probe/evidence/mobile-upload-failure-ui.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  if (browser) await browser.close();
  await fixture.stop();
}
