import { plainTerminal, terminalMenu, codexQuestionMenu, ompModelMenu } from './terminal-context.js';

const FOLLOW = /^(?:New activity · |New · )?↓ (?:Back to bottom|Bottom)(?: · esc)?$/;
const NUMBERED = /^\s*([›>]\s*)?(\d+)[.)]\s+(.+?)\s*$/;

function menuResult(kind, title, options, confirm) {
  const selected = options.findIndex(option => option.selected);
  if (selected < 0 || options.filter(option => option.selected).length !== 1 || options.length > 80) return null;
  return { kind, title, selected, confirm, options,
    identity: JSON.stringify([kind, title, options.map(option => [option.id, option.label])]) };
}

// Only live, structurally anchored controls become actions. Transcript prose is
// selectable text, never a source of arbitrary terminal input.
export function terminalActions(raw, harness, { truncated = false } = {}) {
  const result = { latest: null, menu: null };
  if (truncated) return result;
  const lines = plainTerminal(raw).split('\n');
  let end = lines.length - 1;
  while (end >= 0 && !lines[end].trim()) end--;
  if (harness === 'codex' || harness === 'parked-codex') {
    const question = codexQuestionMenu(raw);
    if (question) {
      let start = end;
      while (start >= 0 && !NUMBERED.test(lines[start])) start--;
      while (start > 0 && (NUMBERED.test(lines[start - 1]) || !lines[start - 1].trim())) start--;
      const options = lines.slice(start, end + 1).flatMap((line, index) => {
        const match = NUMBERED.exec(line);
        return match ? [{ id: match[2], label: match[3], selected: Boolean(match[1]), line: start + index }] : [];
      });
      // Selecting an answer is separate from submitting it, including "Other".
      result.menu = menuResult('question', question.identity, options, false);
      return result;
    }
    if (terminalMenu(raw)) {
      const title = lines.findLastIndex(line =>
        /^\s*(?:Select (?:Model(?: and Effort)?|Reasoning (?:Level|Effort)(?: for .+)?|Effort|Mode)|Advanced Reasoning)\s*$/i.test(line));
      if (title < 0 || !/\benter\b.*\besc\s+(?:back|cancel)\b/i.test(lines[end])) return result;
      const options = lines.slice(title + 1, end).flatMap((line, index) => {
        const match = NUMBERED.exec(line);
        return match ? [{ id: match[2], label: match[3], selected: Boolean(match[1]), line: title + index + 1 }] : [];
      });
      result.menu = menuResult('codex-menu', lines[title].trim(), options, true);
      if (result.menu) result.menu.sessionConfirm = /\bs session\b/i.test(lines[end]);
      return result;
    }
    for (let index = end; index >= Math.max(0, end - 12); index--) {
      const label = lines[index].trim();
      if (!FOLLOW.test(label)) continue;
      const after = lines.slice(index + 1, end + 1);
      const prompt = after.findIndex(line => /^\s*[›»](?:\s|$)/.test(line));
      if (index !== end && (prompt < 0 || after.slice(0, prompt).some(line => line.trim()))) continue;
      result.latest = { line: index, label: /^(?:New activity|New) ·/.test(label) ? '有新动态 · 回到最新' : '回到最新' };
      break;
    }
  } else if (harness === 'claude') {
    // Full-screen Claude Code shows "Jump to bottom (ctrl+End) ↓" or
    // "N new message(s) (ctrl+End) ↓" only while its transcript is scrolled up.
    // The hint can share a row with transcript text, so that row stays visible.
    for (let index = end; index >= Math.max(0, end - 12); index--) {
      if (!/(?:^|\s{4})(?:Jump to bottom|\d+ new messages?) \(ctrl\+End\) ↓\s*$/i.test(lines[index])) continue;
      result.latest = { line: null, label: '回到最新' };
      break;
    }
  } else if (harness === 'agy' || harness === 'parked-agy') {
    // Full-screen agy displays "↓ N lines" right above its composer rule when scrolled up.
    for (let index = end; index >= Math.max(0, end - 12); index--) {
      const match = /^\s*↓\s+(\d+)\s+lines?\s*$/i.exec(lines[index]);
      if (!match) continue;
      result.latest = { line: null, label: '回到最新', lines: Number(match[1]) };
      break;
    }
  } else if (harness === 'omp') {
    const menu = ompModelMenu(raw);
    // The two-column provider hub has different focus ownership. Its existing
    // directional controls remain available; only the session picker is mapped.
    if (menu?.kind !== 'picker' || menu.subdialog) return result;
    const start = lines.findIndex(line => /^\s*╭─ Switch Model ─/.test(line));
    const options = [];
    let inModels = false;
    for (let index = start + 1; index < end; index++) {
      const match = /^\s*│\s*(.*?)\s*│\s*$/.exec(lines[index]);
      if (!match) continue;
      const text = match[1];
      if (/🔍\s*>/.test(text)) { inModels = true; continue; }
      if (!inModels || !text || text === menu.footer || /^[─┄━ ]+$/.test(text)) continue;
      if (!/^(?:❯\s*)?[\w][\w./:+-]*(?:\s.*)?$/.test(text)) continue;
      options.push({ id: String(options.length), label: text.replace(/^❯\s*/, ''),
        selected: text.startsWith('❯'), line: index });
    }
    result.menu = menuResult('omp-picker', lines[start]?.trim(), options, true);
  }
  return result;
}

// Full-screen Claude Code: progress notes and tool calls start with "●" and
// indent their continuation rows; the turn's final answer starts flush-left,
// and a finished turn ends with "✻ Worked for … · done HH:MM" or the next "❯".
const CLAUDE_DONE = /^[✻✶✳✢✽*·]\s+\S+ for \d.*·\s*done\b/;
const CLAUDE_SPINNER = /^[✻✶✳✢✽*·]\s+\S+…/;
const CLAUDE_TOOL = /^●\s+[\w.-]+(?:\s+-\s+[\w.-]+)?(?:\s+\(MCP\))?\(/;

// Frame rows where a finished turn's final answer begins, top to bottom. Rows
// before `limit` (the composer) only; `live` means the transcript's end is in
// view, so an idle turn ending right above the composer counts too.
export function claudeAnswerStarts(lines, { limit = lines.length, live = false } = {}) {
  const boundary = row => row > 0 && (/^❯(?:\s|$)/.test(lines[row]) || CLAUDE_DONE.test(lines[row]));
  const ends = [];
  for (let row = 1; row < limit; row++) if (boundary(row)) ends.push(row);
  if (live && !lines.slice(Math.max(0, limit - 8), limit).some(line => CLAUDE_SPINNER.test(line))) ends.push(limit);
  const starts = [];
  for (const end of ends) {
    let row = end - 1;
    while (row >= 0 && !boundary(row) && !/^●/.test(lines[row])) row--;
    // The turn's start is above the frame (row 0 may be the pinned prompt).
    if (row < 0) continue;
    let start = row + 1;
    while (start < end && !(/^\S/.test(lines[start]) && !/^[●❯※]/.test(lines[start]))) start++;
    if (start < end) starts.push(start);
    else if (/^●/.test(lines[row]) && !CLAUDE_TOOL.test(lines[row])) starts.push(row);
  }
  return [...new Set(starts)].sort((a, b) => a - b);
}
