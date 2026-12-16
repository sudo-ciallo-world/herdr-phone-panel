# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

用户本人通过手机操作 Windows Herdr 及其已保存云端机器上的 agent 终端。

## Product Purpose

保留 Herdr 和现有安全入口，用低资源手机面板读取当前视口、导航真实终端菜单、切换模型与 Plan、发送文字和上传受限图片。
成功是操作真正进入指定终端，且结果、错误与未确认状态能在手机上辨认。

## Operating Context

现有原生 JavaScript/HTML/CSS 前端，Node HTTP 服务与 Herdr Windows named pipe；
只开放 loopback 和限定 Tailscale 客户端。普通 Codex 消息使用本机 Ctrl+Shift+Enter。

## Capabilities and Constraints

- 保留现有会话、半年登录 cookie、安全入口、图片白名单和上限。
- 本机真实 statusline 固定在手机底部，保留 ANSI 分段颜色。
- 模型菜单须能上下选择、确认和退出；计划按钮必须反映实际 Plan mode。
- 图片是高频操作，必须在一级常用栏直接选图，支持多选和剪贴板图片；路径只加入原 Agent 草稿，不自动发送。
- 命令浏览、菜单输入、提问和组合键可触屏操作；普通消息草稿与菜单搜索分离。
- 不向真实会话自动提交或丢弃已有草稿；不抢电脑焦点，不使用全局键盘事件。
- 不用模拟测试声称真实手机验收通过。
- 终端占主体，图片、命令和提问直接可达；低频功能按会话、消息、终端和设置分组收进“更多”。

## Evidence on Hand

`src/routes.mjs`、`src/codex-command.mjs`、`public/app.js`、真实终端只读视口、
`probe/codex-command-observe.mjs` 隔离测试和 `MOBILE-REPAIR-PLAN-2026-10-02.md`。
常用交互的当前覆盖与证据见 `docs/mobile-controls-verification-2026-10-23.md`。

## Product Principles

- 当前终端身份和真实结果优先于本地乐观状态。
- 先保护草稿，再执行操作；不自动重试模糊结果。
- 主操作可直接发现，设置渐进展开。
- 状态颜色取自终端，不由手机重新编造。
