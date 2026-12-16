import { execFile } from 'node:child_process';
import crypto from 'node:crypto';

const RAW_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const EXTENSIONS = new Set(['png', 'jpg', 'gif', 'webp']);

// Uploads are written into a private directory on the saved remote machine.
// Before writing, the bridge reads pane.get through the remote Herdr socket and
// checks the terminal identity. The returned path is then inserted into the
// remote composer's draft; it is never auto-submitted.
const SCRIPT = `import base64,json,os,pathlib,socket,sys
meta=json.loads(base64.b64decode(sys.argv[1]))
status=json.loads(__import__("subprocess").check_output(["herdr","status","server","--json"],timeout=5))
def call(method,params):
 with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as s:
  s.settimeout(5)
  s.connect(status["socket"])
  with s.makefile("rwb") as f:
   f.write((json.dumps({"id":"phone-upload","method":method,"params":params})+"\\n").encode())
   f.flush()
   response=json.loads(f.readline(8*1024*1024))
 if "error" in response: raise RuntimeError("remote_upload_failed")
 return response.get("result",{})
pane=call("pane.get",{"pane_id":meta["pane"]})
actual=pane.get("pane",pane).get("terminal_id")
if actual!=meta["terminal"]: raise RuntimeError("pane_replaced")
root=pathlib.Path.home()/".herdr-phone-panel"
directory=root/"uploads"
if root.is_symlink() or directory.is_symlink(): raise RuntimeError("upload_dir_unavailable")
directory.mkdir(parents=True,exist_ok=True,mode=0o700)
if root.is_symlink() or directory.is_symlink(): raise RuntimeError("upload_dir_unavailable")
os.chmod(directory,0o700)
entries=list(directory.iterdir())
if len(entries)>=64 or sum(p.stat().st_size for p in entries if p.is_file())+meta["bytes"]>128*1024*1024:
 print(json.dumps({"error":"upload_storage_full"}))
 raise SystemExit
destination=directory/(meta["name"]+"."+meta["ext"])
try:
 with destination.open("xb") as output:
  os.chmod(destination,0o600)
  size=0
  while True:
   chunk=sys.stdin.buffer.read(min(1024*1024,meta["bytes"]-size+1))
   if not chunk: break
   size+=len(chunk)
   if size>meta["bytes"]: raise RuntimeError("invalid_image_data")
   output.write(chunk)
 if size!=meta["bytes"]: raise RuntimeError("invalid_image_data")
 pane=call("pane.get",{"pane_id":meta["pane"]})
 if pane.get("pane",pane).get("terminal_id")!=meta["terminal"]: raise RuntimeError("pane_replaced")
 print(json.dumps({"path":str(destination),"bytes":size}))
except Exception:
 destination.unlink(missing_ok=True)
 raise
`;

function validTarget(target) {
  return typeof target === 'string' && target && !target.startsWith('-') && !/[\s\x00-\x1f]/.test(target);
}

export async function uploadRemoteImage(target, paneId, terminalId, image, { signal } = {}) {
  if (!validTarget(target) || !RAW_ID.test(paneId) || typeof terminalId !== 'string'
      || !terminalId || terminalId.length > 200 || !Buffer.isBuffer(image?.bytes)
      || !image.bytes.length || image.bytes.length > 8 * 1024 * 1024 || !EXTENSIONS.has(image.ext)) {
    throw Object.assign(new Error('invalid_remote_upload'), { code: 'invalid_remote_upload', status: 400 });
  }
  const name = crypto.randomUUID();
  const script = Buffer.from(SCRIPT).toString('base64');
  const payload = Buffer.from(JSON.stringify({
    pane: paneId, terminal: terminalId, name, ext: image.ext, bytes: image.bytes.length,
  })).toString('base64');
  const command = `python3 -c 'import base64;exec(base64.b64decode("${script}"))' ${payload}`;
  const stdout = await new Promise((resolve, reject) => {
    const child = execFile('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', target, command], {
      windowsHide: true, timeout: 30000, maxBuffer: 256 * 1024, encoding: 'utf8', signal,
    }, (err, output) => {
      if (err) {
        const code = err.killed ? 'remote_upload_timeout'
          : err.code === 'ENOENT' ? 'remote_upload_unavailable' : 'remote_upload_unconfirmed';
        reject(Object.assign(new Error(code), { code, status: code === 'remote_upload_timeout' ? 504 : 502 }));
        return;
      }
      resolve(output);
    });
    child.stdin.on('error', () => { /* The process callback reports a rejected upload. */ });
    child.stdin.end(image.bytes);
  });
  try {
    const result = JSON.parse(stdout);
    if (result.error === 'upload_storage_full') {
      throw Object.assign(new Error(result.error), { code: result.error, status: 507 });
    }
    if (typeof result.path !== 'string' || !result.path.startsWith('/')
        || !result.path.endsWith(`/${name}.${image.ext}`) || /[\x00-\x1f]/.test(result.path)
        || result.bytes !== image.bytes.length) {
      throw new Error('remote_upload_unconfirmed');
    }
    return { path: result.path, bytes: result.bytes };
  } catch (error) {
    if (error.code === 'upload_storage_full') throw error;
    throw Object.assign(new Error('remote_upload_unconfirmed'), { code: 'remote_upload_unconfirmed', status: 502 });
  }
}
