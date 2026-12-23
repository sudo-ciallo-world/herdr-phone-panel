# Herdr Phone Panel

English | [简体中文](README.zh-CN.md)

Watch and answer your AI coding agents from your phone.

I run many Claude Code and Codex sessions in [Herdr](https://github.com/herdrdev/herdr) on Windows. Once I left the desk, I couldn't tell which one had finished and which one was waiting for me. I couldn't find a phone version that suited me, so I built one.

Open it in your phone's browser to see what every agent is doing. Tap a session to read its live output and reply. **It never changes the window size or focus on your desktop**, and it is reachable only inside your own Tailscale network.

| All sessions | One session |
| --- | --- |
| <img src="docs/images/en/list.png" width="300" alt="Session list: each card shows the agent, workspace, title and state"> | <img src="docs/images/en/terminal.png" width="300" alt="One session: colored terminal output, shortcut keys and input box"> |

(The projects and conversations in the screenshots are made up.)

## What it does

- **Every session at a glance**: working, needs input, done or idle, in the same order and colors as Herdr on the desktop. Subtasks fold under their main task.
- **Live terminal output** with colors, scrollback, search and copy.
- **Reply for real**: text, images, slash commands, model and Plan switches. If the agent is busy, queue the message for the next turn.
- **Terminal keys**: arrows, Enter, Esc and Ctrl combinations, so you can use the agents' own menus.
- **New sessions and drag-to-reorder**, in sync with the desktop.
- **No misdirected input**: the target terminal is checked before every send, and nothing is resent automatically after a network failure.

## Install

You need Windows, a running Herdr and Node.js 20.11 or later. Claude Code, Codex, Pi, OMP and agy sessions are supported.

```bash
git clone https://github.com/sudo-ciallo-world/herdr-phone-panel
cd herdr-phone-panel
npm ci --ignore-scripts
npm run build:native   # Codex only: builds a small helper that presses Ctrl+Shift+Enter
npm start
```

The first start creates an access token in `runtime/token.txt`. Open `http://127.0.0.1:8787` on the PC and enter it. When you see the session list, it works.

**On your phone**: install [Tailscale](https://tailscale.com) on the PC and the phone with the same account. Create `panel.config.json` in the project folder with your PC's Tailscale IP, then restart:

```json
{
  "hosts": ["127.0.0.1", "100.x.y.z"],
  "port": 8787,
  "language": "auto"
}
```

Open `http://100.x.y.z:8787` on the phone and choose "Add to Home Screen" in the share menu. It then behaves like an app.

`language` is `en`, `zh` or `auto`. `auto` shows Chinese to Chinese browsers and English to everyone else.

## Before you use it

- **Anyone with the token can type into your terminals**, which means they can control your PC. The panel refuses to listen on anything except loopback and Tailscale addresses. Do not expose it to the internet, for example with Tailscale Funnel.
- I have only used it long-term with one Windows PC and one iPhone.
- The panel was written in Chinese. The English interface is a translation layer, so a rarely seen message may still show up in Chinese.
- Push notifications read a file written by another tool of mine ([herdr-reminder](https://github.com/sudo-ciallo-world/herdr-reminder)), so they don't work out of the box. To use them, write a file in the same format and set `reminderFeed` in the config.

The full feature list, security design, HTTP API and tests are in [docs/operations.md](docs/operations.md) (Chinese).

## License

[MIT](LICENSE). Bundled third-party code keeps its own license: `vendor/smol-toml` (BSD-3-Clause), and marked, DOMPurify and SortableJS in `public/vendor`.
