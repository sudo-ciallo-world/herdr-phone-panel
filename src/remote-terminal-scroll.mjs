import { execFile } from 'node:child_process';

// Fixed operations only. The remote CLI lacks scroll/PageUp commands, so use
// its documented socket endpoint without changing the user's shell or focus.
const SCRIPT = `import base64,json,socket,subprocess,sys
pane,terminal,kind,value=json.loads(base64.b64decode(sys.argv[1]))
status=json.loads(subprocess.check_output(["herdr","status","server","--json"],timeout=5))
def call(method,params):
 with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as s:
  s.settimeout(5)
  s.connect(status["socket"])
  with s.makefile("rwb") as f:
   f.write((json.dumps({"id":"phone-scroll","method":method,"params":params})+"\\n").encode())
   f.flush()
   response=json.loads(f.readline(8*1024*1024))
 if "error" in response: raise RuntimeError("remote_scroll_failed")
 return response["result"]
p=call("pane.get",{"pane_id":pane})
if p.get("pane",p).get("terminal_id")!=terminal: raise RuntimeError("pane_replaced")
if kind=="page":
 call("pane.send_text",{"pane_id":pane,"text":"\\x1b[5~" if value=="up" else "\\x1b[6~"})
elif kind=="edit":
 call("pane.send_text",{"pane_id":pane,"text":{"home":"\\x1b[H","end":"\\x1b[F","delete":"\\x1b[3~"}[value]})
else:
 call("pane.scroll",{"pane_id":pane,"offset_from_bottom":value})
print('{"ok":true}')
`;

export async function scrollRemoteTerminal(target, paneId, terminalId, kind, value, { signal } = {}) {
  if (typeof target !== 'string' || !target || target.startsWith('-') || /[\s\x00-\x1f]/.test(target)
      || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(paneId)
      || typeof terminalId !== 'string' || terminalId.length > 200
      || !(kind === 'page' && ['up', 'down'].includes(value)
        || kind === 'edit' && ['home', 'end', 'delete'].includes(value)
        || kind === 'scroll' && Number.isSafeInteger(value) && value >= 0)) {
    throw Object.assign(new Error('invalid_scroll_request'), { code: 'invalid_scroll_request', status: 400 });
  }
  const script = Buffer.from(SCRIPT).toString('base64');
  const payload = Buffer.from(JSON.stringify([paneId, terminalId, kind, value])).toString('base64');
  const command = `python3 -c 'import base64;exec(base64.b64decode("${script}"))' ${payload}`;
  const stdout = await new Promise((resolve, reject) => {
    execFile('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', target, command],
      { windowsHide: true, timeout: 15000, maxBuffer: 16384, encoding: 'utf8', signal },
      (err, output, stderr) => err ? reject(Object.assign(new Error('terminal_action_unconfirmed'),
        { code: 'terminal_action_unconfirmed', status: 502, cause: { code: err.code, stderr } })) : resolve(output));
  });
  if (JSON.parse(stdout).ok !== true) throw Object.assign(new Error('terminal_action_unconfirmed'),
    { code: 'terminal_action_unconfirmed', status: 502 });
}
