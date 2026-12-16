// Behaviour test for the reconnect contract: with the page open, stop the web
// service, then start it again and check the UI. Uses the throwaway Edge profile.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Browser, killBrowser, removeProfile, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVICE = path.join(ROOT, 'scripts', 'panel-service.mjs');
const token = fs.readFileSync(path.join(ROOT, 'runtime', 'token.txt'), 'utf8').trim();

// Progress log lives in the temp dir and never records pane titles or terminal
// text; it is deleted when the run succeeds.
const LOG = path.join(os.tmpdir(), `herdr-panel-reconnect-${process.pid}.log`);
function log(line) {
  fs.appendFileSync(LOG, `${line}\n`);
  process.stdout.write(`${line}\n`);
}

const service = (action) =>
  execFileSync(process.execPath, [SERVICE, action], { cwd: ROOT, encoding: 'utf8' }).trim();

const snapshot = (browser) =>
  browser.eval(`(() => ({
    banner: document.getElementById('banner').hidden ? null : document.getElementById('banner-text').textContent,
    cards: document.querySelectorAll('.card').length,
    listHidden: document.getElementById('list-view').hidden,
    paneHidden: document.getElementById('pane-view').hidden,
    termLength: document.getElementById('term').textContent.length,
    paneToken: document.getElementById('pane-sub').textContent.split(' · ').pop(),
  }))()`);

const failures = [];
const check = (name, condition, detail = '') => {
  log(`${condition ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!condition) failures.push(name);
};

const browser = new Browser();
try {
  log('launching browser');
  await browser.launch();
  log(`browser ready on ${browser.url}`);
  const signedIn = await browser.ensureSignedIn(token);
  log(`signed in: ${signedIn}`);
  if (!signedIn) throw new Error('could not reach the agent list in the browser');

  // Open a pane so both the list and the terminal view are in play.
  const opened = await browser.eval(
    `(async () => {
      const card = document.querySelector('.card');
      if (!card) return null;
      card.click();
      await new Promise((r) => setTimeout(r, 2500));
      return document.querySelectorAll('.card.selected').length;
    })()`,
  );
  if (opened === null) throw new Error('no agent card rendered; cannot test reconnect');
  const connected = await snapshot(browser);
  log(`before outage: ${JSON.stringify({ ...connected, paneToken: undefined })}`);
  check('connected: banner hidden', connected.banner === null);
  check('connected: content rendered', connected.termLength > 0 && connected.cards > 0);

  // --- outage ---------------------------------------------------------------
  log(service('stop'));
  await sleep(6000);
  const offline = await snapshot(browser);
  log(`during outage: ${JSON.stringify({ ...offline, paneToken: undefined })}`);
  check('offline: banner visible', offline.banner !== null, `banner=${offline.banner}`);
  check(
    'offline: banner says reconnecting',
    /正在重连|无法连接/.test(offline.banner ?? ''),
    `banner=${offline.banner}`,
  );
  check('offline: pane content preserved', offline.termLength >= connected.termLength - 5);
  check('offline: still in the pane view', offline.paneHidden === false);

  // --- recovery -------------------------------------------------------------
  log(service('start'));
  await sleep(9000);
  const recovered = await snapshot(browser);
  log(`after recovery: ${
    JSON.stringify({ ...recovered, paneToken: undefined })
  }`);
  check('recovered: banner hidden again', recovered.banner === null, `banner=${recovered.banner}`);
  check('recovered: pane still shows the same pane', recovered.paneToken === connected.paneToken);
  check('recovered: content not cleared', recovered.termLength > 0);

  // Back to the list: the agent list must be there again.
  const list = await browser.eval(
    `(async () => {
      document.getElementById('back').click();
      await new Promise((r) => setTimeout(r, 800));
      return { cards: document.querySelectorAll('.card').length, summary: document.getElementById('summary').textContent };
    })()`,
  );
  log(`list after recovery: ${JSON.stringify(list)}`);
  check('recovered: agent list repopulated', list.cards > 0, `cards=${list.cards}`);
} catch (err) {
  log(`probe failed: ${err.message}`);
  failures.push(err.message);
} finally {
  browser.close();
  await sleep(500);
  await killBrowser();
  await sleep(1500);
  await removeProfile();
  try {
    log(service('status').split('\n')[0]);
  } catch {
    /* ignore */
  }
}

log(failures.length ? `FAILED: ${failures.join('; ')}` : 'all reconnect checks passed');
process.exitCode = failures.length ? 1 : 0;
if (!failures.length) {
  try {
    fs.rmSync(LOG, { force: true });
  } catch {
    /* nothing to clean */
  }
}
