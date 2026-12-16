import { HerdrPipe } from './herdr-pipe.mjs';

const fail = (code, status = 409) => Object.assign(new Error(code), { code, status });
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const retentionPane = pane => pane.tokens?.sidebar_separator === 'workspace-retention';

// Only fixed close/move capabilities are exposed, never a client-chosen method.
export class AgentLifecycle {
  constructor({ config, ordering, read, close } = {}) {
    const pipe = config && new HerdrPipe({ pipePath: config.herdrPipe,
      timeoutMs: config.herdrCallTimeoutMs, extraMethods: ['pane.close'] });
    this.read = read ?? (async () => {
      const result = await pipe.call('session.snapshot', {});
      return result.snapshot ?? result;
    });
    this.close = close ?? (async (paneId, terminalId) => {
      const result = await pipe.call('pane.get', { pane_id: paneId });
      if ((result.pane ?? result).terminal_id !== terminalId) throw fail('pane_replaced');
      await pipe.call('pane.close', { pane_id: paneId });
    });
    this.ordering = ordering;
    this.busy = false;
  }

  async run(paneId, action, body) {
    if (typeof paneId !== 'string' || !idPattern.test(paneId) || !['close', 'park'].includes(action)
        || !body || typeof body.terminalId !== 'string' || !body.terminalId
        || body.terminalId.length > 256 || typeof body.workspaceId !== 'string' || typeof body.tabId !== 'string'
        || !idPattern.test(body.workspaceId) || !idPattern.test(body.tabId)) {
      throw fail('invalid_agent_action', 400);
    }
    if (this.busy) throw fail('agent_action_busy', 423);
    this.busy = true;
    try {
      const snapshot = await this.read();
      const pane = snapshot.panes.find(item => item.pane_id === paneId);
      if (!pane) throw fail('unknown_pane', 404);
      if (pane.terminal_id !== body.terminalId || pane.workspace_id !== body.workspaceId
          || pane.tab_id !== body.tabId) throw fail('pane_replaced');
      if (retentionPane(pane) || pane.agent === 'maki') throw fail('protected_separator', 400);
      if (action === 'close') {
        if (body.confirmed !== true) throw fail('close_confirmation_required', 400);
        try {
          await this.close(paneId, body.terminalId);
          const after = await this.read();
          if (after.panes.some(item => item.pane_id === paneId || item.terminal_id === body.terminalId)) {
            throw fail('close_unconfirmed', 502);
          }
          return { ok: true, phase: 'closed' };
        } catch (error) {
          if (error.code === 'pane_replaced') throw error;
          throw fail('close_unconfirmed', 502);
        }
      }
      const tabs = snapshot.tabs.filter(tab => tab.workspace_id === pane.workspace_id).map(tab => tab.tab_id);
      if (!Array.isArray(body.expectedOrder) || !same(tabs, body.expectedOrder)) throw fail('order_changed');
      const markers = snapshot.panes.filter(item => item.workspace_id === pane.workspace_id && retentionPane(item));
      if (markers.length !== 1 || !tabs.includes(markers[0].tab_id)) throw fail('sleep_section_unavailable');
      const marker = markers[0];
      if (tabs.indexOf(pane.tab_id) < tabs.indexOf(marker.tab_id)) {
        return { ok: true, phase: 'already-in-sleep-section' };
      }
      if (pane.tab_id === marker.tab_id) throw fail('protected_separator', 400);
      const companions = snapshot.panes.filter(item => item.tab_id === pane.tab_id);
      if (companions.length > 1 && body.confirmTab !== true) throw fail('shared_tab_confirmation_required');
      // This is the exact tab.move path used by desktop/phone dragging. The
      // parking watcher retains responsibility for task/draft safety.
      await this.ordering.move({ scope: 'tabs', workspaceId: pane.workspace_id,
        id: pane.tab_id, beforeId: marker.tab_id, expectedOrder: tabs });
      return { ok: true, phase: 'moved-to-sleep-section', paneCount: companions.length };
    } finally { this.busy = false; }
  }
}
