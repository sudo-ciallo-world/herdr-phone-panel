import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { codexContext, plainTerminal } from '../public/terminal-context.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const fail = (reason, status = 409) => Object.assign(new Error(reason), { reason, status });
const unresolved = r => !['confirmed', 'rejected', 'acknowledged'].includes(r.phase);
const fields = ['operationId', 'paneId', 'terminalId', 'command', 'phase', 'outcome', 'reason',
  'textAttempted', 'submitAttempted', 'draftClearAttempted', 'createdAt', 'updatedAt'];
const publicRecord = r => r ? Object.fromEntries(fields.map(k => [k, r[k]])) : null;
const draftHash = text => createHash('sha256').update(text).digest('hex');

// Only panel writes are serialized. Desktop simultaneous editing remains a
// documented race: Herdr does not expose atomic compare-and-write.
export function createCodexCommands({ pipe, verifyIdentity, stateDir,
  submit = (paneId) => pipe.call('pane.send_keys', { pane_id: paneId, keys: ['enter'] }) }) {
  const records = new Map();
  const locks = new Map();
  const file = path.join(stateDir, 'command-operations.json');
  if (fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(saved) || saved.length > 256) throw new Error('invalid command journal');
    for (const r of saved) {
      if (!/^[a-zA-Z0-9_-]{8,64}$/.test(r.operationId) || !['/model', '/plan'].includes(r.command)) {
        throw new Error('invalid command journal record');
      }
      if (unresolved(r)) { r.phase = 'unknown'; r.reason = 'service_restarted'; locks.set(r.terminalId, r.operationId); }
      records.set(r.operationId, r);
    }
  }
  function persist() {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify([...records.values()].map(publicRecord)), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }
  function update(r, patch) {
    Object.assign(r, patch, { updatedAt: Date.now() });
    // If this fails before a write, stop. Never write without recorded intent.
    persist();
  }
  async function read(paneId) {
    const response = await pipe.call('pane.read', { pane_id: paneId, source: 'visible', lines: 1000,
      format: 'ansi', strip_ansi: false });
    const frame = response.read ?? response;
    const runningRejections = {};
    for (const match of plainTerminal(frame.text).matchAll(/^\s*■ '(\/(?:model|plan))' is disabled while a task is in progress\.\s*$/gm)) {
      runningRejections[match[1]] = (runningRejections[match[1]] ?? 0) + 1;
    }
    return { ...codexContext(frame.text, frame), runningRejections };
  }
  async function verify(r) {
    const card = await verifyIdentity(r.paneId, r.terminalId);
    if (card.harness !== 'codex') throw fail('harness_changed');
    return card;
  }
  function confirmed(r, context) {
    return r.command === '/model' ? context.state === 'menu'
      : context.planActive && context.state === 'empty';
  }
  async function execute(r) {
    try {
      const card = await verify(r);
      const initial = await read(r.paneId);
      if (r.command === '/model' && initial.state === 'menu') {
        update(r, { phase: 'confirmed', outcome: 'model-menu', reason: 'already_open' });
        return r;
      }
      if (r.command === '/plan' && initial.planActive && initial.state === 'empty') {
        update(r, { phase: 'confirmed', outcome: 'plan-active', reason: 'already_active' });
        return r;
      }
      if (initial.state === 'dirty' && r.replaceDraftHash) {
        if (initial.running || card.status === 'working') throw fail('running_draft');
        if (draftHash(initial.draft) !== r.replaceDraftHash) throw fail('draft_changed');
        const beforeClearCard = await verify(r);
        const beforeClear = await read(r.paneId);
        if (beforeClear.running || beforeClearCard.status === 'working') throw fail('running_draft');
        if (beforeClear.state !== 'dirty' || draftHash(beforeClear.draft) !== r.replaceDraftHash) throw fail('draft_changed');
        update(r, { phase: 'clearing-draft', draftClearAttempted: true });
        // Verified in an owned Codex 0.160.0 console: one Ctrl+C on a dirty,
        // idle composer clears it without submitting or exiting. Never repeat.
        await pipe.call('pane.send_keys', { pane_id: r.paneId, keys: ['ctrl+c'] });
        const clearedAt = Date.now();
        let emptyFrames = 0;
        while (Date.now() - clearedAt < 2400) {
          await sleep(200);
          emptyFrames = (await read(r.paneId)).state === 'empty' ? emptyFrames + 1 : 0;
          if (emptyFrames >= 2) break;
        }
        if (emptyFrames < 2) throw fail('draft_clear_not_confirmed');
      } else if (initial.state !== 'empty') throw fail(initial.reason);
      await verify(r);
      // A second preflight catches edits/late frames between the first read and send.
      const fresh = await read(r.paneId);
      if (fresh.state !== 'empty') throw fail(fresh.reason);
      update(r, { phase: 'settling', textAttempted: true });
      await pipe.call('pane.send_text', { pane_id: r.paneId, text: r.command });
      const sentAt = Date.now();
      let stable = 0;
      while (Date.now() - sentAt < 2400) {
        await sleep(200);
        const context = await read(r.paneId);
        stable = context.state === 'dirty' && context.draft === r.command ? stable + 1 : 0;
        if (stable >= 2 && Date.now() - sentAt >= 600) break;
      }
      if (stable < 2) {
        update(r, { phase: 'staged', reason: 'paste_not_confirmed' });
        return r;
      }
      await verify(r);
      const beforeSubmit = await read(r.paneId);
      if (beforeSubmit.state !== 'dirty' || beforeSubmit.draft !== r.command) {
        update(r, { phase: 'staged', reason: 'composer_changed' });
        return r;
      }
      update(r, { phase: 'confirming', submitAttempted: true });
      // 0.160 accepted a bare Herdr Enter here; 0.172 on Windows ignores it and
      // only the native console Enter (the one ordinary prompts use) submits.
      await submit(r.paneId, r.terminalId);
      const submittedAt = Date.now();
      while (Date.now() - submittedAt < 4200) {
        await sleep(200);
        const context = await read(r.paneId);
        if (confirmed(r, context)) {
          await verify(r);
          update(r, { phase: 'confirmed', outcome: r.command === '/model' ? 'model-menu' : 'plan-active', reason: null });
          return r;
        }
        // Only a newly rendered, explicit CLI rejection settles the operation.
        // Old transcript errors cannot unlock an ambiguous new submission.
        if (context.state === 'empty' &&
            (context.runningRejections[r.command] ?? 0) > (beforeSubmit.runningRejections[r.command] ?? 0)) {
          await verify(r);
          update(r, { phase: 'rejected', reason: 'cli_command_disabled_running' });
          return r;
        }
      }
      update(r, { phase: 'unknown', reason: 'confirmation_timeout' });
    } catch (err) {
      update(r, { phase: r.textAttempted || r.draftClearAttempted ? 'unknown' : 'rejected', reason: err.reason ?? err.code ?? 'command_error' });
    } finally {
      if (!unresolved(r)) locks.delete(r.terminalId);
    }
    return r;
  }
  return {
    async preview({ paneId, terminalId }) {
      return this.withWrite(terminalId, async () => {
        const card = await verify({ paneId, terminalId });
        const context = await read(paneId);
        if (context.state !== 'dirty') throw fail(context.reason);
        if (context.running || card.status === 'working') throw fail('running_draft');
        // Returned only to the authenticated phone on explicit preview. Never
        // persisted in the journal, logs, preferences or server state.
        return { text: context.draft, hash: draftHash(context.draft) };
      });
    },
    state(terminalId) {
      const id = locks.get(terminalId);
      return typeof id === 'string' ? publicRecord(records.get(id)) : null;
    },
    async withWrite(terminalId, fn) {
      if (locks.has(terminalId)) throw fail('terminal_operation_locked', 423);
      locks.set(terminalId, true);
      try { return await fn(); }
      finally { if (locks.get(terminalId) === true) locks.delete(terminalId); }
    },
    async start(input) {
      const old = records.get(input.operationId);
      if (old) {
        if (['paneId', 'terminalId', 'command'].some(k => old[k] !== input[k])) throw fail('operation_id_conflict');
        await old.promise;
        return publicRecord(old);
      }
      if (locks.has(input.terminalId)) throw fail('terminal_operation_locked', 423);
      for (const [id, r] of records) {
        if (records.size < 256) break;
        if (!unresolved(r)) records.delete(id);
      }
      if (records.size >= 256) throw fail('command_records_full', 429);
      const r = { ...input, phase: 'preflight', outcome: null, reason: null, textAttempted: false,
        submitAttempted: false, draftClearAttempted: false, createdAt: Date.now(), updatedAt: Date.now() };
      locks.set(r.terminalId, r.operationId);
      records.set(r.operationId, r);
      r.promise = execute(r);
      await r.promise;
      return publicRecord(r);
    },
    async recover({ paneId, terminalId, operationId }) {
      const r = records.get(operationId);
      if (!r || r.paneId !== paneId || r.terminalId !== terminalId) throw fail('unknown_operation');
      if (!['unknown', 'staged'].includes(r.phase)) throw fail('operation_still_running');
      await verify(r);
      const context = await read(paneId);
      if (!['menu', 'dirty', 'empty'].includes(context.state)) throw fail('viewport_not_verified');
      if (confirmed(r, context)) update(r, { phase: 'confirmed',
        outcome: r.command === '/model' ? 'model-menu' : 'plan-active', reason: 'recovered_by_viewport' });
      else update(r, { phase: 'acknowledged', reason: 'user_verified_no_automatic_retry' });
      locks.delete(terminalId);
      return publicRecord(r);
    },
  };
}
