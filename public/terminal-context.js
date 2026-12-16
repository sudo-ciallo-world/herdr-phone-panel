// Shared conservative classifier. A viewport is evidence, not an agent API.
export function plainTerminal(raw) {
  return String(raw ?? '')
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\r/g, '');
}

export function terminalMenu(text) {
  if (codexQuestionMenu(text)) return true;
  if (ompModelMenu(text)) return true;
  if (claudeMenu(text)) return true;
  if (agyMenu(text)) return true;
  const tail = plainTerminal(text).slice(-9000);
  const lines = tail.trimEnd().split('\n');
  const end = lines.length - 1;
  const footer = lines.findLastIndex((line, i) => i >= end - 3
    && /^(?:\s*enter\s+(?:select|confirm|default)\b|\s*esc\s+(?:back|cancel)\b|\s*选择模型\s*$)/i.test(line));
  if (footer < 0 || !/(?:^\s*[>›]\s*\d+[.)]|^\s*Select (?:Model|Reasoning|Effort)|^\s*选择模型)/im.test(lines.slice(0, footer + 1).join('\n'))) return false;
  // The Codex/OMP status footer can remain visible under an active selector.
  return footer === end || (footer === end - 1 && isCodexStatusFooter(lines, end)
    && !lines.slice(footer + 1).some(line => /^\s*[›»]\s/.test(line)))
    || (footer === end - 2 && isOmpStatusFooter(lines, end - 1));
}

export function claudeMenu(raw) {
  const lines = plainTerminal(raw).trimEnd().split('\n');
  const footer = lines.at(-1).trim();
  if (/^(?:←\/→ to adjust · )?(?:s to use this session only · )?Enter to save · Esc to cancel$/i.test(footer)) {
    const start = lines.findLastIndex(line => /^\s*Select model\s*$/i.test(line));
    if (start < 0) return null;
    const options = lines.slice(start + 1, -1).flatMap((line, offset) => {
      const row = /^\s*(❯\s*)?(\d+)\.\s+/.exec(line);
      return row ? [{ id: row[2], line: start + offset + 1, active: Boolean(row[1]) }] : [];
    });
    const selected = options.findIndex(option => option.active);
    if (selected >= 0) return { kind: 'model', selected, options, selection: lines[options[selected].line].trim() };
  }
  if (/^Enter to confirm · Esc to cancel$/i.test(footer)) {
    const selected = lines.findLastIndex((line, i) => i >= lines.length - 15 && /^\s*❯\s+\S/.test(line));
    if (selected >= 0 && lines.slice(selected, -1).some(line => /^\s*(?:❯\s+)?\d+\.\s+|^\s*Yes, I trust this folder\s*$/.test(line))) {
      return { kind: 'confirm', selected, selection: lines[selected].trim() };
    }
  }
  if (/^(?:↓ to navigate · ↑ to switch tabs|←\/→ to switch tabs(?: · ↓ to navigate)?) · Esc to go back$/i.test(footer)) {
    const start = lines.findLastIndex(line => /^\s*Settings\s+Status\s+Config\s+Usage(?:\s+Stats)?\s*$/.test(line));
    const selected = lines.findLastIndex((line, i) => i > start && /^\s*❯\s+\S/.test(line));
    if (start >= 0) return { kind: 'config', selected, selection: selected < 0 ? '' : lines[selected].trim() };
  }
  return null;
}

// Antigravity (agy) draws its pickers above a two-line statusline, so the
// "Keyboard: … enter Select … esc Go Back" footer is never the last line.
// The slash-command completion footer ("· tab Complete") is not a menu.
export function agyMenu(raw) {
  const lines = plainTerminal(raw).trimEnd().split('\n');
  const footer = lines.findLastIndex((line, i) => i >= lines.length - 4
    && /^\s*Keyboard:\s.*\benter\s+(?:Select|Confirm)\b.*\besc\s+(?:Go Back|Back|Cancel)\b/i.test(line));
  if (footer < 0 || lines.slice(footer + 1).some(line => /^\s*>\s|Keyboard:/.test(line))) return null;
  const start = lines.findLastIndex((line, i) => i < footer && /^\s*Switch Model\s*$/i.test(line));
  const from = start >= 0 ? start + 1 : Math.max(0, footer - 25);
  const selected = lines.findLastIndex((line, i) => i >= from && i < footer && /^\s*>\s+\S/.test(line));
  if (selected < 0) return null;
  const adjustable = /←\/→\s*Effort/i.test(lines[footer]);
  return {
    kind: start >= 0 ? 'model' : 'picker',
    selected,
    effort: adjustable ? agyEffort(lines, from, footer) ?? '' : null,
    selection: lines[selected].trim(),
    footer: lines[footer].trim(),
  };
}

// agy's input box sits between the last two ─── rules; empty shows a bare ">".
// true = provably empty, false = has text, null = no input box on screen.
export function agyComposerEmpty(raw) {
  const lines = plainTerminal(raw).trimEnd().split('\n');
  const rule = line => /^\s*─{8,}\s*$/.test(line);
  const bottom = lines.findLastIndex(rule);
  if (bottom < 0 || bottom < lines.length - 6) return null;
  const top = lines.findLastIndex((line, i) => i < bottom && rule(line));
  if (top < 0 || bottom - top < 2) return null;
  const box = lines.slice(top + 1, bottom);
  if (!/^\s*>/.test(box[0])) return null;
  return box.length === 1 && /^\s*>\s*$/.test(box[0]);
}

// Slider row "Effort ◂ ●━━◉──○ ▸" with a label row under it; the knob is ◉.
function agyEffort(lines, from, footer) {
  const row = lines.findLastIndex((line, i) => i >= from && i < footer && /^\s*Effort\s+◂/.test(line));
  const knob = row >= 0 ? lines[row].indexOf('◉') : -1;
  if (knob < 0) return null;
  const labels = [...(lines[row + 1] ?? '').matchAll(/\S+/g)].map(m => ({ word: m[0], at: m.index + m[0].length / 2 }));
  if (!labels.length) return null;
  return labels.reduce((best, item) => Math.abs(item.at - knob) < Math.abs(best.at - knob) ? item : best).word;
}

// Claude's model picker shows "● High effort ←/→ to adjust" above its footer.
export function claudeEffort(raw) {
  const lines = plainTerminal(raw).trimEnd().split('\n').slice(-6);
  const line = lines.findLast(value => /\beffort\s+←\/→ to adjust/i.test(value));
  return line ? /([A-Za-z]+)\s+effort\b/i.exec(line)?.[1] ?? '' : null;
}

// Retained async questions have a distinct footer, including free-text questions
// that have no numbered choices. Old transcript examples must not lock input.
export function codexQuestionMenu(raw) {
  const lines = plainTerminal(raw).split('\n');
  let end = lines.length - 1;
  while (end >= 0 && !lines[end].trim()) end--;
  if (end < 0 || !/\b(?:submit|skip|main prompt|prev question|next question|queued messages|option \d)\b/.test(lines[end])) return null;
  const footer = lines.slice(Math.max(0, end - 3), end + 1).join(' ').trim();
  if (!/\bskip\b/.test(footer) || !/\b(?:main prompt|prev question)\b/.test(footer)
      || !/\bsubmit\b/.test(footer)) return null;
  const key = /(\S+)\s+submit\b/.exec(footer)?.[1]?.toLowerCase();
  const submitKey = /^(?:(?:ctrl|alt|shift)\+)*(?:enter|[a-z])$/.test(key ?? '') ? key : null;
  let footerStart = end;
  while (footerStart > 0 && /\b(?:submit|skip|main prompt|prev question|next question|queued messages|option \d)\b/.test(lines[footerStart - 1])) footerStart--;
  let contentEnd = footerStart - 1;
  while (contentEnd > 0 && !lines[contentEnd].trim()) contentEnd--;
  let blockStart = contentEnd;
  while (blockStart > 0 && lines[blockStart - 1].trim()) blockStart--;
  const block = lines.slice(blockStart, contentEnd + 1);
  const options = block.map((line, n) => ({ line, n, match: /^\s*(›\s*)?(\d+)\.\s+(.*)/.exec(line) })).filter(row => row.match);
  const selected = options.find(row => row.match[1]);
  const selection = selected?.line.trim() ?? '';
  let titleEnd = blockStart - 1;
  while (titleEnd > 0 && !lines[titleEnd].trim()) titleEnd--;
  let titleStart = titleEnd;
  while (titleStart > 0 && lines[titleStart - 1].trim()) titleStart--;
  const identity = lines.slice(titleStart, titleEnd + 1).map(line => line.trim()).join('\n');
  const editing = !options.length || selected === options.at(-1);
  let draft = '';
  if (editing) {
    const rawLines = String(raw).replace(/\r/g, '').split('\n');
    const inputStart = selected ? blockStart + selected.n : blockStart;
    let input = rawLines.slice(inputStart, contentEnd + 1).join('\n');
    if (selected) {
      // Strip visible numbering but retain its ANSI state for placeholder detection.
      const prefix = /^\s*›\s*\d+\.\s?/.exec(plainTerminal(input))?.[0].length ?? 0;
      let consumed = 0;
      input = [...input.matchAll(/\x1b\[[0-?]*[ -/]*[@-~]|[^\x1b]/g)]
        .map(([token]) => token.startsWith('\x1b') || consumed++ >= prefix ? token : '').join('');
    }
    if (!dimPlaceholder(input)) draft = plainTerminal(input).trim();
  }
  return { footer, selection, submitKey, identity, hasDraft: Boolean(draft) };
}

// OMP's hub and session picker are distinct overlays, not Codex numbered lists.
export function ompModelMenu(raw) {
  const lines = plainTerminal(raw).split('\n');
  const start = lines.findIndex(line => /^\s*╭─ (?:Switch Model|Models) ─/.test(line));
  if (start < 0) return null;
  const frame = lines.slice(start);
  const end = frame.findIndex(line => /^\s*╰─+╯\s*$/.test(line));
  if (end < 0 || lines.slice(start + end + 1).some(line => line.trim())) return null;
  const hub = /^\s*╭─ Models ─/.test(frame[0]);
  const rows = frame.slice(1, end).filter(line => /^\s*│/.test(line));
  const footer = rows.at(-1)?.replace(/^\s*│\s*|\s*│\s*$/g, '').trim() ?? '';
  if (!/⏎|↑\/↓|→.*\[/.test(footer)) return null;
  const selection = rows.filter(line => line.includes('❯')).map(line =>
    line.split('│').find(part => part.includes('❯'))?.trim()).filter(Boolean).join('\n');
  const subdialog = hub && !/type to search/.test(footer);
  return { kind: hub ? 'hub' : 'picker', footer, selection, subdialog,
    scope: hub && /↑\/↓ providers/.test(footer),
    search: !subdialog && rows.some(line => /🔍\s*>/.test(line)) };
}

// Custom desktop footers need not include a context counter. Use the same
// boundary for command preflight and the phone's pinned statusline.
export function isCodexStatusFooter(lines, index) {
  const line = lines[index].trim();
  if (/^[›»]/.test(line)) return false;
  if (/\bContext\s+\d+%\s+left\b/i.test(line)) return true;
  return /^(?:gpt|codex|o\d)[\w.-]*\s+(?:minimal|low|medium|high|xhigh|max|ultra|none)(?:\s+Fast(?:\s+(?:on|off))?)?\s*[·│]/i.test(line)
    && /[·│]\s*(?:[A-Z]:[\\/]|\/\S)/i.test(line)
    && lines.slice(Math.max(0, index - 5), index).some(value => /^\s*[›»](?:\s|$)/.test(value))
    && lines.slice(index + 1).every(value =>
      !value.trim() || /^\s*(?:\?\s+for shortcuts\b|⚠.*\bwarnings?\b|f2\s+to view\b)/i.test(value));
}

export function isOmpStatusFooter(lines, index) {
  return /^π\s*(?:▶|>)/.test(lines[index].trim())
    && /▶[─━┃│╎]+\d+(?:\.\d+)?%/.test(lines[index])
    && /^╰─(?:\s+⇧⇥ to change thinking effort)?\s*$/.test(lines[index + 1]?.trim() ?? '')
    && lines.slice(index + 2).every(line => !line.trim());
}

export function ompContext(raw, { truncated = false } = {}) {
  const lines = plainTerminal(raw).split('\n');
  const footer = lines.findLastIndex((line, index) =>
    index >= lines.length - 8 && isOmpStatusFooter(lines, index));
  return { planActive: !truncated && footer >= 0
    && /(?:>|▶)\s*🗺\uFE0F?\s*Plan\s*(?=>|▶|$)/.test(lines[footer]) };
}

function dimPlaceholder(raw) {
  let dim = false;
  let seen = false;
  // A typed prompt is normal intensity. Only all-dim glyphs may be a placeholder.
  for (const token of raw.matchAll(/\x1b\[([0-9;]*)m|([^\x1b])/g)) {
    if (token[1] !== undefined) {
      const codes = token[1].split(';').map(Number);
      for (let n = 0; n < codes.length; n += 1) {
        const code = codes[n];
        if ([38, 48, 58].includes(code)) {
          if (codes[n + 1] === 2) n += 4;
          else if (codes[n + 1] === 5) n += 2;
          continue;
        }
        if (code === 0 || code === 22) dim = false;
        else if (code === 2) dim = true;
      }
    } else if (/\S/.test(token[2])) {
      seen = true;
      if (!dim) return false;
    }
  }
  return seen;
}

export function codexContext(raw, { truncated = false } = {}) {
  const text = plainTerminal(raw);
  const lines = text.split('\n');
  // Slash completion says "switch to Plan mode" before the command runs.
  // Accept only a footer field, never prompt text or completion descriptions.
  const planActive = lines.slice(-5).some((line, offset, tail) => {
    const index = lines.length - tail.length + offset;
    if (!isCodexStatusFooter(lines, index) && !/context left/i.test(line)) return false;
    return /(?:^|[·│•]|\s{2,})\s*Plan mode(?:\s*\([^)\n]*\))?(?:\s|$)/i.test(line)
      || lines.slice(index + 1).some(value => /^\s*Plan mode(?:\s*\([^)\n]*\))?\s*$/i.test(value));
  });
  if (truncated) return { state: 'unknown', planActive, reason: 'truncated_viewport' };
  if (terminalMenu(text)) return { state: 'menu', planActive, reason: 'terminal_menu' };
  let activity = -1;
  for (let n = Math.max(0, lines.length - 12); n < lines.length; n++) {
    if (/\b(?:Working|Thinking|Reconnecting)\s*\(|esc to interrupt/i.test(lines[n])) activity = n;
  }
  const running = activity >= 0;
  // The footer can switch to "tab to queue message ... context left" during input.
  let footer = -1;
  for (let n = lines.length - 1; n >= Math.max(0, lines.length - 8); n -= 1) {
    if (isCodexStatusFooter(lines, n) || /context left/i.test(lines[n])) { footer = n; break; }
  }
  // During a turn Codex can hide its footer while keeping the composer active.
  // Only a prompt below the current activity marker may replace that boundary.
  if (running && footer <= activity) footer = lines.length;
  if (footer < 0) return { state: 'unknown', planActive, running, reason: 'composer_boundary_unknown' };
  // A long status line wraps (Codex 0.172 adds window/usage fields), leaving
  // "Context N% left" on a later row. Start the footer at its model row so the
  // wrapped part above is not mistaken for draft text.
  for (let k = 1; k <= 3 && footer - k >= 0; k += 1) {
    const above = lines[footer - k];
    if (!above.trim() || /^\s*[›»](?:\s|$)/.test(above)) break;
    if (/^\s*(?:gpt|codex|o\d)[\w.-]*\s+(?:minimal|low|medium|high|xhigh|max|ultra|none)\b.*[·│]/i.test(above)) {
      footer -= k;
      break;
    }
  }
  let prompt = -1;
  for (let n = footer - 1; n >= Math.max(0, footer - 30); n -= 1) {
    if (/^\s*[›»](?:\s|$)/.test(lines[n])) { prompt = n; break; }
  }
  if (prompt < 0 || (running && prompt <= activity)) return {
    state: running ? 'busy' : 'unknown', planActive, running,
    reason: 'composer_boundary_unknown',
  };
  const draft = [lines[prompt].replace(/^\s*[›»]\s?/, ''), ...lines.slice(prompt + 1, footer)].join('\n').trim();
  const rawLines = String(raw).replace(/\r/g, '').split('\n');
  const rawDraft = [rawLines[prompt]?.slice(rawLines[prompt].search(/[›»]/) + 1) ?? '',
    ...rawLines.slice(prompt + 1, footer)].join('\n');
  const placeholder = draft && dimPlaceholder(rawDraft);
  return { state: !draft || placeholder ? 'empty' : 'dirty', planActive, running,
    reason: placeholder ? 'dim_placeholder' : draft ? 'terminal_draft' : 'empty_composer',
    // Only server-side settlement needs the text. Do not include it in public metadata.
    draft: placeholder ? '' : draft };
}

// Claude Code full-screen mode keeps its own transcript scroller. Paging is
// only safe while the ordinary composer box (rule, ❯ prompt, rule) is visible,
// never during a permission dialog or a numbered picker.
export function claudeComposer(raw, { truncated = false } = {}) {
  if (truncated) return false;
  const text = plainTerminal(raw);
  if (terminalMenu(text)) return false;
  const lines = text.split('\n');
  const rule = line => /^\s*─{20,}\s*$/.test(line);
  const tail = Math.max(0, lines.length - 30);
  for (let bottom = lines.length - 1; bottom > tail; bottom--) {
    if (!rule(lines[bottom])) continue;
    for (let top = bottom - 2; top >= Math.max(tail, bottom - 16); top--) {
      if (!rule(lines[top])) continue;
      return /^\s*❯(?:\s|$)/.test(lines[top + 1]) && !/^\s*❯\s*\d+[.)]/.test(lines[top + 1]);
    }
  }
  return false;
}
