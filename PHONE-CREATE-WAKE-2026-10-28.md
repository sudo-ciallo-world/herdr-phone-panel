# 手机新建与唤醒修复记录

## 交付状态

2026-10-28：代码、专属实机测试、自动测试与 390px 浏览器验收完成。
**生产重载已完成，健康检查与生产唤醒接口验证通过。**
生产浏览器新建流程也已通过；下文分别记录已有证据与遗留边界。

未重启 Herdr，未对真实 agent/休眠 pane 发按键，未修改 NightInputLock，未新增 npm 依赖。
实机输入只进入本轮创建的 `PHONE-WORKFLOW-TEST` 工作区；
关闭前同时核对 label、paneId 与 terminalId。
最终只读核对没有遗留 `PHONE-WORKFLOW-TEST` 工作区。

## 休眠 Enter：已证实与推断

- 历史创建三次均为 `agent-start-unconfirmed`，其中两次后来实际为 Codex idle：存在假失败。
- 历史手机 Enter 的 HTTP 成功不等于 waiter 收到完整一行。
- 上轮干净 pane 的 send_keys、send_text CR、普通原生 VK_RETURN 均成功，不能据此证明真实休眠路径正常。
- 隔离模式探针已复现：kitty `CSI >31u` 下 `send_keys enter` 不结束 `input()`，补 CR 后收到字符串 `ESC[13u`。win32/modifyOtherKeys 单独开启时没有复现。
- 相同三种模式下，普通原生 VK_RETURN 均收到空行。waiter 调用新增模式重置后，三种模式下 Herdr Enter 也均收到空行。
- 这些证明 kitty 残留能造成该故障；尚未证明历史真实休眠 pane 当时处于该模式，不对它们发输入。
- 证据：`runtime/TEST-wake-modes.json`、`TEST-wake-modes-native.json`、`TEST-wake-modes-reset.json`。
- 真实 Codex 正常 `/quit` 后运行 input 探针，Enter 收到空行，未复现残留（`runtime/TEST-after-codex.json`）。
  因此不能把“所有 Codex 退出都会残留 kitty”当作结论。
- 生产 `run_owned_waiter` 的隔离测试：只替换实际恢复目标为无害脚本、把持久恢复命令限定到 fixture。
  legacy kitty waiter 6839 ms、旧 terminalId 的恢复 journal 3435 ms，均通过同一手机 `/wake` API 恢复；
  两个并发请求共享一次唤醒，恢复脚本没有收到额外提示词，snapshot 变为测试 Codex。
  后一个场景覆盖重启后的身份重绑分支，没有重启 Herdr 或 Windows。
  证据：`runtime/TEST-parking-wake-live.json`。

结论：kitty 模式会把 Enter 编码为转义序列，从而阻止行输入完成。
修复分两侧：新 waiter 重置扩展键盘模式；手机对已运行的旧 waiter 使用无修饰键的原生 Enter。
仍沿用 waiter 空行协议，不另行启动 Codex。测试 Codex 标记由无害 fixture 上报，
不代表恢复了用户真实 Codex。

## 创建阶段实测

| 阶段 | 改前健康样本 | 改后健康样本 | 改后慢启动样本 |
| --- | ---: | ---: | ---: |
| 创建终端 | 151 ms | 315 ms | 317 ms |
| Shell PID 可用 | 未单独计时 | 105 ms | 150 ms |
| Agent 启动命令 | 6750 ms，成功 | 7556 ms，成功 | 46661 ms，报错 |
| 创建调用返回 | 7043 ms | 412 ms | 386 ms |
| 最终状态 | ready | ready | snapshot 已是 Codex，修正为 ready |

慢启动样本实际捕获了假失败，并验证了 snapshot 核对修复。
`TEST-create-after.json` 保存最后的慢启动样本；早先健康样本保留在本表。
计时入口是 `SessionCreator.create` 调用真实 Herdr CLI，不包含 HTTP 网络开销。
HTTP 202 异步响应另有真实 HTTP 服务配合 mock Herdr 的集成测试。

来自各一次专属测试 workspace，不能视为稳定性能分布。Shell PID 可用不等于交互提示符已就绪；
后者仍包含在 Herdr agent start 中。证据：`runtime/TEST-create-before.json`、`TEST-create-after.json`。
就绪窗口由 30 秒改为 90 秒，外层 105 秒，覆盖此次约 47 秒样本并留出余量；
不能保证所有极慢启动都会在窗口内结束。

## 实现与修改文件

- `src/session-create.mjs`：异步启动、分阶段日志与耗时、snapshot 消除假失败、
  重启中断收尾、近期目录、启动前 terminalId 防复用校验。日志不记录目录、标题或终端正文。
- 新增 `src/session-wake.mjs`：持久去重、90 秒未确认提示、不自动重发，
  同一终端确认唤醒后再次休眠可再次唤醒。
- `src/routes.mjs`、`src/server.mjs`：新增创建进度/目录与唤醒接口；
  旧休眠 Enter/确定也进入同一个去重操作。创建终端后返回 HTTP 202。
- `src/native-submit.mjs`、`native/submit-key.cs`：新增普通 Enter，保留已有
  Ctrl+Shift+Enter 契约；再次核对 terminalId 与 parked-codex，只写指定控制台。
  `runtime/submit-key.exe` 已用系统编译器构建。
- `public/session-create.js`、新增 `public/session-wake.js`：进度、防重复、刷新后恢复、
  失败不自动重发；sessionStorage 只保存不透明操作 ID。终端建好即可打开。
- `public/app.js`、`public/index.html`、`public/phone-ui.css`、`public/card-drag.js`：
  列表/pane 唤醒按钮、统一字段样式、Enter/IME、最近目录最多 8 个、固定动作/状态区、
  键盘缩小视口后焦点字段滚入可见区；唤醒按钮不触发拖动。
- `src/snapshot.mjs`：停止订阅后准确标记 subscribed=false。
- `test/session-create.test.mjs`、`test/session-wake.test.mjs`、`test/session-workflows.test.mjs`、
  `test/native-submit.test.mjs`、`test/helpers.mjs`：增加异步、身份、重启、去重、日志隐私与 HTTP 测试。
- 新增 `probe/wake-input-{fixture.py,live.mjs}`、`probe/parking-waiter-fixture.py`、
  `probe/parking-wake-live.mjs`、`probe/create-timing-live.mjs`、`probe/create-wake-ui.mjs`。
  更新 `probe/session-workflows-live.mjs` 适配异步创建并强化关闭前核对。
- 相邻项目：`X:\projects\research-build\herdr-session-parking\parking.py` 的模式重置，
  新增 `test_waiter_keyboard.py`。
- 文档：`README.md` 与本文件。

## 测试与视觉验收

- 最终 `npm test`：217 项，215 通过，0 失败，2 跳过，约 34.5 秒。
  跳过的是原本需显式启用的实机写入测试；本轮专属实机探针已单独执行。
  完整输出：`runtime/TEST-create-wake-suite.log`。
- parking 项目 `python -m unittest discover -p 'test*.py'`：39 项通过。
- `node probe/create-wake-ui.mjs`：CDP 9222 专用浏览器的独立后台 context 验收通过。
  覆盖 390×844、390×460、卡片唤醒、重复点击、进入 pane、字段颜色、Enter/IME、
  关闭重开、刷新恢复、近期目录、启动中打开终端、模糊失败不重发、无横向溢出。
- 已查看截图：`probe/evidence/create-wake-{list,waking,form-390,keyboard-height,progress,unknown}.png`；
  机器可读结果：`probe/evidence/create-wake-ui.json`。
- 设计扫描器缺少 HTML/CSS 解析模块，只有降级扫描，不能作为全面对比度检查。
  没有为它安装依赖。现有 `.impeccable/design.json` 与 DESIGN.md 有漂移，未扩展任务更新。

## 健康状态结论

`lastOkAt` 在成功取得 snapshot 时更新，不在每次 health ping 时更新。
最后一个 SSE 客户端断开后会停止 watcher，因此手机长期关闭时旧时间正常。
明确小 bug 是主动关闭订阅后仍显示 subscribed=true，已修并补测试。
历史 `pipe.errors=132` 是累计值，不能单凭它证明订阅僵死。
增加 `/healthz` 作为原 `/api/health` 的别名。

## 生产重载与验证

2026-10-28 21:45 UTC：旧的普通权限 FastCtx 宿主退出后，重新执行
`WindowsPrincipal.IsInRole(Administrator)` 返回 `True`。服务脚本确认旧 PID 23956
属于本项目后，执行 `panel-service.mjs stop`，再以隐藏 PowerShell 调用
`Start-ScheduledTask -TaskName HerdrPhonePanel`。新面板 PID 为 50092。
21:45:46 UTC 检查 `/healthz` 与 `/api/health` 均为 200，
`herdr.connected=true`、`herdr.ping=true`、`pipe.errors=0`。

生产 `node probe/parking-wake-live.mjs --production` 通过：
legacy kitty 1863 ms、restored journal 2934 ms，均确认 ready、并发去重、
空输入和 terminalId 重绑。测试 workspace 已按 label 与 terminalId 核对后关闭。
证据：`runtime/TEST-parking-wake-production.json`。

生产 `node probe/session-workflows-live.mjs` 通过（未使用 `--cloud`）：
新工作区创建 Codex 至 ready、打开终端、无模型请求的 `/status` → `/new`、
模型菜单上下选择/返回，以及在同一测试工作区创建指定目录的终端 tab。
探针修正为只统计 POST 创建响应，并等待异步表单可用后填写。
393×852 生产页面无横向溢出、无页面脚本错误；已查看
`probe/evidence/session-create-mobile.png` 与 `session-new-chat-mobile.png`。
执行输出保存在 `C:\Users\user\.fastctx\jobs\j-kd4os0\output.log`。
登录及 `GET /api/sessions` 均返回 200；最终 `/healthz=200`、ping/connected 为 true、
pipe.errors=0。最终 snapshot 中无 `PHONE-WORKFLOW-TEST` 工作区。
本轮专用浏览器仅余空白页，已关闭并结束其保活进程。

### 此前权限阻塞记录

核对时 `/api/health` 返回 200、`herdr.ping=true`、`pipe.errors=0`；
`/healthz` 仍返回 404，尚未加载本次最终后端。
监听 PID 与 `runtime/panel.pid` 都是 23956，但查询该进程的 cwd 得到 Windows AccessDenied。
`panel-service.mjs status` 因无法读取命令行而显示 `pid: not running`，同时 health 为 ok。
不能据此认定服务停止。未执行会删除 PID 文件但无法确认归属的 stop，
未强杀、创建提权任务或冒称计划任务重载成功。PID 会变化，不要直接复用上述数字停止进程。

用户告知“现在是管理员了”后再次实测：当前命令工具创建的 PowerShell
`WindowsPrincipal.IsInRole(Administrator)` 仍返回 `False`；8787 的监听 PID
与 PID 文件仍为 23956，CIM 返回 `Name=node.exe`、`CommandLine=null`。
`panel-service.mjs status` 仍显示 pid not running / health ok，`/healthz` 为 404。
因此本次接续仍未执行 stop 或计划任务启动；需要让实际执行命令的工具进程获得管理员权限，
而不仅是另开一个管理员终端。权限生效后重新核对当前进程归属，再执行下述流程。

原 `HerdrPhonePanel` 任务已只读核对：pythonw + `run-hidden.pyw` 启动
`panel-service.mjs start`；wrapper 使用 CREATE_NO_WINDOW，Node 子进程使用 windowsHide。

本次已按 README 执行：

```powershell
node scripts/panel-service.mjs stop
Start-ScheduledTask -TaskName HerdrPhonePanel
```

生产验收清单：

1. 已通过：`/healthz` 与 `/api/health` 均返回 200、`herdr.ping=true`。
2. 已通过：登录后 `GET /api/sessions` 可用，生产浏览器页面可打开创建表单。
3. 已通过：`node probe/parking-wake-live.mjs --production` 验证实际部署唤醒接口，
   只创建并关闭自己的测试 workspace，恢复目标为无害 fixture。
4. 已通过：更新后的 `probe/session-workflows-live.mjs` 验证生产新建/打开，未加 `--cloud`。
5. 实际重载与生产验证结果已补入本节，上线验收完成；实体 iPhone 边界见下节。

## 遗留边界

- 实体 iPhone 主屏 PWA 的软键盘、viewport 偏移和移动网络切换未做真机验收；
  CDP 手机尺寸和缩短视口不是实体键盘的替代证明。
- 历史真实休眠 pane 没有被输入/唤醒，其具体故障模式仍是基于复现机制的推断。
- 不清空旧 waiter 已有输入缓冲，避免删掉用户草稿；旧接口若已写入转义片段，
  本轮没有清理真实 pane。
- 唤醒按钮目前限定本机 Windows parked-codex，云端休眠不冒充可唤醒。
- 超时保留“结果未确认”，不自动重试；应查看终端核对真实状态。
