// README screenshots: real panel UI on top of the mock Herdr pipe, invented sessions only.
// Usage: node probe/readme-screenshots.mjs [en|zh]   (uses the already running CDP browser, background context)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestPanel } from '../test/helpers.mjs';
import { waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';

const LANG = process.argv[2] === 'zh' ? 'zh' : 'en';
const OUT = `docs/images/${LANG}`;
const e = '\x1b[';
const c = (code, text) => `${e}${code}m${text}${e}0m`;

const SESSIONS = [
  // workspace, tab, agent, status, title, spawnedBy
  ['web-shop', 'claude', 'working', 'Add Apple Pay to the checkout page'],
  ['web-shop', 'codex', 'working', 'Write checkout integration tests', 'term_1'],
  ['web-shop', 'codex', 'blocked', 'Migrate orders table to Postgres 17'],
  ['web-shop', 'claude', 'done', 'Fix cart total rounding bug'],
  ['blog', 'pi', 'idle', 'Draft: release notes for v2.4'],
  ['blog', 'claude', 'idle', 'Compress hero images'],
  ['homelab', 'codex', 'working', 'Rotate backup disks and verify snapshots'],
  ['homelab', 'claude', 'done', 'Update reverse proxy config'],
];

const TERMINAL = [
  '',
  `${c('1', '> Add Apple Pay to the checkout page')}`,
  '',
  `${c('38;2;215;119;87', '●')} I'll look at the current payment form first.`,
  '',
  `${c('38;2;78;186;101', '●')} ${c('1', 'Read')}(src/checkout/PaymentForm.tsx)`,
  `  ⎿  Read ${c('1', '148')} lines`,
  '',
  `${c('38;2;78;186;101', '●')} ${c('1', 'Update')}(src/checkout/PaymentForm.tsx)`,
  `  ⎿  Added ${c('1', '4')} lines, removed ${c('1', '1')} line`,
  `     ${c('48;2;92;33;41', '31 - <CardForm onPay={pay} /> ')}`,
  `     ${c('48;2;30;74;40', '31 + {applePayReady && (      ')}`,
  `     ${c('48;2;30;74;40', '32 +   <ApplePay onPay={pay}/>')}`,
  `     ${c('48;2;30;74;40', '33 + )}                       ')}`,
  `     ${c('48;2;30;74;40', '34 + <CardForm onPay={pay} /> ')}`,
  '',
  `${c('38;2;78;186;101', '●')} ${c('1', 'Bash')}(npm test -- checkout)`,
  `  ⎿  ${c('32', '✓ 23 passed')} (4.1s)`,
  '',
  `${c('38;2;215;119;87', '●')} Apple Pay now shows on supported`,
  '  devices. Cards still work as before.',
  '',
  `  Next: test it on a real iPhone, or`,
  '  should I hide it behind a flag?',
  '',
  c('38;2;136;136;136', '─'.repeat(44)),
  '>',
  c('38;2;136;136;136', '─'.repeat(44)),
  `  ${c('38;2;215;119;87', 'Opus 5.6')} ${c('2', '· web-shop · main')}`,
].join('\n');

// Sidebar rows as in a normal Herdr config: agent + workspace, then the session title.
const COLORS = { claude: '#D97757', codex: '#10A37F', pi: '#a6e3a1' };
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-readme-'));
const herdrConfigPath = path.join(configDir, 'config.toml');
fs.writeFileSync(herdrConfigPath, ['[ui.sidebar.agents.rows_by_agent]', ...Object.entries(COLORS).map(([agent, fg]) =>
  `${agent} = [["state_icon", { token = "agent", fg = "${fg}", bold = true, dim = false }, { token = "workspace", fg = "#89b4fa", bold = false, dim = false }], [{ token = "pane", fg = "#f9e2af", bold = false, dim = false }]]`)].join('\n'));

const f = await startTestPanel({ label: 'readme-shots', language: LANG, herdrConfigPath });
const snap = f.mock.snapshot;
const names = [...new Set(SESSIONS.map((s) => s[0]))];
const workspace = (label) => `w${names.indexOf(label) + 1}`;
const panes = SESSIONS.map(([label, agent, status, title, parent], i) => {
  const n = SESSIONS.slice(0, i).filter((s) => s[0] === label).length + 1, w = workspace(label);
  return { pane_id: `${w}:p${n}`, terminal_id: `term_${i + 1}`, workspace_id: w, tab_id: `${w}:t${n}`, focused: i === 0,
    agent, agent_status: status, terminal_title: title, terminal_title_stripped: title, revision: i + 1,
    cwd: `/home/me/${label}`, tokens: parent ? { spawned_by: parent } : {} };
});
Object.assign(snap, {
  focused_workspace_id: 'w1', focused_tab_id: 'w1:t1', focused_pane_id: 'w1:p1',
  workspaces: names.map((label, i) => ({ workspace_id: `w${i + 1}`, number: i + 1, label, focused: i === 0,
    pane_count: panes.filter((p) => p.workspace_id === `w${i + 1}`).length,
    tab_count: panes.filter((p) => p.workspace_id === `w${i + 1}`).length, active_tab_id: `w${i + 1}:t1`, agent_status: 'working' })),
  tabs: panes.map((p) => ({ tab_id: p.tab_id, workspace_id: p.workspace_id, number: Number(p.tab_id.split('t').pop()),
    label: p.tab_id.split('t').pop(), focused: p.focused, pane_count: 1, agent_status: p.agent_status })),
  panes, agents: panes.map((p) => ({ ...p })),
});
f.mock.setPaneText(TERMINAL);

let browser;
try {
  browser = await mobilePage(f.base, (await f.login()).cookie);
  const { page } = browser;
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  const evaluate = async (expression) => (await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
  const shot = async (name) => {
    const image = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(image.data, 'base64'));
  };
  await waitForAsync(() => evaluate(`document.querySelectorAll('[data-pane]').length >= 6`), 10000, 'cards', 100);
  await evaluate(`document.getElementById('fold-toggle').click()`);
  await sleep(600);
  await shot('list');
  await evaluate(`document.querySelector('[data-pane="w1:p1"]').click()`);
  await waitForAsync(() => evaluate(`document.getElementById('pane-view').innerText.includes('Apple Pay now shows')`), 10000, 'terminal', 100);
  await sleep(800);
  await shot('terminal');
  console.log('chinese left', await evaluate(`(document.body.innerText.match(/[^\\n]*[\\u3400-\\u9fff][^\\n]*/g) ?? []).join(' | ')`));
  console.log('errors', await evaluate('JSON.stringify(window.__errors)'));
} finally {
  await browser?.close();
  await f.stop();
  fs.rmSync(configDir, { recursive: true, force: true });
}
