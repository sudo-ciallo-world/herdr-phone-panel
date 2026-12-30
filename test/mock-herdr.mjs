// Mock Herdr named-pipe server used by the test suite. It speaks the same
// NDJSON protocol and records every request so tests can assert that the panel
// only ever calls allowlisted methods.
import crypto from 'node:crypto';
import net from 'node:net';
import { StringDecoder } from 'node:string_decoder';

export function testPipeName(label = 'test') {
  return `\\\\.\\pipe\\herdr-phone-panel-${label}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
}

export function fixtureSnapshot() {
  return {
    version: '0.0.0-test',
    protocol: 21,
    focused_workspace_id: 'w1',
    focused_tab_id: 'w1:t1',
    focused_pane_id: 'w1:p1',
    workspaces: [
      { workspace_id: 'w1', number: 1, label: 'debug+dev', focused: true, pane_count: 3, tab_count: 2, active_tab_id: 'w1:t1', agent_status: 'working' },
      { workspace_id: 'w2', number: 2, label: 'osint', focused: false, pane_count: 1, tab_count: 1, active_tab_id: 'w2:t1', agent_status: 'idle' },
    ],
    tabs: [
      { tab_id: 'w1:t1', workspace_id: 'w1', number: 1, label: '1', focused: true, pane_count: 2, agent_status: 'working' },
      { tab_id: 'w1:t2', workspace_id: 'w1', number: 2, label: '2', focused: false, pane_count: 1, agent_status: 'blocked' },
      { tab_id: 'w2:t1', workspace_id: 'w2', number: 1, label: '1', focused: false, pane_count: 1, agent_status: 'idle' },
    ],
    panes: [
      { pane_id: 'w1:p1', terminal_id: 'term_a', workspace_id: 'w1', tab_id: 'w1:t1', focused: true, agent: 'codex', agent_status: 'working', terminal_title: '修复 herdr 手机端功能问题', terminal_title_stripped: '修复 herdr 手机端功能问题', revision: 4, cwd: 'X:\\projects\\debug+dev' },
      { pane_id: 'w1:p2', terminal_id: 'term_b', workspace_id: 'w1', tab_id: 'w1:t1', focused: false, agent: 'claude', agent_status: 'idle', terminal_title: 'Claude Code', terminal_title_stripped: 'Claude Code', revision: 1 },
      { pane_id: 'w1:p3', terminal_id: 'term_c', workspace_id: 'w1', tab_id: 'w1:t2', focused: false, agent: 'pi', agent_status: 'blocked', terminal_title: 'π - 需要确认', terminal_title_stripped: 'π - 需要确认', revision: 2 },
      { pane_id: 'w2:p1', terminal_id: 'term_d', workspace_id: 'w2', tab_id: 'w2:t1', focused: false, agent: 'omp', agent_status: 'idle', terminal_title: 'π > Execute thorough search skill', terminal_title_stripped: 'π > Execute thorough search skill', tokens: { model: 'deepseek-flash', harness_omp: 'omp', api_key: 'sk-should-never-be-exposed' }, revision: 7 },
    ],
    agents: [
      { terminal_id: 'term_a', agent: 'codex', agent_status: 'working', workspace_id: 'w1', tab_id: 'w1:t1', pane_id: 'w1:p1', focused: true, revision: 4, terminal_title_stripped: '修复 herdr 手机端功能问题' },
      { terminal_id: 'term_b', agent: 'claude', agent_status: 'idle', workspace_id: 'w1', tab_id: 'w1:t1', pane_id: 'w1:p2', focused: false, revision: 1, terminal_title_stripped: 'Claude Code' },
      { terminal_id: 'term_c', agent: 'pi', agent_status: 'blocked', workspace_id: 'w1', tab_id: 'w1:t2', pane_id: 'w1:p3', focused: false, revision: 2, terminal_title_stripped: 'π - 需要确认' },
      { terminal_id: 'term_d', agent: 'omp', agent_status: 'idle', workspace_id: 'w2', tab_id: 'w2:t1', pane_id: 'w2:p1', focused: false, revision: 7, terminal_title_stripped: 'π > Execute thorough search skill', tokens: { model: 'deepseek-flash', harness_omp: 'omp' } },
    ],
    layouts: [],
  };
}

export async function createMockHerdr({ label = 'test', pipePath: explicitPipe = null } = {}) {
  let snapshot = fixtureSnapshot();
  const requests = [];
  const sockets = new Set();
  const subscriptionSockets = new Set();
  const pipePath = explicitPipe ?? testPipeName(label);
  let paneText = 'line 1\nline 2\nline 3\n';

  const server = net.createServer((socket) => {
    sockets.add(socket);
    let buffer = '';
    const decoder = new StringDecoder('utf8');
    socket.on('close', () => {
      sockets.delete(socket);
      subscriptionSockets.delete(socket);
    });
    socket.on('error', () => {
      sockets.delete(socket);
      subscriptionSockets.delete(socket);
    });
    socket.on('data', (chunk) => {
      buffer += decoder.write(chunk);
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        const { id, method, params } = message;
        requests.push({ method, params, at: Date.now() });
        if (method === 'events.subscribe') {
          subscriptionSockets.add(socket);
          socket.write(`${JSON.stringify({ id, result: { type: 'subscription_started' } })}\n`);
          continue;
        }
        const reply = (body) => socket.write(`${JSON.stringify({ id, ...body })}\n`);
        switch (method) {
          case 'ping':
            reply({ result: { pong: true } });
            break;
          case 'session.snapshot':
            reply({ result: { snapshot } });
            break;
          case 'pane.get': {
            const pane = snapshot.panes.find((entry) => entry.pane_id === params.pane_id);
            if (!pane) {
              reply({ error: { code: 'pane_not_found', message: `pane ${params.pane_id} not found` } });
              break;
            }
            reply({ result: { type: 'pane_info', pane } });
            break;
          }
          case 'pane.read':
            if (!snapshot.panes.some((entry) => entry.pane_id === params.pane_id)) {
              reply({ error: { code: 'pane_not_found', message: `pane ${params.pane_id} not found` } });
              break;
            }
            reply({
              result: {
                read: {
                  pane_id: params.pane_id,
                  workspace_id: 'w1',
                  tab_id: 'w1:t1',
                  source: params.source ?? 'recent',
                  format: 'text',
                  text: typeof paneText === 'function' ? paneText(params, snapshot) : paneText,
                  revision: 3,
                  truncated: false,
                },
              },
            });
            break;
          case 'pane.copy_motion': {
            const text = typeof paneText === 'function' ? paneText({ ...params, source: 'all' }, snapshot) : paneText;
            const row = text.replace(/\r\n?/g, '\n').split('\n')[params.cursor.row] ?? '';
            reply({ result: { cursor: { row: params.cursor.row, col: Math.max(0, row.length - 1) }, content_revision: 0 } });
            break;
          }
          case 'pane.selection.read': {
            const text = typeof paneText === 'function' ? paneText({ ...params, source: 'all' }, snapshot) : paneText;
            const rows = text.replace(/\r\n?/g, '\n').split('\n').slice(params.anchor.row, params.cursor.row + 1);
            if (rows.length) rows[rows.length - 1] = rows.at(-1).slice(0, params.cursor.col + 1);
            reply({ result: { text: rows.join('\n') } });
            break;
          }
          case 'pane.send_text':
          case 'pane.send_keys':
          case 'pane.send_input':
            reply({ result: {} });
            break;
          case 'pane.scroll': {
            const pane = snapshot.panes.find(p => p.pane_id === params.pane_id);
            if (pane?.scroll) pane.scroll.offset_from_bottom = Math.min(pane.scroll.max_offset_from_bottom, params.offset_from_bottom);
            reply({ result: { pane } });
            break;
          }
          case 'workspace.create':
            reply({
              result: {
                type: 'workspace_created',
                workspace: {
                  workspace_id: 'wTEST',
                  number: 99,
                  label: params.label ?? 'test',
                  focused: false,
                  pane_count: 1,
                  tab_count: 1,
                  active_tab_id: 'wTEST:t1',
                  agent_status: 'unknown',
                },
              },
            });
            break;
          case 'workspace.close':
            reply({ result: {} });
            break;
          case 'pane.close': {
            const pane = snapshot.panes.find(row => row.pane_id === params.pane_id);
            if (!pane) { reply({ error: { code: 'pane_not_found' } }); break; }
            snapshot.panes = snapshot.panes.filter(row => row !== pane);
            snapshot.agents = snapshot.agents.filter(row => row.terminal_id !== pane.terminal_id);
            if (!snapshot.panes.some(row => row.tab_id === pane.tab_id)) {
              snapshot.tabs = snapshot.tabs.filter(row => row.tab_id !== pane.tab_id);
            }
            reply({ result: {} });
            break;
          }
          case 'tab.move': {
            const tab = snapshot.tabs.find(row => row.tab_id === params.tab_id);
            if (!tab) { reply({ error: { code: 'tab_not_found' } }); break; }
            const tabs = snapshot.tabs.filter(row => row.workspace_id === tab.workspace_id);
            const index = tabs.indexOf(tab);
            tabs.splice(index, 1);
            tabs.splice(params.insert_index - (params.insert_index > index ? 1 : 0), 0, tab);
            tabs.forEach((row, n) => { row.number = n + 1; });
            snapshot.tabs = snapshot.workspaces.flatMap(workspace => workspace.workspace_id === tab.workspace_id
              ? tabs : snapshot.tabs.filter(row => row.workspace_id === workspace.workspace_id));
            reply({ result: {} });
            break;
          }
          default:
            reply({ error: { code: 'unknown_method', message: `unsupported ${method}` } });
        }
      }
    });
    socket.on('end', () => { buffer += decoder.end(); });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(pipePath, resolve);
  });

  return {
    pipePath,
    server,
    requests,
    get snapshot() {
      return snapshot;
    },
    setSnapshot(next) {
      snapshot = next;
    },
    setPaneText(text) {
      paneText = text;
    },
    methods() {
      return requests.map((entry) => entry.method);
    },
    callsTo(method) {
      return requests.filter((entry) => entry.method === method);
    },
    emitEvent(payload) {
      for (const socket of subscriptionSockets) {
        socket.write(`${JSON.stringify(payload)}\n`);
      }
    },
    subscriptionCount() {
      return subscriptionSockets.size;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
