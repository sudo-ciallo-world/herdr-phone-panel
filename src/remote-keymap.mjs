import { execFile } from 'node:child_process';
import { codexKeyToPanelKey } from './key-legends.mjs';

// The remote command is fixed; only the saved SSH destination is an argument.
// Print only keybindings, never the provider/auth configuration.
const SCRIPT = `import json,pathlib,tomllib
h=pathlib.Path.home()
out={}
p=h/".codex/config.toml"
c=tomllib.loads(p.read_text()) if p.exists() else {}
out["codex"]=c.get("tui",{}).get("keymap",{}).get("composer",{}).get("queue","tab")
out["codexSubmit"]=c.get("tui",{}).get("keymap",{}).get("composer",{}).get("submit","enter")
out["codexQuestion"]=c.get("tui",{}).get("keymap",{}).get("chat",{}).get("edit_queued_message","alt-up")
out["codexQuestionBack"]=c.get("tui",{}).get("keymap",{}).get("chat",{}).get("prompt_stack_back","alt-down")
for name in ("omp","pi"):
 d=h/("."+name)/"agent"
 b={}
 for ext in ("yml","yaml","json"):
  p=d/("keybindings."+ext)
  if p.exists():
   if ext=="json": b=json.loads(p.read_text())
   else:
    import yaml
    b=yaml.safe_load(p.read_text()) or {}
   break
 out[name]=b.get("app.message.followUp","ctrl+q")
 out[name+"Submit"]=b.get("tui.input.submit","enter")
print(json.dumps(out))
`;

export async function readRemoteQueueKeys(target, { signal } = {}) {
  if (typeof target !== 'string' || !target || target.startsWith('-') || /[\s\x00-\x1f]/.test(target)) {
    throw new Error('invalid_saved_ssh_target');
  }
  const command = `python3 -c '${SCRIPT.replaceAll("'", "'\\''")}'`;
  const stdout = await new Promise((resolve, reject) => {
    execFile('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', target, command],
      { windowsHide: true, timeout: 10000, maxBuffer: 16384, encoding: 'utf8', signal },
      (err, output) => err ? reject(new Error('remote_keymap_unavailable')) : resolve(output));
  });
  const parsed = JSON.parse(stdout);
  return Object.fromEntries(['codex', 'omp', 'pi', 'codexSubmit', 'ompSubmit', 'piSubmit', 'codexQuestion', 'codexQuestionBack'].map(name => {
    const raw = Array.isArray(parsed[name]) ? parsed[name][0] : parsed[name];
    const key = typeof raw === 'string' ? raw.includes('-') ? codexKeyToPanelKey(raw) : raw.toLowerCase() : null;
    if (key && !/^(?:(?:ctrl|alt|shift)\+)*(?:[a-z0-9]|enter|tab|space|esc|up|down|left|right)$/.test(key)) {
      throw new Error('remote_queue_key_unsupported');
    }
    return [name, key];
  }));
}
