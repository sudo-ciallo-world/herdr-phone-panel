# 手机终端修复计划与研究证据

本轮先调用 `codex exec --ephemeral --sandbox read-only --model gpt-6-astra -c model_reasoning_effort=high`。启动日志核对为 Astra/high，规划会话 `01a0fc5a-80a6-7761-bfbc-5ec5875d13ea`；规划模型本身不能读取宿主选模状态，不以其自述代替启动日志。只读规划完成后由主代理实施。

## 证据与结论

- 当前真实问题 pane 是 `wB:p9`，Codex 0.160.0；只读观察确认多行 `model /mode /model` 草稿，未向该 pane 发任何测试键或清稿。
- 旧生产代码把计划映射 `/mode`，文字输入后立即 Enter，并把 HTTP 成功伪报成菜单成功；旧成功探针却等待 800ms，存在生产／测试差异。
- 新独立、非聚焦 Codex 0.160.0 探针使用本地模型端点：`/model` 粘贴后等待 500ms、Enter 打开实际选择器；`/plan` 同样进入 `Plan mode`，不弹菜单。模型请求数为零。Ctrl+Shift+Enter 不能替代 slash popup 的 Enter；普通消息仍用原有 native helper。
- 官方文档：[Codex slash commands](https://developers.openai.com/codex/cli/slash-commands/)，明确 `/model` 与 `/plan`；后者在运行中暂不可用。本地完整抓取 `research-codex-commands.md`。

## Astra 方案的执行范围

1. Codex 快捷按钮和严格单行 `/model`、`/plan` 共用服务端命令接口。输入区、裸 Enter、消息提交键分开。
2. 实时读 visible，保守识别 composer：空输入／已有草稿／菜单／计划模式／忙／未知；暗色 placeholder 不是草稿。多行、附件、截断、未知布局拒绝自动输入。不自动清任何真实草稿。
3. 按 terminal 单飞；operationId 去重；普通 text/keys 与命令共用锁。文字只发一次，连续两次视口确认完整命令且达到粘贴稳定窗口后，Enter 只发一次；超时不换键、不重发。
4. `/model` 需实际选择器证据；`/plan` 需新 Plan mode 状态证据。未确认只显示未确认，不宣称打开。
5. 常驻 ↑↓／Enter／Esc，更多键保留左右、Tab、Space、退格；新增非秘密设置（字体、跟随底部），显示来源／连接／终端输入状态。保留低资源无框架、半年 cookie、安全入口、受限图片上传。
6. 分类/API 回归 → 独立实际 TUI → 专用 CDP 9222 移动视口 → 仅重启 panel 并查健康、资产、鉴权回归。真机 Safari 验收另标明。

服务端记录有界、只保存操作元数据，不保存终端正文／普通消息／密钥；未完成写入不能自动重放。Herdr 身份查询与写入不是原子操作，逐步校验不能宣称完全消除了底层竞态。电脑同时编辑发生在最后检查与发键之间仍属于边界。

## 成熟项目对照（2026-10-02 GitHub 官方 API）

| 项目 | Stars / forks | 许可 / 最近 push | 本项目借鉴及成本 |
| --- | --- | --- | --- |
| tsl0922/ttyd | 12454 / 1212 | MIT / 2026-08-12 | 官方 README 有 readonly/writable、origin、client options；借鉴状态/安全门槛，成本低；整套替换须另起 PTY 与会话桥接，成本高且不保留现有 Herdr |
| xtermjs/xterm.js | 21241 / 1998 | MIT / 2026-09-13 | 官方 API 将 input 与 paste 区分，write 是异步；借鉴输入与渲染确认分离，成本低；整库导入不能解决 Herdr 上游提交竞态，故本轮不引入 |
| blinksh/blink | 6960 / 753 | GPL-3.0 / 2026-06-29 | 官方 ShortcutsConfigView.swift 区分 commands/actions 与 modifier 组合；借鉴明确键义和非秘密偏好，成本低；iOS 原生代码／依赖及许可不适合直接拷贝到现有网页 |

官方来源：

- https://github.com/tsl0922/ttyd （`research-ttyd.md`）
- https://xtermjs.org/docs/api/terminal/classes/terminal/ （`research-xterm-api.md`，input/paste/onWriteParsed）
- https://github.com/blinksh/blink （`research-blink.md`）
- https://raw.githubusercontent.com/blinksh/blink/raw/KB/Native/Views/ShortcutsConfigView.swift （`research-blink-shortcuts.md`）

ttyd 移动键盘 PR #1504 与 xterm 移动支持 issue/PR 仅作发现线索，没有把未合并提案当已发布能力。Blink 最初猜测的 KBToolbar.swift 路径 404，随后用官方目录 API 定位 ShortcutsConfigView.swift，未把 404 当能力缺失。本轮不执行任何上游代码、不部署新 SSH 服务、不改变网络暴露面。

## 实施后的验收

- 50 项针对性测试通过：分类、接口、重复 ID／多客户端互斥、未知结果／重启恢复、pane 替换、普通三键提交、半年会话、受限上传、前端结构与命令表。
- 生产 HTTP 接口 + 独立非聚焦 Codex 0.160.0：`/model` 实际弹窗、↑↓ 改变高亮、Esc 返回；`/plan` 实际显示 Plan mode；污染草稿被拒绝追加，正文保持不变。两条命令不产生模型请求。
- 最后回归发现普通 prompt 在 0.160.0 中立即提交也受粘贴窗口影响。服务端对最新 Codex 文本增加 800ms 的 native-submit 最小等待，之后本地 `/responses` 端点恰好收到一次测试请求。未更改原 native helper，也无 bare Enter 回退。
- 专用 CDP 9222 的 390／320px 触屏视口：按钮及手输 `/model`、二级 effort、↑↓／Enter／逐级 Esc、计划模式反馈、16px 字体／跟随偏好、常驻 44px 导航均通过，无页面横向溢出。生产只读查看 `wB:p9` 显示“终端已有草稿”，模型／计划按钮禁用；未发键、未清稿。
- 最终 panel PID 14720；四秒空闲抽样单核 CPU 0.0%，WorkingSet 65.3MiB，不代表长期峰值。健康 connected／subscribed／ping 均 true，pipe errors 0，四个修改资产的 served/local SHA256 一致，登录 cookie 为 183 天。
- Tailscale 监听和原手机 IP 白名单不变；本机从自身 Tailscale IP 请求被白名单拒绝是预期行为，不以放宽安全规则取得测试成功。真实手机 Safari 的软键盘／触摸、手机端网络连通仍不在本机仿真验收范围。
