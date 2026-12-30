# 完整说明：功能、安全、接口、测试

> 这是作者自己部署时记的详细文档，里面的计划任务名、地址和天数是那台电脑的配置。第一次用先看 [README](../README.md)。

手机浏览器打开一个本机 Web 面板，直接调用 **Herdr 的 Windows 命名管道 API**，查看所有 workspace / tab / agent，并进入单个 pane 查看实时输出、发送文本与快捷键。

- 不依赖 Moshi、herdr-mobile、SSH 登录 Herdr、截图 OCR。
- 读取和输入不改变桌面终端的尺寸与焦点；手动调整顺序会同步桌面工作区／Tab 顺序。
- 不创建第二套 agent 管理逻辑：所有数据都来自 Herdr 的 `session.snapshot` / `pane.read`。
- 后端 Node.js，Web Push 使用 `web-push`；TOML 解析器为内联（vendored）的 `smol-toml 1.8.0`（BSD-3-Clause，见 `vendor/smol-toml/PROVENANCE.md`）。首次安装运行 `npm ci --ignore-scripts`，没有构建步骤。

## iPhone 系统通知

当前私有 HTTPS 入口：`https://host.tailnet.ts.net:10443/`。

1. 手机连接 Tailscale，用 Safari 打开上述地址并登录。
2. 分享菜单选择“添加到主屏幕”，然后从主屏幕的 Herdr 图标打开。
3. 点击右上角通知图标，打开“系统推送”，在 iOS 提示中允许通知。
4. 点击“发送测试通知”。设置区出现“手机已确认显示测试通知”表示 Service Worker 完成展示并返回回执；API 返回成功只表示推送服务接收。

后端每 5 秒读取现有 Port Dashboard 的汇总通知审计，仅在存在订阅设备时轮询。只转发新产生、已展示且至少包含两个事件的汇总，不补发订阅前的旧通知。通知正文仅包含完成与待操作数量，不含终端内容。每设备记录发送游标，重启后不重复发送已接收的批次；临时错误退避重试，404/410 删除失效订阅。

每个正式汇总批次使用独立通知标识，避免覆盖其他未读批次；保留最近 20 次投递的回执，较早通知的延迟回执不会因为后来发了测试通知而失效。设置区区分“推送服务已接收”和“手机已确认显示”，超过 90 秒仍无回执时显示排查提示。

`runtime/push-vapid.json` 保存本机生成的私钥；`runtime/push-subscriptions.json` 保存设备订阅、游标和回执。这些文件不得公开、提交或写入日志，保留它们才能维持现有手机订阅。服务沿用原来的 `HerdrPhonePanel` 隐藏计划任务。Tailscale Serve 的 10443 端口只在 tailnet 内可达，未启用该端口的 Funnel。

通知设置使用原有登录鉴权与手机 IP 白名单。可信 loopback 反向代理使用 Tailscale Serve 提供的客户端地址，不能把其他 tailnet 设备都当作 localhost 放行。

---

## 1. 快速开始

此电脑已部署到 `HerdrPhonePanel` 隐藏计划任务。重载生产服务时，先运行 `panel-service.mjs stop`，再通过原任务启动；普通终端直接 `restart` 的权限可能不足以连接 Herdr 管道。

```bash
cd X:/projects/research-build/herdr-phone-panel

node scripts/panel-service.mjs start     # 隐藏窗口后台运行，记录 runtime/panel.pid
node scripts/panel-service.mjs status
node scripts/panel-service.mjs restart
node scripts/panel-service.mjs stop

npm start                                # 前台运行，直接看日志
```

访问令牌：

- 首次启动自动生成，保存在 `runtime/token.txt`（已 gitignore）。
- 也可显式指定：`PANEL_TOKEN=xxx node scripts/panel-service.mjs start`（此来源不写文件）。
- 登录页输入令牌，服务端换成 HttpOnly + SameSite=Strict 的持久签名会话 Cookie（通用默认 30 天；此部署配置为 183 天）。有效期剩余不足一半时，打开面板或读取 session 会自动续期；仍有效的旧登录也自动迁移，无需重新输入令牌。签名密钥保存在 runtime，正常重启不清除登录状态。
- 令牌不会出现在日志、接口响应或前端代码中。

监听地址由 `panel.config.json`（不提交）或环境变量控制：

```json
{
  "hosts": ["127.0.0.1", "100.64.0.1"],
  "port": 8787,
  "allowedClientIps": ["100.64.0.1"]
}
```

- 不写配置时只监听 `127.0.0.1:8787`。
- **只允许 loopback 与 Tailscale 网段 `100.64.0.1/10`**；`0.0.0.0`、`::`、局域网和公网地址在启动时直接拒绝，不会静默降级。
- `100.64.0.1` 是本机 Tailscale 地址，只有 tailnet 内设备可达，链路由 WireGuard 加密。
- 更保守的做法：只监听 `127.0.0.1`，手机用 SSH 隧道
  `ssh -N -L 8787:127.0.0.1:8787 <user>@<pc>`，再访问 `http://127.0.0.1:8787`。

手机日常入口：`https://host.tailnet.ts.net:10443/`。仍需首次登录，之后沿用 183 天自动续期的 Cookie。

Azure 上曾有一个额外的 Herdr 反向代理入口，现已按要求撤销。Herdr 和此面板只运行在 Windows PC；手机使用上面的本机 Tailscale 地址，云端不再转发 Herdr。

---

## 2. 功能

**列表页**

- 休眠 Codex、Claude、OMP 卡片可直接“唤醒”，终端页也有同一按钮。使用 waiter 的空行协议，单飞并持久去重；
  只有 snapshot 显示原 Agent 才确认完成。90 秒未确认时提示查看终端，不自动再发 Enter。
- “新会话”在终端建好后立即返回，后台继续启动 Agent；可关闭弹窗或先打开终端。
  再点“+”会恢复进行中的进度，刷新页面也保留本页的操作 ID（不保存终端内容）。
  创建终端、Shell PID 可用、Agent 就绪分别记录耗时；启动报错后会核对 snapshot，避免假失败。
- 顶部 workspace 快捷切换（含每个 workspace 的 `tabs/agents` 计数）
- 搜索：标题、workspace、Harness、tab label、状态、model
- 卡片：Harness 颜色圆点（取自 Herdr `config.toml` 的 `rows_by_agent`，pane 自带 `harness_*` token 时优先用该 token 的颜色，例如 OMP plan 模式的粉色）、Harness 名、`workspace.label`、`tab.label`（与桌面一致：仅当该 workspace 有多个 tab 时显示）、`terminal_title_stripped` 标题、状态徽章
- **顺序与桌面一致**：默认按 Herdr 的 `agent_panel_sort`（默认 `spaces`：workspace → tab → pane）；若电脑上配置成 `priority`，面板默认也用优先级。右上角可随时切换：`顺序：Herdr` ↔ `顺序：优先级`（blocked > done/idle-未看 > working > idle > unknown，同 `tab_attention_priority`）
- **调整顺序**：在 Agent 列表长按拖动，或在“调整顺序”中用 ↑↓／“第几位”同步本机和云端的工作区／Tab 顺序。拖动限定同一机器、同一工作区；同一 Tab 的分屏一起移动。操作时核对完整当前顺序，已变化则返回 409，结果不明需显式刷新后再操作，不自动重试。
- 可选显示"无 agent 的终端"（纯 shell pane，默认关闭）
- 断线只有顶部提示条，列表与终端内容都不会被清空

**单 pane 页面**

- 左上角返回列表；返回后高亮上次打开的 agent
- **保留终端颜色**：读取时用 `format: ansi`（真彩色 SGR），前端转成 DOM span，含粗体/斜体/下划线/暗色/反色/256 色；不用 `innerHTML`
- 默认读取 `source=visible` 的当前视口（含 agent 自己画的状态栏和选择菜单），可切换到 `source=recent` 历史输出；视口保持原终端行宽，可横向滚动，不调用桌面 resize/focus
- 输出区独立双向滚动（原终端行宽可左右滑动），页面主体不滚动
- “更多”中的终端按键按 **harness** 显示真实含义，每个按钮都可执行；“全部终端按键”也包含原先隐藏的快捷键。Home／End／Delete 通过受限固定序列发送，不开放任意原始字节。
- 含义来源：`key-legends.json`（可编辑）+ **在你电脑上实时读取** `~/.codex/config.toml` 的 `[tui.keymap.*]`、`~/.pi/agent/keybindings.json`、`~/.omp/agent/keybindings.json`、`~/.claude/keybindings.json`；你改了键位，手机上刷新就会变，不用改代码
- 底部固定输入框和原色状态栏，常用栏直接提供“图片、命令、提问、更多”；“更多”按会话、消息、终端、设置分组。发送历史按 terminal 隔离，翻到历史尽头会恢复原本未发送的草稿；不向终端发送方向键。草稿回车换行，Ctrl/⌘+Enter 或“发送”才提交；运行中普通消息默认 Queue，中文输入法组合键不触发发送。草稿与历史只保留在当前页面内存，不写入浏览器存储。
- **命令浏览**：点“命令”可搜索该 harness 的命令和说明；选中只填入草稿，不自动执行，也不覆盖已有草稿。输入框里打 `/` 仍会弹出命令列表（如 `/resume`、`/new`、`/compact`、`/model`…）。列表来自 `slash-commands.json`（可自行编辑，改完即时生效），不确定的 harness 用内置默认表。
- 「发送」会先输入文字再用该 harness 的提交键真正提交；「仅输入」只输入不提交，并出现明确的“提交已输入”。模型／计划按钮按 harness 打开 CLI 自己的菜单；终端导航条始终可见，↑、↓、确定 Enter、返回 Esc 不依赖手机端是否知道菜单已打开。菜单二级层级仍可继续操作，不是独立维护的模型清单
- 云端 Codex／OMP／Pi 的提交与 Queue 会读取该机器的实际键位，不套用本机设置。普通粘贴会等待稳定并重新核对终端身份，再发送提交键。OMP 的当前会话模型入口使用 `/switch`；`/model` 管理模型角色，保留左右键、搜索、Tab 和逐级返回。已识别的模型选项可直接触摸选择。
- 普通消息、Queue 和提问回答支持分块发送长 Unicode 文本；HTTP 请求体上限 64 MiB，本机每块最多 512 KiB，云端每块最多 8 KiB。失败不重试剩余块，也不自动提交部分输入。
- 「提交」按钮有草稿时发送草稿；仅输入后则提交已有终端文字。本机 Codex 模型／计划按钮和严格单行 `/model`、`/plan` 走安全命令编排：实时视口判空、等待完整命令稳定、只发一次 Enter，再确认实际菜单或 Plan mode。`/plan` 不一定弹出菜单；不再使用 `/mode`。普通消息仍按配置中的 `Ctrl+Shift+Enter`，服务端等待最新粘贴稳定后才发组合键。云端 Codex 和本机／云端 OMP 的 Plan 按钮跟随真实状态栏，不把 `/plan` 自动补全说明当作已开启。
- 终端已有草稿、未知布局、粘贴未确认或命令结果超时都不会重复追加命令。按 terminal 单飞，操作 ID 去重；`runtime/command-operations.json` 有界保存不含终端正文的操作元数据，服务重启不重放未完成操作。只读核对当前视口后，用户可显式解除禁写，恢复手动编辑。
- 「设置」仅保存本机浏览器的终端字号、跟随底部和长行换行偏好；默认保留终端原宽度。不保存 token、cookie、终端内容或草稿。来源／连接／输入区状态显示与真实 agent 状态分开。
- Windows Herdr 的通用按键 API 会把此三键组合降成普通 Enter。面板只为 Windows Codex 的单个 `ctrl+shift+enter` 使用按需退出的控制台小程序：先按 pane 查询 `shell_pid`、再次核对 `terminalId`，只向该控制台写入修饰键和 Enter 记录。没有全局键盘注入、前台切换或新增常驻进程。部署到新的 Windows 目录时先执行 `npm run build:native`（使用系统 .NET Framework 编译器）。
- **图片直接上传**：点常用栏“图片”选图，支持多选，也可把剪贴板图片粘贴到输入框。接收 PNG/JPEG/WebP/GIF，单张上限 8 MiB；前端逐张上传，服务端同时最多接受两次上传，并校验文件特征和 pane 身份。本机保存到 `runtime/uploads`，云端通过 SSH stdin 写入该机器 `~/.herdr-phone-panel/uploads`（目录 0700、文件 0600，最多 64 文件／128 MiB）。路径只加入原 Agent 的手机草稿，不自动发送；上传中切走再切回也不会丢失或串到别的 Agent。已知不支持的格式在整批上传前拒绝；中途失败保留成功图片并停止后续上传，不自动重试。此路径不是 CLI 的原生多模态附件。
- “读取当前命令”只解析当前视口中已有的 slash 命令，不偷偷向 pane 输入 `/` 或 Esc。“全部终端按键”点击相应按键才执行，并可直接关闭。
- **菜单文字与组合键**：菜单打开时可独立输入搜索文字，不碰普通消息草稿、不自动按 Enter。“更多 → 终端按键与直接输入”提供 Ctrl／Alt／Shift 组合选择（含 Shift+Q）和单行终端文字输入；仅使用现有受限按键与文本接口。Home／End／Delete 仍用固定动作按钮。
- **复制／查找输出**：在当前读取的文本中搜索，按上一处／下一处选择匹配内容后复制。搜索不向终端发送按键；可在设置中打开长行自动换行。
- 上下滑动／滚轮到输出边缘后翻阅该终端真实保留的历史；“回到最新”与 CLI 的 Back to bottom 均可触摸。支持本机和云端；不发送 Esc 中断仍在工作的 Agent。“更多历史”只增加一次读取行数，按部署配置最多 5000 行。
- 单飞轮询（1.4s）：不重叠请求、内容未变时不重绘、丢弃已切换 pane 的迟到响应、失败时保留最后一次成功内容
- 网络失败**不会**自动重发任何输入
- **Queue**：Codex／OMP／Pi 输入框旁始终提供“排队”；“更多”内也有“加入队列 Queue”。运行中默认排队，本轮结束后执行；空闲时按 CLI 原生语义直接开始。服务端检查最新输入区，手机上一帧仍显示刚提交的文字不会误拦截 Queue。Slash 命令不入队，Steer 单独放在“更多”中。
- **Codex 提问**：常用栏“提问”或“更多 → 打开提问”，上下选择后点“提交”，或在独立回答框输入文字。文字回答按终端实际提交键发送，普通手机草稿独立保留；电脑已有回答草稿时拒绝追加。提问的下一条、上一条／返回输入在“更多”中。本机读取其配置，云端读取保存机器的实际键位；不把 Shift+Q 等示例写死成所有机器的默认键位。

---

## 3. 安全模型

| 项 | 做法 |
| --- | --- |
| 监听 | 只接受 loopback 与 Tailscale 网段，其余地址启动即报错 |
| 鉴权 | 单令牌 → HMAC 签名 Cookie（HttpOnly / SameSite=Strict） |
| 未授权 | `/api/*` 一律 `401`；`/` 未登录时 302 到 `/login.html` |
| 暴力破解 | 登录失败按 IP 限速（默认 10 次 / 5 分钟，超限 429） |
| CSRF | 写接口与登录强制 `Content-Type: application/json`；带 `Origin` 的请求必须与 `Host` 同源，否则 403；`Host` 还必须属于实际绑定的地址（防 DNS rebinding），否则 403 |
| 响应头 | `CSP frame-ancestors 'none'`、`X-Frame-Options: DENY`、`nosniff`、`Referrer-Policy: no-referrer`、`Cross-Origin-Opener-Policy: same-origin` |
| 方法白名单 | 通用输入管道使用 `src/allowlist.mjs`。排序仅允许 `workspace.move`／`tab.move`；历史和编辑仅允许 `pane.scroll` 以及固定 PageUp／PageDown／Home／End／Delete 序列。独立能力由服务端生成参数，不接受任意方法或字节透传。 |
| 禁止 | 不开放 `pane.focus`、`agent.focus`、`tab/workspace.focus`、`pane.split`、`pane.move`、`pane.resize`、`pane.zoom`、`layout.*`、`server.*` 或通用 `pane.send_input`。新会话由独立受限创建入口处理。 |
| 写入校验（fail-closed） | 写请求必须带 `terminalId`（客户端在打开 pane 时冻结）；服务端先重取 `session.snapshot` 比对，再用 `pane.get` 独立确认 `terminal_id`。Herdr 不可达或身份未知 → **503 且不发送**，pane 不存在 → 404，`terminalId` 不匹配（pane 已被替换）→ 409；客户端发现身份变化会直接禁用输入 |
| 按键白名单 | 通用键名只允许 `modifier+key`，单次最多 8 个，Herdr 再次校验。Home／End／Delete／翻页走单独的固定动作；云端语义提交键单独发送，由服务端解析，不接受它与其他键混用。 |
| 无 shell 路由 | HTTP body 不会拼成 shell 命令行；写入只有 text、keys 和严格白名单 Codex `/model`／`/plan` 编排。Windows Codex 三键提交的小程序只接收服务端查出的 shell PID 和固定键位，不接收客户端 PID、命令或字节。注意：文本发到 **shell pane** 后再按 Enter，等同在该终端里键入并回车，宿主 shell 会执行它——面板本身没有独立的 shell 执行入口 |
| 日志 | 只记录 route / 方法 / 状态码 / 耗时 / 字节数 / 错误码 / 不透明的 pane id；不记录 Herdr socket 路径、令牌、Cookie、终端文本、输入内容、pane 标题或原始 Herdr 错误消息 |

---

## 4. HTTP API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health`、`/healthz` | 免鉴权健康检查（含对 Herdr 的 ping 结果，不含敏感信息）；`lastOkAt` 是最近一次 snapshot 成功时间，无 SSE 客户端时停止轮询 |
| POST | `/api/login` | `{ "token": "..." }` → 设置会话 Cookie |
| POST | `/api/logout` | 清除 Cookie |
| GET | `/api/config` | Harness 颜色、按键白名单、读取上限 |
| GET | `/api/session` | workspace / tab / agent 视图 + Herdr 连接状态 |
| GET | `/api/stream` | SSE：`session`（列表变化）、`status`（Herdr 连接状态） |
| GET | `/api/panes/:paneId/read?lines=160&source=recent&ansi=1` | 读取 pane 输出；`ansi=1` 返回带 SGR 颜色的文本（默认纯文本） |
| POST | `/api/panes/:paneId/text` | `{ "text": "...", "terminalId": "term_..." }` |
| POST | `/api/panes/:paneId/keys` | `{ "keys": ["enter"], "terminalId": "term_..." }` |
| POST | `/api/order` | 本机或保存云端机器的工作区／Tab 排序，必须提供完整 `expectedOrder` |
| POST | `/api/panes/:paneId/action` | 受限触屏选择、回到最新、历史翻页、Home／End／Delete |
| POST | `/api/sessions` | 创建终端后返回 operationId、paneId、phase（后台启动时 HTTP 202）；操作 ID 去重 |
| GET | `/api/sessions` | 进行中的创建和按机器区分、去重的最近目录 |
| GET | `/api/sessions/:operationId` | 查询创建进度；重启中断的记录标记结果未确认，不自动重放 |
| POST | `/api/panes/:paneId/wake` | `{ "terminalId": "term_..." }`，唤醒本机休眠的 Codex、Claude、OMP 或 agy；向指定控制台发送普通 Enter |
| GET | `/api/panes/:paneId/wake?terminalId=...` | 查询唤醒进度及真实 snapshot 确认结果 |
| POST | `/api/panes/:paneId/queue` | 普通消息原生排队，使用该机器实际键位 |
| POST | `/api/panes/:paneId/question-answer` | 实时核对 Codex 提问后输入并提交回答 |
| POST | `/api/panes/:paneId/question` | 云端提问导航，`direction` 为 `forward` 或 `back` |
| POST | `/api/panes/:paneId/image?terminalId=term_...` | 二进制图片，`X-Herdr-Panel-Upload: 1`，受鉴权／pane 身份／大小和格式限制 |

没有通用 `method` 透传路由。

---

## 5. 结构

```
src/
  server.mjs          HTTP + SSE + 静态文件；每个监听地址一个 http.Server；安全头与同源校验
  routes.mjs          端点实现、按键白名单、fail-closed 写校验
  allowlist.mjs       唯一的方法白名单
  herdr-pipe.mjs      NDJSON 命名管道客户端（短连接调用 + 代际隔离的长连接订阅）
  snapshot.mjs        session.snapshot → 视图模型；SessionWatcher（轮询 + 事件订阅 + SSE 广播）
  harness-colors.mjs  读取 Herdr config.toml 的 Harness / harness token 颜色与 agent_panel_sort
  slash-commands.mjs  读取 slash-commands.json 的命令面板数据（带缓存与回退）
  key-legends.mjs     读取 key-legends.json + 各 CLI 自己的键位配置，给出每个按键在该 harness 里的含义
  auth.mjs            令牌校验（字节级 timingSafeEqual）、签名 Cookie、登录限速
  toml.mjs            指向内联 TOML 解析器的唯一入口
  config.mjs          配置加载 + 监听地址限制
  log.mjs             结构化日志 + 脱敏 + 轮转
public/               手机优先前端（index.html / app.js / style.css / login.html + login.js + login.css）
slash-commands.json   各 harness 的 slash 命令与说明（可编辑）
key-legends.json      各 harness 的按键含义与提交键（可编辑）
vendor/smol-toml/     内联的 TOML 解析器（BSD-3-Clause）
scripts/              panel-service.mjs（start/stop/restart/status，停止前校验进程身份）
probe/                只读探针与浏览器验收脚本（不属于生产启动路径）
test/                 node:test 测试 + mock 命名管道
runtime/              token.txt / session.key / panel.log / panel.pid（gitignore）
```

### 命名管道

- 路径来自配置（`panel.config.json` 或 `HERDR_PIPE`），**不写入日志**。
- 协议：JSON 换行分隔，请求 `{"id","method","params"}`，响应 `{"id","result"}` 或 `{"id","error"}`。
- `events.subscribe` 的确认帧是 `{"id":...,"result":{"type":"subscription_started"}}`，之后同一连接持续推送事件。
- 读取使用 `setEncoding('utf8')` + 8MB 帧上限，避免多字节字符跨 chunk 被截断。

---

## 6. 测试

```bash
npm test        # mock 管道、鉴权、路由边界、图片、身份保护、菜单、排序、历史与真实 Herdr 只读检查
```

默认可跑的部分全部只读（`ping` / `session.snapshot` / `pane.read`），并断言访问前后 Herdr 的
`focused_workspace_id / focused_tab_id / focused_pane_id / layouts / 数量` 完全一致。

会临时创建再关闭一个一次性 workspace 的验证（默认跳过，跨平台启动器）：

```bash
npm run test:deep     # 等价于 HERDR_SEND_VERIFY=1 node --test test/live-send.test.mjs
```

1. `workspace.create`（`focus:false`，label `phone-panel-test`）；
2. 通过面板 HTTP API 往该 pane 打字（`echo HERDR-PANEL-NONCE-*`），确认未回车时文本只是出现；
3. 按 `enter` 确认命令被执行；
4. 在该 pane 里启动 raw TTY 观察进程，逐字节断言：
   - `send_text "hpp"` → `687070`
   - `enter` → `0d`
   - `esc` → `1b`
   - `ctrl+c` → `03`
5. `workspace.close`，并断言焦点、workspace/tab/pane 数量、layout 全部回到原值；
6. 另一条用例挂上 SSE 后创建 workspace，断言列表变化被实时推送。

真实 agent **不会**收到任何测试输入，测试工作区会被关闭（可用 `node probe/cleanup-test-workspaces.mjs <id...>` 按精确 id 兜底清理，不会按 label 批量关闭）。

浏览器验收使用已有 CDP 9222 专用浏览器的独立后台 context，不启动窗口，不操作日常浏览器。新增验收入口：

```bash
node probe/mobile-parity-live.mjs   # 候选面板：真实 SSH 输入、图片、草稿、编辑键、创建、云端排序
node probe/remote-menu-parity.mjs   # 云端真实 Codex／OMP，临时配置与本地假 Provider，不调用付费模型
node probe/remote-menu-parity.mjs --messages-only  # 真实组合键提交与原生 Queue，只请求云端 loopback 假服务
node probe/card-drag-browser.mjs    # 真触摸事件、隐藏 Tab、分隔符、并发顺序、断线处理
node probe/mobile-controls-ui.mjs  # 隔离 fixture：首层图片、命令、菜单输入、组合键、查找与四种尺寸
node probe/mobile-upload-failure-ui.mjs # 隔离 fixture：格式拒绝、部分失败、写入繁忙
node probe/mobile-composer-keyboard-ui.mjs # 隔离 fixture：键盘 Queue、空闲提交与输入法保护
node probe/create-wake-ui.mjs # 隔离 fixture：390px 创建/唤醒、刷新恢复、键盘占用高度和失败
node probe/mobile-controls-live.mjs # 已部署页面：创建专属测试 shell，验证本机／SSH 字节与多图
```

---

## 7. 验收记录

最新常用控件、功能对照及验收未通过项见 `mobile-controls-verification-2026-10-23.md`。
2026-10-28 创建与唤醒的根因、计时、代码测试及部署状态见 `PHONE-CREATE-WAKE-2026-10-28.md`。
此前本机／云端能力的测试对象和证据见 `mobile-parity-verification-2026-10-22.md`。
历史滚动和触屏菜单的既有验收分别在 `terminal-scroll-verification-2026-10-21.md`、
`terminal-touch-verification-2026-10-21.md`。接口测试通过不代替真实 SSH 或手机交互验收。

---

## 8. 已知边界

- pane 输出用 1.4s 轮询而非逐字节推送：Herdr 的订阅里没有 pane 输出事件，且轮询不会影响桌面端。
- 当前视口读取已有终端网格，保留原宽度和颜色，长行可横向滑动；已识别模型选项、提问选项和回到底部可触摸操作，其余菜单使用常驻导航键。
- 手机翻阅真实终端历史会同步改变该 pane 的滚动位置；读取、排序和新会话创建不抢桌面焦点、不改变终端尺寸。
- 图片路径由 Agent 自己读取，不保证每个 CLI 都将它转成原生多模态附件；HEIC 需转换成支持格式。
- 在交互式 shell 里 Esc 可能被 readline/PSReadLine 消费（例如清空当前输入行），这是目标程序的行为。
- 已提供系统通知和受限新会话创建；不提供关闭业务 pane、桌面布局修改或任意 API 透传。
- 实体 iPhone 的长按菜单、软键盘、PWA 通知和移动网络切换仍需真机确认；CDP 手机视口验证不等于实体设备验收。
