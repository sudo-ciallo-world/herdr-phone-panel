// This child gets a disposable config home; model selections cannot persist globally.
import { spawn } from 'node:child_process';
const [configDir, endpoint, executable, screen] = process.argv.slice(2);
if (!configDir || !endpoint?.startsWith('http://127.0.0.1:') || !executable) {
  throw new Error('requires disposable config directory, localhost provider and Codex executable');
}
const child = spawn(executable, [
  ...(screen === '--fullscreen' ? [] : ['--no-alt-screen']), '--model', 'phone-probe',
  '-c', 'model_provider="phone_probe"',
  '-c', 'model_providers.phone_probe.name="PhoneProbe"',
  '-c', `model_providers.phone_probe.base_url="${endpoint}"`,
  '-c', 'model_providers.phone_probe.wire_api="responses"',
  '-c', 'model_providers.phone_probe.request_max_retries=0',
  '-c', 'model_providers.phone_probe.requires_openai_auth=false',
  '-c', 'history.persistence="none"', '-c', 'features.hooks=false', '-c', 'features.memories=false',
], { env: { ...process.env, CODEX_HOME: configDir }, stdio: 'inherit', windowsHide: true });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
