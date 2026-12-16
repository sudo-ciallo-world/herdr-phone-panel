import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { answerFixture } from '../test/answer-fixture.mjs';
import { startTestPanel } from '../test/helpers.mjs';
import { waitForAsync, sleep, focusState } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';
import { loadConfig } from '../src/config.mjs';

const live = process.argv.includes('--live');
const history = live ? null : await answerFixture();
const savedEnv = { CODEX_HOME: process.env.CODEX_HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
if (history) {
  process.env.CODEX_HOME = path.join(history.home, '.codex');
  process.env.CLAUDE_CONFIG_DIR = path.join(history.home, '.claude');
}
const fixture = live ? null : await startTestPanel({ label: 'history-markdown-browser' });
const config = live ? loadConfig() : fixture.config;
const base = live ? `http://127.0.0.1:${config.port}` : fixture.base;
const publicBase = live ? config.publicUrl || base : base;
const record = (agent, role, content) => agent === 'claude'
  ? { type: role, message: { role, content, stop_reason: role === 'assistant' ? 'end_turn' : undefined } }
  : { type: 'response_item', payload: { type: 'message', role, content, phase: role === 'assistant' ? 'final_answer' : undefined } };
const table = '## TEST comparison\n\n| 说法 | 结论 | 备注 |\n|---|---|---|\n'
  + Array.from({ length: 1350 }, (_, n) => `| TEST row ${n} 中文 | **已修复** | TEST column three ${'content '.repeat(8)} |`).join('\n');
const safe = '## TEST formatted answer\n\n| 说法 | 结论 |\n|---|---|\n| Herdr 仍在跑旧程序 | **已检查** |\n'
  + '| Session Graph 没变化也每 4 秒上传一次 | 对，**现在已修** |\n\n'
  + '```markdown\n| TEST code | not a table |\n```\n\n- TEST list item\n\n'
  + '<img src="https://example.invalid/PRIVATE_IMAGE" onerror="window.__unsafe=1">\n'
  + '<script>window.__unsafe=2</script>\n\n'
  + '[TEST unsafe](javascript:window.__unsafe=3)\n\n![TEST image alt](https://example.invalid/PRIVATE_IMAGE)';
if (fixture) {
  for (const [agent, id] of [['claude', 'w1:p2'], ['codex', 'w1:p1']]) {
    const pane = fixture.mock.snapshot.panes.find(p => p.pane_id === id);
    pane.agent_session = history.panes[agent].agent_session;
    pane.cwd = history.panes[agent].cwd;
    await fs.writeFile(history.files[agent], [
      record(agent, 'user', 'TEST question **keep literal**'),
      record(agent, 'assistant', table),
      record(agent, 'assistant', safe),
      agent === 'claude' ? record(agent, 'user', [{ type: 'tool_result', content: 'PRIVATE_TOOL' }])
        : { type: 'response_item', payload: { type: 'function_call_output', output: 'PRIVATE_TOOL' } },
    ].map(value => JSON.stringify(value)).join('\n') + '\n');
  }
  fixture.mock.setPaneText('TEST native viewport\n| TEST native table | normal |\n');
}
let browser;
const evidence = { pass: false, live, screenshots: [], cases: [] };
try {
  try { assert.equal((await fetch('http://127.0.0.1:9222/json/version')).status, 200); }
  catch {
    const launch = spawnSync('C:/Python314/python.exe',
      ['C:/Users/user/.codex/mcp-launchers/start-debug-browser.py'],
      { windowsHide: true, timeout: 60000, encoding: 'utf8' });
    assert.equal(launch.status, 0, launch.stderr || launch.stdout);
  }
  const before = live ? await focusState() : null;
  const login = await fetch(`${base}/api/login`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: config.token || (await fs.readFile(config.tokenFile, 'utf8')).trim() }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  for (const asset of ['app.js', 'history-markdown.js', 'phone-ui.css', 'vendor/marked.js', 'vendor/purify.js']) {
    const response = await fetch(new URL(asset, publicBase.endsWith('/') ? publicBase : `${publicBase}/`), { headers: { cookie } });
    assert.equal(response.status, 200);
    const hash = bytes => createHash('sha256').update(bytes).digest('hex');
    assert.equal(hash(Buffer.from(await response.arrayBuffer())), hash(await fs.readFile(`public/${asset}`)));
  }
  browser = await mobilePage(publicBase, cookie, { timeoutMs: 20000 });
  const { page } = browser;
  const evaluate = async expression => {
    const result = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const wait = (expression, label) => waitForAsync(() => evaluate(expression), 16000, label, 70);
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const swipe = async (dx, dy) => {
    const point = await evaluate(`(() => {const r=document.getElementById('term-wrap').getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x + dx, y: point.y + dy }] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const screenshot = async name => {
    await fs.mkdir('probe/evidence', { recursive: true });
    const image = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = `probe/evidence/history-markdown-${live ? 'live-' : ''}${name}.png`;
    await fs.writeFile(file, Buffer.from(image.data, 'base64'));
    evidence.screenshots.push(file);
  };
  await wait(`document.querySelector('[data-pane]')`, 'Agent list');
  const targets = live
    ? (await (await fetch(`${base}/api/session`, { headers: { cookie } })).json()).view.agents
      .filter(card => !card.remote && card.harness === 'claude' && card.terminalId && !card.isSeparator)
      .sort((a, b) => Number(b.paneId === 'w8:pMQ') - Number(a.paneId === 'w8:pMQ')).slice(0, 1)
      .map(card => [card.harness, card.paneId])
    : [['claude', 'w1:p2'], ['codex', 'w1:p1']];
  assert.ok(targets.length, 'a Claude history to verify');
  evidence.agents = targets.map(([harness, paneId]) => ({ harness, paneId }));
  for (const [agent, id] of targets) {
    await evaluate(`document.querySelector('[data-pane=${JSON.stringify(id)}]').click()`);
    await wait(`!document.getElementById('term').textContent.includes('正在加载输出')`, 'current viewport');
    console.log(`${agent}: current viewport loaded`);
    await evaluate(`document.getElementById('input').value='TEST draft preserved, never submitted';
      document.getElementById('input').dispatchEvent(new Event('input'));
      document.getElementById('term-wrap').scrollTop=0`);
    const native = live ? await (await fetch(`${base}/api/panes/${encodeURIComponent(id)}/read?source=visible&ansi=1`,
      { headers: { cookie } })).json() : null;
    if (agent === 'claude' && !native?.scroll?.max_offset_from_bottom) await swipe(0, 95);
    else await evaluate(`document.getElementById('output-mode').click()`);
    await wait(`document.querySelector('.history-page')
      &&document.getElementById('more-lines').textContent!=='正在加载…'`, `${agent} history loaded`);
    // A live session may have newer replies after the table in the user's screenshot.
    for (let n = 0; live && n < 8; n++) {
      if (await evaluate(`!!document.querySelector('.history-markdown table')`)) break;
      const cursor = await evaluate(`document.querySelector('.history-page').dataset.historyCursor`);
      await evaluate(`document.getElementById('more-lines').click()`);
      await wait(`document.querySelector('.history-page').dataset.historyCursor!==${JSON.stringify(cursor)}
        &&document.getElementById('more-lines').textContent!=='正在加载…'`, 'older original table');
    }
    await wait(`document.querySelector('.history-markdown table')`, `${agent} touch-to-history table`);
    console.log(`${agent}: history table rendered`);
    assert.equal(await evaluate(`document.getElementById('output-mode').textContent`), '历史输出');
    if (!live) {
      assert.ok(await evaluate(`document.querySelectorAll('.history-markdown h2').length>0
        &&document.querySelectorAll('.history-markdown strong').length>0`));
      assert.equal(await evaluate(`document.getElementById('term').textContent.includes('PRIVATE_TOOL')`), false);
      assert.equal(await evaluate(`!!document.querySelector('.history-markdown img,.history-markdown script,.history-markdown [onerror],.history-markdown a[href^="javascript:"]')||!!window.__unsafe`), false);
      assert.ok(await evaluate(`document.querySelector('.history-markdown pre code').textContent.includes('not a table')`));
    }
    await evaluate(`document.getElementById('term-wrap').scrollTop=document.querySelector('.history-table-scroll').offsetTop`);
    for (const [width, height] of [[393, 852], [320, 568], [1280, 800]]) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      await sleep(100);
      const layout = await evaluate(`(() => {
        const w=document.getElementById('term-wrap'),t=document.querySelector('.history-markdown table');
        return {width:innerWidth,doc:document.documentElement.scrollWidth,
          noOverlap:w.getBoundingClientRect().bottom<=document.getElementById('composer').getBoundingClientRect().top,
          height:w.clientHeight,columns:t.rows[0].cells.length};})()`);
      assert.ok(layout.doc <= layout.width && layout.noOverlap && layout.height > 60 && layout.columns >= 2, JSON.stringify(layout));
      await screenshot(`${agent}-${width}x${height}`);
    }
    await page.send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 1, mobile: true });
    await sleep(180);
    const horizontal = await evaluate(`(() => {
      const scroll=[...document.querySelectorAll('.history-table-scroll')].find(e=>e.scrollWidth>e.clientWidth+60);
      if(!scroll)return null;
      const w=document.getElementById('term-wrap');
      w.scrollTop+=scroll.getBoundingClientRect().top-w.getBoundingClientRect().top-20;
      scroll.scrollLeft=0;window.__tableScroll=scroll;
      const r=scroll.getBoundingClientRect(),frame=w.getBoundingClientRect();
      return {x:Math.min(r.right-20,frame.right-20),y:Math.max(r.top+20,frame.top+20)};
    })()`);
    if (horizontal) {
      await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      assert.equal(await evaluate(`window.__tableScroll.contains(document.elementFromPoint(${horizontal.x},${horizontal.y}))`),
        true, 'touch begins on the visible table after viewport reflow');
      await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [horizontal] });
      for (const dx of [30, 60, 100, 140]) {
        await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: horizontal.x - dx, y: horizontal.y }] });
        await sleep(30);
      }
      await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(120);
      console.log(`${agent}: horizontal touch`, await evaluate(`(() => {
        const e=window.__tableScroll,w=document.getElementById('term-wrap');
        return {left:e.scrollLeft,width:e.clientWidth,total:e.scrollWidth,connected:e.isConnected,
          rootLeft:w.scrollLeft,selected:!window.getSelection().isCollapsed};})()`));
      await wait(`window.__tableScroll.scrollLeft>20`, 'horizontal table touch scroll');
      evidence.cases.push(`${agent}: real touch scroll exposes right-hand table columns`);
    }
    // Copy a single rendered cell, then type without clearing selection or moving focus.
    await evaluate(`(() => {
      window.__copied=[];Object.defineProperty(navigator,'clipboard',{configurable:true,
        value:{writeText:async text=>window.__copied.push(text)}});
      const range=document.createRange();range.selectNodeContents(document.querySelector('.history-markdown td'));
      window.__cell=range.toString();window.getSelection().removeAllRanges();window.getSelection().addRange(range);
    })()`);
    await wait(`!document.getElementById('selection-tools').hidden`, 'copy table cell');
    await evaluate(`document.getElementById('selection-copy').click()`);
    await wait(`window.__copied.at(-1)===window.__cell`, 'table copied exactly');
    await evaluate(`document.getElementById('selection-dismiss').click()`);
    const input = await evaluate(`(() => {const r=document.getElementById('input').getBoundingClientRect();return {x:r.x+20,y:r.y+15};})()`);
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [input] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.send('Input.insertText', { text: ' TEST typed' });
    assert.equal(await evaluate(`document.activeElement.id`), 'input');
    assert.ok(await evaluate(`document.getElementById('input').value.includes('TEST typed')`));
    // Remove only this isolated browser's selection/focus, not the desktop's.
    await evaluate(`document.getElementById('input').blur();window.getSelection().removeAllRanges()`);
    if (!live) {
      let loaded = 0;
      for (let n = 0; n < 12; n++) {
        if (await evaluate(`document.getElementById('term').textContent.includes('TEST row 0')`)) break;
        const cursor = await evaluate(`document.querySelector('.history-page').dataset.historyCursor`);
        await evaluate(`document.getElementById('more-lines').click()`);
        await wait(`document.querySelector('.history-page').dataset.historyCursor!==${JSON.stringify(cursor)}
          &&document.getElementById('more-lines').textContent!=='正在加载…'`, `table page ${n}`);
        assert.ok(await evaluate(`document.querySelectorAll('.history-page').length<=6`));
        assert.ok(await evaluate(`(() => {
          const tables=[...document.querySelectorAll('.history-markdown table')];
          return tables.length>0&&tables.every(t=>t.tHead&&t.rows[0].cells.length>=2
            &&t.querySelector('th').textContent==='说法');})()`));
        loaded++;
      }
      assert.ok(loaded > 0);
      assert.equal(await evaluate(`document.querySelectorAll('.history-page').length`), 6);
      assert.ok(await evaluate(`document.getElementById('term').textContent.includes('TEST row 0')`));
      assert.equal(await evaluate(`document.getElementById('term').textContent.includes('TEST row 1349')`), false);
      await evaluate(`document.getElementById('term-wrap').scrollTop=document.getElementById('term-wrap').scrollHeight`);
      await wait(`!document.getElementById('term').textContent.includes('TEST row 0')`, 'discarded table page reloads forward');
      evidence.cases.push(`${agent}: tables across >1000 rows, six-page window and forward reload`);
    }
    await evaluate(`document.getElementById('terminal-latest').click()`);
    await wait(`!document.querySelector('.history-page')`, 'return to current viewport');
    assert.ok(await evaluate(`document.getElementById('input').value.includes('TEST typed')`));
    await evaluate(`document.getElementById('back').click()`);
    evidence.cases.push(`${agent}: current/history table, responsive layout, cell copy, touch typing, latest, retained draft`);
  }
  assert.deepEqual(await evaluate('window.__errors'), []);
  assert.deepEqual(await evaluate('window.__writes'), []);
  if (fixture) {
    for (const method of ['pane.send_text', 'pane.send_keys', 'pane.send_input', 'pane.scroll']) {
      assert.equal(fixture.mock.callsTo(method).length, 0, method);
    }
  } else assert.deepEqual(await focusState(), before);
  evidence.pass = true;
  evidence.servedAssetsMatch = true;
  evidence.noTerminalWrites = true;
  await fs.mkdir('probe/evidence', { recursive: true });
  await fs.writeFile(`probe/evidence/history-markdown-${live ? 'live' : 'browser'}.json`, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence));
} finally {
  await browser?.close();
  await fixture?.stop();
  await history?.close();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
