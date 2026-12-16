import { isParkedAgent } from './parked-agents.js';

export function setupSessionWake({ api, refresh, render, currentCard }) {
  const records = new Map(), polling = new Set();
  const message = record => record?.phase === 'waking' ? '正在唤醒…'
    : record?.phase === 'ready' ? '已唤醒'
    : record?.phase === 'unconfirmed' ? record.error === 'wake_timeout'
      ? '等待唤醒超时（90 秒）。请查看终端；不会自动重发。'
      : '无法确认唤醒。请查看终端；不会自动重发。' : '会话已休眠';
  function recordFor(card) {
    const record = records.get(card?.terminalId);
    if (record?.phase === 'ready' && isParkedAgent(card?.harness)) {
      records.delete(card.terminalId); return null;
    }
    if (record && card?.harness === (record.agent ?? 'codex')) record.phase = 'ready';
    return record;
  }
  async function poll(card) {
    if (polling.has(card.terminalId)) return;
    polling.add(card.terminalId);
    const until = Date.now() + 95000;
    try {
      do {
        try {
          const record = await api(`/api/panes/${encodeURIComponent(card.paneId)}/wake?terminalId=${encodeURIComponent(card.terminalId)}`);
          if (record.phase === 'idle') records.delete(card.terminalId);
          else records.set(card.terminalId, record);
          // Refresh the snapshot before rendering ready; an old parked card must not clear it.
          if (record.phase === 'ready') await refresh();
          render();
          if (record.phase !== 'waking') { await refresh(); return; }
        } catch {}
        await new Promise(resolve => setTimeout(resolve, 1000));
      } while (Date.now() < until);
      records.set(card.terminalId, { phase: 'unconfirmed' }); render();
    } finally { polling.delete(card.terminalId); }
  }
  async function wake(card) {
    if (!card || recordFor(card)) return;
    records.set(card.terminalId, { phase: 'waking' }); render();
    try {
      const result = await api(`/api/panes/${encodeURIComponent(card.paneId)}/wake`, {
        method: 'POST', body: JSON.stringify({ terminalId: card.terminalId }),
      });
      records.set(card.terminalId, result);
      if (result.phase === 'ready') await refresh();
      render();
      if (result.phase === 'waking') poll(card);
    } catch { records.set(card.terminalId, { phase: 'unconfirmed' }); render(); poll(card); }
  }
  function button(card) {
    const node = document.createElement('button'), record = recordFor(card);
    node.type = 'button'; node.className = 'card-wake';
    node.textContent = record?.phase === 'waking' ? '正在唤醒…' : record ? '待核对' : '唤醒';
    node.disabled = Boolean(record) || card.readOnly || card.remote;
    node.addEventListener('click', event => { event.stopPropagation(); wake(card); });
    return node;
  }
  function update() {
    const card = currentCard(), bar = document.getElementById('pane-wake');
    const record = recordFor(card);
    bar.hidden = !card || (!isParkedAgent(card.harness) && !record);
    if (bar.hidden) return;
    if (card.harness === (record?.agent ?? 'codex') && record) record.phase = 'ready';
    document.getElementById('pane-wake-status').textContent = message(record);
    const target = document.getElementById('pane-wake-button');
    target.textContent = '唤醒';
    target.disabled = Boolean(record) || card.readOnly || card.remote;
  }
  document.getElementById('pane-wake-button').addEventListener('click', () => wake(currentCard()));
  return { button, update, wake };
}
