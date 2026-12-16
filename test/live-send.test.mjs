// Byte-level verification of the send path. Opt in with HERDR_SEND_VERIFY=1.
//
// It creates a throwaway workspace through the Herdr API (focus: false), types
// into that pane only through the panel's HTTP API, and closes the workspace
// again. Real agents never receive test input.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { focusState, RAW_PIPE, sleep, waitForAsync, withLiveHerdr } from './live-helpers.mjs';

const ENABLED = process.env.HERDR_SEND_VERIFY === '1';

// PowerShell mangles quotes when passing a script to a native command, so the
// byte observer lives in a file and the pane only ever sees a plain path.
const OBSERVER_SOURCE = `
const stdin = process.stdin;
stdin.setRawMode(true);
stdin.resume();
console.log('OBSERVER-READY');
stdin.on('data', (chunk) => {
  console.log('OBSERVED ' + chunk.toString('hex'));
  if (chunk.includes(3)) {
    stdin.setRawMode(false);
    process.exit(0);
  }
});
`;

test('live: send_text and send_keys drive exactly one throwaway pane', { skip: ENABLED ? false : 'set HERDR_SEND_VERIFY=1 to run' }, async (t) => {
  const pipe = RAW_PIPE();
  const before = await focusState(pipe);
  const observerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hpp-observer-'));
  const observerFile = path.join(observerDir, 'observer.mjs');
  fs.writeFileSync(observerFile, OBSERVER_SOURCE);
  let workspaceId = null;
  let paneId = null;

  await withLiveHerdr(t, async ({ api }) => {
    try {
      // 1. Create a dedicated test workspace. focus:false keeps the desktop selection.
      const created = await pipe.call('workspace.create', {
        label: 'phone-panel-test',
        cwd: process.cwd(),
        focus: false,
      });
      const workspace = created.workspace ?? created;
      workspaceId = workspace.workspace_id ?? created.workspace_id;
      assert.ok(workspaceId, `workspace.create returned an id: ${JSON.stringify(created).slice(0, 200)}`);
      t.diagnostic(`created test workspace ${workspaceId}`);

      const found = await waitForAsync(async () => {
        const result = await pipe.call('session.snapshot', {});
        const snapshot = result.snapshot ?? result;
        return snapshot.panes.find((entry) => entry.workspace_id === workspaceId) ?? null;
      }, 20000, 'test pane to appear');
      paneId = found.pane_id;
      t.diagnostic(`test pane ${paneId}`);

      // Creating a pane must not move the desktop selection.
      const during = await focusState(pipe);
      assert.deepEqual(
        { workspace: during.workspace, tab: during.tab, pane: during.pane },
        { workspace: before.workspace, tab: before.tab, pane: before.pane },
        'desktop focus must stay where it was after creating the test pane',
      );

      const read = async (lines = 60) => {
        const res = await api(`/api/panes/${encodeURIComponent(paneId)}/read?lines=${lines}`);
        assert.equal(res.status, 200, 'panel read of the test pane');
        return (await res.json()).text;
      };
      // Writes must carry the pane identity the panel resolved from its view.
      // The panel's cached view can lag by one poll, so wait for the card.
      const card = await waitForAsync(async () => {
        const session = await (await api('/api/session')).json();
        return session.view.agents.find((entry) => entry.paneId === paneId) ?? null;
      }, 15000, 'the throwaway pane to appear in the panel view');
      assert.ok(card.terminalId, 'the throwaway pane has a terminal id');
      const terminalId = card.terminalId;
      const sendText = async (text) => {
        const res = await api(`/api/panes/${encodeURIComponent(paneId)}/text`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, terminalId }),
        });
        assert.equal(res.status, 200, `panel send_text (${res.status})`);
      };
      const sendKeys = async (keys) => {
        const res = await api(`/api/panes/${encodeURIComponent(paneId)}/keys`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ keys, terminalId }),
        });
        assert.equal(res.status, 200, `panel send_keys ${keys} (${res.status})`);
      };

      // 2. Wait for the shell prompt, then type without submitting.
      await waitForAsync(async () => {
        const text = await read();
        return text.trim().length > 0 ? text : null;
      }, 30000, 'shell prompt in the test pane');
      const nonce = `HERDR-PANEL-NONCE-${Date.now().toString(36)}`;
      await sendText(`echo ${nonce}`);
      await sleep(600);
      const typed = await read();
      assert.ok(typed.includes(nonce), 'typed text is visible in the pane before Enter');
      t.diagnostic('send_text landed without submitting');

      // 3. Enter submits the command.
      await sendKeys(['enter']);
      const submitted = await waitForAsync(async () => {
        const text = await read();
        return text.split(nonce).length > 2 ? text : null;
      }, 10000, 'Enter to submit the command');
      assert.ok(submitted.includes(nonce), 'Enter submitted the echoed command');
      t.diagnostic('enter submitted the line');

      // 4. Start the raw byte observer, which reports each keystroke as hex.
      await sendText(`node ${observerFile}`);
      await sendKeys(['enter']);
      await waitForAsync(async () => ((await read(80)).includes('OBSERVER-READY') ? true : null), 20000, 'byte observer to start');
      t.diagnostic('byte observer ready');

      const observed = (text) => [...text.matchAll(/OBSERVED ([0-9a-f]+)/g)].map((match) => match[1]);

      // 5. send_text
      await sendText('hpp');
      const textHex = await waitForAsync(async () => observed(await read(80))[0] ?? null, 8000, 'observer to report send_text bytes');
      t.diagnostic(`send_text produced: ${textHex}`);
      assert.ok(
        textHex.includes(Buffer.from('hpp').toString('hex')),
        `send_text must deliver the literal bytes (got ${textHex})`,
      );

      // 6. Enter (CR)
      await sendKeys(['enter']);
      const enterHex = await waitForAsync(
        async () => observed(await read(80)).find((entry) => entry === '0d') ?? null,
        8000,
        'observer to report Enter',
      );
      t.diagnostic(`enter produced: ${enterHex}`);

      // 7. Escape
      await sendKeys(['esc']);
      const escHex = await waitForAsync(
        async () => observed(await read(80)).find((entry) => entry.includes('1b')) ?? null,
        8000,
        'observer to report Escape',
      );
      t.diagnostic(`esc produced: ${escHex}`);
      assert.ok(escHex.includes('1b'), `Escape must send 0x1b (got ${escHex})`);

      // 8. Ctrl-C (also terminates the observer)
      await sendKeys(['ctrl+c']);
      const ctrlHex = await waitForAsync(
        async () => observed(await read(80)).find((entry) => entry.includes('03')) ?? null,
        8000,
        'observer to report Ctrl-C',
      );
      t.diagnostic(`ctrl+c produced: ${ctrlHex}`);
      assert.ok(ctrlHex.includes('03'), `Ctrl-C must send 0x03 (got ${ctrlHex})`);

      // 9. The keys the per-harness legends advertise must be accepted by Herdr.
      for (const key of ['ctrl+shift+enter', 'ctrl+o', 'ctrl+t', 'ctrl+l', 'shift+tab']) {
        await sendKeys([key]);
      }
      t.diagnostic('legend keys accepted by the real Herdr');

      // 10. Unknown panes must stay unreachable.
      const rejected = await api('/api/panes/wZZZ:p999/text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'should not be delivered', terminalId }),
      });
      assert.equal(rejected.status, 404);
      assert.ok(!(await read(80)).includes('should not be delivered'));
    } finally {
      if (workspaceId) {
        try {
          await pipe.call('workspace.close', { workspace_id: workspaceId });
          t.diagnostic(`closed test workspace ${workspaceId}`);
        } catch (err) {
          t.diagnostic(`failed to close test workspace ${workspaceId}: ${err.message}`);
        }
      }
    }
  });
  fs.rmSync(observerDir, { recursive: true, force: true });

  const after = await focusState(pipe);
  assert.deepEqual(after, before, 'focus, counts and layout must be back to the original state');
});

test('live: SSE pushes Herdr workspace changes to connected browsers', { skip: ENABLED ? false : 'set HERDR_SEND_VERIFY=1 to run' }, async (t) => {
  const pipe = RAW_PIPE();
  const before = await focusState(pipe);
  let workspaceId = null;
  const controller = new AbortController();
  t.after(() => controller.abort());

  await withLiveHerdr(t, async ({ base, cookie }) => {
    try {
      const jar = await cookie();
      const res = await fetch(`${base()}/api/stream`, { headers: { cookie: jar }, signal: controller.signal });
      assert.equal(res.status, 200);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let text = '';
      t.after(() => reader.cancel().catch(() => {}));
      const pump = (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            text += decoder.decode(value, { stream: true });
          }
        } catch {
          /* aborted */
        }
      })();

      await waitForAsync(async () => (text.includes('event: session') ? true : null), 8000, 'initial SSE frame');
      const initialFrames = (text.match(/event: session/g) ?? []).length;

      const created = await pipe.call('workspace.create', {
        label: 'phone-panel-sse-test',
        cwd: process.cwd(),
        focus: false,
      });
      workspaceId = created.workspace?.workspace_id ?? created.workspace_id;
      t.diagnostic(`created ${workspaceId} while an SSE client was attached`);

      await waitForAsync(
        async () => (text.includes('phone-panel-sse-test') ? true : null),
        20000,
        'SSE frame carrying the new workspace',
      );
      assert.ok(
        (text.match(/event: session/g) ?? []).length > initialFrames,
        'a new session frame was pushed',
      );
      t.diagnostic('SSE delivered the Herdr change');
      controller.abort();
      await pump;
    } finally {
      if (workspaceId) {
        try {
          await pipe.call('workspace.close', { workspace_id: workspaceId });
          t.diagnostic(`closed ${workspaceId}`);
        } catch (err) {
          t.diagnostic(`failed to close ${workspaceId}: ${err.message}`);
        }
      }
    }
  });

  assert.deepEqual(await focusState(pipe), before, 'focus, counts and layout must be back to the original state');
});
