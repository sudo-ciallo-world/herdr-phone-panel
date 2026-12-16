// Closes throwaway workspaces by explicit id only. Never scan by label.
//
//   node probe/cleanup-test-workspaces.mjs wX wY
import { loadConfig } from '../src/config.mjs';
import { HerdrPipe } from '../src/herdr-pipe.mjs';

const ids = process.argv.slice(2).filter(Boolean);
const pipe = new HerdrPipe({
  pipePath: loadConfig().herdrPipe,
  timeoutMs: 8000,
  extraMethods: ['workspace.create', 'workspace.close'],
});

const result = await pipe.call('session.snapshot', {});
const snapshot = result.snapshot ?? result;
for (const workspace of snapshot.workspaces) {
  console.log(
    `${workspace.workspace_id} ${workspace.number} ${workspace.label} panes=${workspace.pane_count} focus=${workspace.focused}`,
  );
}

if (!ids.length) {
  console.log('no ids given; nothing closed (pass the exact workspace ids created by a test)');
} else {
  for (const id of ids) {
    const workspace = snapshot.workspaces.find((entry) => entry.workspace_id === id);
    if (!workspace) {
      console.log(`skip ${id}: not in the current session`);
      continue;
    }
    if (!workspace.label.startsWith('phone-panel')) {
      console.log(`refuse ${id}: label "${workspace.label}" is not a throwaway test workspace`);
      continue;
    }
    const closed = await pipe.call('workspace.close', { workspace_id: id });
    console.log(`closed ${id} ${workspace.label}`, JSON.stringify(closed).slice(0, 120));
  }
}
