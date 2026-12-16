import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../src/config.mjs';

if (process.platform === 'win32') {
  const compiler = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  fs.mkdirSync(path.join(ROOT, 'runtime'), { recursive: true });
  execFileSync(compiler, [
    '/nologo', '/target:exe', `/out:${path.join(ROOT, 'runtime', 'submit-key.exe')}`,
    path.join(ROOT, 'native', 'submit-key.cs'),
  ], { windowsHide: true, stdio: 'pipe' });
  console.log('Built pane-scoped Windows submit helper');
}
