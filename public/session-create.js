export function setupSessionCreate({ api, getView, currentCard, refresh, openPane }) {
  const dialog = document.getElementById('new-session-dialog');
  const form = document.getElementById('new-session-form');
  const machine = document.getElementById('new-machine');
  const workspace = document.getElementById('new-workspace');
  const cwd = document.getElementById('new-cwd');
  const directories = document.getElementById('new-directories');
  const harness = document.getElementById('new-harness');
  const label = document.getElementById('new-label');
  const status = document.getElementById('new-session-status');
  const submit = document.getElementById('new-session-submit');
  const resultLink = document.getElementById('new-session-result');
  const again = document.getElementById('new-session-again');
  let operationId, resultPane, busy = false, timer, recent = [], defaults = {}, showing = false, pollUntil = 0;
  try { operationId = sessionStorage.getItem('phone-create-operation') || undefined; } catch {}
  function remember(id) {
    operationId = id;
    try { id ? sessionStorage.setItem('phone-create-operation', id) : sessionStorage.removeItem('phone-create-operation'); } catch {}
  }
  const active = phase => ['creating', 'terminal-created', 'starting-agent'].includes(phase);
  function paint(result) {
    remember(result.operationId); resultPane = result.paneId;
    busy = active(result.phase);
    form.hidden = true;
    submit.disabled = true; submit.hidden = true;
    for (const control of [machine, workspace, cwd, harness, label]) control.disabled = busy;
    resultLink.hidden = !resultPane;
    again.hidden = busy;
    again.textContent = result.phase === 'rejected' ? '修改后重试' : '新建另一会话';
    for (const [control, value] of [[cwd, result.target?.cwd], [label, result.target?.label], [harness, result.target?.harness]]) {
      if (value !== undefined) control.value = value;
    }
    const name = [...harness.options].find(option => option.value === result.target?.harness)?.textContent ?? 'Agent';
    status.textContent = ({
      creating: '正在创建终端…',
      'terminal-created': `终端已创建 → 等待 Shell → 启动 ${name}`,
      'starting-agent': `终端已创建 → 正在启动 ${name}…`,
      ready: `终端已创建 → ${result.target?.harness === 'terminal' ? '终端' : name} 已就绪`,
      'agent-start-unconfirmed': '终端已创建，启动结果尚未确认。请打开终端查看；不要重复创建。',
      'creation-unconfirmed': '终端创建结果未知。请关闭后刷新列表核对，不要重复创建。',
      rejected: result.error === 'workspace_not_found' ? '未创建终端：工作区已不存在，请重新选择。'
        : result.error === 'remote_profile_disabled' ? '未创建终端：云端连接已停用，请更换机器。'
        : '未创建终端：准备阶段失败，请检查连接和创建选项。',
    })[result.phase] ?? '正在核对进度…';
  }
  async function poll() {
    clearTimeout(timer);
    try { paint(await api(`/api/sessions/${operationId}`)); }
    catch (error) {
      if (error.status === 404 || Date.now() >= pollUntil) {
        busy = false; again.hidden = false;
        status.textContent = error.status === 404 ? '未找到创建记录。请先刷新列表核对终端，再决定是否新建。'
          : '暂时无法确认结果。请刷新列表核对终端；不会重复创建。';
      } else status.textContent = '暂时无法读取进度，正在重新连接；不会重复创建。';
    }
    if (busy) timer = setTimeout(poll, 1000);
    else refresh().catch(() => {});
  }
  const option = (value, text) => {
    const node = document.createElement('option');
    node.value = value; node.textContent = text;
    return node;
  };
  // 默认放进当前会话所在的工作区，没有就放进常用工作区（debug+dev），和电脑上点 new tab 一样；
  // 「新工作区」只在手动选择时才建，放在列表最后。
  function updateWorkspaces(selected = '') {
    const view = getView();
    const listed = view.workspaces
      .filter(w => (w.machineId ?? '') === machine.value)
      .map(w => option(w.id.replace(/^r:[a-f0-9]{32}:/, ''), w.label));
    workspace.replaceChildren(...listed, option('', '新工作区'));
    const home = listed.find(o => o.textContent === defaults.workspace);
    workspace.value = listed.some(o => o.value === selected) ? selected : (home ?? listed[0])?.value ?? '';
    updateDirectories();
  }
  function updateHarnesses(preferred = harness.value) {
    harness.querySelector('[value="agy"]').disabled = Boolean(machine.value);
    harness.value = [...harness.options].some(o => o.value === preferred && !o.disabled)
      ? preferred : 'codex';
  }
  function updateDirectories() {
    const view = getView();
    const selected = view.workspaces.find(w => (w.machineId ?? '') === machine.value
      && w.id.replace(/^r:[a-f0-9]{32}:/, '') === workspace.value);
    const cards = view.agents.filter(c => (c.machineId ?? '') === machine.value
      && (!workspace.value || c.workspaceId.replace(/^r:[a-f0-9]{32}:/, '') === workspace.value));
    // 常用工作区固定从 Herdr 的 new_cwd 开始，不跟着当前选中的会话跑到别的项目目录。
    const homeCwd = !machine.value && selected?.label === defaults.workspace ? defaults.cwd : null;
    const workspacePaths = [homeCwd, selected?.cwd, ...cards.filter(c => c.focused).map(c => c.cwd),
      ...cards.map(c => c.cwd)].filter(Boolean);
    const recentPaths = recent.filter(r => r.machineId === machine.value).map(r => r.cwd);
    const paths = [...new Set((workspace.value ? [...workspacePaths, ...recentPaths]
      : [...recentPaths, ...workspacePaths]).filter(Boolean))].slice(0, 8);
    directories.replaceChildren(...paths.map(p => option(p, p)));
    cwd.value = (workspace.value ? workspacePaths.find(Boolean) : paths[0]) ?? '';
  }
  async function show() {
    if (showing) return;
    showing = true;
    try {
    document.getElementById('terminal-settings').close();
    if (busy) { if (!dialog.open) dialog.showModal(); return; }
    let inventory;
    try { inventory = await api('/api/sessions'); recent = inventory.recentDirectories; defaults = inventory.defaults ?? {}; }
    catch { status.textContent = '无法核对已有创建进度，请刷新后再试。'; if (!dialog.open) dialog.showModal(); submit.disabled = true; return; }
    let saved;
    if (operationId) {
      try { saved = await api(`/api/sessions/${operationId}`); }
      catch {
        status.textContent = '暂时无法核对此前的创建结果。请先刷新列表检查终端。';
        submit.disabled = true; again.hidden = false;
        if (!dialog.open) dialog.showModal(); return;
      }
    }
    if (saved || inventory.active.length) {
      paint(saved ?? inventory.active[0]); if (!dialog.open) dialog.showModal();
      pollUntil = Date.now() + 150000;
      if (busy) poll(); return;
    }
    const view = getView(), card = currentCard();
    if (!view) return;
    operationId = undefined; resultPane = null;
    submit.disabled = false; submit.hidden = false; status.textContent = ''; resultLink.hidden = true;
    form.hidden = false;
    again.hidden = true;
    for (const control of [machine, workspace, cwd, harness, label]) control.disabled = false;
    machine.replaceChildren(option('', '本机'), ...(view.sources ?? []).map(s => option(s.id, s.label)));
    machine.value = card?.machineId ?? '';
    updateWorkspaces((card?.workspaceId ?? '').replace(/^r:[a-f0-9]{32}:/, ''));
    updateHarnesses(card?.harness ?? 'codex');
    label.value = '';
    if (!dialog.open) dialog.showModal();
    } finally { showing = false; }
  }
  document.getElementById('new-session').addEventListener('click', show);
  document.getElementById('new-session-more').addEventListener('click', show);
  document.getElementById('new-session-close').addEventListener('click', () => dialog.close());
  window.visualViewport?.addEventListener('resize', () => requestAnimationFrame(() => requestAnimationFrame(() => {
    if (dialog.open && [cwd, label].includes(document.activeElement)) document.activeElement.scrollIntoView({ block: 'nearest' });
  })));
  cwd.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); label.focus(); }
  });
  label.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
  });
  machine.addEventListener('change', () => { updateWorkspaces(); updateHarnesses(); });
  workspace.addEventListener('change', updateDirectories);
  again.addEventListener('click', () => { remember(undefined); show(); });
  resultLink.addEventListener('click', async () => {
    try { await refresh(); dialog.close(); openPane(resultPane); }
    catch { status.textContent = '暂时无法打开终端，请恢复连接后再试。'; }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || submit.disabled) return;
    remember(operationId ?? `new_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`);
    const payload = { operationId, machineId: machine.value, workspaceId: workspace.value,
      cwd: cwd.value.trim(), harness: harness.value, label: label.value.trim() };
    busy = true; submit.disabled = true; submit.hidden = true; status.textContent = '正在创建终端…';
    form.hidden = true;
    again.hidden = true; pollUntil = Date.now() + 150000;
    document.activeElement?.blur();
    for (const control of [machine, workspace, cwd, harness, label]) control.disabled = true;
    try {
      const result = await api('/api/sessions', { method: 'POST', body: JSON.stringify(payload) });
      paint(result);
      refresh().catch(() => {});
      if (busy) poll();
    } catch (err) {
      const errors = { directory_not_found: '目录不存在', absolute_directory_required: '请输入完整目录路径',
        harness_requires_local_machine: 'agy 目前只支持本机，请切换到「本机」。',
        workspace_not_found: '工作区已不存在，请重新选择', remote_profile_disabled: '云端连接已停用' };
      if (err.status && err.status < 500) {
        busy = false; submit.disabled = false; submit.hidden = false;
        form.hidden = false;
        remember(undefined);
        for (const control of [machine, workspace, cwd, harness, label]) control.disabled = false;
        status.textContent = errors[err.message] ?? '创建请求被拒绝，请检查输入后重试。';
      } else {
        status.textContent = '连接中断，正在核对创建结果；不会重复创建。';
        poll();
      }
    }
  });
}
