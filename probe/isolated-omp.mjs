// Invoked only inside the probe's owned Herdr pane.
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
const home = process.argv[2];
if (!home || !home.includes('phone-omp-')) throw new Error('Expected isolated probe directory');
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/API_KEY|TOKEN|SECRET|PASSWORD/.test(key) || /^(OMP_|PI_|XDG_)/.test(key)) delete env[key];
}
Object.assign(env, {
  PI_CODING_AGENT_DIR: home, PI_CONFIG_DIR: path.relative(os.homedir(), home),
  XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_STATE_HOME: home, XDG_CACHE_HOME: home,
});
const child = spawn('C:/Users/user/AppData/Local/omp/omp.exe', [
  '--no-extensions', '--no-skills', '--no-session', '--provider', 'phone-test', '--model', 'phone-alpha',
], { env, cwd: home, stdio: 'inherit', windowsHide: true });
child.on('exit', code => process.exit(code ?? 1));
