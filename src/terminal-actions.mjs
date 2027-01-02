import { terminalActions } from '../public/terminal-actions.js';
import { agyComposerEmpty, claudeComposer, codexContext, terminalMenu } from '../public/terminal-context.js';
import { terminalStatusline } from '../public/terminal-statusline.js';

const fail = (code, status = 409) => Object.assign(new Error(code), { code, status });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function validTerminalAction(action) {
  return action?.kind === 'latest' || (action?.kind === 'edit' && ['home', 'end', 'delete'].includes(action.key))
    || (action?.kind === 'scroll' && ['up', 'down'].includes(action.direction)
      && (action.lines === undefined || (Number.isSafeInteger(action.lines) && action.lines >= 1 && action.lines <= 40)))
    || (action?.kind === 'select'
    && typeof action.menu === 'string' && action.menu.length <= 24000
    && typeof action.option === 'string' && /^\d{1,3}$/.test(action.option)
    && (action.confirmKey === undefined || ['enter', 's'].includes(action.confirmKey)));
}

// Caller owns the per-terminal write lock. Every direction is settled before
// the next one; a changed/closed menu must never receive a stray Enter or Esc.
export async function performTerminalAction({ action, harness, read, send, page, wheel, edit, position, scroll, verify, wait = sleep }) {
  if (!validTerminalAction(action)) throw fail('invalid_terminal_action', 400);
  let attempted = false;
  let navigationOnly = false;
  const frame = async (checkIdentity = false) => {
    if (checkIdentity) await verify();
    const viewport = await read();
    return { ...terminalActions(viewport.text, harness, viewport), viewport };
  };
  const chat = current => !current.viewport.truncated && !terminalMenu(current.viewport.text)
    && (harness === 'omp' ? Boolean(terminalStatusline(current.viewport.text, harness).text)
      : ['empty', 'dirty'].includes(codexContext(current.viewport.text, current.viewport).state));
  const freshMenu = async selected => {
    const fresh = (await frame(true)).menu;
    if (!fresh || fresh.identity !== action.menu || fresh.selected !== selected) throw fail('terminal_action_changed');
    return fresh;
  };
  try {
    if (action.kind === 'edit') {
      if (!edit) throw fail('terminal_edit_unavailable');
      await verify();
      attempted = true;
      await edit(action.key);
      return { ok: true, action: 'edit', key: action.key };
    }
    if ((action.kind === 'scroll' || action.kind === 'latest') && position && scroll) {
      await verify();
      const current = await position();
      if (current?.max_offset_from_bottom > 0) {
        const step = action.lines ?? Math.max(1, current.viewport_rows - 1);
        const offset = action.kind === 'latest' ? 0 : Math.min(current.max_offset_from_bottom,
          Math.max(0, current.offset_from_bottom + (action.direction === 'up' ? step : -step)));
        if (offset !== current.offset_from_bottom) {
          await verify();
          attempted = true;
          await scroll(offset);
        }
        const nextScroll = { ...current, offset_from_bottom: offset };
        if (action.kind === 'scroll' && action.lines && read) {
          const fresh = await read();
          return {
            ok: true, action: 'scroll', direction: action.direction, lines: action.lines,
            scroll: nextScroll,
            frame: { text: fresh.text ?? '', ansi: true, truncated: Boolean(fresh.truncated) },
          };
        }
        return { ok: true, action: action.kind, scroll: nextScroll };
      }
    }
    if (action.kind === 'scroll') {
      await verify();
      const viewport = await read();
      const ready = harness === 'claude' ? claudeComposer(viewport.text, viewport)
        : harness === 'agy' ? agyComposerEmpty(viewport.text) !== null
        : ['codex', 'parked-codex'].includes(harness)
          && ['empty', 'dirty'].includes(codexContext(viewport.text, viewport).state);
      if (!ready || viewport.truncated || terminalMenu(viewport.text)) throw fail('terminal_scroll_unavailable');
      if (action.lines && wheel) {
        const divisor = harness === 'agy' ? 3 : harness === 'claude' ? 2 : 1;
        const ticks = Math.max(1, Math.min(25, Math.round(action.lines / divisor)));
        attempted = true;
        await wheel(action.direction, ticks);
        let fresh = viewport;
        for (let poll = 0; poll < 5; poll += 1) {
          await wait(18);
          fresh = await read();
          if (fresh.text !== viewport.text) break;
        }
        return {
          ok: true, action: 'scroll', direction: action.direction, lines: action.lines,
          transport: 'wheel',
          frame: { text: fresh.text ?? '', ansi: true, truncated: Boolean(fresh.truncated) },
        };
      }
      if (harness === 'agy') {
        if (!wheel) throw fail('terminal_scroll_unavailable');
        await verify();
        attempted = true;
        await wheel(action.direction, 5);
        return { ok: true, action: 'scroll', direction: action.direction, transport: 'wheel' };
      }
      if (!page) throw fail('terminal_scroll_unavailable');
      await verify();
      attempted = true;
      await page(action.direction);
      return { ok: true, action: 'scroll', direction: action.direction };
    }
    const current = await frame(true);
    if (action.kind === 'latest') {
      if (!current.latest) throw fail('terminal_action_changed');
      attempted = true;
      if (harness === 'claude') {
        if (!page) throw fail('terminal_scroll_unavailable');
        await page('bottom');
      } else if (harness === 'agy' || harness === 'parked-agy') {
        if (!wheel) throw fail('terminal_scroll_unavailable');
        let remaining = current.latest.lines ?? 30;
        for (let burst = 0; burst < 6 && remaining > 0; burst += 1) {
          const ticks = Math.max(4, Math.min(40, Math.ceil(remaining / 3) + 4));
          await wheel('down', ticks);
          await wait(120);
          const after = await frame();
          if (!after.latest) break;
          remaining = after.latest.lines ?? 0;
        }
      } else await send(['esc']);
      return { ok: true, action: 'latest' };
    }
    let menu = current.menu;
    if (!menu || menu.identity !== action.menu) throw fail('terminal_action_changed');
    const target = menu.options.findIndex(option => option.id === action.option);
    if (target < 0) throw fail('terminal_action_changed');
    if (action.confirmKey === 's' && !menu.sessionConfirm) throw fail('terminal_action_changed');
    let moves = 0;
    while (menu.selected !== target) {
      if (++moves > 80) throw fail('terminal_action_changed');
      // The initial frame was just verified; subsequent writes need a new check.
      if (moves > 1) menu = await freshMenu(menu.selected);
      const next = menu.selected + (target > menu.selected ? 1 : -1);
      attempted = true;
      navigationOnly = true;
      await send([target > menu.selected ? 'down' : 'up']);
      let settled = false;
      for (let poll = 0; poll < 24; poll++) {
        await wait(75);
        const current = await frame();
        const after = current.menu;
        // A terminal redraw can briefly contain only part of the menu.
        if (!after) {
          if (chat(current)) throw fail('terminal_action_changed');
          continue;
        }
        if (after.identity !== action.menu) throw fail('terminal_action_changed');
        if (after.selected === next) { menu = after; settled = true; break; }
        if (after.selected !== menu.selected) throw fail('terminal_action_changed');
      }
      if (!settled) throw fail('terminal_navigation_unconfirmed');
    }
    if (menu.confirm) {
      if (moves > 0) await freshMenu(target);
      attempted = true;
      navigationOnly = false;
      await send([action.confirmKey ?? 'enter']);
      for (let poll = 0; poll < 32; poll++) {
        await wait(75);
        const after = await frame();
        if ((after.menu && after.menu.title !== menu.title) || chat(after)) {
          await verify();
          return { ok: true, action: 'select', confirmed: true };
        }
      }
      throw fail('terminal_action_unconfirmed', 502);
    }
    return { ok: true, action: 'select', confirmed: false };
  } catch (error) {
    // Changed state is a safe stop, even after moving a highlight. An uncertain
    // transport may have written, so the UI must not automatically retry.
    if (attempted && !['terminal_action_changed', 'pane_replaced', 'terminal_navigation_unconfirmed',
      'terminal_action_unconfirmed'].includes(error.code)) {
      throw navigationOnly ? fail('terminal_navigation_unconfirmed') : fail('terminal_action_unconfirmed', 502);
    }
    throw error;
  }
}
