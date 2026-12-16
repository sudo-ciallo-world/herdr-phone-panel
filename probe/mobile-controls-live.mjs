// Deployed assets, real local pipe and saved SSH target; owned shells only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig, ROOT } from '../src/config.mjs';
import { focusState, RAW_PIPE, waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const config = loadConfig(), pipe = RAW_PIPE(), exec = promisify(execFile);
const base = `http://127.0.0.1:${config.port}`;
const run = async args => (await exec(config.herdrExecutable, args, {
  windowsHide: true, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024,
})).stdout;
const machine = config.remoteMachineIds[0];
const remote = async args => {
  const value = JSON.parse(await run(['--machine', machine, ...args]));
  if (value.error) throw new Error(value.error.code ?? 'remote call failed');
  return value.result ?? value;
};
const remoteSnapshot = async () => { const value = await remote(['api', 'snapshot']); return value.snapshot ?? value; };
const profiles = machine ? JSON.parse(await run(['machine', 'list', '--json'])) : [];
const target = profiles.find(row => row.id === machine && row.enabled)?.target;
const ssh = async script => (await exec('ssh', ['-o', 'BatchMode=yes', target,
  `python3 -c 'import base64;exec(base64.b64decode("${Buffer.from(script).toString('base64')}"))'`],
{ windowsHide: true, encoding: 'utf8', timeout: 25000, maxBuffer: 32768 })).stdout;
const before = await focusState(), remoteBefore = machine ? await remoteSnapshot() : null;
const owned = [], uploads = [], evidence = { deployed: true };
const saveEvidence = () => fs.writeFileSync('probe/evidence/mobile-controls-live.json', JSON.stringify(evidence, null, 2));
let browser;
const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }) });
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie()[0].split(';')[0];
const api = (route, options = {}) => fetch(`${base}${route}`, { ...options, headers: { ...options.headers, cookie } });
try {
  const created = await pipe.call('workspace.create', { label: 'TEST-phone-controls-local', cwd: ROOT, focus: false });
  owned.push({ remote: false, id: (created.workspace ?? created).workspace_id });
  if (machine) {
    const cloud = await remote(['workspace', 'create', '--label', 'TEST-phone-controls-cloud', '--cwd', '/tmp', '--no-focus']);
    owned.push({ remote: true, id: (cloud.workspace ?? cloud).workspace_id });
  }
  const cards = await waitForAsync(async () => {
    const response = await api('/api/session'), view = (await response.json()).view;
    const found = owned.map(workspace => view.agents.find(card =>
      card.workspaceId === (workspace.remote ? `r:${machine}:${workspace.id}` : workspace.id)));
    return found.every(Boolean) ? found : null;
  }, 40000, 'owned local and cloud panes');
  browser = await mobilePage(base, cookie, { timeoutMs: 45000 });
  const { page } = browser;
  await page.send('Page.setInterceptFileChooserDialog', { enabled: true });
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 35000, label ?? expression, 150);
  const tap = async selector => {
    await wait(`!!document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).disabled`);
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'nearest'})`);
    await wait(`(() => {const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return r.height>0 && r.top>=0 && r.bottom<=innerHeight+1;})()`);
    const point = await evaluate(`(() => {const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point, id: 1 }] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const fill = (id, value) => evaluate(`(() => { const e=document.getElementById(${JSON.stringify(id)});
    e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await wait(`document.querySelectorAll('#cards>.card').length>0`);
  await tap('#show-shells');
  await evaluate(`window.__controlsImages=[];const realFetch=fetch.bind(window);window.fetch=async(...args)=>{
    const r=await realFetch(...args);if(String(args[0]).includes('/image?'))window.__controlsImages.push(await r.clone().json());return r;}`);
  for (const card of cards) {
    const route = `/api/panes/${encodeURIComponent(card.paneId)}`;
    await tap(`[data-pane="${card.paneId}"]`);
    await wait(`!document.getElementById('stage').disabled`);
    const command = card.remote
      ? `python3 -c 'import base64;exec(base64.b64decode("${Buffer.from(
        'import os,termios,tty\nold=termios.tcgetattr(0)\ntry:\n tty.setraw(0)\n os.write(1,b"PHONE-CONTROLS-READY\\r\\n")\n data=b""\n while len(data)<6:\n  data+=os.read(0,128)\n  os.write(1,("PHONE-CONTROLS-HEX:"+data.hex()+"\\r\\n").encode())\nfinally:\n termios.tcsetattr(0,termios.TCSADRAIN,old)'
      ).toString('base64')}"))'`
      : `node "${path.join(ROOT, 'probe', 'controls-observer.mjs')}"`;
    await fill('input', command); await tap('#send');
    await wait(`document.getElementById('term').textContent.includes('PHONE-CONTROLS-READY')`, 'owned byte observer');
    await tap('#menu-done');
    if (!(await evaluate(`document.querySelector('.terminal-key-details').open`))) await tap('.terminal-key-details summary');
    await evaluate(`for(const c of document.querySelectorAll('#custom-key-form input'))c.checked=c.value==='shift'`);
    await fill('custom-key', 'q');
    await tap('#custom-key-send');
    await wait(`document.getElementById('term').textContent.includes('PHONE-CONTROLS-HEX:51')`, 'Shift+Q actual uppercase Q byte');
    await tap('#menu-done'); await fill('terminal-type', 'HELLO'); await tap('#terminal-type-form button');
    await wait(`document.getElementById('term').textContent.includes('PHONE-CONTROLS-HEX:5148454c4c4f')`, 'literal text with no Enter');
    evidence[card.remote ? 'cloudKeys' : 'localKeys'] = { shiftQ: '51', textWithoutSubmit: '5148454c4c4f' };
    console.log(`PASS ${card.remote ? 'cloud' : 'local'} touch Shift+Q and literal HELLO bytes`);
    await evaluate('window.__controlsImages=[]');
    const beforeImage = (await (await api(`${route}/read?source=visible&lines=1000`)).json()).text;
    await tap('#attach-image');
    await evaluate(`(() => {const png=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6l9sAAAAASUVORK5CYII='),c=>c.charCodeAt(0));
      const dt=new DataTransfer();for(let n=0;n<2;n++)dt.items.add(new File([png],'TEST-'+n+'.png',{type:'image/png'}));
      const input=document.getElementById('image-input');input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await wait(`window.__controlsImages.length>=2 && !document.getElementById('attach-image').disabled`);
    const imageResults = await evaluate('window.__controlsImages');
    // Each upload response is tracked before file assertions for exact cleanup.
    for (const image of imageResults.filter((image, index, list) => list.findIndex(row => row.path === image.path) === index)) {
      assert.ok(image.ok && image.path);
      uploads.push({ path: image.path, remote: card.remote });
      const bytes = card.remote ? Buffer.from(await ssh(`import base64,pathlib\nprint(base64.b64encode(pathlib.Path(${JSON.stringify(image.path)}).read_bytes()).decode())`), 'base64')
        : fs.readFileSync(image.path);
      assert.equal(bytes.toString('base64'), 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6l9sAAAAASUVORK5CYII=');
    }
    assert.equal((await evaluate(`document.getElementById('input').value`)).match(/请读取这张图片文件：/g)?.length, 2);
    await sleep(500);
    const afterImage = (await (await api(`${route}/read?source=visible&lines=1000`)).json()).text;
    assert.equal(afterImage, beforeImage, 'upload does not type into the real terminal');
    evidence[card.remote ? 'cloudImages' : 'localImages'] = { firstLevel: true, twoExactFiles: true, noTerminalInput: true };
    console.log(`PASS ${card.remote ? 'cloud' : 'local'} direct multi-image upload and unchanged terminal`);
    await tap('#back');
  }
  assert.deepEqual(await evaluate('window.__errors'), []);
  evidence.functionalPass = true;
  evidence.ownedWorkspaces = owned.map(workspace => ({ ...workspace }));
  saveEvidence();
} finally {
  if (browser) await browser.close();
  for (const upload of uploads) {
    if (upload.remote) await ssh(`import pathlib\np=pathlib.Path(${JSON.stringify(upload.path)})\nassert p.parent==pathlib.Path.home()/".herdr-phone-panel"/"uploads"\np.unlink(missing_ok=True)`);
    else {
      assert.equal(path.dirname(path.resolve(upload.path)), path.resolve(config.uploadDir));
      fs.unlinkSync(upload.path);
    }
  }
  for (const workspace of owned.reverse()) {
    if (workspace.remote) await remote(['workspace', 'close', workspace.id]);
    else await pipe.call('workspace.close', { workspace_id: workspace.id });
  }
}
const afterLocal = await focusState();
evidence.localBefore = before;
evidence.localAfter = afterLocal;
saveEvidence();
assert.deepEqual(afterLocal, before, 'local Herdr focus and layout preserved');
if (remoteBefore) {
  const after = await remoteSnapshot();
  assert.equal(after.focused_workspace_id, remoteBefore.focused_workspace_id);
  assert.equal(after.focused_pane_id, remoteBefore.focused_pane_id);
  assert.ok(owned.filter(row => row.remote).every(row => !after.workspaces.some(w => w.workspace_id === row.id)));
}
evidence.pass = true;
saveEvidence();
console.log(JSON.stringify(evidence));
