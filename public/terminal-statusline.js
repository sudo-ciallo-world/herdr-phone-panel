import { plainTerminal, terminalMenu, isCodexStatusFooter, isOmpStatusFooter } from './terminal-context.js';

// Recognize only anchored viewport footers, preserving the original SGR runs.
// History, menu help and transient input hints are not current desktop status.
export function terminalStatusline(raw, harness) {
  const source = String(raw ?? '').replace(/\r/g, '');
  if (!['codex', 'omp'].includes(harness) || terminalMenu(source)) return { text: null, body: source };
  const lines = source.split('\n');
  const plainLines = lines.map(line => plainTerminal(line).trim());
  for (let n = lines.length - 1; n >= Math.max(0, lines.length - 8); n -= 1) {
    const plain = plainLines[n];
    if (harness === 'omp') {
      if (!isOmpStatusFooter(plainLines, n)) continue;
      let start = n;
      while (start > Math.max(0, n - 3) && /^(?:Plan:|执行 \[推理:|下次 Plan \[推理:)/.test(plainLines[start - 1])) start--;
      return { text: lines.slice(start, n + 1).join('\n').trim(),
        body: [...lines.slice(0, start), ...lines.slice(n + 2)].join('\n') };
    }
    if (/^[›»]/.test(plain) || !/[·│]/.test(plain)) continue;
    if (isCodexStatusFooter(plainLines, n)) {
      return { text: lines[n].trim(), body: [...lines.slice(0, n), ...lines.slice(n + 1)].join('\n') };
    }
  }
  return { text: null, body: source };
}
