import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startControlsFixture } from './phone-controls-fixture.mjs';
import { mobilePage } from './cdp-client.mjs';

const base = 'http://127.0.0.1:8787';
const evidence = {};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const fixture = process.argv.includes('--live') ? null : await startControlsFixture();
let browser;
try {
  let cookie;
  if (fixture) ({ cookie } = await fixture.login());
  else {
    const token = (await fs.readFile('runtime/token.txt', 'utf8')).trim();
    const r = await fetch(`${base}/api/login`, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ token }) });
    assert.equal(r.status, 200);
    cookie = r.headers.getSetCookie()[0].split(';')[0];
  }
  // An inert static page lets us install the read-only guard and exact device
  // metrics before the production app can make any request.
  const origin = fixture?.base ?? base;
  browser = await mobilePage(`${origin}/icon.svg`, cookie);
  const { page } = browser;
  const evaluate = async expression => {
    const r = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const wait = async (expression, label = expression) => {
    for (let n = 0; n < 100; n++) {
      const result = await evaluate(expression);
      if (result) return result;
      await sleep(100);
    }
    throw new Error(`timeout: ${label}`);
  };
  const tap = async selector => {
    const point = await evaluate(`(() => {
      const e=document.querySelector(${JSON.stringify(selector)}),r=e?.getBoundingClientRect();
      if(!r?.height||r.top<0||r.bottom>innerHeight+1||e.disabled) throw Error('not touchable: '+${JSON.stringify(selector)});
      const x=r.x+r.width/2,y=r.y+r.height/2;
      if(!e.contains(document.elementFromPoint(x,y))) throw Error('covered: '+${JSON.stringify(selector)});
      return {x,y};
    })()`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point, id: 1 }] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const openKey = key => `#virtual-keyboard [data-keyboard-key="${key}"]`;
  const shot = async name => {
    const image = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await fs.writeFile(`probe/evidence/virtual-keyboard-${name}.png`, Buffer.from(image.data, 'base64'));
  };
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  if (!fixture) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__blockedWrites=0;
    const original=fetch.bind(window);
    window.fetch=(url,options)=> {
      if (!['GET','HEAD'].includes(String(options?.method ?? 'GET').toUpperCase())) {
        window.__blockedWrites++; return Promise.reject(new Error('production probe is read-only'));
      }
      return original(url,options);
    }; })()` });
  await page.send('Page.navigate', { url: origin });
  await wait(`document.querySelector('#cards > .card')`, 'loaded cards');
  if (fixture) {
    await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
  } else {
    assert.equal(await evaluate('window.__blockedWrites'), 0, 'read-only guard active');
    const session = await evaluate(`fetch('/api/session').then(r=>r.json()).then(s=>s.view.agents
      .find(c=>c.harness==='claude'&&!c.remote&&!c.readOnly&&c.terminalId)?.paneId)`);
    assert.ok(session, 'local Claude session');
    await evaluate(`document.querySelector('[data-pane='+CSS.escape(${JSON.stringify(session)})+']').click()`);
  }
  await wait(`!document.querySelector('#menu-cancel').disabled`, 'pane loaded');
  const focusBefore = await evaluate(`document.activeElement.id`);
  await tap('#keyboard-toggle');
  await wait(`!document.querySelector('#virtual-keyboard').hidden`);
  const layout = await evaluate(`(() => {
    const keys=[...document.querySelectorAll('#virtual-keyboard button')], v=visualViewport;
    const rects=keys.map(b=>b.getBoundingClientRect()), term=document.getElementById('term-wrap').getBoundingClientRect();
    return {screen:[v.width,v.height],terminalHeight:term.height,minTouch:[Math.min(...rects.map(r=>r.width)),Math.min(...rects.map(r=>r.height))],
      allOnScreen:rects.every(r=>r.left>=0&&r.right<=v.width+1&&r.top>=term.bottom&&r.bottom<=v.height+1),
      focus:document.activeElement.id,zoom:v.scale};
  })()`);
  evidence.layout = layout;
  assert.deepEqual(layout.screen, [390, 844]);
  assert.ok(layout.allOnScreen && layout.terminalHeight >= 200);
  assert.ok(layout.minTouch.every(n => n >= 44));
  assert.equal(layout.focus, focusBefore);
  if (!fixture) {
    await evaluate(`(() => {
      // Keep the real pane and layout; redact conversation and identity in artifact.
      for (const id of ['pane-title','pane-sub','pane-status','term','terminal-context','term-note']) document.getElementById(id).style.visibility='hidden';
    })()`);
    await shot('live-claude-390x844');
    assert.equal(await evaluate('window.__blockedWrites'), 0);
    const sample = process.argv.find(arg => ['--cpu-before', '--cpu-after'].includes(arg));
    if (sample) {
      const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
        $owners = @(Get-NetTCPConnection -LocalPort 8787 -State Listen | Select-Object -ExpandProperty OwningProcess -Unique)
        if ($owners.Count -ne 1) { throw 'ambiguous service owner' }
        $p = Get-Process -Id $owners[0]
        $start = $p.TotalProcessorTime.TotalSeconds
        $sw = [Diagnostics.Stopwatch]::StartNew()
        Start-Sleep -Seconds 60
        $p.Refresh()
        $delta = $p.TotalProcessorTime.TotalSeconds - $start
        [pscustomobject]@{pid=$p.Id; seconds=$sw.Elapsed.TotalSeconds; cpuDelta=$delta;
          singleCorePercent=100*$delta/$sw.Elapsed.TotalSeconds} | ConvertTo-Json -Compress
      `], { windowsHide: true, timeout: 75000 });
      await fs.writeFile(`probe/evidence/virtual-keyboard${sample.slice(1)}.json`, stdout.trim() + '\n');
      evidence.cpu = JSON.parse(stdout);
      assert.equal(await evaluate('window.__blockedWrites'), 0);
    }
  } else {
    assert.match(await evaluate(`document.querySelector(${JSON.stringify(openKey('submit'))}).textContent`), /Ctrl\+Shift\+Enter/);
    await shot('fixture-390x844');
    await evaluate(`document.getElementById('input').focus()`);
    await tap(openKey(':ctrl'));
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(openKey(':ctrl'))}).getAttribute('aria-pressed')`), 'true');
    await tap(openKey('left'));
    await wait(`window.__writes.some(w=>w.url.endsWith('/keys'))`);
    assert.equal(await evaluate(`document.activeElement.id`), 'input');
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(openKey(':ctrl'))}).getAttribute('aria-pressed')`), 'false');
    const writes = () => fixture.mock.callsTo('pane.send_keys').map(r => r.params.keys);
    assert.deepEqual(writes().at(-1), ['ctrl+left']);

    // Hold the first response so the next real touch taps arrive while busy.
    await evaluate(`window.__releaseKey=null; const keyFetch=fetch.bind(window); let first=true;
      window.fetch=async(...a)=>{if(first&&String(a[0]).endsWith('/keys')){first=false;await new Promise(r=>window.__releaseKey=r);} return keyFetch(...a)}`);
    const before = writes().length;
    for (const key of ['down', 'down', 'down', 'up']) await tap(openKey(key));
    await evaluate(`window.__releaseKey()`);
    await wait(`window.__writes.filter(w=>w.url.endsWith('/keys')).length>=3`, 'queued taps reach fixture');
    assert.deepEqual(writes().slice(before).flat(), ['down','down','down','up']);
    assert.ok(writes().slice(before).every(batch => batch.length <= 8));

    await evaluate(`window.__failedKeys=[]; const failFetch=fetch.bind(window);
      window.fetch=async(...a)=>{if(String(a[0]).endsWith('/keys')) {
        window.__failedKeys.push(JSON.parse(a[1].body).keys); await new Promise(r=>window.__rejectKey=r);
        return new Response('{"error":"test_rejected"}',{status:409}); } return failFetch(...a);}`);
    for (const key of ['down', 'up', 'left']) await tap(openKey(key));
    await evaluate(`window.__rejectKey()`);
    await wait(`document.getElementById('term-note').textContent.includes('取消剩余 2 键')`, 'failure drops queued taps');
    assert.deepEqual(await evaluate(`window.__failedKeys`), [['down']]);
    await page.send('Page.reload');
    await wait(`document.querySelector('[data-pane="w1:p1"]')`, 'fixture reload');
    await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
    await wait(`!document.querySelector('#virtual-keyboard').hidden`, 'expanded preference restored');
    evidence.rapidTaps = true;
    evidence.failureCleared = true;
    evidence.preferenceRestored = true;
  }
  assert.deepEqual(await evaluate('window.__errors'), []);
  await fs.writeFile(`probe/evidence/virtual-keyboard-${fixture ? 'fixture' : 'live'}-browser.json`, JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence));
} finally {
  await browser?.close();
  await fixture?.stop();
}
