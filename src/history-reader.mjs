import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

const PAGE_LINES = 200;
const PAGE_CHARS = 96000;
const CHUNK_BYTES = 65536;
const MAX_RECORD_BYTES = 64 * 1024 * 1024;
const HISTORY_FORMAT = 'conversation-v3';
const paths = new Map();
const fail = code => Object.assign(new Error(code), { code, status: 409 });
const fingerprint = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const inside = (root, file) => {
  const relative = path.relative(root, file);
  return relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

function roots(home, env) {
  return {
    claude: path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects'),
    codex: path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions'),
    omp: path.join(home, '.omp', 'agent', 'sessions'),
    pi: path.join(home, '.pi', 'agent', 'sessions'),
  };
}

async function entries(directory) {
  try { return await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

async function findSession(pane, home, env) {
  const ref = pane.agent_session;
  const agent = ref?.agent ?? pane.agent?.replace(/^parked-/, '');
  const root = roots(home, env)[agent];
  if (!root || !ref?.value) return null;
  const key = `${root}|${ref.kind}|${ref.value}`;
  const cached = paths.get(key);
  if (cached && cached.until > Date.now()) return cached.file;
  let file = null;
  if (ref.kind === 'path') {
    const candidate = await fs.realpath(ref.value).catch(() => null);
    const realRoot = await fs.realpath(root).catch(() => root);
    if (candidate && inside(realRoot, candidate) && candidate.endsWith('.jsonl')) file = candidate;
  } else if (/^[a-f0-9-]{36}$/i.test(ref.value)) {
    if (agent === 'claude') {
      const cwdDirectory = String(pane.cwd ?? '').replace(/[^a-zA-Z0-9]/g, '-');
      const directories = [cwdDirectory, ...(await entries(root)).filter(e => e.isDirectory()).map(e => e.name)];
      for (const directory of new Set(directories)) {
        const candidate = path.join(root, directory, `${ref.value}.jsonl`);
        if ((await fs.stat(candidate).catch(() => null))?.isFile()) { file = candidate; break; }
      }
    } else if (agent === 'codex') {
      // UUIDv7 carries the session's start date, matching the rollout directory.
      const date = new Date(Number.parseInt(ref.value.replaceAll('-', '').slice(0, 12), 16));
      const preferred = Number.isFinite(date.valueOf()) ? date.toISOString().slice(0, 10).replaceAll('-', path.sep) : '';
      const match = async directory => (await entries(directory))
        .find(e => e.isFile() && e.name.endsWith(`${ref.value}.jsonl`))?.name;
      const name = preferred && await match(path.join(root, preferred));
      if (name) file = path.join(root, preferred, name);
      if (!file) {
        for (const year of (await entries(root)).filter(e => e.isDirectory())) {
          for (const month of (await entries(path.join(root, year.name))).filter(e => e.isDirectory())) {
            for (const day of (await entries(path.join(root, year.name, month.name))).filter(e => e.isDirectory())) {
              const directory = path.join(root, year.name, month.name, day.name);
              const found = await match(directory);
              if (found) { file = path.join(directory, found); break; }
            }
            if (file) break;
          }
          if (file) break;
        }
      }
    }
  }
  if (file) {
    const realRoot = await fs.realpath(root);
    file = await fs.realpath(file);
    if (!inside(realRoot, file)) file = null;
  }
  if (paths.size >= 128) paths.delete(paths.keys().next().value);
  paths.set(key, { file, until: Date.now() + (file ? 60000 : 5000) });
  return file;
}

function textBlocks(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(block => {
    if (['text', 'input_text', 'output_text'].includes(block.type)) return block.text ?? '';
    if (['image', 'image_url', 'input_image'].includes(block.type)) return '[image]';
    return '';
  }).filter(Boolean).join('\n');
}

function visibleMessageText(text, role) {
  const output = [], lines = text.split('\n');
  let hidden = null, fence = null;
  for (let index = 0; index < lines.length; index++) {
    let line = lines[index];
    if (hidden) {
      const close = `</${hidden}>`, end = line.indexOf(close);
      if (end < 0) continue;
      line = line.slice(end + close.length);
      hidden = null;
      if (!line.trim()) continue;
    }
    const delimiter = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      output.push(line);
      if (delimiter?.[0] === fence[0] && delimiter.length >= fence.length
          && line.trim() === delimiter) fence = null;
      continue;
    }
    if (delimiter) { fence = delimiter; output.push(line); continue; }
    // These envelopes are hidden by the native clients, not part of the conversation.
    if (role === 'user' && /^# AGENTS\.md instructions for /.test(line)
        && lines.slice(index + 1, index + 4).find(value => value.trim())?.trim() === '<INSTRUCTIONS>') {
      hidden = 'INSTRUCTIONS';
      continue;
    }
    for (;;) {
      const tag = /^ {0,3}<(oai-mem-citation|environment_context|system-reminder|turn_aborted|skills_instructions|user_instructions|permissions instructions|collaboration_mode|local-command-caveat|local-command-stdout|command-name|command-message|command-args)>/.exec(line)?.[1];
      if (!tag || tag !== 'oai-mem-citation' && role !== 'user') break;
      const close = `</${tag}>`, end = line.indexOf(close);
      if (end < 0) { hidden = tag; line = ''; break; }
      line = line.slice(end + close.length).trimStart();
    }
    if (hidden || (lines[index].trim() && !line.trim())) continue;
    output.push(line);
  }
  return output.join('\n');
}

export function historyRecordText(record) {
  if (record.isMeta || record.isSidechain || record.isCompactSummary || record.isVisibleInTranscriptOnly
      || record.metadata?.compaction_output) return '';
  let message;
  if (record.type === 'response_item') message = record.payload;
  else if (['user', 'assistant', 'message'].includes(record.type)) message = record.message;
  if (!message || message.channel === 'analysis') return '';
  if (message.type && message.type !== 'message') return '';
  const role = message.role;
  if (!['user', 'assistant'].includes(role)) return '';
  const text = visibleMessageText(textBlocks(message.content), role);
  if (!text.trim()) return '';
  const label = role === 'user' ? 'USER' : 'ASSISTANT';
  const color = role === 'user' ? '94' : '32';
  return `\x1b[${color}m${label}\x1b[0m\n${text}\n\n`;
}

function decodeCursor(cursor, key) {
  if (!cursor) return null;
  if (typeof cursor !== 'string' || cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw fail('bad_history_cursor');
  let value;
  try { value = JSON.parse(Buffer.from(cursor, 'base64url').toString()); }
  catch { throw fail('bad_history_cursor'); }
  if (value.key !== key) throw fail('history_changed');
  if (!Number.isSafeInteger(value.before) || value.before < 0
      || value.chars != null && (!Number.isSafeInteger(value.chars) || value.chars < 1)
      || value.after != null && (!Number.isSafeInteger(value.after) || value.after < 0 || value.after > value.before)
      || value.skip != null && (!Number.isSafeInteger(value.skip) || value.skip < 0 || value.after == null)) throw fail('bad_history_cursor');
  return value;
}

const encodeCursor = value => Buffer.from(JSON.stringify(value)).toString('base64url');

async function* reverseRecords(handle, before) {
  let position = before, pending = Buffer.alloc(0), end = before, length = 0;
  let fragments = [];
  while (position > 0 || pending.length || fragments.length) {
    const newline = pending.lastIndexOf(10);
    if (newline >= 0) {
      const start = position + newline + 1;
      const tail = pending.subarray(newline + 1);
      const bytes = fragments.length ? Buffer.concat([tail, ...fragments.reverse()], length + tail.length) : tail;
      fragments = [];
      length = 0;
      pending = pending.subarray(0, newline);
      const recordEnd = end;
      end = start - 1;
      if (bytes.length) yield { raw: bytes.toString('utf8'), start, end: recordEnd };
      continue;
    }
    if (position === 0) {
      const bytes = fragments.length ? Buffer.concat([pending, ...fragments.reverse()], length + pending.length) : pending;
      yield { raw: bytes.toString('utf8'), start: 0, end };
      return;
    }
    if (pending.length) { fragments.push(pending); length += pending.length; }
    if (length > MAX_RECORD_BYTES) throw fail('history_record_too_large');
    const size = Math.min(CHUNK_BYTES, position);
    position -= size;
    const chunk = Buffer.alloc(size);
    const { bytesRead } = await handle.read(chunk, 0, size, position);
    if (bytesRead !== size) throw fail('history_changed');
    pending = chunk;
  }
}

function tailStart(text, lines, chars) {
  let start = Math.max(0, text.length - chars), found = 0;
  for (let index = text.length - 1; index >= start; index--) {
    if (text[index] === '\n' && ++found > lines) { start = index + 1; break; }
  }
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start])) start++;
  return start;
}

export function isAnswerRecord(record) {
  if (!record) return false;
  if (record.isSidechain || record.isMeta || record.isApiErrorMessage) return false;
  const message = record.type === 'response_item' ? record.payload : record.message;
  if (message?.role !== 'assistant' || !historyRecordText(record)) return false;
  if (record.type === 'response_item') return message.type === 'message'
    && (!message.channel || message.channel === 'final') && (!message.phase || message.phase === 'final_answer');
  if (record.type === 'assistant') {
    return !message.content?.some?.(block => block.type === 'tool_use')
      && (message.stop_reason === undefined || ['end_turn', 'max_tokens', 'stop_sequence'].includes(message.stop_reason));
  }
  return record.type === 'message' && !['analysis', 'commentary'].includes(message.channel)
    && !['toolUse', 'tool_use'].includes(message.stopReason)
    && !message.content?.some?.(block => ['toolCall', 'tool_use'].includes(block.type));
}

const parseRecord = raw => { try { return JSON.parse(raw); } catch { return null; } };
const beforeRecord = (key, record) => encodeCursor({ key, before: Math.max(0, record.start - 1) });
function recordPresentation(record, text, offset) {
  const message = record.parsed?.payload ?? record.parsed?.message;
  const role = message?.role;
  let fence = null, previous = '', table = '';
  // Supply only the enclosing block opener, never earlier conversation content.
  if (offset && role === 'assistant') {
    for (const match of text.slice(0, offset).matchAll(/[^\n]*\n/g)) {
      const line = match[0].slice(0, -1);
      const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        if (delimiter?.[1][0] === fence.marker[0] && delimiter[1].length >= fence.marker.length
            && !delimiter[2].trim()) fence = null;
      } else if (delimiter) {
        fence = { marker: delimiter[1], line };
        table = '';
      } else {
        if (previous.includes('|') && line.includes('|')
            && /^ {0,3}\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(line)) table = `${previous}\n${line}\n`;
        else if (!line.trim() || !line.includes('|')) table = '';
      }
      previous = line;
    }
  }
  return { role, continued: offset > 0, prefix: fence ? `${fence.line}\n` : table };
}

const recordPosition = (key, record, offset = 0, text = '') => ({
  cursor: encodeCursor({ key, before: record.end }), previousCursor: beforeRecord(key, record),
  answerStart: offset === 0 && isAnswerRecord(record.parsed),
  presentation: recordPresentation(record, text, offset),
});

async function* forwardRecords(handle, after, before) {
  let position = after, start = after, fragments = [], length = 0;
  while (position < before) {
    const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, before - position));
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
    if (bytesRead !== chunk.length) throw fail('history_changed');
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset);
      const piece = chunk.subarray(offset, newline < 0 ? chunk.length : newline);
      if (length + piece.length > MAX_RECORD_BYTES) throw fail('history_record_too_large');
      if (newline < 0) { fragments.push(piece); length += piece.length; break; }
      const bytes = fragments.length ? Buffer.concat([...fragments, piece], length + piece.length) : piece;
      const end = position + newline;
      if (bytes.length) yield { raw: bytes.toString('utf8'), start, end };
      fragments = [];
      length = 0;
      start = end + 1;
      offset = newline + 1;
    }
    position += bytesRead;
  }
  if (length) yield { raw: Buffer.concat(fragments, length).toString('utf8'), start, end: before };
}

function headEnd(text, lines, chars) {
  let end = Math.min(text.length, chars), count = 0;
  for (let i = 0; i < end; i++) {
    if (text[i] === '\n' && ++count >= lines) { end = i + 1; break; }
  }
  if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end--;
  return end;
}

async function readForwardHistory(handle, request, limit) {
  const { key } = request, fragments = [], records = [];
  let count = 0, chars = 0, scanned = 0, scannedChars = 0, newer = null, older = null, first = true;
  for await (const record of forwardRecords(handle, request.after, request.before)) {
    record.parsed = parseRecord(record.raw);
    const full = record.parsed ? historyRecordText(record.parsed) : '';
    const skip = record.start === request.after ? request.skip ?? 0 : 0;
    if (skip > full.length) throw fail('bad_history_cursor');
    if (first) {
      older = skip ? { key, before: record.end, chars: skip } : record.start ? { key, before: record.start - 1 } : null;
      first = false;
    }
    const text = full.slice(skip);
    const end = headEnd(text, limit - count, PAGE_CHARS - chars);
    const fragment = text.slice(0, end);
    if (fragment) {
      records.push({ offset: chars, ...recordPosition(key, record, skip, full) });
      fragments.push(fragment);
      chars += fragment.length;
      count += (fragment.match(/\n/g) ?? []).length;
    }
    newer = end < text.length ? { ...request, after: record.start, skip: skip + end }
      : record.end + 1 < request.before ? { ...request, after: record.end + 1, skip: 0 } : null;
    scannedChars += record.raw.length;
    if (end < text.length || count >= limit || chars >= PAGE_CHARS || ++scanned >= 256 || scannedChars >= 4 * 1024 * 1024) break;
  }
  return { text: fragments.join(''), ansi: true,
    history: { cursor: encodeCursor(request), nextCursor: older ? encodeCursor(older) : null,
      hasMore: Boolean(older), newerCursor: newer ? encodeCursor(newer) : null, kind: 'session', records } };
}

async function previousAnswer(handle, request, limit, size) {
  let selected = null, scanned = 0, bytes = 0, next = null;
  for await (const record of reverseRecords(handle, request.before)) {
    const parsed = parseRecord(record.raw);
    if (selected) {
      // Claude stores text/thinking blocks of one response as separate JSONL records.
      if (parsed?.type !== 'assistant' || !selected.id || parsed.message?.id !== selected.id) break;
      if (isAnswerRecord(parsed)) selected.start = record.start;
    } else if (parsed && isAnswerRecord(parsed)) {
      selected = { start: record.start, id: parsed.type === 'assistant' ? parsed.message?.id : null };
    }
    next = record.start ? { key: request.key, before: record.start - 1 } : null;
    bytes += record.raw.length;
    if (!selected && (++scanned >= 256 || bytes >= 4 * 1024 * 1024)) break;
  }
  if (!selected) return { answer: { found: false, nextCursor: next ? encodeCursor(next) : null } };
  const page = await readForwardHistory(handle, { key: request.key, before: size, after: selected.start, skip: 0 }, limit);
  return { ...page, answer: { found: true } };
}

export async function readSessionHistory(pane, { cursor, answer, lines = PAGE_LINES, home = os.homedir(), env = process.env } = {}) {
  const file = await findSession(pane, home, env);
  if (!file) return null;
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    const key = fingerprint(`${HISTORY_FORMAT}|${pane.terminal_id}|${pane.agent_session?.value}|${file}|${stat.birthtimeMs}`);
    const request = decodeCursor(cursor, key) ?? { key, before: stat.size };
    if (request.before > stat.size) throw fail('history_changed');
    const limit = Math.max(1, Math.min(PAGE_LINES, Math.trunc(lines) || PAGE_LINES));
    if (answer === 'previous') return await previousAnswer(handle, request, limit, stat.size);
    if (request.after != null) return await readForwardHistory(handle, request, limit);
    const fragments = [];
    const records = [];
    let count = 0, chars = 0, scanned = 0, scannedChars = 0, next = null;
    for await (const record of reverseRecords(handle, request.before)) {
      scannedChars += record.raw.length;
      const parsed = parseRecord(record.raw);
      const full = parsed ? historyRecordText(parsed) : '';
      let text = full;
      if (record.end === request.before && request.chars) text = text.slice(0, request.chars);
      const start = tailStart(text, limit - count, PAGE_CHARS - chars);
      const fragment = text.slice(start);
      if (fragment) {
        fragments.unshift(fragment);
        records.unshift({ length: fragment.length, ...recordPosition(key, { ...record, parsed }, start, full) });
        chars += fragment.length;
        count += (fragment.match(/\n/g) ?? []).length;
      }
      next = start > 0 ? { key, before: record.end, chars: start }
        : record.start > 0 ? { key, before: record.start - 1 } : null;
      if (start > 0 || count >= limit || chars >= PAGE_CHARS || ++scanned >= 256 || scannedChars >= 4 * 1024 * 1024) break;
    }
    let offset = 0;
    const positions = records.map(({ length, ...record }) => { const position = { offset, ...record }; offset += length; return position; });
    return { text: fragments.join(''), ansi: true,
      history: { cursor: encodeCursor(request), nextCursor: next ? encodeCursor(next) : null,
        hasMore: Boolean(next), kind: 'session', records: positions } };
  } finally { await handle.close(); }
}

export async function readNativeHistory(pane, { cursor, lines = PAGE_LINES, selection, lineEnd, recent }) {
  const key = fingerprint(`${pane.terminal_id}|native`);
  const total = (pane.scroll?.max_offset_from_bottom ?? 0) + (pane.scroll?.viewport_rows ?? 0);
  const request = decodeCursor(cursor, key) ?? { key, before: total };
  if (request.before > total) throw fail('history_changed');
  const start = Math.max(0, request.before - Math.min(PAGE_LINES, lines));
  try {
    if (!total) throw fail('selection_unavailable');
    const end = await lineEnd({ pane_id: pane.pane_id, cursor: { row: request.before - 1, col: 0 }, motion: 'line_end' });
    const result = await selection({ pane_id: pane.pane_id, anchor: { row: start, col: 0 }, cursor: end.cursor,
      content_revision: end.content_revision });
    return { text: `${result.text}\n`, ansi: false,
      history: { cursor: encodeCursor(request), nextCursor: start ? encodeCursor({ key, before: start }) : null,
        hasMore: start > 0, kind: 'terminal' } };
  } catch (error) {
    if (!['selection_unavailable', 'invalid_request', 'unknown_method'].includes(error.code) || cursor) throw error;
    const read = await recent(Math.min(PAGE_LINES, lines));
    return { ...read, history: { cursor: encodeCursor(request), nextCursor: null,
      hasMore: false, kind: 'terminal' } };
  }
}
