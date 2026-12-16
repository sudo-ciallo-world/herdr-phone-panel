import fs from 'node:fs';
import path from 'node:path';
import { isParkedAgent, baseAgent } from '../public/parked-agents.js';

export class SessionWaker {
  constructor({ stateDir, inspect, send, timeoutMs = 90000, now = Date.now }) {
    this.file = path.join(stateDir, 'wake-operations.json');
    this.records = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {};
    this.inspect = inspect; this.send = send; this.timeoutMs = timeoutMs; this.now = now;
    this.pending = new Map();
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.records), { mode: 0o600 });
    fs.renameSync(`${this.file}.tmp`, this.file);
  }
  async get(paneId, terminalId) {
    const record = Object.hasOwn(this.records, terminalId) ? this.records[terminalId] : null;
    if (!record || record.paneId !== paneId) return null;
    const card = await this.inspect(paneId, terminalId);
    if (record.phase === 'ready' && isParkedAgent(card.harness)) {
      delete this.records[terminalId]; this.save(); return null;
    }
    if (card.harness === (record.agent ?? 'codex')) { record.phase = 'ready'; delete record.error; }
    else if (this.now() - record.startedAt >= this.timeoutMs) {
      record.phase = 'unconfirmed'; record.error ??= 'wake_timeout';
    }
    this.save();
    return { ...record, timeoutMs: this.timeoutMs };
  }
  async start(paneId, terminalId) {
    if (this.pending.has(terminalId)) return this.pending.get(terminalId);
    const work = this.execute(paneId, terminalId);
    this.pending.set(terminalId, work);
    try { return await work; } finally { this.pending.delete(terminalId); }
  }
  async execute(paneId, terminalId) {
    // Persist before writing, so reconnects and service restarts never replay Enter.
    if (Object.hasOwn(this.records, terminalId)) {
      const prior = await this.get(paneId, terminalId);
      if (prior) return prior;
    }
    if (Object.keys(this.records).length >= 256) {
      // Unconfirmed wakes stop guarding against a repeat Enter once they are an hour old.
      for (const [id, value] of Object.entries(this.records)) {
        if (value.phase === 'ready' || (value.phase === 'unconfirmed' && this.now() - value.startedAt > 3600000)) delete this.records[id];
      }
      if (Object.keys(this.records).length >= 256) throw Object.assign(new Error('wake_record_limit'), { code: 'wake_record_limit', status: 429 });
    }
    const record = { paneId, terminalId, phase: 'waking', startedAt: this.now() };
    this.records[terminalId] = record;
    this.save();
    try {
      const card = await this.inspect(paneId, terminalId);
      if (!isParkedAgent(card.harness)) {
        delete this.records[terminalId]; this.save();
        throw Object.assign(new Error('pane_not_parked'), { code: 'pane_not_parked', status: 409 });
      }
      record.agent = baseAgent(card.harness);
      this.save();
      await this.send(paneId, terminalId, card.harness);
    } catch (error) {
      if (this.records[terminalId]) {
        record.phase = 'unconfirmed'; record.error = error.code ?? 'wake_unconfirmed'; this.save();
      }
      throw error;
    }
    return { ...record, timeoutMs: this.timeoutMs };
  }
}
