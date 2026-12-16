import Sortable from './vendor/sortable.js';

// DOM rows are only insertion anchors. The concurrency guard always contains
// every desktop tab, including tabs hidden by search or the shell filter.
export function cardOrderRequest(card, rows, expectedOrder, retentionTab) {
  const index = rows.findIndex(row => row.paneId === card.paneId);
  if (index < 0 || !expectedOrder.includes(card.tabId)) return null;
  const next = rows.slice(index + 1).find(row => row.workspaceId === card.workspaceId && row.tabId !== card.tabId);
  const beforeId = next?.tabId ?? null;
  if (beforeId !== null && !expectedOrder.includes(beforeId)) return null;
  const desired = expectedOrder.filter(id => id !== card.tabId);
  desired.splice(beforeId === null ? desired.length : desired.indexOf(beforeId), 0, card.tabId);
  if (retentionTab && expectedOrder.includes(retentionTab) &&
      expectedOrder.indexOf(card.tabId) > expectedOrder.indexOf(retentionTab) &&
      desired.indexOf(card.tabId) > desired.indexOf(retentionTab)) return null;
  if (JSON.stringify(desired) === JSON.stringify(expectedOrder)) return null;
  return { scope: 'tabs', workspaceId: card.workspaceId, id: card.tabId, beforeId, expectedOrder };
}

export function setupCardDrag({ list, feedback, message, retry, api, getView, refresh, render, onManualOrder }) {
  let gesture = null;
  let press = null;
  let busy = false;
  let uncertain = false;
  let suppressUntil = 0;
  let dismissTimer;
  let sortable;
  const say = (text, needsRefresh = false) => {
    clearTimeout(dismissTimer);
    message.textContent = text;
    retry.hidden = !needsRefresh;
    feedback.hidden = !text;
  };
  const cardFor = node => getView()?.agents.find(card => card.paneId === node?.dataset.pane);
  const allowed = card => {
    if (!card || card.separator) return false;
    const view = getView();
    const connected = card.remote ? card.sourceConnected : view?.herdr.connected;
    return Boolean(connected && view?.workspaces.find(workspace => workspace.id === card.workspaceId)?.tabs.length > 1);
  };
  const rows = () => [...list.children].filter(node => node.matches('.card') && !node.classList.contains('drag-floating'))
    .map(node => ({ paneId: node.dataset.pane, workspaceId: node.dataset.workspace, tabId: node.dataset.tab }));

  function finish() {
    gesture = null;
    list.classList.remove('order-dragging', 'order-saving');
    if (!busy) render();
    if (!uncertain) dismissTimer = setTimeout(() => { feedback.hidden = true; }, 3000);
  }
  function startHold(event) {
    if (event.target.closest('.card-wake, .card-swipe-action, .card-children')) return;
    if (event.target.closest('.card') && (event.type === 'pointerdown' || !press)) {
      press = { at: Date.now() };
    }
    if (gesture || busy || uncertain || (event.button !== undefined && event.button !== 0)) return;
    if (event.touches?.length > 1) return;
    const node = event.target.closest('.card');
    const card = cardFor(node);
    if (!allowed(card)) return;
    const workspace = getView().workspaces.find(workspace => workspace.id === card.workspaceId);
    const retentionTab = getView().agents.find(item => item.workspaceId === card.workspaceId &&
      item.retentionSeparator)?.tabId;
    gesture = { card, retentionTab, expectedOrder: workspace.tabs.map(tab => tab.id),
      chosen: false, started: false, cancelled: false };
  }
  function released(event) {
    // Touch scrolling emits pointercancel before touchend. Keep its original
    // node alive until touchend so Sortable receives the release and cleans up.
    if (event.pointerType === 'touch') return;
    if (press && Date.now() - press.at >= 420) suppressUntil = Date.now() + 700;
    const previousPress = press;
    setTimeout(() => {
      if (press !== previousPress) return;
      press = null;
      if (!gesture && !busy) render();
    }, 80);
    if (!gesture) return;
    if (event.type.endsWith('cancel')) gesture.cancelled = true;
    const current = gesture;
    // Let the browser deliver a normal tap's click before replacing its node.
    setTimeout(() => {
      if (gesture === current && !current.started && !busy) {
        if (current.chosen) { suppressUntil = Date.now() + 700; say(''); }
        finish();
      }
    }, 60);
  }
  function cancel() {
    if (!gesture) return;
    gesture.cancelled = true;
    if (gesture.chosen) suppressUntil = Date.now() + 700;
    // End through the library's public event path, including its scroll timers.
    list.ownerDocument.dispatchEvent(new Event('touchcancel', { bubbles: true }));
  }
  async function dropped(event) {
    const current = gesture;
    if (!current) return;
    suppressUntil = Date.now() + 700;
    const point = event.originalEvent?.changedTouches?.[0] ?? event.originalEvent;
    if (Number.isFinite(point?.clientX) && Number.isFinite(point?.clientY)) {
      const bounds = list.getBoundingClientRect();
      const target = cardFor(list.ownerDocument.elementFromPoint(point.clientX, point.clientY)?.closest('.card'));
      if (point.clientX < bounds.left || point.clientX > bounds.right || point.clientY < bounds.top
        || point.clientY > bounds.bottom || (target && target.workspaceId !== current.card.workspaceId)) {
        current.cancelled = true;
      }
    }
    const order = !current.cancelled && event.oldIndex !== event.newIndex
      && cardOrderRequest(current.card, rows(), current.expectedOrder);
    const request = order && cardOrderRequest(current.card, rows(), current.expectedOrder, current.retentionTab);
    if (!request) {
      say(current.cancelled ? '已取消移动' : order ? '运行区自动排序，拖过分隔线可休眠或唤醒' : '');
      finish();
      return;
    }
    busy = true;
    gesture = null;
    list.classList.remove('order-dragging');
    list.classList.add('order-saving');
    say('正在同步电脑顺序…');
    try {
      await api('/api/order', { method: 'POST', body: JSON.stringify(request) });
      onManualOrder();
      await refresh();
      say('已同步电脑顺序');
    } catch (error) {
      uncertain = !['order_changed', 'order_busy', 'invalid_order_target', 'herdr_unavailable'].includes(error.message);
      say(error.message === 'order_changed' ? '电脑顺序已变化，已刷新，请重新拖动'
        : uncertain ? '移动结果未确认，请刷新顺序核对' : '移动未完成，请稍后再试', uncertain);
      await refresh();
    } finally {
      busy = false;
      finish();
    }
  }

  list.addEventListener('pointerdown', startHold, true);
  list.addEventListener('touchstart', startHold, { capture: true, passive: true });
  for (const type of ['pointerup', 'pointercancel', 'touchend', 'touchcancel']) {
    list.ownerDocument.addEventListener(type, released, true);
  }
  list.addEventListener('click', event => {
    if (Date.now() < suppressUntil || gesture?.chosen || busy || (press && Date.now() - press.at >= 420)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  list.addEventListener('contextmenu', event => {
    if (event.target.closest('.card:not(.separator)')) event.preventDefault();
  });
  list.ownerDocument.addEventListener('keydown', event => {
    if (event.key === 'Escape' && gesture) { event.preventDefault(); cancel(); }
  });
  list.ownerDocument.addEventListener('visibilitychange', () => {
    if (document.hidden) cancel();
  });
  retry.addEventListener('click', async () => {
    retry.disabled = true;
    try {
      await api('/api/session');
      await refresh();
      uncertain = false;
      say('已读取电脑顺序');
    } catch { say('连接未恢复，请稍后刷新顺序', true); }
    finally { retry.disabled = false; }
  });
  sortable = new Sortable(list, {
    draggable: '.card',
    filter: (event, node) => Boolean(event.target.closest('.card-wake, .card-swipe-action, .card-children')) || busy || uncertain || !allowed(cardFor(node)),
    preventOnFilter: false,
    delay: 420,
    delayOnTouchOnly: false,
    touchStartThreshold: 8,
    fallbackTolerance: 3,
    forceFallback: true,
    supportPointer: false,
    fallbackOnBody: true,
    animation: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 140,
    chosenClass: 'drag-chosen',
    ghostClass: 'drag-slot',
    fallbackClass: 'drag-floating',
    scroll: list,
    bubbleScroll: false,
    scrollSensitivity: 65,
    scrollSpeed: 8,
    onChoose: () => {
      if (!gesture) return;
      gesture.chosen = true;
      suppressUntil = Date.now() + 700;
      list.classList.add('order-dragging');
      say('正在移动');
      for (const node of list.children) {
        if (node.dataset.tab === gesture.card.tabId && node.dataset.pane !== gesture.card.paneId) {
          node.classList.add('drag-companion');
        }
      }
    },
    onStart: () => { if (gesture) gesture.started = true; },
    onMove: event => {
      const target = cardFor(event.related);
      if (!gesture || !target || target.workspaceId !== gesture.card.workspaceId || target.tabId === gesture.card.tabId) {
        if (target && gesture && target.workspaceId !== gesture.card.workspaceId) say('只能在同一工作区内换序');
        return false;
      }
      say('正在移动');
      return true;
    },
    onEnd: dropped,
  });
  return {
    get locked() { return Boolean(press) || Boolean(gesture) || busy; },
    get dragging() { return Boolean(gesture?.chosen); },
    yieldToSwipe() { gesture = null; press = null; },
    cancel,
    sortable,
  };
}
