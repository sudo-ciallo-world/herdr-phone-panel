// End-to-end UI send check: drives the real browser UI against a throwaway
// workspace, then closes it. Real agents never receive input.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { HerdrPipe } from '../src/herdr-pipe.mjs';
import { Browser, killBrowser, removeProfile, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const token = fs.readFileSync(path.join(ROOT, 'runtime', 'token.txt'), 'utf8').trim();
const pipe = new HerdrPipe({
  pipePath: loadConfig().herdrPipe,
  timeoutMs: 8000,
  extraMethods: ['workspace.create', 'workspace.close'],
});

const LOG = path.join(os.tmpdir(), `herdr-panel-browser-send-${process.pid}.log`);
const log = (line) => {
  fs.appendFileSync(LOG, `${line}\n`);
  console.log(line);
};

const LABEL = 'phone-panel-ui-test';
const NONCE = `UI-SEND-${Date.now().toString(36)}`;
const failures = [];
const check = (name, condition, detail = '') => {
  log(`${condition ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!condition) failures.push(name);
};

let workspaceId = null;
const browser = new Browser();
try {
  const created = await pipe.call('workspace.create', { label: LABEL, cwd: ROOT, focus: false });
  workspaceId = created.workspace?.workspace_id ?? created.workspace_id;
  log(`created throwaway workspace ${workspaceId} (${LABEL})`);

  await browser.launch();
  if (!(await browser.ensureSignedIn(token))) throw new Error('could not reach the agent list');

  const card = await browser.eval(`(async () => {
    document.getElementById('show-shells').checked = true;
    document.getElementById('show-shells').dispatchEvent(new Event('change'));
    await new Promise((r) => setTimeout(r, 400));
    const found = [...document.querySelectorAll('.card')].find((c) => c.querySelector('.ws').textContent.includes(${JSON.stringify(
      LABEL,
    )}));
    return found ? { pane: found.dataset.pane, ws: found.querySelector('.ws').textContent } : null;
  })()`);
  log(`throwaway pane in the UI: ${JSON.stringify(card)}`);  if (!card) throw new Error('throwaway pane is not listed in the UI');

  const opened = await browser.eval(`(async () => {
    const node = [...document.querySelectorAll('.card')].find((c) => c.dataset.pane === ${JSON.stringify(card.pane)});
    node.click();
    await new Promise((r) => setTimeout(r, 2500));
    return {
      title: document.getElementById('pane-title').textContent,
      note: document.getElementById('term-note').textContent,
      term: document.getElementById('term').textContent.slice(-200),
    };
  })()`);
  log(`pane view: ${JSON.stringify(opened)}`);
  check('throwaway pane opens in the UI', opened.title.length > 0);

  const sent = await browser.eval(`(async () => {
    const input = document.getElementById('input');
    input.value = ${JSON.stringify(`echo ${NONCE}`)};
    input.dispatchEvent(new Event('input'));
    document.getElementById('send').click();
    await new Promise((r) => setTimeout(r, 2500));
    const typed = document.getElementById('term').textContent;
    const enter = [...document.querySelectorAll('.keys button')].find((b) => b.dataset.key === 'enter');
    enter.click();
    await new Promise((r) => setTimeout(r, 2500));
    return { typed, after: document.getElementById('term').textContent.slice(-400), note: document.getElementById('term-note').textContent };
  })()`);
  const occurrences = (sent.after.match(new RegExp(NONCE, 'g')) ?? []).length;
  log(`terminal tail length after send: ${sent.after.length}`);
  check('composer types into the pane (visible before Enter)', sent.typed.includes(NONCE));
  check('Enter button submits it (echo output appears)', occurrences >= 2, `occurrences=${occurrences}`);
  check('no send error shown', !sent.note.includes('发送失败'), sent.note.slice(0, 120));

  // --- slash palette -------------------------------------------------------
  const palette = await browser.eval(`(async () => {
    const input = document.getElementById('input');
    input.value = '/';
    input.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 250));
    const items = [...document.querySelectorAll('#slash-list .palette-item .cmd')].map((n) => n.textContent);
    const visible = !document.getElementById('slash-palette').hidden;
    const first = document.querySelector('#slash-list .palette-item');
    if (first) first.click();
    await new Promise((r) => setTimeout(r, 200));
    return {
      visible,
      itemCount: items.length,
      items: items.slice(0, 5),
      filled: input.value,
      hiddenAfterPick: document.getElementById('slash-palette').hidden,
    };
  })()`);
  log(`slash palette: ${JSON.stringify(palette)}`);
  check('typing / opens the command palette', palette.visible && palette.itemCount >= 3, `items=${palette.itemCount}`);
  check('palette lists /resume', palette.items.includes('/resume'), palette.items.join(' '));
  check('picking a command fills the composer', palette.filled === '/resume' && palette.hiddenAfterPick === true, palette.filled);

  // --- composer history ---------------------------------------------------
  const history = await browser.eval(`(async () => {
    const input = document.getElementById('input');
    input.value = '';
    input.dispatchEvent(new Event('input'));
    document.getElementById('hist-prev').click();
    await new Promise((r) => setTimeout(r, 200));
    const recalled = input.value;
    document.getElementById('hist-next').click();
    await new Promise((r) => setTimeout(r, 200));
    const cleared = input.value;
    // The pane-arrow key must NOT touch the composer.
    input.value = 'composer-keeps-this';
    input.dispatchEvent(new Event('input'));
    const upKey = [...document.querySelectorAll('.keys button')].find((b) => b.dataset.key === 'up');
    upKey.click();
    await new Promise((r) => setTimeout(r, 800));
    const afterPaneArrow = input.value;
    const term = document.getElementById('term').textContent;
    input.value = '';
    input.dispatchEvent(new Event('input'));
    return { recalled, cleared, afterPaneArrow, paneShowsPrompt: term.includes('composer-keeps-this') === false };
  })()`);
  log(`composer history: ${JSON.stringify(history)}`);
  check(
    'up arrow recalls the last sent message into the composer',
    history.recalled === `echo ${NONCE}`,
    history.recalled,
  );
  check('down arrow clears the recalled line', history.cleared === '');
  check('the pane-arrow button never writes into the composer', history.afterPaneArrow === 'composer-keeps-this', history.afterPaneArrow);

  // --- backspace key ------------------------------------------------------
  const backspace = await browser.eval(`(async () => {
    const input = document.getElementById('input');
    input.value = 'abcd';
    input.dispatchEvent(new Event('input'));
    document.getElementById('send').click();
    await new Promise((r) => setTimeout(r, 1800));
    const before = document.getElementById('term').textContent.slice(-120);
    const erase = [...document.querySelectorAll('.keys button')].find((b) => b.dataset.key === 'backspace');
    erase.click();
    await new Promise((r) => setTimeout(r, 1800));
    return { before, after: document.getElementById('term').textContent.slice(-120) };
  })()`);
  log(`backspace tail: ${JSON.stringify(backspace.after.slice(-60))}`);
  check('backspace key erases a character in the pane', backspace.before.includes('abcd') && !backspace.after.includes('abcd') && backspace.after.includes('abc'), backspace.after.slice(-40));
} catch (err) {
  log(`probe failed: ${err.message}`);
  failures.push(err.message);
} finally {
  if (workspaceId) {
    try {
      await pipe.call('workspace.close', { workspace_id: workspaceId });
      log(`closed ${workspaceId}`);
    } catch (err) {
      log(`close failed: ${err.message}`);
    }
  }
  browser.close();
  await sleep(400);
  await killBrowser();
  await sleep(1200);
  await removeProfile();
}

log(failures.length ? `FAILED: ${failures.join('; ')}` : 'all UI send checks passed');
process.exitCode = failures.length ? 1 : 0;
if (!failures.length) {
  try {
    fs.rmSync(LOG, { force: true });
  } catch {
    /* nothing to clean */
  }
}
