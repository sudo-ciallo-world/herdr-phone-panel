# Herdr 手机面板 · Herdr Phone Panel

[English](#english)

在手机上看着电脑里的 AI Agent 干活，随时回一句。

我每天在 Windows 上用 [Herdr](https://github.com/herdrdev/herdr) 同时开着很多个 Claude Code、Codex，人一离开电脑就不知道谁做完了、谁在等我。当时没找到顺手的手机版，就自己做了这个。

手机浏览器打开就能看到所有 Agent 在干什么，点进去看实时输出、直接回复，**不会改变电脑上的窗口大小和焦点**。只在自己的 Tailscale 私有网络里能访问。

| 所有会话 | 单个会话 |
| --- | --- |
| <img src="docs/images/list.png" width="300" alt="会话列表：每张卡片显示 Agent、工作区、标题和状态"> | <img src="docs/images/terminal.png" width="300" alt="单个会话：带颜色的终端输出、快捷键和输入框"> |

（截图里的项目和对话都是编的。）

## 能做什么

- **一眼看全部**：运行中、待处理、已完成、空闲，顺序和配色跟电脑上的 Herdr 一致，子任务折叠在主任务下面。
- **看实时输出**：保留终端颜色，可以往上翻历史、搜索、复制。
- **直接回复**：打字、传图片、选命令、切模型、进 Plan 模式；Agent 正忙时可以排队，做完这轮再发。
- **按键也能按**：上下选、Enter、Esc、Ctrl 组合键，手机上能操作 Agent 自己弹出的菜单。
- **新建会话、拖动排序**，和电脑同步。
- **发错地方会被拦住**：每次发送前核对目标终端，对不上就不发；断网也不会自动重发。

## 安装

需要 Windows、正在运行的 Herdr 和 Node.js 20.11 以上。支持的 Agent 有 Claude Code、Codex、Pi、OMP 和 agy。

```bash
git clone https://github.com/sudo-ciallo-world/herdr-phone-panel
cd herdr-phone-panel
npm ci --ignore-scripts
npm run build:native   # 只有用 Codex 才需要：编译一个替它按 Ctrl+Shift+Enter 的小程序
npm start
```

第一次启动会生成访问令牌，存在 `runtime/token.txt`。先在电脑上打开 `http://127.0.0.1:8787`，输入令牌，能看到会话列表就成功了。

**接到手机上**：电脑和手机装好 [Tailscale](https://tailscale.com) 并登录同一个账号，在项目目录新建 `panel.config.json`，把地址换成你电脑的 Tailscale IP，再重启：

```json
{
  "hosts": ["127.0.0.1", "100.x.y.z"],
  "port": 8787
}
```

手机打开 `http://100.x.y.z:8787`，在分享菜单里选「添加到主屏幕」，用起来就像一个 App。

## 用之前要知道

- **拿到令牌的人就能在你的终端里打字**，等于能操作你的电脑。面板只肯监听本机和 Tailscale 地址，填公网或局域网地址会直接拒绝启动。不要用 Tailscale Funnel 之类的办法把它放到公网。
- 只在我自己的一台 Windows 电脑和一部 iPhone 上长期用过，其他环境没有验证。
- 界面只有中文。
- 手机系统通知读的是我自己另一个工具写的提醒文件，直接安装收不到通知；要用得自己准备同样格式的文件，并在配置里填 `reminderFeed`。

更多细节（全部功能、安全设计、HTTP 接口、测试）见 [docs/operations.md](docs/operations.md)。

## English

**Watch and answer your AI coding agents from your phone.** I run many Claude Code and Codex sessions in [Herdr](https://github.com/herdrdev/herdr) on Windows. Once I left the desk, I couldn't tell which one had finished and which one was waiting for me. I couldn't find a phone version that suited me, so I built one.

Open it in your phone's browser to see what every agent is doing. Tap a session to read its live output and reply. **It never changes the window size or focus on your desktop**, and it is reachable only inside your own Tailscale network.

- **Every session at a glance**: working, needs input, done or idle, in the same order and colors as Herdr on the desktop.
- **Live terminal output** with colors, scrollback, search and copy.
- **Reply for real**: text, images, slash commands, model and Plan switches. If the agent is busy, queue the message for the next turn.
- **Terminal keys**: arrows, Enter, Esc and Ctrl combinations, so you can use the agents' own menus.
- **No misdirected input**: the target terminal is checked before every send, and nothing is resent automatically after a network failure.

### Install

You need Windows, a running Herdr and Node.js 20.11+.

```bash
git clone https://github.com/sudo-ciallo-world/herdr-phone-panel
cd herdr-phone-panel
npm ci --ignore-scripts
npm run build:native   # Codex only: builds a small helper that presses Ctrl+Shift+Enter
npm start
```

The access token is created on first start in `runtime/token.txt`. Open `http://127.0.0.1:8787` on the PC and enter it. To use your phone, install Tailscale on both devices, create `panel.config.json` with `"hosts": ["127.0.0.1", "<your PC's Tailscale IP>"]`, restart, and open `http://<that IP>:8787` on the phone.

### Before you use it

- **Anyone with the token can type into your terminals.** The panel refuses to listen on anything except loopback and Tailscale addresses. Do not expose it to the internet.
- I have only used it long-term with one Windows PC and one iPhone.
- The interface is in Chinese only.
- Push notifications read a file written by another tool of mine, so they won't work out of the box.

## License

[MIT](LICENSE). Bundled third-party code keeps its own license: `vendor/smol-toml` (BSD-3-Clause), and marked, DOMPurify and SortableJS in `public/vendor`.
