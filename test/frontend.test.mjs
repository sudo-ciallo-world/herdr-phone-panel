// Static consistency checks for the frontend bundle: every element the script
// looks up must exist, and the mobile layout rules that the acceptance criteria
// depend on must stay in place.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PUBLIC_DIR } from '../src/config.mjs';

const read = (name) => fs.readFileSync(path.join(PUBLIC_DIR, name), 'utf8');
const indexHtml = read('index.html');
const appJs = read('app.js');
const css = read('phone-ui.css');
const loginHtml = read('login.html');

test('idle markers are hollow in both the list and pane header', () => {
  assert.match(css, /\.state-dot\.status-idle\s*\{[^}]*border:\s*1\.5px solid currentColor;[^}]*background:\s*transparent;/);
  assert.match(appJs, /el\.paneDot\.className = `dot state-dot \$\{statusClass\(status\)\}`/);
  assert.doesNotMatch(appJs, /el\.paneDot\.style\.background\s*=/);
  assert.match(appJs, /el\.paneDot\.style\.color = stateIcon\?\.fg \?\? ''/);
});

test('every element id used by app.js exists in index.html', () => {
  const ids = new Set([...indexHtml.matchAll(/id="([^"]+)"/g)].map((match) => match[1]));
  const wanted = [...appJs.matchAll(/getElementById\('([^']+)'\)/g)].map((match) => match[1]);
  assert.ok(wanted.length > 10, 'app.js looks up the panel controls');
  for (const id of wanted) assert.ok(ids.has(id), `index.html is missing #${id}`);
});

test('app.js builds DOM nodes instead of HTML strings', () => {
  for (const sink of [/\.innerHTML\s*=/, /\.outerHTML\s*=/, /insertAdjacentHTML\s*\(/, /document\.write\s*\(/, /eval\s*\(/]) {
    assert.equal(sink.test(appJs), false, `no ${sink} sink`);
  }
  assert.ok(appJs.includes('textContent'), 'text goes through textContent');
  assert.ok(appJs.includes("createElement('span')"), 'the ANSI renderer creates nodes');
  assert.ok(appJs.includes('createTextNode'), 'terminal text is inserted as text nodes');
  assert.ok(appJs.includes('replaceChildren'), 'the terminal view swaps nodes, not markup');
});

test('index.html carries the mobile-first panel structure', () => {
  assert.match(indexHtml, /name="viewport"[^>]*width=device-width/);
  for (const marker of [
    'id="back"',
    'id="composer"',
    'id="input"',
    'id="term"',
    'id="term-wrap"',
    'id="search"',
    'id="chips"',
    'id="cards"',
    'id="banner"',
    'id="keys"',
    'id="keys-help"',
    'id="card-template"',
    'id="slash-palette"',
    'id="slash-list"',
    'id="hist-prev"',
    'id="hist-next"',
    'id="output-mode"',
    'id="open-model"',
    'id="open-plan"',
    'id="image-input"',
    'id="menu-controls"',
  ]) {
    assert.ok(indexHtml.includes(marker), `index.html needs ${marker}`);
  }
});

test('only the output area scrolls, the composer stays at the bottom', () => {
  assert.match(css, /html,\s*body\s*\{[^}]*overflow:\s*hidden/s);
  assert.match(css, /\.term-wrap\s*\{[^}]*overflow-y:\s*auto/s);
  assert.match(css, /\.cards\s*\{[^}]*overflow-y:\s*auto/s);
  assert.match(css, /\.pane-view\s*\{[^}]*height:\s*100%/s);
  assert.match(css, /\.composer\s*\{[^}]*flex:\s*0 0 auto/s);
  assert.ok(css.includes('-webkit-overflow-scrolling: touch'), 'momentum scrolling on iOS');
  assert.ok(css.includes('safe-area-inset-bottom'), 'respects the phone home indicator');
});

test('referenced assets all exist', () => {
  for (const asset of ['app.js', 'card-drag.js', 'vendor/sortable.js', 'vendor/sortable.LICENSE',
    'terminal-context.js', 'terminal-statusline.js', 'terminal-selection.js',
    'history-markdown.js', 'vendor/marked.js', 'vendor/marked.LICENSE', 'vendor/purify.js', 'vendor/purify.LICENSE',
    'phone-ui.css', 'icon.svg', 'manifest.webmanifest']) {
    assert.ok(fs.existsSync(path.join(PUBLIC_DIR, asset)), `${asset} exists`);
  }
  assert.ok(indexHtml.includes('/app.js'));
  assert.ok(indexHtml.includes('/phone-ui.css'));
  assert.ok(indexHtml.includes('/manifest.webmanifest'));
});

test('card long-press sorting is wired on the existing list without disabling terminal copy', () => {
  const drag = read('card-drag.js');
  assert.match(appJs, /setupCardDrag\(/);
  assert.match(appJs, /if \(cardDrag\?\.locked \|\| cardSwipe\?\.locked\) return/);
  assert.match(appJs, /node\.dataset\.workspace = card\.workspaceId/);
  assert.match(drag, /delay:\s*420/);
  assert.match(drag, /scroll:\s*list/);
  assert.match(drag, /event\.pointerType === 'touch'/);
  assert.match(drag, /event\.oldIndex !== event\.newIndex/);
  assert.match(css, /\.card\s*\{[^}]*-webkit-touch-callout:\s*none/);
  assert.match(css, /\.term,[^{]*\{[^}]*user-select:\s*text/s);
});

test('swipe actions use sibling buttons and preserve the touch drag/scroll boundary', () => {
  const swipe = read('card-swipe.js');
  assert.match(appJs, /setupCardSwipe\(/);
  assert.match(indexHtml, /<div class="card">/);
  assert.match(indexHtml, /class="card-open" type="button"/);
  assert.match(swipe, /yieldToSwipe\(\)/);
  assert.match(swipe, /getDrag\(\)\?\.dragging/);
  assert.match(swipe, /touchmove.*move.*passive: false/);
  assert.match(css, /\.card\s*\{[^}]*touch-action:\s*pan-y/);
  assert.match(indexHtml, /id="agent-action-dialog"/);
});

test('selected terminal text has a direct copy toolbar outside the scrollable text', () => {
  for (const id of ['selection-tools', 'selection-copy', 'selection-dismiss', 'selection-status']) {
    assert.ok(indexHtml.includes(`id="${id}"`));
  }
  assert.ok(indexHtml.indexOf('id="selection-tools"') < indexHtml.indexOf('id="term-wrap"'));
  assert.match(appJs, /setupTerminalSelection\(/);
  assert.match(css, /\.selection-tools\s*\{[^}]*position:\s*absolute/);
  assert.match(css, /:has\(\.selection-tools:not\(\[hidden\]\)\) > button\s*\{[^}]*visibility:\s*hidden/);
  assert.match(appJs, /elements:\s*selectableOutput/);
  assert.match(appJs, /setSelectableText\(el\.terminalContext/);
  assert.match(appJs, /setSelectableText\(el\.paneStatus/);
  assert.match(css, /\.terminal-context,[^{]*#pane-status[^{]*\{[^}]*user-select:\s*text/s);
  assert.doesNotMatch(read('terminal-selection.js'), /createElement\('textarea'\)|\.focus\(/);
});

test('composer drafts are keyed by terminal and long text is not capped in the client', () => {
  assert.ok(appJs.includes('const composerDrafts = new Map()'));
  assert.ok(appJs.includes('composerDrafts.get(card?.terminalId)'));
  assert.ok(appJs.includes('saveComposerDraft()'));
  assert.ok(appJs.includes('composerDrafts.delete(operation.terminalId)'));
  assert.doesNotMatch(indexHtml, /id="input"[^>]*maxlength=/);
});

test('login page is CSP-clean and posts to the login endpoint', () => {
  const loginJs = read('login.js');
  const loginCss = read('login.css');
  // script-src 'self' / style-src 'self' forbid inline blocks on the login page.
  assert.equal(/<script(?![^>]*\ssrc=)/i.test(loginHtml), false, 'no inline <script>');
  assert.equal(/<style/i.test(loginHtml), false, 'no inline <style>');
  assert.equal(/\sstyle\s*=\s*"/i.test(loginHtml), false, 'no inline style attributes');
  assert.ok(loginHtml.includes('src="/login.js"'));
  assert.ok(loginHtml.includes('href="/login.css"'));
  assert.ok(loginJs.includes("fetch('/api/login'"));
  assert.equal(loginJs.includes('localStorage'), false);
  assert.equal(loginJs.includes('innerHTML'), false);
  assert.ok(loginCss.includes('--accent'));
});

test('the app shell has no inline script or style either', () => {
  assert.equal(/<script(?![^>]*\ssrc=)/i.test(indexHtml), false);
  assert.equal(/<style/i.test(indexHtml), false);
  assert.equal(/\sstyle\s*=\s*"/i.test(indexHtml), false, 'colours are applied via CSSOM, not inline attributes');
});

test('the script keeps the reconnect contract', () => {
  assert.ok(appJs.includes('正在重连'), 'shows a reconnecting banner');
  assert.ok(appJs.includes("new EventSource('/api/stream')"), 'subscribes to SSE');
  assert.ok(appJs.includes('FALLBACK_POLL_MS'), 'falls back to polling');
  assert.ok(appJs.includes('applyPaneText'), 'keeps old pane text while reconnecting');
  assert.ok(appJs.includes('paneIdentityChanged()'), 'pane identity is re-checked before sending');
  assert.ok(appJs.includes('state.paneIdentity.terminalId'), 'writes use the frozen identity');
  assert.equal(
    /catch[\s\S]{0,500}el\.term\.textContent\s*=/.test(appJs),
    false,
    'a failed refresh must not clear the terminal text'
  );
});

test('the terminal keeps Herdr colours and mirrors the desktop ordering', () => {
  assert.ok(appJs.includes('ansi=1'), 'reads request ANSI frames');
  assert.ok(appJs.includes("source: 'visible'"), 'opens the current viewport first');
  assert.ok(appJs.includes("setOutputMode('visible')"), 'menus return to the viewport');
  assert.ok(appJs.includes('legendForCurrentPane().submitKey'), 'send uses the harness submit binding');
  assert.ok(appJs.includes('X-Herdr-Panel-Upload'), 'upload uses the non-form request header');
  assert.ok(appJs.includes('renderAnsiText'), 'renders SGR colours');
  assert.ok(appJs.includes('sortMode'), 'has a sort mode');
  assert.ok(appJs.includes('STATUS_PRIORITY'), "mirrors Herdr's priority ordering");
  assert.ok(appJs.includes('showTabLabel'), 'follows the desktop tab-token rule');
});

test('terminal navigation stays available even when a CLI menu was opened outside the model button', () => {
  assert.match(indexHtml, /id="menu-controls"[^>]*role="group"/);
  assert.doesNotMatch(indexHtml, /id="menu-controls"[^>]*\shidden\b/);
  for (const id of ['menu-up', 'menu-down', 'menu-select', 'menu-cancel']) {
    assert.ok(indexHtml.includes(`id="${id}"`), `${id} is a visible terminal key`);
  }
  assert.match(indexHtml, /id="hist-prev"[^>]*>历史/);
  assert.match(indexHtml, /id="hist-next"[^>]*>历史/);
  assert.match(css, /touch-action:\s*pan-x pan-y/);
});

test('a composed textarea Enter does not accidentally send a prompt', () => {
  assert.ok(appJs.includes('event.isComposing'));
  assert.ok(appJs.includes('event.ctrlKey || event.metaKey'));
  assert.ok(appJs.includes('operationStillCurrent'));
});

test('the viewport retains the native statusline without a second cached footer', () => {
  assert.doesNotMatch(indexHtml, /id="desktop-status"/);
  assert.doesNotMatch(appJs, /renderStatusline|statuslines = new Map/);
  assert.doesNotMatch(appJs, /terminalStatusline\(raw/);
  assert.ok(appJs.includes('activeSpan = null'), 'SGR changes do not reuse the preceding color span');
  assert.ok(appJs.includes('preservedDrafts'), 'draft recovery is memory-only');
  assert.ok(appJs.includes('replaceDraftHash'), 'explicit confirmation is tied to the exact preview');
  assert.ok(appJs.includes('visualViewport'), 'dock tracks keyboard viewport changes');
});

test('images are first-level while More groups terminal keys and settings', () => {
  assert.doesNotMatch(indexHtml, /id="settings-toggle"/);
  assert.match(indexHtml, /id="menu-done"[^>]*aria-controls="terminal-settings"[^>]*>更多<\/button>/);
  const dialog = indexHtml.slice(indexHtml.indexOf('<dialog id="terminal-settings"'), indexHtml.indexOf('</dialog>'));
  for (const id of ['menu-extra', 'font-size', 'follow-output', 'hist-prev', 'keys']) {
    assert.ok(dialog.includes(`id="${id}"`), `${id} belongs to More`);
  }
  assert.ok(!dialog.includes('id="attach-image"'), 'image upload is not hidden in More');
  assert.equal([...indexHtml.matchAll(/id="attach-image"/g)].length, 1);
  assert.match(indexHtml, /id="image-input"[^>]*multiple/);
  for (const title of ['session', 'message', 'terminal', 'settings']) {
    assert.ok(dialog.includes(`id="tools-${title}-title"`));
  }
  assert.ok(appJs.includes("el.menuDone.addEventListener('click', () => setTools("));
  assert.doesNotMatch(appJs, /暂不切换计划／模型/);
});

test('menu typing, custom keys and command browsing keep normal drafts separate', () => {
  for (const id of ['menu-text-form', 'terminal-type-form', 'custom-key-form', 'commands-dialog',
    'commands-filter', 'copy-search', 'wrap-output', 'question-shortcut']) {
    assert.ok(indexHtml.includes(`id="${id}"`));
  }
  assert.ok(appJs.includes("el.input.addEventListener('paste'"));
  assert.ok(appJs.includes('uploadImages(files, state.paneIdentity)'));
  assert.ok(appJs.includes('for (const file of files)'));
  assert.ok(appJs.includes('target?.terminalId !== identity.terminalId'));
});
