import { execFile } from 'node:child_process';

const RAW_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

// The remote CLI exposes snapshot but not ordering helpers. This fixed Python
// bridge talks only to the remote Herdr socket and only chooses the two
// ordering methods below; the HTTP request never supplies an arbitrary method.
const SCRIPT = `import base64,json,socket,subprocess,sys
payload=json.loads(base64.b64decode(sys.argv[1]))
status=json.loads(subprocess.check_output(["herdr","--session",payload["_session"],"status","server","--json"],timeout=5))
def call(method,params):
 with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as s:
  s.settimeout(5)
  s.connect(status["socket"])
  with s.makefile("rwb") as f:
   f.write((json.dumps({"id":"phone-order","method":method,"params":params})+"\\n").encode())
   f.flush()
   response=json.loads(f.readline(8*1024*1024))
 if "error" in response: raise RuntimeError("remote_order_failed")
 return response.get("result",{})
def snapshot():
 result=call("session.snapshot",{})
 return result.get("snapshot",result)
def order(value):
 if payload["scope"]=="workspaces":
  return [w["workspace_id"] for w in value.get("workspaces",[])]
 return [t["tab_id"] for t in value.get("tabs",[]) if t.get("workspace_id")==payload["workspaceId"]]
current=order(snapshot())
if current!=payload["expectedOrder"]:
 print('{"error":"order_changed"}')
 raise SystemExit
if payload["id"] not in current or (payload["beforeId"] is not None and payload["beforeId"] not in current):
 raise RuntimeError("invalid_order_target")
if payload["id"]==payload["beforeId"]: raise RuntimeError("invalid_order_target")
desired=[value for value in current if value!=payload["id"]]
insert=len(desired) if payload["beforeId"] is None else desired.index(payload["beforeId"])
desired.insert(insert,payload["id"])
if desired==current:
 print(json.dumps({"ok":True,"order":current}))
 raise SystemExit
method="workspace.move" if payload["scope"]=="workspaces" else "tab.move"
key="workspace_id" if payload["scope"]=="workspaces" else "tab_id"
insert_index=len(current) if payload["beforeId"] is None else current.index(payload["beforeId"])
call(method,{key:payload["id"],"insert_index":insert_index})
after=order(snapshot())
if after!=desired: raise RuntimeError("order_unconfirmed")
print(json.dumps({"ok":True,"order":after}))
`;

function validTarget(target) {
  return typeof target === 'string' && target && !target.startsWith('-') && !/[\s\x00-\x1f]/.test(target);
}

function validBody(body) {
  return body && ['tabs', 'workspaces'].includes(body.scope)
    && typeof body.id === 'string' && RAW_ID.test(body.id)
    && (body.beforeId === null || typeof body.beforeId === 'string' && RAW_ID.test(body.beforeId))
    && Array.isArray(body.expectedOrder) && body.expectedOrder.length <= 2000
    && body.expectedOrder.every(value => typeof value === 'string' && RAW_ID.test(value))
    && new Set(body.expectedOrder).size === body.expectedOrder.length
    && body.expectedOrder.includes(body.id) && body.id !== body.beforeId
    && (body.beforeId === null || body.expectedOrder.includes(body.beforeId))
    && (body.scope === 'workspaces' || typeof body.workspaceId === 'string' && RAW_ID.test(body.workspaceId));
}

export async function moveRemoteOrder(target, body, { signal, session = 'default' } = {}) {
  if (!validTarget(target) || !validBody(body) || typeof session !== 'string'
      || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(session)) {
    throw Object.assign(new Error('invalid_remote_order'), { code: 'invalid_remote_order', status: 400 });
  }
  const script = Buffer.from(SCRIPT).toString('base64');
  const payload = Buffer.from(JSON.stringify({ ...body, _session: session })).toString('base64');
  const command = `python3 -c 'import base64;exec(base64.b64decode("${script}"))' ${payload}`;
  const stdout = await new Promise((resolve, reject) => {
    execFile('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', target, command], {
      windowsHide: true, timeout: 20000, maxBuffer: 256 * 1024, encoding: 'utf8', signal,
    }, (err, output) => {
      if (err) {
        const code = err.killed ? 'remote_order_timeout'
          : err.code === 'ENOENT' ? 'remote_order_unavailable' : 'remote_order_unconfirmed';
        reject(Object.assign(new Error(code), { code, status: code === 'remote_order_timeout' ? 504 : 502 }));
        return;
      }
      resolve(output);
    });
  });
  try {
    const result = JSON.parse(stdout);
    if (result.error === 'order_changed') {
      throw Object.assign(new Error('order_changed'), { code: 'order_changed', status: 409 });
    }
    if (result.ok !== true || !Array.isArray(result.order)) throw new Error('remote_order_unconfirmed');
    return result;
  } catch (error) {
    if (error.code === 'order_changed') throw error;
    throw Object.assign(new Error('remote_order_unconfirmed'), { code: 'remote_order_unconfirmed', status: 502 });
  }
}
