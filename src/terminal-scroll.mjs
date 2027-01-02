import { HerdrPipe } from './herdr-pipe.mjs';

// A separate capability, never exposed as arbitrary raw input over HTTP.
export function createTerminalPager(config) {
  const pipe = new HerdrPipe({ pipePath: config.herdrPipe,
    timeoutMs: config.herdrCallTimeoutMs,
    extraMethods: ['pane.send_input', 'pane.scroll', 'pane.selection.read', 'pane.copy_motion'] });
  return {
    position: async paneId => {
      const result = await pipe.call('pane.get', { pane_id: paneId });
      return (result.pane ?? result).scroll ?? null;
    },
    scroll: (paneId, offset) => pipe.call('pane.scroll', { pane_id: paneId, offset_from_bottom: offset }),
    selection: params => pipe.call('pane.selection.read', params),
    lineEnd: params => pipe.call('pane.copy_motion', params),
    page: (paneId, direction) => {
      // bottom = Ctrl+End, Claude Code's "Jump to bottom" key in full-screen mode.
      const text = { up: '\x1b[5~', down: '\x1b[6~', bottom: '\x1b[1;5F' }[direction];
      if (!text) throw new Error('invalid_scroll_direction');
      return pipe.call('pane.send_text', { pane_id: paneId, text });
    },
    wheel: (paneId, direction, ticks = 1) => {
      const seq = { up: '\x1b[<64;20;20M', down: '\x1b[<65;20;20M' }[direction];
      if (!seq) throw new Error('invalid_scroll_direction');
      const count = Math.max(1, Math.min(40, Math.trunc(Number(ticks) || 1)));
      return pipe.call('pane.send_text', { pane_id: paneId, text: seq.repeat(count) });
    },
    edit: (paneId, key) => {
      const text = { home: '\x1b[H', end: '\x1b[F', delete: '\x1b[3~' }[key];
      if (!text) throw new Error('invalid_edit_key');
      return pipe.call('pane.send_text', { pane_id: paneId, text });
    },
  };
}
