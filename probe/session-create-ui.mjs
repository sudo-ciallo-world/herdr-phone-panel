// Existing CDP 9222 browser only. Live writes are limited to owned test tabs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig } from '../src/config.mjs';
import { startTestPanel } from '../test/helpers.mjs';
import { waitForAsync } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const live = process.argv.includes('--live');
const claudeOnly = process.argv.includes('--claude-only');
const agyOnly = process.argv.includes('--agy-only');
const https = process.argv.includes('--https');
const readOnly = process.argv.includes('--read-only');
const config = loadConfig(), exec = promisify(execFile);
const command = async args => JSON.parse((await exec(config.herdrExecutable, args,
  { windowsHide: true, timeout: 20000, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })).stdout || '{}');
const unwrap = r => r.result?.snapshot ?? r.result ?? r.snapshot ?? r;
const owned = new Map(), evidence = { live, directoryChanges: [], created: [] };
let fixture, browser, initial;
const evidenceFile = `probe/evidence/session-create-${live ? 'live' : 'fixture'}${agyOnly ? '-agy-only' : claudeOnly ? '-claude-only' : ''}${https ? '-https' : ''}${readOnly ? '-readonly' : ''}-${agyOnly ? '2026-11-24' : '2026-11-03'}.json`;
fs.mkdirSync('probe/evidence', { recursive: true });
try {
  let base, cookie;
  if (live) {
    base = https ? config.publicUrl.replace(/\/$/, '') : `http://127.0.0.1:${config.port}`;
    assert.ok(base);
    evidence.privateHttps = https;
    initial = unwrap(await command(['api', 'snapshot']));
    const response = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: config.token || fs.readFileSync(config.tokenFile, 'utf8').trim() }) });
    assert.equal(response.status, 200);
    cookie = response.headers.getSetCookie()[0].split(';')[0];
  } else {
    fixture = await startTestPanel({ label: 'create-ui' });
    base = fixture.base; cookie = (await fixture.login()).cookie;
    const snapshot = fixture.mock.snapshot;
    snapshot.workspaces[0].active_tab_id = snapshot.tabs[0].tab_id;
    snapshot.panes[0].cwd = 'X:\\projects\\debug+dev';
    snapshot.panes[1].cwd = 'X:\\projects\\debug+dev';
    snapshot.workspaces.push({ workspace_id: 'w9', label: 'research-build', number: 9, active_tab_id: 'w9:t1' });
    snapshot.tabs.push({ tab_id: 'w9:t1', workspace_id: 'w9', number: 1 });
    snapshot.panes.push({ pane_id: 'w9:p1', terminal_id: 'test-research', workspace_id: 'w9', tab_id: 'w9:t1',
      cwd: 'X:\\projects\\research-build', agent: null });
    fixture.mock.setPaneText('TEST native output\n\n› \x1b[2mAsk Codex to do anything\x1b[0m\n\n' +
      '  \x1b[38;2;246;226;183mGPT-6.1-Sol max Fast\x1b[0m · Fast · X:\\projects\\debug+dev · never\n  ? for shortcuts');
    await fixture.panel.watcher.refresh({ force: true });
  }
  const api = async route => {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(`${base}${route}`, {
          headers: { cookie, Connection: 'close' }, signal: AbortSignal.timeout(10000) });
        assert.equal(response.status, 200, route);
        return await response.json();
      } catch (error) {
        if (attempt || !['ECONNRESET', 'UND_ERR_SOCKET'].includes(error.cause?.code)) throw error;
      }
    }
  };
  const view = (await api('/api/session')).view;
  browser = await mobilePage(base, cookie);
  const { page } = browser;
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label = expression, timeout = 15000) =>
    waitForAsync(() => evaluate(expression), timeout, label, 100);
  const tap = async selector => {
    await wait(`(() => {const e=document.querySelector(${JSON.stringify(selector)});return e&&!e.disabled&&e.getBoundingClientRect().height>0})()`);
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'nearest'})`);
    const point = await evaluate(`(() => {const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...point, id: 1 }] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const fill = (id, value) => evaluate(`(() => {const e=document.getElementById(${JSON.stringify(id)});
    e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));
    e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  const capture = async name => {
    const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(`probe/evidence/session-create-${live ? 'live' : 'fixture'}${https ? '-https' : ''}-${name}.png`, Buffer.from(shot.data, 'base64'));
  };
  await wait(`document.querySelectorAll('#cards>.card').length>0`);
  await evaluate(`window.__created=[]; const beforeCreateFetch=fetch.bind(window);window.fetch=async(...args)=>{
    const response=await beforeCreateFetch(...args);
    if(args[0]==='/api/sessions'&&args[1]?.method==='POST')window.__created.push(await response.clone().json());
    return response;}`);
  if (!live) {
    await evaluate(`const beforeRecentFetch=fetch.bind(window);window.fetch=async(...args)=>{
      const response=await beforeRecentFetch(...args);
      if(args[0]==='/api/sessions'&&!args[1]?.method){const data=await response.json();
        data.recentDirectories=[{machineId:'',cwd:'X:\\\\projects\\\\research-build\\\\herdr-phone-panel'}];
        return new Response(JSON.stringify(data),{status:200,headers:{'Content-Type':'application/json'}});}
      return response;}`);
  }
  await tap('#new-session');
  await wait(`document.getElementById('new-session-dialog').open&&!document.getElementById('new-session-submit').disabled`);
  const options = await evaluate(`Array.from(document.getElementById('new-harness').options).map(o=>[o.value,o.textContent])`);
  assert.ok(options.some(([value]) => value === 'claude'));
  assert.deepEqual(options.find(([value]) => value === 'agy'), ['agy', 'agy (Antigravity CLI)']);
  for (const name of agyOnly ? [] : ['research-build', 'debug+dev', 'research-build']) {
    const workspace = view.workspaces.find(w => !w.machineId && w.label === name);
    assert.ok(workspace?.cwd, `workspace directory is available: ${name}`);
    await fill('new-workspace', workspace.id);
    const actual = await evaluate(`document.getElementById('new-cwd').value`);
    assert.equal(actual, workspace.cwd);
    evidence.directoryChanges.push({ workspace: name, cwd: actual });
  }
  if (!agyOnly) { await fill('new-harness', 'claude'); await capture('directory'); }
  if (live && !readOnly) {
    const research = view.workspaces.find(w => !w.machineId && w.label === 'research-build');
    const debug = view.workspaces.find(w => !w.machineId && w.label === 'debug+dev');
    for (const [harness, workspace] of (agyOnly ? [['agy', debug]]
      : claudeOnly ? [['claude', debug]] : [['terminal', research], ['claude', debug]])) {
      await fill('new-workspace', workspace.id);
      await fill('new-harness', harness);
      await fill('new-label', `PHONE-TEST-${harness}-${Date.now()}`);
      const count = await evaluate('window.__created.length');
      await tap('#new-session-submit');
      await wait(`window.__created.length>${count}`, 'creation receipt', 60000);
      const result = await evaluate(`window.__created[${count}]`);
      assert.ok(result.paneId, JSON.stringify(result));
      owned.set(result.paneId, result.terminalId);
      const settled = await waitForAsync(async () => {
        const progress = await api(`/api/sessions/${result.operationId}`);
        return ['creating', 'terminal-created', 'starting-agent'].includes(progress.phase) ? null : progress;
      }, 120000, `${harness} readiness`, 500);
      assert.equal(settled.phase, 'ready', JSON.stringify(settled));
      const got = unwrap(await command(['pane', 'get', result.paneId]));
      const pane = got.pane ?? got;
      assert.equal(pane.terminal_id, result.terminalId);
      assert.equal(path.win32.resolve(pane.cwd).toLowerCase(), path.win32.resolve(workspace.cwd).toLowerCase());
      if (harness === 'claude') {
        assert.equal(pane.agent, 'claude');
        const info = unwrap(await command(['pane', 'process-info', '--pane', result.paneId]));
        const shellPid = (info.process_info ?? info).shell_pid;
        assert.ok(shellPid > 0);
        const script = `$all=@(Get-CimInstance Win32_Process);$ids=@(${shellPid});` +
          'for($i=0;$i -lt 6;$i++){$next=@($all|Where-Object {$_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids}|Select-Object -ExpandProperty ProcessId);if(!$next.Count){break};$ids+=$next};' +
          '$all|Where-Object {$_.ProcessId -in $ids -and $_.CommandLine -match "claude" -and $_.CommandLine -match "--permission-mode\\s+bypassPermissions"}|Select-Object ProcessId,Name|ConvertTo-Json -Compress';
        const processResult = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
          { windowsHide: true, timeout: 15000, encoding: 'utf8' });
        const processes = JSON.parse(processResult.stdout || 'null');
        assert.ok(processes, 'the running Claude process has --permission-mode bypassPermissions');
        evidence.claudeProcesses = Array.isArray(processes) ? processes : [processes];
      }
      if (harness === 'agy') {
        assert.equal(pane.agent, 'agy');
        const info = unwrap(await command(['pane', 'process-info', '--pane', result.paneId]));
        const shellPid = Number((info.process_info ?? info).shell_pid);
        assert.ok(Number.isInteger(shellPid) && shellPid > 0);
        const script = `$all=@(Get-CimInstance Win32_Process);$ids=@(${shellPid});` +
          'for($i=0;$i -lt 6;$i++){$next=@($all|Where-Object {$_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids}|Select-Object -ExpandProperty ProcessId);if(!$next.Count){break};$ids+=$next};' +
          '$all|Where-Object {$_.ProcessId -in $ids -and $_.Name -eq "agy.exe"}|Select-Object ProcessId,ParentProcessId,ExecutablePath|ConvertTo-Json -Compress';
        const output = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
          { windowsHide: true, timeout: 15000, encoding: 'utf8' });
        const processes = [JSON.parse(output.stdout || '[]')].flat();
        const wrapper = processes.find(p => /\\agy-codex-colors\\bin\\agy\.exe$/i.test(p.ExecutablePath));
        assert.ok(wrapper, 'Herdr started the locally configured CLI wrapper');
        const real = processes.find(p => p.ParentProcessId === wrapper.ProcessId
          && p.ExecutablePath.toLowerCase() === path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe').toLowerCase());
        assert.ok(real, 'the wrapper started the installed Antigravity CLI');
        await wait(`document.getElementById('new-session-status').textContent.includes('agy (Antigravity CLI) 已就绪')`, 'agy readiness shown');
        evidence.agyProcesses = [wrapper, real];
      }
      evidence.created.push({ harness, phase: settled.phase, paneId: result.paneId, cwd: pane.cwd });
      console.log(`PASS live ${harness} creation: ${result.paneId}`);
      await wait(`!document.getElementById('new-session-again').hidden`, 'creation settled in UI');
      if (harness === 'terminal') {
        await tap('#new-session-again');
        await wait(`!document.getElementById('new-session-submit').disabled`);
      }
    }
  }
  await tap('#new-session-close');
  if (!agyOnly) {
  const nativeCard = live ? view.agents.find(c => !c.remote && c.harness === 'codex' && c.title.includes('herdr 与 orca'))
    : view.agents.find(c => c.harness === 'codex');
  assert.ok(nativeCard);
  await tap(`[data-pane="${nativeCard.paneId}"]`);
  await wait(`document.getElementById('term').textContent.includes('GPT-6.1-Sol')`, 'native model label');
  assert.equal(await evaluate(`!!document.getElementById('desktop-status')`), false);
  const label = await evaluate(`document.getElementById('term').textContent.match(/GPT-[^\\n·]+/)?.[0].trim()`);
  assert.ok(label);
  const color = await evaluate(`Array.from(document.querySelectorAll('#term span')).find(e=>e.textContent.includes('GPT-6.1-Sol'))?.style.color`);
  assert.ok(color, 'native model colors are retained');
  evidence.nativeStatus = { label, color, duplicateFooter: false };
  if (!live) {
    fixture.mock.setPaneText('TEST next model\n\n› \x1b[2mAsk Codex to do anything\x1b[0m\n\n' +
      '  \x1b[36mGPT-6-Astra medium\x1b[0m · Standard · X:\\projects\\debug+dev · never\n  ? for shortcuts');
    await wait(`document.getElementById('term').textContent.includes('GPT-6-Astra medium')`, 'native model update');
    assert.equal(await evaluate(`document.getElementById('pane-view').textContent.includes('GPT-6.1-Sol')`), false);
    assert.equal(await evaluate(`document.getElementById('terminal-context').textContent.includes('输入状态未识别')`), false);
    evidence.nativeStatus.oldModelRemoved = true;
  }
  for (const [width, height] of [[320, 568], [393, 852], [390, 420]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, mobile: true, deviceScaleFactor: 1 });
    await wait(`innerWidth===${width} && Math.abs(document.body.getBoundingClientRect().height-${height})<2`, 'viewport layout settled');
    const layout = await evaluate(`({overflow:document.documentElement.scrollWidth>innerWidth,
      bottom:document.getElementById('composer').getBoundingClientRect().bottom,
      terminalHeight:document.getElementById('term-wrap').getBoundingClientRect().height})`);
    assert.equal(layout.overflow, false);
    assert.ok(layout.bottom <= height + 1 && layout.terminalHeight >= 50, JSON.stringify(layout));
  }
  await page.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, mobile: true, deviceScaleFactor: 1 });
  await capture('native-status');
  }
  assert.deepEqual(await evaluate('window.__errors'), []);
  evidence.pass = true;
} catch (error) {
  evidence.pass = false; evidence.error = error.message;
  if (browser) {
    const shot = await browser.page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }).catch(() => null);
    if (shot) fs.writeFileSync(`probe/evidence/session-create-${live ? 'live' : 'fixture'}-failure.png`, Buffer.from(shot.data, 'base64'));
  }
  throw error;
} finally {
  if (browser) await browser.close();
  for (const [paneId, terminalId] of owned) {
    const got = unwrap(await command(['pane', 'get', paneId])), pane = got.pane ?? got;
    assert.equal(pane.terminal_id, terminalId, 'cleanup owns this exact terminal');
    assert.match(pane.tab_id, /^w[0-9A-Z]+:t/);
    await command(['pane', 'close', paneId]);
  }
  if (live && initial) {
    const final = unwrap(await command(['api', 'snapshot']));
    evidence.focusPreserved = ['focused_workspace_id', 'focused_tab_id', 'focused_pane_id'].every(key => initial[key] === final[key]);
    evidence.removedOriginalPanes = initial.panes.filter(p => !final.panes.some(q => q.terminal_id === p.terminal_id)).map(p => p.pane_id);
  }
  if (fixture) await fixture.stop();
  fs.writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
}
