// Narrow desktop ordering capability; never proxy client-supplied API methods.
import { HerdrPipe } from './herdr-pipe.mjs';

const fail = (code, status = 409) => Object.assign(new Error(code), { code, status });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export class AgentOrder {
  constructor(config, pipe) {
    this.pipe = pipe ?? new HerdrPipe({ pipePath: config.herdrPipe,
      timeoutMs: config.herdrCallTimeoutMs, extraMethods: ['workspace.move', 'tab.move'] });
    this.busy = false;
  }

  async move(body) {
    const { scope, workspaceId, id, beforeId, expectedOrder } = body;
    if (!['tabs', 'workspaces'].includes(scope) || typeof id !== 'string'
        || !(beforeId === null || typeof beforeId === 'string')
        || !Array.isArray(expectedOrder) || expectedOrder.length > 2000
        || expectedOrder.some(value => typeof value !== 'string')) throw fail('invalid_order', 400);
    if (this.busy) throw fail('order_busy', 423);
    this.busy = true;
    try {
      const read = async () => {
        const result = await this.pipe.call('session.snapshot', {});
        const snapshot = result.snapshot ?? result;
        return scope === 'workspaces'
          ? snapshot.workspaces.map(w => w.workspace_id)
          : snapshot.tabs.filter(t => t.workspace_id === workspaceId).map(t => t.tab_id);
      };
      const current = await read();
      if (!same(current, expectedOrder)) throw fail('order_changed');
      if (!current.includes(id) || (beforeId !== null && !current.includes(beforeId)) || id === beforeId) {
        throw fail('invalid_order_target', 400);
      }
      const desired = current.filter(value => value !== id);
      desired.splice(beforeId === null ? desired.length : desired.indexOf(beforeId), 0, id);
      if (same(desired, current)) return { ok: true, order: current };
      // Herdr's insert_index is a gap in the original list, before removal.
      const insertIndex = beforeId === null ? current.length : current.indexOf(beforeId);
      const params = scope === 'workspaces'
        ? { workspace_id: id, insert_index: insertIndex }
        : { tab_id: id, insert_index: insertIndex };
      try {
        await this.pipe.call(scope === 'workspaces' ? 'workspace.move' : 'tab.move', params);
        const actual = await read();
        if (!same(actual, desired)) throw Object.assign(fail('order_unconfirmed', 502), { actual, desired });
        return { ok: true, order: actual };
      } catch (cause) { throw Object.assign(fail('order_unconfirmed', 502), { cause }); }
    } finally { this.busy = false; }
  }
}
