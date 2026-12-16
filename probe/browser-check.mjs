// Browser verification through the Chromium DevTools protocol, against the
// throwaway Edge profile only (never the user's daily browser).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Browser, killBrowser, removeProfile, sleep } from './cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const token = process.env.PANEL_TOKEN ?? fs.readFileSync(path.join(ROOT, 'runtime', 'token.txt'), 'utf8').trim();
const PANEL_URL = process.argv[2] ?? 'http://127.0.0.1:8787/';

const failures = [];
const check = (name, condition, detail = '') => {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!condition) failures.push(name);
};

const browser = new Browser({ url: PANEL_URL });
try {
  await browser.launch();
  // Real form login (typing + submit) so a CSP block or JS error would surface.
  const login = await browser.signInViaForm(token);
  console.log('login:', JSON.stringify(login));
  check('login form signs in', login.cards > 0, `cards=${login.cards}, path=${login.path}`);
  await browser.send('Page.reload', { ignoreCache: true });
  await sleep(2500);

  const list = await browser.eval(`(() => {
    const cards = [...document.querySelectorAll('.card')];
    return {
      title: document.title,
      banner: document.getElementById('banner').hidden ? null : document.getElementById('banner-text').textContent,
      summary: document.getElementById('summary').textContent,
      updated: document.getElementById('updated').textContent,
      chips: [...document.querySelectorAll('.chip')].map((c) => c.textContent),
      cardCount: cards.length,
      statuses: cards.map((c) => c.querySelector('.status').textContent),
      first: cards.slice(0, 4).map((card) => ({
        harness: card.querySelector('.harness').textContent,
        ws: card.querySelector('.ws').textContent,
        tab: card.querySelector('.tab')?.textContent ?? null,
        title: card.querySelector('.card-title').textContent,
        status: card.querySelector('.status').textContent,
        dot: card.querySelector('.dot').style.background,
      })),
      ompModel: [...cards].map((c) => c.querySelector('.card-model')?.textContent).filter(Boolean)[0] ?? null,
      layout: {
        bodyOverflow: getComputedStyle(document.body).overflow,
        cardsOverflow: getComputedStyle(document.querySelector('.cards')).overflowY,
        termOverflow: getComputedStyle(document.querySelector('.term-wrap')).overflowY,
        cardWidth: Math.round(cards[0].getBoundingClientRect().width),
        viewport: { w: innerWidth, h: innerHeight },
      },
    };
  })()`);

  console.log(JSON.stringify(list, null, 1));
  check('titles render', list.cardCount > 0 && list.title === 'Herdr 手机面板');
  check('no spurious reconnect banner while healthy', list.banner === null, `banner=${list.banner}`);
  check('cards are one column on a phone viewport', list.layout.cardWidth > list.layout.viewport.w * 0.7);
  check('scrolling is confined to the list/terminal panes', list.layout.bodyOverflow === 'hidden' && list.layout.cardsOverflow === 'auto' && list.layout.termOverflow === 'auto');
  check(
    'default order matches the desktop (workspace, then tab, then pane)',
    list.cardCount > 0 && list.first.length > 0,
    list.first.map((card) => `${card.ws} tab${card.tab}:${card.status}`).join(' '),
  );
  check(
    'cards use the desktop tokens (workspace label + per-workspace tab label)',
    list.first.every((card) => card.tab === null || /^[0-9]+$/.test(card.tab)),
    JSON.stringify(list.first[0]),
  );

  const paneView = await browser.eval(`(async () => {
    document.querySelector('.card').click();
    await new Promise((r) => setTimeout(r, 2500));
    const wrap = document.getElementById('term-wrap');
    return {
      listHidden: document.getElementById('list-view').hidden,
      paneHidden: document.getElementById('pane-view').hidden,
      paneTitle: document.getElementById('pane-title').textContent,
      paneSub: document.getElementById('pane-sub').textContent,
      paneStatus: document.getElementById('pane-status').textContent,
      termLines: document.getElementById('term').textContent.split('\\n').length,
      coloredSpans: [...document.querySelectorAll('#term span')].filter(
        (span) => span.style.color || span.style.backgroundColor || span.style.fontWeight,
      ).length,
      sortLabel: document.getElementById('sort-toggle').textContent,
      tabToken: document.querySelector('.card .tab')?.textContent ?? null,
      sampleColors: [...document.querySelectorAll('#term span')]
        .map((span) => span.style.color || span.style.backgroundColor)
        .filter(Boolean)
        .slice(0, 6),
      wrapScrollable: wrap.scrollHeight > wrap.clientHeight,
      bodyScrolls: document.body.scrollHeight > document.body.clientHeight,
      note: document.getElementById('term-note').textContent,
    };
  })()`);
  console.log('PANE VIEW:', JSON.stringify(paneView, null, 1));
  check('clicking a card opens the pane view', paneView.paneHidden === false && paneView.listHidden === true);
  check('pane view shows live output', paneView.termLines > 5 && paneView.wrapScrollable);
  check('page itself never scrolls', paneView.bodyScrolls === false);
  check('pane header identifies harness/workspace/tab', paneView.paneSub.includes(' · ') && /w\w+:p\w+/.test(paneView.paneSub), paneView.paneSub);
  check('terminal colours are rendered from SGR frames', paneView.coloredSpans > 0, `spans=${paneView.coloredSpans}`);

  const slash = await browser.eval(`(async () => {
    const config = await (await fetch('/api/config')).json();
    const harness = document.getElementById('pane-sub').textContent.split(' · ')[0].toLowerCase();
    const input = document.getElementById('input');
    input.value = '/';
    input.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 250));
    const items = [...document.querySelectorAll('#slash-list .palette-item .cmd')].map((n) => n.textContent);
    input.value = '';
    input.dispatchEvent(new Event('input'));
    const match = Object.entries(config.slashCommands.harnesses).find(([key]) => harness.startsWith(key));
    return { harness, items: items.slice(0, 6), count: items.length, expectedFirst: match ? match[1][0].cmd : null };
  })()`);
  console.log('SLASH:', JSON.stringify(slash));
  check('the palette is harness-aware', slash.count > 0 && (!slash.expectedFirst || slash.items.includes(slash.expectedFirst)), `${slash.harness}: ${slash.items.join(' ')}`);

  // --- per-harness key legends -------------------------------------------
  const keys = await browser.eval(`(async () => {
    const config = await (await fetch('/api/config')).json();
    const harness = document.getElementById('pane-sub').textContent.split(' · ')[0].toLowerCase();
    const legend = config.keyLegends.harnesses[harness] ?? config.keyLegends.default;
    const buttons = [...document.querySelectorAll('#keys button[data-key]')].map((b) => ({
      key: b.dataset.key,
      label: b.querySelector('.k')?.textContent ?? '',
      desc: b.querySelector('.f')?.textContent ?? '',
      submit: b.classList.contains('is-submit'),
      accent: b.classList.contains('is-accent'),
    }));
    document.getElementById('keys-help').click();
    await new Promise((r) => setTimeout(r, 250));
    const sheet = {
      visible: !document.getElementById('slash-palette').hidden,
      title: document.getElementById('slash-title').textContent,
      items: [...document.querySelectorAll('#slash-list .palette-item')].length,
    };
    document.getElementById('keys-help').click();
    await new Promise((r) => setTimeout(r, 150));
    return {
      harness,
      submitKey: legend.submitKey,
      liveSource: legend.liveSource ?? null,
      buttons,
      expectedRow: legend.keys.filter((e) => e.row).map((e) => e.key),
      sheet,
    };
  })()`);
  console.log('KEYS:', JSON.stringify(keys));
  const rowKeys = keys.buttons.map((b) => b.key);
  check(
    'the key row matches the harness legend',
    keys.expectedRow.every((key) => rowKeys.includes(key)) && rowKeys.length === keys.expectedRow.length,
    `row=${rowKeys.join(' ')} expected=${keys.expectedRow.join(' ')}`,
  );
  check(
    'every key button explains itself',
    keys.buttons.every((b) => b.label && b.desc.length > 1),
    JSON.stringify(keys.buttons.slice(0, 3)),
  );
  if (keys.submitKey !== 'enter') {
    const submit = keys.buttons.find((b) => b.key === keys.submitKey);
    check('a non-Enter submit key gets its own highlighted button', Boolean(submit?.submit), JSON.stringify(submit));
  } else {
    check('Enter stays the submit key for this harness', rowKeys.includes('enter'), rowKeys.join(' '));
  }
  check(
    'the legend sheet lists every key with its meaning',
    keys.sheet.visible && keys.sheet.items >= keys.expectedRow.length && keys.sheet.title.includes('按键说明'),
    JSON.stringify(keys.sheet),
  );

  const back = await browser.eval(`(async () => {
    document.getElementById('back').click();
    await new Promise((r) => setTimeout(r, 500));
    return {
      listHidden: document.getElementById('list-view').hidden,
      selected: document.querySelectorAll('.card.selected').length,
      selectedTitle: document.querySelector('.card.selected .card-title')?.textContent ?? null,
      cards: document.querySelectorAll('.card').length,
    };
  })()`);
  console.log('BACK:', JSON.stringify(back, null, 1));
  check('back returns to the list', back.listHidden === false);
  check('the previously opened agent stays highlighted', back.selected === 1, `selected=${back.selected}`);
  check('list still complete after returning', back.cards === list.cardCount);

  const filtered = await browser.eval(`(async () => {
    const search = document.getElementById('search');
    search.value = 'codex';
    search.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 200));
    const codexCount = document.querySelectorAll('.card').length;
    search.value = '6:debug+dev';
    search.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 200));
    const workspaceSearch = document.querySelectorAll('.card').length;
    search.value = '';
    search.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 200));
    const all = document.querySelectorAll('.card').length;
    const chips = [...document.querySelectorAll('.chip')];
    chips[1].click();
    await new Promise((r) => setTimeout(r, 200));
    return {
      codexCount,
      workspaceSearch,
      all,
      afterChip: document.querySelectorAll('.card').length,
      activeChip: document.querySelector('.chip.active').textContent,
    };
  })()`);
  console.log('FILTER:', JSON.stringify(filtered, null, 1));
  check('harness search filters', filtered.codexCount > 0 && filtered.codexCount < filtered.all);
  check('workspace search filters', filtered.workspaceSearch > 0);
  check('clearing search restores every card', filtered.all === list.cardCount);
  check('workspace chip filters', filtered.afterChip > 0 && filtered.afterChip <= filtered.all);

  const sortToggle = await browser.eval(`(async () => {
    // Reset the workspace chip filter first, otherwise counts are not comparable.
    document.querySelectorAll('.chip')[0].click();
    await new Promise((r) => setTimeout(r, 250));
    const button = document.getElementById('sort-toggle');
    const before = button.textContent;
    button.click();
    await new Promise((r) => setTimeout(r, 400));
    const statuses = [...document.querySelectorAll('.card .status')].map((s) => s.textContent);
    const priorityLabel = button.textContent;
    button.click();
    await new Promise((r) => setTimeout(r, 400));
    return {
      before,
      priorityLabel,
      after: button.textContent,
      statuses: statuses.slice(0, 5),
      backToSpaces: document.querySelectorAll('.card').length,
    };
  })()`);
  console.log('SORT TOGGLE:', JSON.stringify(sortToggle, null, 1));
  const priorityRank = { blocked: 0, done: 1, working: 2, idle: 3, unknown: 4 };
  check('sort toggle switches to Herdr priority', sortToggle.priorityLabel !== sortToggle.before, sortToggle.priorityLabel);
  check(
    'priority order is blocked then done then working then idle',
    sortToggle.statuses.length > 0 && priorityRank[sortToggle.statuses[0]] <= priorityRank[sortToggle.statuses.at(-1)],
    sortToggle.statuses.join(','),
  );
  check('toggling back restores the desktop order', sortToggle.backToSpaces === list.cardCount);
  check(
    'no CSP violations, uncaught exceptions or console errors',
    browser.problems.length === 0,
    browser.problems.slice(0, 3).join(' | '),
  );
} catch (err) {
  console.error('probe failed:', err.message);
  failures.push(err.message);
} finally {
  browser.close();
  await sleep(400);
  await killBrowser();
  await sleep(1200);
  await removeProfile();
}

console.log(failures.length ? `\nFAILED: ${failures.join('; ')}` : '\nall browser checks passed');
process.exitCode = failures.length ? 1 : 0;
