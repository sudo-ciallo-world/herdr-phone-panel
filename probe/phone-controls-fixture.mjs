// Isolated UI fixture: mock Herdr pipe, ephemeral localhost HTTP port, no real agent.
import { startTestPanel, TEST_TOKEN } from '../test/helpers.mjs';
import { pathToFileURL } from 'node:url';

export async function startControlsFixture() {
const test = await startTestPanel({ label: 'phone-controls', pollMs: 400 });
const snapshot = structuredClone(test.mock.snapshot);
snapshot.panes[0].agent_status = 'idle';
snapshot.agents[0].agent_status = 'idle';
// Large-list regression: the old four-card fixture could not reveal flex shrink.
if (process.argv.includes('--long-list')) {
  for (let n = 5; n <= 25; n++) {
    const title = `TEST ${n} · 多行会话标题与手机排版回归检查，这是一段需要换行显示的长标题`;
    const pane = { ...snapshot.panes[0], pane_id: `w1:p${n}`, terminal_id: `test_${n}`,
      tab_id: `w1:t${n}`, focused: false, terminal_title: title, terminal_title_stripped: title };
    snapshot.panes.push(pane);
    snapshot.agents.push({ ...pane });
    snapshot.tabs.push({ ...snapshot.tabs[0], tab_id: pane.tab_id, number: n, label: String(n), focused: false, pane_count: 1 });
  }
}
test.mock.setSnapshot(snapshot);
let screen = 'chat';
let planActive = false;
let index = 0;
let pending = '';
let seen = 0;
let seenNative = 0;
let chosenModel = 'GPT-6-Sol';
let chosenEffort = 'high';
let running = false;
let commandErrors = '';
const customFooter = process.argv.includes('--custom-footer');

function footer() {
  const context = customFooter ? '' : ' · \x1b[38;2;242;181;144mContext 67% left\x1b[0m · \x1b[38;2;242;181;144m258K window\x1b[0m';
  return `  \x1b[38;2;246;226;183m${chosenModel} ${chosenEffort}\x1b[0m · \x1b[38;2;200;169;238mFast on\x1b[0m · \x1b[38;2;171;223;167mX:\\projects\\TEST-ONLY\x1b[0m · \x1b[38;2;200;169;238mnever\x1b[0m${context} · \x1b[38;2;148;153;174m0.160.0 · TEST-SESSION\x1b[0m${planActive ? ' · Plan mode' : ''}`;
}

function paint() {
  if (screen === 'chat') {
    test.mock.setPaneText(`\x1b[38;2;149;197;255mTEST ONLY · 隔离交互验证\x1b[0m\n\n本视口不连接真实 agent。\n模型菜单、方向键与计划状态由测试夹具提供。\n\n\x1b[38;2;169;220;190m✓ 图片上传有大小与类型限制\n✓ 草稿不自动发送\n✓ 当前视口按需读取\x1b[0m\n\n${commandErrors}${running ? 'Working (48s • esc to interrupt)\n\n' : ''}${
      pending ? `› ${pending}  completion\n\n› ${pending}\n\n${customFooter ? footer() : ' tab to queue message 100% context left'}`
        : `› \x1b[2mAsk Codex to do anything\x1b[0m\n\n${footer()}`
    }\n`);
    return;
  }
  const title = screen === 'model' ? 'Select Model and Effort' : screen === 'effort' ? 'Select Effort' : 'Select Mode';
  const options = screen === 'model' ? ['GPT-6-Astra', 'GPT-6-Sol', 'GPT-6-Luna']
    : screen === 'effort' ? ['Low', 'Medium', 'High']
      : ['Default', 'Plan'];
  test.mock.setPaneText(`${title}\n\n${options.map((name, n) => `${n === index ? '>' : ' '} ${n + 1}. ${name}`).join('\n')}\n\nenter select · esc back\n`);
}

paint();
const watch = setInterval(() => {
  for (const { method, params } of test.mock.requests.slice(seen)) {
    if (method === 'pane.send_text') {
      pending += params.text;
      console.log(`TEST_WRITE text ${JSON.stringify(params.text)} pane=${params.pane_id}`);
    } else if (method === 'pane.send_keys') {
      console.log(`TEST_WRITE keys ${JSON.stringify(params.keys)} pane=${params.pane_id}`);
      for (const key of params.keys) {
        if (screen === 'chat' && key === 'tab' && pending) {
          pending = '';
        } else if (screen === 'chat' && key === 'ctrl+c') {
          pending = '';
        } else if (screen === 'chat' && (key === 'ctrl+shift+enter' || key === 'enter')) {
          screen = pending === '/model' ? 'model' : 'chat';
          if (pending === '/plan') {
            if (running) commandErrors += "■ '/plan' is disabled while a task is in progress.\n\n";
            else planActive = true;
          }
          index = 0;
          pending = '';
        } else if (screen !== 'chat' && (key === 'up' || key === 'down')) {
          const count = screen === 'model' || screen === 'effort' ? 3 : 2;
          index = (index + (key === 'up' ? count - 1 : 1)) % count;
        } else if (screen !== 'chat' && key === 'enter') {
          if (screen === 'model') chosenModel = ['GPT-6-Astra', 'GPT-6-Sol', 'GPT-6-Luna'][index];
          if (screen === 'effort') chosenEffort = ['low', 'medium', 'high'][index];
          screen = screen === 'model' ? 'effort' : 'chat';
          index = 0;
        } else if (screen !== 'chat' && key === 'esc') {
          screen = screen === 'effort' ? 'model' : 'chat';
          index = 0;
        }
      }
    }
  }
  for (const submission of test.nativeSubmissions.slice(seenNative)) {
    screen = pending === '/model' ? 'model' : 'chat';
    if (pending === '/plan') planActive = true;
    index = 0;
    console.log(`TEST_WRITE native-submit pane=${submission.paneId} text=${JSON.stringify(pending)}`);
    pending = '';
  }
  seenNative = test.nativeSubmissions.length;
  seen = test.mock.requests.length;
  paint();
}, 100);

return {
  ...test,
  setRunning(value) {
    running = value;
    snapshot.panes[0].agent_status = value ? 'working' : 'idle';
    snapshot.agents[0].agent_status = value ? 'working' : 'idle';
    test.mock.setSnapshot(snapshot);
    paint();
  },
  async stop() { clearInterval(watch); await test.stop(); },
};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fixture = await startControlsFixture();
  console.log(`TEST_PANEL_URL=${fixture.base}`);
  console.log(`TEST_PANEL_TOKEN=${TEST_TOKEN}`);
  setTimeout(() => fixture.stop().catch(err => {
    console.error(err);
    process.exitCode = 1;
  }), 900000);
}
