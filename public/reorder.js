export function setupReorder({ api, getView, refresh, onManualOrder }) {
  const dialog = document.getElementById('agent-order');
  const list = document.getElementById('order-list');
  const status = document.getElementById('order-status');
  let busy = false;
  let uncertain = false;

  async function move(scope, workspaceId, id, beforeId, expectedOrder) {
    if (busy || uncertain) return;
    busy = true;
    status.textContent = '正在同步桌面顺序…';
    render();
    try {
      await api('/api/order', { method: 'POST',
        body: JSON.stringify({ scope, workspaceId, id, beforeId, expectedOrder }) });
      onManualOrder();
      await refresh();
      status.textContent = '已同步桌面顺序';
    } catch (error) {
      uncertain = !['order_changed', 'order_busy', 'invalid_order', 'invalid_order_target',
        'herdr_unavailable', 'remote_unavailable', 'remote_busy', 'remote_profile_disabled'].includes(error.message);
      status.textContent = error.message === 'order_changed'
        ? '电脑顺序已变化，已刷新，请重新选择。'
        : uncertain ? '移动结果未确认，请点“刷新顺序”核对后再操作。'
          : `移动未完成：${error.message}`;
      await refresh();
    } finally { busy = false; render(); }
  }

  function arrows(scope, workspaceId, id, order) {
    const controls = document.createElement('div');
    controls.className = 'order-controls';
    const index = order.indexOf(id);
    for (const [label, offset] of [['↑', -1], ['↓', 1]]) {
      const button = document.createElement('button');
      button.type = 'button'; button.textContent = label;
      button.setAttribute('aria-label', offset < 0 ? '上移' : '下移');
      button.disabled = busy || uncertain || index + offset < 0 || index + offset >= order.length;
      button.addEventListener('click', () => {
        const beforeId = offset < 0 ? order[index - 1] : order[index + 2] ?? null;
        move(scope, workspaceId, id, beforeId, order);
      });
      controls.appendChild(button);
    }
    const select = document.createElement('select');
    select.setAttribute('aria-label', '移到第几位');
    select.disabled = busy || uncertain;
    for (let n = 0; n < order.length; n++) {
      const option = document.createElement('option');
      option.value = n; option.textContent = `第 ${n + 1} 位`;
      option.selected = n === index;
      select.appendChild(option);
    }
    select.addEventListener('change', () => {
      const rest = order.filter(value => value !== id);
      move(scope, workspaceId, id, rest[Number(select.value)] ?? null, order);
    });
    controls.appendChild(select);
    return controls;
  }

  function render() {
    const view = getView();
    if (!view) return;
    const groups = new Map();
    for (const workspace of view.workspaces) {
      const machineId = workspace.machineId ?? '';
      const source = machineId
        ? view.sources?.find(entry => entry.id === machineId)
        : { label: '本机', connected: view.herdr.connected };
      if (!source?.connected) continue;
      if (!groups.has(machineId)) groups.set(machineId, { label: source.label, workspaces: [] });
      groups.get(machineId).workspaces.push(workspace);
    }
    const fragment = document.createDocumentFragment();
    for (const sourceGroup of groups.values()) {
      const sourceHeading = document.createElement('p');
      sourceHeading.className = 'workspace-heading';
      sourceHeading.textContent = sourceGroup.label;
      fragment.appendChild(sourceHeading);
      const spaceOrder = sourceGroup.workspaces.map(workspace => workspace.id);
      for (const workspace of sourceGroup.workspaces) {
        const group = document.createElement('section');
        group.className = 'order-group';
        const heading = document.createElement('div');
        heading.className = 'order-row order-heading';
        const name = document.createElement('strong');
        name.textContent = workspace.label;
        heading.append(name, arrows('workspaces', null, workspace.id, spaceOrder));
        group.appendChild(heading);
        const order = workspace.tabs.map(tab => tab.id);
        for (const tab of workspace.tabs) {
          const row = document.createElement('div');
          row.className = 'order-row'; row.dataset.orderTab = tab.id;
          const text = document.createElement('span');
          const cards = view.agents.filter(card => card.tabId === tab.id);
          text.textContent = cards.map(card => card.title).join(' / ') || tab.label || '终端';
          text.title = text.textContent;
          row.append(text, arrows('tabs', workspace.id, tab.id, order));
          group.appendChild(row);
        }
        fragment.appendChild(group);
      }
    }
    list.replaceChildren(fragment);
  }
  document.getElementById('order-open').addEventListener('click', async () => {
    dialog.showModal(); render(); await refresh(); render();
  });
  document.getElementById('order-close').addEventListener('click', () => dialog.close());
  document.getElementById('order-refresh').addEventListener('click', async () => {
    await refresh(); uncertain = false; render(); status.textContent = '已读取当前桌面顺序';
  });
}
