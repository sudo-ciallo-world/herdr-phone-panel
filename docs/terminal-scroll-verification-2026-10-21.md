# 手机运行记录滚动

## 已接入

- 终端正文保留原生上下及横向滚动。向上浏览到边缘后继续下拉，或者在顶部向上滚动鼠标滚轮，读取更早记录；另一端可翻回较新记录。
- OMP、普通终端及使用终端历史的 Agent 通过当前 Herdr protocol 22 的 `pane.scroll` 定位完整保留缓冲区，不受旧网页单次 1000 行读取上限限制。
- Codex 和 `parked-codex` 全屏记录由其自身管理，使用固定 PageUp/PageDown 序列。通用按键接口仍不开放任意原始输入。
- 右下角“回到最新”同时处理网页滚动、Herdr 缓冲区和 Codex 的暂停跟随；“更多”中增加上一页、下一页备用按钮。
- 长按选择复制、横向滑动、菜单点选、各 Agent 的独立草稿继续保留。菜单中不把滑动解释成翻页。
- 历史输出快照只在主动读取更多时更新，后台继续同步当前状态栏，不因新输出跳走。

## 连接与保护

滚动复用原写锁和 pane/terminal 身份核对。滑动从开始时即绑定目的地，换 Agent 后的旧手势不会写入新会话。不自动重试未确认操作。

云端仍使用已启用的保存机器。由于 CLI 没有 scroll/PageUp 子命令，固定 SSH helper 通过 `herdr status server --json` 提供的端点请求 `pane.get`，核对 terminal 后执行固定滚动动作。每个 socket 只发一个请求；脚本与参数编码传递，HTTP 不能选择任意方法或原始输入。它与已有 SSH 请求共用两连接上限，并随面板关闭取消。

手机翻页同步改变电脑相同终端的视口，不切换窗口、工作区焦点或修改终端尺寸。

## 验证

- `test/terminal-scroll.test.mjs`：滚动边缘、横向手势、旧 Agent 手势、选字、长按、真实 API 固定序列、身份变化、云端隔离和 SSH 并发限制。
- 相关 API、远端、前端和原触屏操作回归通过。
- 最终含归档 Codex 的滚动、原触屏操作与前端测试共 34 项通过；另有远端队列、连接和输入回归通过。
- `probe/terminal-touch-live.mjs`：真实 Codex 0.163.0 全屏，通过手机页面滚轮翻到旧记录，再点“回到最新”；第二轮模型请求持续打开，电脑及手机草稿均保留。
- `probe/terminal-scroll-browser.mjs`：专用 CDP 9222 独立上下文的真实触摸事件到达滚动 API；OMP 结构测试、4000 行以前的历史、复制选择和横向滚动通过。截图检查 393x852、320x568、390x420、1280x800，无正文、输入框、状态栏重叠。
- `probe/terminal-scroll-live.mjs`：本机独立真实终端写入 1600 行，翻到 1300 行以前再归零，HTTP 动作和视口内容断言通过。第一次运行的全局清单断言遇到其他 pane 数量变化；活动目的地未变，后改为检查活动目的地和几何，不把共享环境总数量当作固定值。
- `node probe/terminal-scroll-live.mjs --remote-only`：真实云端 Herdr 0.9.1 / protocol 22、SSH 和 socket，独立测试工作区 1600 行，翻到 1300 行以前、返回最新及云端焦点断言全部通过。早期 SSH 转义及一连接多请求问题已修正后复测。
- OMP 专有 TUI 本轮未启动；其通用历史路径有真实终端及浏览器验收。真实云端 Codex 全屏未另起进程，云端固定 PageUp 路径由隔离测试覆盖。
- 对现有会话仅作只读清单核对：4 个 OMP pane 中 3 个有原生历史，最大保留偏移 6091 行；Codex/parked-codex 的原生缓冲区偏移为 0，确需独立全屏翻页。没有向这些业务会话发送测试输入。
- `node probe/terminal-scroll-live.mjs --deployed --local-only`：正式 8787 入口、原认证和真实 Herdr 的 1600 行测试通过，可翻到 1300 行以前再返回最新。

证据：`probe/evidence/terminal-scroll-browser.json`、`terminal-scroll-live.json`、`terminal-scroll-deployed.json`、`terminal-scroll-*.png`、`terminal-touch-live.json` 及对应前后视口文本。

## 部署

使用既有 `HerdrPhonePanel` 隐藏计划任务重载手机面板，不重开用户 Agent。沿用原入口、认证和存储配置。手机刷新原页面即可加载新的 JS 模块。

最终服务 PID 16728，8787 健康检查通过，Herdr ping 正常，pipe errors 为 0。正式入口滚动验收后仅补入 `parked-codex` 同路径识别并再次重载，其余已验证路径未变。
