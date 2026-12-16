import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { parseToml } from './toml.mjs';

const fail = (code, status = 400) => Object.assign(new Error(code), { code, status });
const ACTIVE = ['creating', 'terminal-created', 'starting-agent'];
const RECORD_LIMIT = 256, RECORD_KEEP = 192;
export class SessionCreator {
  constructor(config, runner, logger) {
    this.config = config;
    this.file = path.join(config.stateDir, 'created-sessions.json');
    this.records = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {};
    this.pending = new Map();
    this.logger = logger;
    this.jobs = new Map();
    for (const record of Object.values(this.records)) {
      if (ACTIVE.includes(record.phase)) {
        record.phase = record.paneId ? 'agent-start-unconfirmed' : 'creation-unconfirmed';
        record.error = 'service_restarted';
      }
    }
    this.save();
    this.runner = runner ?? (args => new Promise((resolve, reject) => {
      execFile(config.herdrExecutable, args, { windowsHide: true, timeout: args.includes('start') ? 105000 : 45000, maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8' }, (err, stdout) => err ? reject(fail('session_operation_unconfirmed', 502)) : resolve(stdout));
    }));
  }
  async get(operationId) {
    const record = Object.hasOwn(this.records, operationId) ? this.records[operationId] : null;
    if (!record) throw fail('operation_not_found', 404);
    if (record.phase === 'agent-start-unconfirmed') await this.reconcile(record);
    return structuredClone(record);
  }
  // 手机新建会话的默认位置跟电脑上点 new tab 一致：目录用 Herdr config.toml 的 [terminal] new_cwd，
  // 工作区用 panel.config.json 的 defaultWorkspace（默认 debug+dev）。每次打开新建窗口读一次，改了 Herdr 配置不用重启面板。
  defaults() {
    let cwd = null;
    try { cwd = parseToml(fs.readFileSync(this.config.herdrConfigPath, 'utf8')).terminal?.new_cwd; } catch {}
    if (typeof cwd !== 'string' || !/^(?:[A-Z]:[\\/]|\\\\)/i.test(cwd)
      || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) cwd = null;
    return { cwd, workspace: this.config.defaultWorkspace ?? 'debug+dev' };
  }
  list() {
    const records = Object.values(this.records).reverse();
    return { active: records.filter(r => ACTIVE.includes(r.phase)), defaults: this.defaults(),
      recentDirectories: records.map(r => ({ machineId: r.target.machineId, cwd: r.target.cwd }))
        .filter((r, i, all) => all.findIndex(p => p.machineId === r.machineId && p.cwd === r.cwd) === i).slice(0, 32) };
  }
  async run(record, args, stage) {
    const start = Date.now();
    try {
      const prefix = record.target.machineId ? ['--machine', record.target.machineId] : [];
      const parsed = JSON.parse(await this.runner([...prefix, ...args]));
      if (parsed.error) throw fail('herdr_operation_failed', 502);
      return parsed.result ?? parsed;
    } catch (err) {
      if (stage) this.logger?.warn('session stage failed', { phase: stage, ms: Date.now() - start, code: err.code ?? 'session_operation_unconfirmed' });
      throw err;
    } finally {
      if (stage) {
        (record.timings ??= {})[stage] = Date.now() - start;
        this.logger?.info('session stage', { phase: stage, ms: record.timings[stage] });
      }
    }
  }
  async reconcile(record) {
    if (!record.paneId) return false;
    try {
      const result = await this.run(record, ['api', 'snapshot']);
      const paneId = record.paneId.replace(/^r:[^:]+:/, '');
      const terminalId = record.terminalId?.replace(/^r:[^:]+:/, '');
      if (!terminalId) return false;
      const pane = (result.snapshot ?? result).panes.find(p => p.pane_id === paneId);
      if (pane?.terminal_id !== terminalId) return false;
      if (pane.agent === record.target.harness || record.target.harness === 'terminal') {
        record.phase = 'ready'; delete record.error; this.save(); return true;
      }
    } catch {}
    return false;
  }
  // Drop the oldest settled operations so the journal never fills up for good;
  // anything still running or awaited keeps its record.
  prune() {
    let excess = Object.keys(this.records).length - RECORD_KEEP;
    for (const [id, record] of Object.entries(this.records)) {
      if (excess <= 0) break;
      if (ACTIVE.includes(record.phase) || this.pending.has(id) || this.jobs.has(id)) continue;
      delete this.records[id]; excess--;
    }
    this.save();
  }
  save() {
    fs.mkdirSync(this.config.stateDir, { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.records), { mode: 0o600 });
    // Windows scanners can briefly hold the journal; keep the atomic replacement.
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(`${this.file}.tmp`, this.file); break; }
      catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 4) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * 2 ** attempt);
      }
    }
  }
  async create(input) {
    const { operationId, machineId = '', workspaceId = '', cwd, harness = 'codex', label = '' } = input;
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(operationId ?? '')) throw fail('invalid_operation_id');
    if (!['codex', 'omp', 'claude', 'agy', 'terminal'].includes(harness)) throw fail('unsupported_harness');
    if (machineId && !this.config.remoteMachineIds.includes(machineId)) throw fail('unknown_machine', 404);
    if (machineId && harness === 'agy') throw fail('harness_requires_local_machine');
    if (workspaceId && !/^w[0-9A-Z]+$/.test(workspaceId)) throw fail('invalid_workspace');
    if (typeof cwd !== 'string' || cwd.length > 1024 || /[\x00-\x1f]/.test(cwd)
        || !(machineId ? /^\// : /^(?:[A-Z]:[\\/]|\\\\|\/)/i).test(cwd)) throw fail('absolute_directory_required');
    if (!machineId && !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw fail('directory_not_found');
    if (typeof label !== 'string' || label.length > 80 || /[\x00-\x1f]/.test(label)) throw fail('invalid_label');
    const target = { machineId, workspaceId, cwd, harness, label };
    const prior = Object.hasOwn(this.records, operationId) ? this.records[operationId] : null;
    if (prior) {
      if (JSON.stringify(prior.target) !== JSON.stringify(target)) throw fail('operation_id_conflict', 409);
      return this.pending.get(operationId) ?? this.get(operationId);
    }
    if (Object.keys(this.records).length >= RECORD_LIMIT) this.prune();
    if (Object.keys(this.records).length >= RECORD_LIMIT) throw fail('session_record_limit', 429);
    const record = { operationId, target, phase: 'creating', paneId: null, createdAt: Date.now(), timings: {} };
    this.records[operationId] = record;
    this.save();
    const work = this.execute(record);
    this.pending.set(operationId, work);
    try { return await work; } finally { this.pending.delete(operationId); }
  }
  async execute(record) {
    const { machineId, workspaceId, cwd, harness, label } = record.target;
    const run = (args, stage) => this.run(record, args, stage);
    let createAttempted = false;
    try {
      if (machineId) {
        const profiles = JSON.parse(await this.runner(['machine', 'list', '--json']));
        if (!profiles.some(p => p.id === machineId && p.enabled)) throw fail('remote_profile_disabled', 503);
      }
      if (workspaceId) {
        const snapshot = await run(['api', 'snapshot']);
        if (!(snapshot.snapshot ?? snapshot).workspaces.some(w => w.workspace_id === workspaceId)) {
          throw fail('workspace_not_found', 404);
        }
      }
      createAttempted = true;
      const made = await run(workspaceId
        ? ['tab', 'create', '--workspace', workspaceId, '--cwd', cwd, '--label', label || harness, '--no-focus']
        : ['workspace', 'create', '--cwd', cwd, '--label', label || path.basename(cwd) || harness, '--no-focus'], 'terminal-create');
      const pane = made.root_pane ?? made.pane;
      if (!pane?.pane_id || !pane.terminal_id) throw fail('created_pane_unknown', 502);
      record.paneId = machineId ? `r:${machineId}:${pane.pane_id}` : pane.pane_id;
      record.terminalId = machineId ? `r:${machineId}:${pane.terminal_id}` : pane.terminal_id;
      record.phase = 'terminal-created';
      this.save();
      if (harness !== 'terminal') {
        const job = this.startAgent(record, pane.pane_id).finally(() => this.jobs.delete(record.operationId));
        this.jobs.set(record.operationId, job);
        return structuredClone(record);
      }
      record.phase = 'ready';
    } catch (err) {
      record.phase = record.paneId ? 'agent-start-unconfirmed' : createAttempted ? 'creation-unconfirmed' : 'rejected';
      record.error = err.code ?? 'session_operation_unconfirmed';
    }
    this.save();
    return structuredClone(record);
  }
  async startAgent(record, paneId) {
    const shellStart = Date.now();
    try {
      let ready = false;
      do {
        const got = await this.run(record, ['pane', 'process-info', '--pane', paneId]);
        if ((got.process_info ?? got).shell_pid > 0) { ready = true; break; }
        await new Promise(resolve => setTimeout(resolve, 250));
      } while (Date.now() - shellStart < 15000);
      record.timings['shell-ready'] = Date.now() - shellStart;
      this.logger?.info('session stage', { phase: 'shell-ready', ms: record.timings['shell-ready'] });
      if (!ready) throw fail('shell_not_ready', 502);
      const got = await this.run(record, ['pane', 'get', paneId]);
      const live = got.pane ?? got;
      if (live.terminal_id !== record.terminalId.replace(/^r:[^:]+:/, '')) throw fail('pane_replaced', 409);
      if (live.agent === record.target.harness) { record.phase = 'ready'; this.save(); return; }
      if (live.agent) throw fail('pane_occupied', 409);
      record.phase = 'starting-agent'; this.save();
      const name = `phone-${record.target.harness}-${record.operationId.slice(-8).toLowerCase()}`;
      const args = ['agent', 'start', name, '--kind', record.target.harness,
        '--pane', paneId, '--timeout', '90000'];
      if (record.target.harness === 'claude') args.push('--', '--permission-mode', 'bypassPermissions');
      await this.run(record, args, 'agent-ready');
      // agent start 必须带名字；启动后清掉，和电脑上直接开的会话一样不显示 phone-xxx。清不掉不影响会话本身。
      await this.run(record, ['agent', 'rename', paneId, '--clear'], 'agent-rename').catch(() => {});
      record.phase = 'ready';
    } catch (err) {
      record.phase = 'agent-start-unconfirmed';
      record.error = err.code ?? 'session_operation_unconfirmed';
      await this.reconcile(record);
    }
    this.save();
  }
}
