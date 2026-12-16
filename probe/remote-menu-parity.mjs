// Real cloud CLIs with disposable settings and unreachable local-only providers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig } from '../src/config.mjs';
import { withLiveHerdr, waitForAsync, sleep } from '../test/live-helpers.mjs';
import { mobilePage } from './cdp-client.mjs';
import { codexContext, plainTerminal, ompModelMenu, ompContext } from '../public/terminal-context.js';
import { readRemoteQueueKeys } from '../src/remote-keymap.mjs';

const config = loadConfig(), machine = config.remoteMachineIds[0], exec = promisify(execFile);
const run = async args => (await exec(config.herdrExecutable, ['--machine', machine, ...args], {
  windowsHide: true, encoding: 'utf8', timeout: 25000, maxBuffer: 4 * 1024 * 1024,
})).stdout;
const json = async args => { const r = JSON.parse(await run(args)); if (r.error) throw new Error('remote test failed'); return r.result ?? r; };
const profiles = JSON.parse((await exec(config.herdrExecutable, ['machine', 'list', '--json'],
  { windowsHide: true, encoding: 'utf8', timeout: 10000 })).stdout);
const target = profiles.find(p => p.id === machine && p.enabled)?.target;
assert.ok(target);
const messagesOnly = process.argv.includes('--messages-only');
const remoteKeys = await readRemoteQueueKeys(target);
const ssh = async script => (await exec('ssh', ['-o', 'BatchMode=yes', target,
  `python3 -c 'import base64;exec(base64.b64decode("${Buffer.from(script).toString('base64')}"))'`],
{ windowsHide: true, encoding: 'utf8', timeout: 15000 })).stdout;
const home = (await ssh(`import tempfile,pathlib,json,tomllib
h=pathlib.Path(tempfile.mkdtemp(prefix="phone-menu-parity-"))
for name in ("codex","omp"): (h/name).mkdir()
user=pathlib.Path.home()
config=tomllib.loads((user/".codex/config.toml").read_text())
catalog=json.loads(pathlib.Path(config.get("model_catalog_json",user/".codex/codex-model-catalog.json")).read_text())
source=next(m for m in catalog["models"] if m["slug"]=="gpt-6.1-sol")
models=[]
for name in ("phone-alpha","phone-beta"):
 m=dict(source);m["slug"]=name;m["display_name"]=name;models.append(m)
(h/"codex/models.json").write_text(json.dumps({"models":models}))
(h/"codex/config.toml").write_text('approval_policy="never"\\ncheck_for_update_on_startup=false\\nmodel_catalog_json="'+str(h/'codex/models.json')+'"\\n[history]\\npersistence="none"\\n[tui]\\nstatus_line=["model-with-reasoning","context-remaining"]\\n[tui.keymap.composer]\\nsubmit="ctrl-shift-enter"\\n[features]\\nhooks=false\\nmemories=false\\n[projects."'+str(h)+'"]\\ntrust_level="trusted"\\n')
(h/"omp/config.yml").write_text("setupVersion: 999\\n")
(h/"omp/models.yml").write_text(json.dumps({"providers":{"phone-test":{"baseUrl":"http://127.0.0.1:1/v1","apiKey":"local-test-only","api":"openai-completions","models":[{"id":n,"name":n,"reasoning":False,"input":["text"],"contextWindow":32000,"maxTokens":4096,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0}} for n in ("phone-alpha","phone-beta")]}}}))
print(h)`)).trim();
assert.match(home, /^\/tmp\/phone-menu-parity-[\w-]+$/);
const initial = await json(['api', 'snapshot']);
const initialWorkspaces = new Set((initial.snapshot ?? initial).workspaces.map(w => w.workspace_id));
const owned = [], evidence = {};
let browser, evaluate, activePane;
try {
  let provider;
  if (messagesOnly) {
    provider = JSON.parse(await ssh(`import pathlib,subprocess,sys,time,json,tomllib
h=pathlib.Path("${home}")
source=h/"provider.py"
source.write_text('''import http.server,pathlib,time,json
root=pathlib.Path(__file__).parent
class Handler(http.server.BaseHTTPRequestHandler):
 def log_message(self,*args): pass
 def do_POST(self):
  body=self.rfile.read(int(self.headers.get("Content-Length","0")))
  with (root/"requests").open("a") as f: f.write(json.dumps({"queued":b"QUEUED FOLLOWUP" in body})+"\\\\n")
  time.sleep(90)
  self.send_error(503)
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Handler)
(root/"port").write_text(str(server.server_port))
server.serve_forever()
''')
p=subprocess.Popen([sys.executable,str(source)],cwd=h,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
(h/"provider.pid").write_text(str(p.pid))
for _ in range(100):
 if (h/"port").exists(): break
 if p.poll() is not None: raise RuntimeError("test_provider_failed")
 time.sleep(.05)
port=int((h/"port").read_text())
config=h/"codex/config.toml"
text=config.read_text().replace('submit="ctrl-shift-enter"','submit="${remoteKeys.codexSubmit.replaceAll('+', '-')}"\\nqueue="${remoteKeys.codex.replaceAll('+', '-')}"')
config.write_text(text)
omp=h/"omp/models.yml"
models=json.loads(omp.read_text())
models["providers"]["phone-test"]["baseUrl"]="http://127.0.0.1:"+str(port)+"/v1"
omp.write_text(json.dumps(models))
(h/"omp/keybindings.json").write_text(json.dumps({"tui.input.submit":"${remoteKeys.ompSubmit}","app.message.followUp":"${remoteKeys.omp}"}))
print(json.dumps({"port":port}))`));
  }
  await withLiveHerdr({ skip: reason => { throw new Error(reason); } }, async ({ panel, base, cookie }) => {
    browser = await mobilePage(base(), await cookie(), { timeoutMs: 60000 });
    evaluate = async expression => {
      const r = await browser.page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    const wait = (expression, label, ms = 30000) => waitForAsync(() => evaluate(expression), ms, label, 200);
    const click = async id => {
      await wait(`!document.getElementById(${JSON.stringify(id)}).disabled`, `${id} enabled`);
      await evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
    };
    for (const harness of process.argv.includes('--omp-only') ? ['omp'] : ['codex', 'omp']) {
      const made = await json(['workspace', 'create', '--label', `TEST-phone-menu-${harness}`, '--cwd', home, '--no-focus']);
      assert.ok(!initialWorkspaces.has((made.workspace ?? made).workspace_id), 'test workspace must be new');
      const pane = made.root_pane ?? made.pane; activePane = pane.pane_id;
      owned.push({ paneId: pane.pane_id, terminalId: pane.terminal_id });
      const read = () => run(['pane', 'read', pane.pane_id, '--source', 'visible', '--lines', '1000', '--format', 'ansi']);
      const codexCommand = `env CODEX_HOME=${home}/codex codex --no-alt-screen --model phone-alpha -C ${home} ` +
        `-c 'model_provider="phone_probe"' -c 'model_providers.phone_probe.name="PhoneProbe"' ` +
        `-c 'model_providers.phone_probe.base_url="http://127.0.0.1:${provider?.port ?? 1}/v1"' ` +
        `-c 'model_providers.phone_probe.wire_api="responses"' -c 'model_providers.phone_probe.requires_openai_auth=false'`;
      const ompScript = `import os,pathlib\nenv={k:v for k,v in os.environ.items() if not any(s in k for s in ("API_KEY","TOKEN","SECRET","PASSWORD")) and not k.startswith(("OMP_","PI_","XDG_"))}\nh="${home}/omp"\nenv.update(PI_CODING_AGENT_DIR=h,PI_CONFIG_DIR=os.path.relpath(h,pathlib.Path.home()),XDG_CONFIG_HOME=h,XDG_DATA_HOME=h,XDG_STATE_HOME=h,XDG_CACHE_HOME=h)\nos.execvpe("omp",["omp","--no-extensions","--no-skills","--no-session","--no-title","--provider","phone-test","--model","phone-alpha"],env)`;
      const command = harness === 'codex' ? codexCommand :
        `python3 -c 'import base64;exec(base64.b64decode("${Buffer.from(ompScript).toString('base64')}"))'`;
      await sleep(1000);
      await run(['pane', 'send-text', pane.pane_id, command]);
      await run(['pane', 'send-keys', pane.pane_id, 'enter']);
      await waitForAsync(async () => {
        const raw = await read();
        if (harness === 'codex' && /trust the contents|trust this directory|Yes, I trust/i.test(plainTerminal(raw))) {
          await run(['pane', 'send-keys', pane.pane_id, 'enter']); return false;
        }
        return harness === 'codex' ? codexContext(raw).state === 'empty' : /π >.*phone-alpha/.test(plainTerminal(raw));
      }, 40000, `${harness} isolated TUI`);
      await waitForAsync(async () => {
        for (const entry of panel.remotes.entries.values()) entry.nextAt = 0;
        await panel.remotes.refresh();
        return panel.remotes.entries.get(machine)?.view?.agents.some(c => c.paneId === pane.pane_id && c.harness === harness);
      }, 30000, `${harness} detected process identity`, 1500);
      await evaluate(`document.getElementById('refresh').click()`);
      const id = `r:${machine}:${pane.pane_id}`;
      await wait(`!!document.querySelector('[data-pane="${id}"]')`, `${harness} remote card`);
      await evaluate(`document.querySelector('[data-pane="${id}"]').click()`);
      if (messagesOnly) {
        const requests = async () => Number(await ssh(`import pathlib\np=pathlib.Path("${home}/requests")\nprint(len(p.read_text().splitlines()) if p.exists() else 0)`));
        const before = await requests();
        const fill = async text => evaluate(`document.getElementById('input').value=${JSON.stringify(text)};
          document.getElementById('input').dispatchEvent(new Event('input',{bubbles:true}))`);
        const prompt = `TEST PHONE ${harness.toUpperCase()} NORMAL SUBMIT`;
        const queued = `TEST PHONE ${harness.toUpperCase()} QUEUED FOLLOWUP`;
        await wait(`!document.getElementById('send').disabled`, 'ordinary submit enabled');
        await fill(prompt);
        await click('send');
        await waitForAsync(async () => await requests() > before, 20000, `${harness} actual local provider request`, 600);
        await wait(`!document.getElementById('input').disabled
          && document.getElementById('input').value===''
          && !document.getElementById('queue-send').disabled`, 'previous submit settled');
        await fill(queued);
        await click('queue-send');
        await wait(`window.__writes.some(w=>w.url.endsWith('/queue') && w.status===200)`, `${harness} Queue endpoint confirmed`);
        const raw = await waitForAsync(async () => {
          const raw = await read(), text = plainTerminal(raw);
          if (!text.includes(queued)) return null;
          if (harness === 'codex') return codexContext(raw).state === 'empty' ? raw : null;
          return /queued|follow.up|After yield\s*[·•]\s*\d+/i.test(text.replaceAll(queued, ''))
            && !/^[ \t]*(?:[›>❯]|╰─)[ \t]*TEST PHONE.*QUEUED/m.test(text) ? raw : null;
        }, 20000, `${harness} native Queue state`, 500);
        const queuedRequests = Number(await ssh(`import pathlib,json\np=pathlib.Path("${home}/requests")\nprint(sum(json.loads(line)["queued"] for line in p.read_text().splitlines()))`));
        assert.equal(queuedRequests, 0, 'queued text was not submitted to the provider during the active turn');
        evidence[harness] = { realRemoteCLI: true, remoteSubmitBinding: remoteKeys[`${harness}Submit`],
          actualProviderRequest: true, queueBinding: remoteKeys[harness], queuedWithoutInterrupt: true,
          providerRequests: await requests() - before, prematureQueuedRequests: queuedRequests };
        fs.writeFileSync(`probe/evidence/remote-message-${harness}.txt`, plainTerminal(raw));
        console.log(`PASS isolated cloud ${harness} actual submit and native Queue`);
        // Only the owned test CLI: release its loopback request before the next case.
        await run(['pane', 'send-keys', pane.pane_id, 'esc']);
        await click('back');
        continue;
      }
      await wait(`!document.getElementById('open-model').disabled`, 'model button');
      await click('open-model');
      await wait(`document.getElementById('term').textContent.includes('${harness === 'codex' ? 'Select Model' : 'Switch Model'}')`, `${harness} model menu`);
      if (harness === 'omp') {
        await wait(`!document.getElementById('menu-search-form').hidden`, 'OMP model search');
        await evaluate(`document.getElementById('menu-search-input').value='phone-beta'`);
        await click('menu-search-send');
        await wait(`document.getElementById('omp-menu-selection').textContent.includes('phone-beta')`, 'OMP beta focused');
        await click('menu-select');
        await waitForAsync(async () => /π >.*phone-beta/.test(plainTerminal(await read())), 15000, 'OMP session model switched');
      } else {
        await click('menu-down'); await sleep(1600);
        await click('menu-up'); await sleep(1600);
        await click('menu-select');
        await sleep(1600);
        if (codexContext(await read()).state === 'menu') await click('menu-select');
        await waitForAsync(async () => codexContext(await read()).state === 'empty', 15000, 'Codex model confirmed');
      }
      await wait(`!document.getElementById('open-plan').disabled`, `${harness} Plan enabled`);
      await click('open-plan');
      const plan = await waitForAsync(async () => {
        const raw = await read();
        const text = plainTerminal(raw);
        if (harness === 'codex') {
          const context = codexContext(raw);
          return context.planActive && context.state === 'empty' ? raw : null;
        }
        return ompContext(raw).planActive ? raw : null;
      }, 20000, `${harness} actual Plan mode`);
      evidence[harness] = { realRemoteCLI: true, modelOpened: true, modelConfirmed: true, planEntered: true,
        menuClosed: !ompModelMenu(plan) && !/Select Model/.test(plainTerminal(plan)) };
      if (harness === 'codex') await wait(`document.getElementById('open-plan').getAttribute('aria-pressed')==='true'
        && document.getElementById('terminal-context').textContent.includes('输入区就绪')`, 'settled Plan footer in mobile UI');
      else await wait(`document.getElementById('open-plan').getAttribute('aria-pressed')==='true'`, 'OMP Plan badge in mobile UI');
      fs.mkdirSync('probe/evidence', { recursive: true });
      fs.writeFileSync(`probe/evidence/remote-menu-${harness}.txt`, plainTerminal(plan));
      const shot = await browser.page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(`probe/evidence/remote-menu-${harness}.png`, Buffer.from(shot.data, 'base64'));
      console.log(`PASS isolated cloud ${harness} model and Plan through mobile buttons`);
      await click('back');
    }
    assert.deepEqual(await evaluate('window.__errors'), []);
  });
} catch (error) {
  if (evaluate) console.error('OWNED MOBILE STATE', await evaluate(`({
    note:document.getElementById('term-note')?.textContent,context:document.getElementById('terminal-context')?.textContent,
    writes:window.__writes,errors:window.__errors})`).catch(() => null));
  if (activePane) console.error('OWNED TEST VIEWPORT', plainTerminal(await run(['pane', 'read', activePane, '--source', 'visible', '--lines', '1000'])));
  throw error;
} finally {
  if (browser) await browser.close();
  for (const ownedPane of owned) {
    const snapshot = await json(['api', 'snapshot']);
    const pane = (snapshot.snapshot ?? snapshot).panes.find(row => row.pane_id === ownedPane.paneId);
    if (!pane) continue;
    assert.equal(pane.terminal_id, ownedPane.terminalId, 'cleanup cannot close a replacement terminal');
    await json(['pane', 'close', ownedPane.paneId]);
  }
  await ssh(`import pathlib,shutil,os,signal
p=pathlib.Path("${home}")
assert p.parent==pathlib.Path("/tmp") and p.name.startswith("phone-menu-parity-")
pidfile=p/"provider.pid"
if pidfile.exists():
 pid=int(pidfile.read_text())
 proc=pathlib.Path("/proc")/str(pid)
 if proc.exists() and str(p/"provider.py").encode() in (proc/"cmdline").read_bytes().split(b"\\0"): os.kill(pid,signal.SIGTERM)
shutil.rmtree(p)`);
}
fs.writeFileSync(`probe/evidence/remote-${messagesOnly ? 'message' : 'menu'}${process.argv.includes('--omp-only') ? '-omp' : ''}-parity.json`,
  JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence));
