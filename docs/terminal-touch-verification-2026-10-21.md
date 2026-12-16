# 手机终端触屏交互验收

## 本次交付

- 将 Codex 的 `Back to bottom` 提示映射为固定在终端视区右下角的“回到最新”按钮，不随横向或纵向滚动丢失。
- 点击控制真实 Codex 返回最新位置，同时恢复网页跟随；不是只修改网页的 `scrollTop`。
- Codex 模型、推理强度、模式菜单中的编号选项可直接点选并确定。
- Codex 提问选项可直接选中；提交仍是独立动作，不自动提交答案。
- OMP 的单列会话模型选择器接入点选。双栏供应商管理和角色设置仍使用现有方向、确定、返回及搜索控件。
- 正文继续支持选择复制，手机草稿不随这些动作发送。

## 状态保护

前后端共用 `public/terminal-actions.js`。服务端在原有写锁内重新检查 pane/terminal 身份和当前视口，仅执行识别出的操作，不接收客户端指定的任意按键。

菜单移动逐步等待终端反馈，菜单内容或选择意外变化时停止。旧画面中的“回到最新”消失后返回 409，不补发 Esc；不对未确认写入自动重试。选项绑定渲染时的 pane 身份，不能跨 Agent 生效。远端通过专用 SSH 路由读取新视口，不使用读缓存，也不回退本机。

Herdr 未提供原子的视口比较并写入操作；电脑和手机同时操作终端时仍应避免同时导航。

## 验证证据

- `node --test test/terminal-actions.test.mjs test/terminal-context.test.mjs test/frontend.test.mjs test/remote.test.mjs`：48 项通过。
- `node --test test/api.test.mjs`：20 项通过。
- `probe/terminal-touch-browser.mjs`：最初使用 CDP 触摸事件完成返回最新、模型、强度、提问及四种尺寸验收；后续运行曾遇到 CDP 触摸事件超时。
- `node probe/terminal-touch-browser.mjs --dom-clicks`：最终版本通过，另覆盖过期按钮、旧 Agent 的脱离 DOM 选项、草稿保留及 320x568、393x852、390x420、1280x800 排版。
- `node probe/terminal-touch-live.mjs`：真实安装的 Codex 0.163.0、真实 Herdr、独立测试工作区、仅本机假 Provider。手机网页按钮使真实终端返回最新，运行中的请求保持打开，电脑和手机草稿保留；截图等待网页同步后获取。
- `node probe/composer-draft-browser.mjs`：完整长 Unicode 输入、发送失败保留、请求中切换 Agent、成功后清理各自草稿通过。大文本布局后先等视口恢复可写，CDP 单次超时可由调用方配置。
- OMP 本轮仅有共享解析与执行路径测试，未重新进行真实 OMP 进程验收。

截图与运行证据在 `probe/evidence/terminal-touch-*.png`、`terminal-touch-live.json`、`terminal-touch-live-before.txt`、`terminal-touch-live-after.txt` 和 `terminal-touch-draft-regression.log`。

样式检测器缺少 HTML/CSS 解析依赖而降级，报告的是设计文档色板等提示；布局验收依据实际浏览器尺寸、点击结果和截图。

## 部署

核对 8787 监听进程和隐藏计划任务后，仅停止旧手机面板服务并通过 `HerdrPhonePanel` 计划任务重启。重载后 PID 为 27308，Herdr ping 正常，pipe errors 为 0；已验证新模块、原登录入口和新的语义动作路由加载。没有重开用户 Herdr 或 Agent 会话。

前端文件无缓存，手机刷新原页面加载新交互；安全入口及认证保留配置沿用现状。
