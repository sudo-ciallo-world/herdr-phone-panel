// Candidate or deployed panel, real SSH, owned workspaces, existing debug browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig } from '../src/config.mjs';
import { withLiveHerdr, waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const config = loadConfig(), machine = config.remoteMachineIds[0];
assert.ok(machine, 'an enabled saved machine is required');
const exec = promisify(execFile);
const run = async args => (await exec(config.herdrExecutable, args, {
  windowsHide: true, encoding: 'utf8', timeout: 25000, maxBuffer: 4 * 1024 * 1024,
})).stdout;
const remote = async args => {
  const result = JSON.parse(await run(['--machine', machine, ...args]));
  if (result.error) throw new Error(result.error.code ?? 'remote test operation failed');
  return result.result ?? result;
};
const snapshot = async () => { const value = await remote(['api', 'snapshot']); return value.snapshot ?? value; };
const profiles = JSON.parse(await run(['machine', 'list', '--json']));
const target = profiles.find(profile => profile.id === machine && profile.enabled)?.target;
assert.ok(target);
const ssh = async script => (await exec('ssh', ['-o', 'BatchMode=yes', target,
  `python3 -c 'import base64;exec(base64.b64decode("${Buffer.from(script).toString('base64')}"))'`],
{ windowsHide: true, encoding: 'utf8', timeout: 20000, maxBuffer: 32768 })).stdout;
const scoped = id => `r:${machine}:${id}`;
const before = await snapshot(), workspaces = [], files = [];
const evidence = { deployed: process.argv.includes('--deployed') };
let browser, evaluate, editPane;
const deployed = async callback => {
  const base = `http://127.0.0.1:${config.port}`;
  const login = await fetch(`${base}/api/login`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  await callback({ base: () => base, cookie: async () => cookie,
    api: (route, options = {}) => fetch(`${base}${route}`, { ...options,
      headers: { ...options.headers, cookie } }) });
};
try {
  for (const label of ['TEST-phone-parity-A', 'TEST-phone-parity-B']) {
    const made = await remote(['workspace', 'create', '--label', label, '--cwd', '/tmp', '--no-focus']);
    workspaces.push((made.workspace ?? made).workspace_id);
  }
  await (evidence.deployed ? deployed : callback => withLiveHerdr({ skip: reason => { throw new Error(reason); } }, callback))(
    async ({ panel, base, cookie, api }) => {
      const refresh = async () => {
        if (panel) {
          for (const entry of panel.remotes.entries.values()) entry.nextAt = 0;
          await panel.remotes.refresh();
        }
        const response = await api('/api/session');
        assert.equal(response.status, 200);
        return (await response.json()).view;
      };
      let view = await waitForAsync(async () => {
        const view = await refresh();
        return view.workspaces.some(w => w.id === scoped(workspaces[0])) ? view : null;
      }, 30000, 'remote workspace discovery');
      const cardA = view.agents.find(c => c.workspaceId === scoped(workspaces[0]));
      const cardB = view.agents.find(c => c.workspaceId === scoped(workspaces[1]));
      assert.ok(cardA && cardB);
      const post = async (route, body) => {
        const response = await api(route, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body) });
        const result = await response.json();
        assert.equal(response.status, 200, JSON.stringify(result));
        return result;
      };
      browser = await mobilePage(base(), await cookie(), { timeoutMs: 60000 });
      await browser.page.send('Page.setInterceptFileChooserDialog', { enabled: true });
      evaluate = async expression => {
        const result = await browser.page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
        return result.result.value;
      };
      const wait = (expression, label, timeout = 30000) => waitForAsync(() => evaluate(expression), timeout, label, 150);
      const click = async id => {
        await wait(`!document.getElementById(${JSON.stringify(id)}).disabled`, `${id} enabled`);
        await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
      };
      const fill = async (id, text) => evaluate(`document.getElementById(${JSON.stringify(id)}).value=${JSON.stringify(text)};
        document.getElementById(${JSON.stringify(id)}).dispatchEvent(new Event('input',{bubbles:true}))`);
      const open = async card => {
        await wait(`!!document.querySelector('[data-pane="${card.paneId}"]')`, 'test card');
        await evaluate(`document.querySelector('[data-pane="${card.paneId}"]').click()`);
        await wait(`!document.getElementById('stage').disabled`, 'remote input ready');
      };
      await wait(`document.querySelectorAll('#cards > .card').length>0`, 'page boot');
      await evaluate(`document.getElementById('show-shells').checked=true;
        document.getElementById('show-shells').dispatchEvent(new Event('change'))`);
      await open(cardA);
      await fill('input', "printf '\\n%s\\n' 'TEST_PHONE_'\"SSH_OK\"");
      await click('send');
      await wait(`document.getElementById('term').textContent.includes('TEST_PHONE_SSH_OK')`, 'actual SSH submission');
      evidence.remoteInput = true;
      console.log('PASS mobile remote SSH input');
      await fill('input', 'TEST UNSENT DRAFT');
      await click('menu-done'); await click('hist-prev');
      assert.match(await evaluate(`document.getElementById('input').value`), /printf/);
      await click('menu-done'); await click('hist-next');
      assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST UNSENT DRAFT');
      await click('back'); await open(cardB);
      await click('menu-done'); await click('hist-prev');
      assert.equal(await evaluate(`document.getElementById('input').value`), '');
      evidence.historyIsolated = true;
      console.log('PASS terminal-specific history and unsent draft restoration');
      await click('back'); await open(cardA);
      // Hold the browser response to exercise switching away and back in-flight.
      await evaluate(`(() => { window.__imageResult=null; const imageFetch=fetch.bind(window); window.fetch=async(...args)=>{
        const response=await imageFetch(...args);
        if(String(args[0]).includes('/image?')) { window.__imageResult=await response.clone().json();
          await new Promise(resolve=>window.__releaseImage=resolve); }
        return response; }; })()`);
      await click('attach-image');
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6l9sAAAAASUVORK5CYII=', 'base64');
      await evaluate(`(() => { const dt=new DataTransfer(); dt.items.add(new File(
        [Uint8Array.from(atob('${png.toString('base64')}'),c=>c.charCodeAt(0))],'TEST-phone.png',{type:'image/png'}));
        const input=document.getElementById('image-input'); input.files=dt.files;
        input.dispatchEvent(new Event('change',{bubbles:true})); })()`);
      await wait(`typeof window.__releaseImage==='function'`, 'real remote upload');
      const upload = await evaluate('window.__imageResult');
      assert.ok(upload.ok && upload.path?.includes('/.herdr-phone-panel/uploads/'), JSON.stringify(upload));
      files.push(upload.path);
      const remoteFile = JSON.parse(await ssh(`import base64,json,pathlib,stat\np=pathlib.Path(${JSON.stringify(upload.path)})\nprint(json.dumps({"data":base64.b64encode(p.read_bytes()).decode(),"mode":stat.S_IMODE(p.stat().st_mode),"directoryMode":stat.S_IMODE(p.parent.stat().st_mode)}))`));
      assert.equal(remoteFile.data, png.toString('base64'));
      assert.equal(remoteFile.mode, 0o600);
      assert.equal(remoteFile.directoryMode, 0o700);
      await click('back'); await open(cardB);
      await fill('input', 'TEST B DRAFT');
      await click('back'); await open(cardA);
      await evaluate('window.__releaseImage()');
      await wait(`document.getElementById('input').value.includes('/.herdr-phone-panel/uploads/')`, 'original upload draft restored');
      assert.match(await evaluate(`document.getElementById('input').value`), /^TEST UNSENT DRAFT\n请读取这张图片文件：/);
      await click('back'); await open(cardB);
      assert.equal(await evaluate(`document.getElementById('input').value`), 'TEST B DRAFT');
      evidence.remoteImage = { realSSH: true, contentExact: true, privateFile: true, originalAgentDraft: true, noAutoSubmit: true };
      console.log('PASS remote image bytes, private permissions and in-flight Agent switches');
      // Fixed editing operations must reach the TTY, not a local shadow input.
      editPane = cardB.paneId.split(':').slice(2).join(':');
      const recorder = `import os,termios,tty\nold=termios.tcgetattr(0)\ntry:\n tty.setraw(0)\n os.write(1,b"TEST_EDIT_READY\\r\\n")\n data=b""\n while len(data)<14:\n  data+=os.read(0,128)\n  os.write(1,("TEST_EDIT_HEX:"+data.hex()+"\\r\\n").encode())\nfinally:\n termios.tcsetattr(0,termios.TCSADRAIN,old)`;
      await run(['--machine', machine, 'pane', 'send-text', editPane,
        `python3 -c 'import base64;exec(base64.b64decode("${Buffer.from(recorder).toString('base64')}"))'`]);
      await run(['--machine', machine, 'pane', 'send-keys', editPane, 'enter']);
      await waitForAsync(async () => (await run(['--machine', machine, 'pane', 'read', editPane,
        '--source', 'visible', '--lines', '80'])).includes('TEST_EDIT_READY'), 10000, 'owned raw key recorder');
      await fill('input', 'abc');
      await click('menu-done'); await click('stage');
      await wait(`!document.getElementById('commit-staged').hidden`, 'staged shell text');
      for (const key of ['home', 'delete', 'end']) {
        await click('menu-done');
        await evaluate(`document.querySelector('.terminal-key-details').open=true`);
        await wait(`!document.querySelector('[data-edit-key="${key}"]').disabled`, `edit ${key} ready`);
        await evaluate(`document.querySelector('[data-edit-key="${key}"]').click()`);
        await wait(`!document.getElementById('menu-done').disabled && document.getElementById('input').disabled===false`, `edit ${key} settled`);
        await sleep(700);
      }
      await post(`/api/panes/${encodeURIComponent(cardB.paneId)}/text`, { terminalId: cardB.terminalId, text: 'd' });
      await waitForAsync(async () => {
        const result = await run(['--machine', machine, 'pane', 'read', editPane,
          '--source', 'visible', '--lines', '80']);
        return result.includes('TEST_EDIT_HEX:6162631b5b481b5b337e1b5b4664');
      }, 10000, 'Home/Delete/End actual TTY bytes');
      evidence.fixedEditKeys = true;
      console.log('PASS remote Home/Delete/End editing');
      // Add a tab to the chosen cloud directory through the mobile form.
      await click('menu-done'); await click('new-session-more');
      await fill('new-harness', 'terminal'); await fill('new-cwd', '/tmp');
      await fill('new-label', 'TEST-phone-parity-tab');
      await click('new-session-submit');
      await wait(`!document.getElementById('new-session-dialog').open`, 'new remote tab');
      view = await waitForAsync(async () => {
        const v = await refresh();
        return v.workspaces.find(w => w.id === cardB.workspaceId)?.tabs.length === 2 ? v : null;
      }, 30000, 'new remote tab inventory');
      const workspace = view.workspaces.find(w => w.id === cardB.workspaceId);
      assert.ok(workspace.agents.every(c => c.cwd === '/tmp'));
      const tabs = workspace.tabs.map(t => t.id);
      await click('back');
      await fill('search', 'TEST-phone-parity-B');
      await wait(`document.querySelectorAll('#cards > .card').length===2`, 'owned cloud drag rows');
      await browser.page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      const points = await evaluate(`[...document.querySelectorAll('#cards > .card')].map(card=>{
        const r=card.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})`);
      const touch = (type, point) => browser.page.send('Input.dispatchTouchEvent', { type,
        touchPoints: type === 'touchEnd' ? [] : [{ ...point, id: 1 }] });
      await touch('touchStart', points[0]); await sleep(500);
      await wait(`!!document.querySelector('.drag-chosen')`, 'cloud long press');
      for (let step = 1; step <= 12; step++) {
        await touch('touchMove', { x: points[0].x, y: points[0].y + (points[1].y - points[0].y + 12) * step / 12 });
        await sleep(45);
      }
      await touch('touchEnd');
      await wait(`document.getElementById('card-order-message').textContent==='已同步电脑顺序'`, 'cloud touch order confirmed');
      const afterDrag = await snapshot();
      assert.deepEqual(afterDrag.tabs.filter(t => t.workspace_id === workspaces[1]).map(t => scoped(t.tab_id)), [tabs[1], tabs[0]]);
      const changed = await api('/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'tabs', workspaceId: workspace.id, id: tabs[1], beforeId: tabs[0], expectedOrder: tabs }) });
      assert.equal(changed.status, 409);
      view = await refresh();
      const spaces = view.workspaces.filter(w => w.machineId === machine).map(w => w.id);
      const result = await post('/api/order', { scope: 'workspaces', id: cardB.workspaceId,
        beforeId: cardA.workspaceId, expectedOrder: spaces });
      assert.ok(result.order.indexOf(cardB.workspaceId) < result.order.indexOf(cardA.workspaceId));
      evidence.remoteOrder = { tabs: true, touchDrag: true, workspaces: true, staleOrderRejected: true };
      evidence.remoteNewTab = { chosenDirectory: '/tmp', mobileForm: true };
      assert.deepEqual(await evaluate('window.__errors'), []);
      assert.equal(await evaluate('document.documentElement.scrollWidth>innerWidth'), false);
      fs.mkdirSync('probe/evidence', { recursive: true });
      const shot = await browser.page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync('probe/evidence/mobile-parity-cloud.png', Buffer.from(shot.data, 'base64'));
    });
} catch (error) {
  console.error(error.stack);
  if (editPane) console.error('OWNED EDIT VIEWPORT', await run(['--machine', machine, 'pane', 'read', editPane,
    '--source', 'visible', '--lines', '80']).catch(() => 'unavailable'));
  if (evaluate) console.error('OWNED TEST STATE', await evaluate(`({
    note:document.getElementById('term-note')?.textContent,context:document.getElementById('terminal-context')?.textContent,
    writes:window.__writes,errors:window.__errors})`).catch(() => null));
  throw error;
} finally {
  if (browser) await browser.close();
  for (const file of files) await ssh(`import pathlib\np=pathlib.Path(${JSON.stringify(file)})\nassert p.parent==pathlib.Path.home()/".herdr-phone-panel"/"uploads"\np.unlink(missing_ok=True)`);
  for (const workspace of workspaces.reverse()) await remote(['workspace', 'close', workspace]);
  const after = await snapshot();
  assert.equal(after.focused_workspace_id, before.focused_workspace_id);
  assert.equal(after.focused_pane_id, before.focused_pane_id);
  const original = before.workspaces.filter(w => !w.label?.startsWith('TEST-phone-')).map(w => w.workspace_id);
  assert.deepEqual(after.workspaces.map(w => w.workspace_id).filter(id => original.includes(id)), original);
  assert.ok(workspaces.every(id => !after.workspaces.some(w => w.workspace_id === id)));
}
evidence.pass = true;
fs.writeFileSync(`probe/evidence/mobile-parity-${evidence.deployed ? 'deployed' : 'live'}.json`, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence));
