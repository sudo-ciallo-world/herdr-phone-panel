// Start inside the probe's existing ConPTY, with no extra console window.
import { spawn } from 'node:child_process';
import path from 'node:path';

const executable = path.join(process.env.APPDATA,
  'npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe');
const child = spawn(executable, ['--setting-sources', 'user',
  '--settings', JSON.stringify({ disableAllHooks: true, statusLine: { type: 'command', command: '' } })],
{ stdio: 'inherit', windowsHide: true });
child.on('error', error => { console.error(error.code); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
