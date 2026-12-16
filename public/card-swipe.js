const WIDTH = 84;
const messages = {
  order_changed: '电脑顺序已变化，请重新滑动操作',
  pane_replaced: '这个位置的会话已变化，请重新选择',
  unknown_pane: '这个会话已经关闭',
  sleep_section_unavailable: '这个工作区没有可用的休眠分隔线',
  agent_action_busy: '正在处理操作，请稍后再试',
  order_busy: '正在调整顺序，请稍后再试',
  remote_unavailable: '云端连接已断开',
};

export function sleepSection(view, card) {
  return view?.agents.find(item => item.workspaceId === card.workspaceId
    && item.retentionSeparator);
}

export function setupCardSwipe({ list, api, getView, refresh, render, getDrag, onManualOrder }) {
  let gesture = null, opened = null, busy = false, uncertain = false, suppressUntil = 0;
  const dialog = document.getElementById('agent-action-dialog');
  const title = document.getElementById('agent-action-title');
  const description = document.getElementById('agent-action-description');
  const confirm = document.getElementById('agent-action-confirm');
  const cancel = document.getElementById('agent-action-cancel');
  const feedback = document.getElementById('card-action-feedback');
  const feedbackText = document.getElementById('card-action-message');
  const retry = document.getElementById('card-action-refresh');
  let pending = null, feedbackTimer;
  const cardFor = node => getView()?.agents.find(card => card.paneId === node?.dataset.pane);
  const connected = card => card?.remote ? card.sourceConnected && !card.readOnly : getView()?.herdr.connected;
  const eligible = card => card?.kind === 'agent' && !card.separator && !card.retentionSeparator && Boolean(card.terminalId);
  const capture = card => ({ ...card, expectedOrder:
    getView().workspaces.find(workspace => workspace.id === card.workspaceId)?.tabs.map(tab => tab.id) ?? [] });
  const say = text => {
    clearTimeout(feedbackTimer);
    feedbackText.textContent = text;
    feedback.hidden = !text;
    retry.hidden = !uncertain;
    if (!uncertain && !busy) feedbackTimer = setTimeout(() => { feedback.hidden = true; }, 5000);
  };
  function paint(node, offset) {
    node.style.setProperty('--swipe-offset', `${offset}px`);
    node.classList.toggle('swipe-left', offset < 0);
    node.classList.toggle('swipe-right', offset > 0);
    for (const action of node.querySelectorAll('.card-swipe-action')) {
      const shown = action.dataset.agentAction === (offset < 0 ? 'close' : offset > 0 ? 'park' : '');
      action.hidden = !shown;
      action.tabIndex = shown ? 0 : -1;
    }
    node.querySelector('.card-open')?.setAttribute('aria-expanded', String(offset !== 0));
  }
  function closeOpened() {
    opened = null;
    for (const node of list.querySelectorAll('.swipe-left, .swipe-right')) paint(node, 0);
  }
  function decorate(node, card) {
    if (!eligible(card)) return;
    for (const [action, label, symbol] of [['park', '休眠', '\u263e'], ['close', '关闭', '\u00d7']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `card-swipe-action card-swipe-${action}`;
      button.dataset.agentAction = action;
      button.setAttribute('aria-label', `${label} ${card.title}`);
      button.title = label;
      const icon = document.createElement('span');
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = symbol;
      button.append(icon, document.createTextNode(label));
      button.disabled = !connected(card) || uncertain || busy;
      if (action === 'park' && !sleepSection(getView(), card)) {
        button.disabled = true;
        button.title = '此工作区没有休眠分隔线';
      }
      node.prepend(button);
    }
    if (opened?.paneId === card.paneId && opened.terminalId !== card.terminalId) opened = null;
    paint(node, opened?.paneId === card.paneId ? opened.offset : 0);
  }
  function start(event) {
    if (event.touches.length !== 1 || event.target.closest('.card-swipe-action, .card-wake, .card-children')) return;
    const node = event.target.closest('.card');
    const card = cardFor(node);
    if (!eligible(card) || busy || uncertain || dialog.open) return;
    if (opened && opened.paneId !== card.paneId) closeOpened();
    const touch = event.touches[0];
    gesture = { node, card: capture(card), x: touch.clientX, y: touch.clientY,
      offset: opened?.paneId === card.paneId ? opened.offset : 0, horizontal: false };
  }
  function move(event) {
    if (!gesture) return;
    if (event.touches.length !== 1 || getDrag()?.dragging) { finish(true); return; }
    const touch = event.touches[0], dx = touch.clientX - gesture.x, dy = touch.clientY - gesture.y;
    if (!gesture.horizontal) {
      if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) { gesture = null; return; }
      if (Math.abs(dx) < 10 || Math.abs(dx) <= Math.abs(dy) * 1.3) return;
      gesture.horizontal = true;
      getDrag()?.yieldToSwipe();
      gesture.node.classList.add('swipe-tracking');
    }
    if (event.cancelable) event.preventDefault();
    paint(gesture.node, Math.max(-WIDTH, Math.min(WIDTH, gesture.offset + dx)));
  }
  function finish(cancelled = false) {
    const current = gesture;
    gesture = null;
    if (!current) return;
    current.node.classList.remove('swipe-tracking');
    if (!current.horizontal) return;
    suppressUntil = Date.now() + 300;
    const offset = Number.parseFloat(current.node.style.getPropertyValue('--swipe-offset')) || 0;
    const destination = cancelled || Math.abs(offset) < 36 ? 0 : Math.sign(offset) * WIDTH;
    opened = destination ? { ...current.card, offset: destination } : null;
    paint(current.node, destination);
    render();
  }
  async function execute(record, action) {
    if (busy || uncertain) return;
    const current = getView()?.agents.find(card => card.paneId === record.paneId);
    if (!current || current.terminalId !== record.terminalId) {
      dialog.close(); pending = null; closeOpened(); say(messages.pane_replaced); render(); return;
    }
    if (!connected(current)) { say(current.remote ? messages.remote_unavailable : '本机连接已断开'); return; }
    busy = true;
    dialog.close();
    closeOpened();
    say(action === 'close' ? '正在关闭…' : '正在移入休眠栏…');
    try {
      const result = await api(`/api/panes/${encodeURIComponent(record.paneId)}/${action}`, {
        method: 'POST', body: JSON.stringify({
          terminalId: record.terminalId, workspaceId: record.workspaceId, tabId: record.tabId,
          expectedOrder: record.expectedOrder, confirmed: true, confirmTab: true,
        }),
      });
      if (action === 'park') onManualOrder();
      await refresh();
      say(result.phase === 'closed' ? '已关闭会话'
        : result.phase === 'already-in-sleep-section' ? '已在休眠栏'
          : '已移入休眠栏；运行中或有草稿的会话按电脑规则延后休眠');
    } catch (error) {
      uncertain = !messages[error.message] && !['protected_separator', 'invalid_agent_action',
        'close_confirmation_required', 'shared_tab_confirmation_required'].includes(error.message);
      say(messages[error.message] ?? (uncertain ? '结果未确认，请刷新核对；不会自动重试' : '操作未完成，请重新选择'));
      await refresh().catch(() => {});
    } finally {
      busy = false;
      pending = null;
      render();
    }
  }
  function request(action, node) {
    const card = cardFor(node);
    const record = opened?.paneId === card?.paneId ? opened : card && capture(card);
    if (!record || !eligible(card) || !connected(card) || busy || uncertain) return;
    const tab = getView().workspaces.find(workspace => workspace.id === card.workspaceId)
      ?.tabs.find(item => item.id === card.tabId);
    if (action === 'park' && (tab?.paneCount ?? 1) <= 1) { execute(record, action); return; }
    pending = { record, action };
    title.textContent = action === 'close' ? '关闭这个 Agent？' : '移入休眠栏？';
    description.textContent = action === 'close'
      ? `${record.title}\n将关闭这个终端，并终止其中尚未完成的运行。其他分屏不受影响。`
      : `${record.title}\n同一标签中的 ${tab.paneCount} 个分屏会一起移动，与电脑拖动标签一致。`;
    confirm.textContent = action === 'close' ? '关闭 Agent' : '一起移入';
    confirm.classList.toggle('danger-action', action === 'close');
    dialog.showModal();
    cancel.focus({ preventScroll: true });
  }
  list.addEventListener('touchstart', start, { capture: true, passive: true });
  list.addEventListener('touchmove', move, { capture: true, passive: false });
  list.addEventListener('touchend', () => finish(), true);
  list.addEventListener('touchcancel', () => finish(true), true);
  list.addEventListener('click', event => {
    const action = event.target.closest('.card-swipe-action');
    if (Date.now() < suppressUntil || busy || action || opened?.paneId === event.target.closest('.card')?.dataset.pane) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (Date.now() < suppressUntil || busy) return;
      if (action && !action.disabled) request(action.dataset.agentAction, action.closest('.card'));
      else closeOpened();
    }
  }, true);
  document.addEventListener('pointerdown', event => {
    if (opened && !event.target.closest(`.card[data-pane="${opened.paneId}"]`) && !dialog.open) closeOpened();
  }, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(true); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') { finish(true); closeOpened(); }
    const node = event.target.closest('.card');
    if (!node || !eligible(cardFor(node)) || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    closeOpened();
    opened = { ...capture(cardFor(node)), offset: event.key === 'ArrowLeft' ? -WIDTH : WIDTH };
    paint(node, opened.offset);
    node.querySelector('.card-swipe-action:not([hidden])')?.focus({ preventScroll: true });
  });
  confirm.addEventListener('click', () => { if (pending) execute(pending.record, pending.action); });
  cancel.addEventListener('click', () => { pending = null; dialog.close(); render(); });
  dialog.addEventListener('cancel', () => { pending = null; setTimeout(render, 0); });
  retry.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    try { await refresh(); uncertain = false; say('已刷新，请核对会话后再操作'); }
    catch { say('连接未恢复，请稍后刷新'); }
    finally { busy = false; render(); }
  });
  return {
    decorate,
    get locked() { return Boolean(gesture) || busy || dialog.open; },
  };
}
