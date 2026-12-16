# 手机常用操作核对与验收

## 功能核对

保留现有 Herdr、私有入口和业务 Agent。本轮补充重点是云端可写能力、可执行的触屏控件和真实状态反馈。

| 操作 | 手机行为 | 验证依据 |
| --- | --- | --- |
| 本机与云端输入 | 按目标机器的实际提交键发送；云端不套用 Windows 键位 | API 测试；真实 SSH；真实云端 Codex 的 Ctrl+Shift+Enter 和 OMP 的 Enter |
| 模型与推理菜单 | 常驻方向／确定／返回；可识别选项可点选；OMP 当前会话模型走 `/switch`，角色设置仍走 `/model` | 真实云端 Codex／OMP 菜单、搜索和确认；既有本机菜单验收 |
| Plan | `/plan`；Codex 识别真实状态栏字段，兼容空格分栏；OMP 识别底部原生 Plan 标记 | 真实 CLI 状态及手机按钮截图；自动补全说明不会显示为已开启 |
| Queue 与 Steer | 运行中默认 Queue；Steer 单列在“更多”；服务端检查最新输入区，不被手机上一帧已提交文字误拦截 | 两个真实云端 CLI 显示原生队列；假 Provider 没有提前收到排队内容；旧画面浏览器回归 |
| Codex 提问 | “更多”打开／切换提问，选择后独立提交；支持文字回答和自定义提交键 | 提问分类／身份／草稿／固定按键测试；云端键位解析及身份变化测试 |
| `/new` 与指定目录新会话 | 原会话命令在“更多”；新建表单选择机器、工作区、绝对目录和 Agent | 本机创建测试；真实云端表单在 `/tmp` 新建测试 Tab |
| 图片 | “更多”上传到对应机器；仅把路径加入原 Agent 草稿，不自动发送；上传中切走再切回也能正确恢复 | 真实 SSH 文件内容、0700／0600 权限及跨 Agent 切换测试 |
| 长消息与草稿 | 长 Unicode 文本分块输入；失败不重试、不提交半段；草稿与发送历史按 terminal 隔离 | 本机／云端长文本及故障测试；浏览器与真实 SSH 的历史／未发送草稿检查 |
| Agent 顺序 | 列表长按拖动；本机和云端工作区／Tab 同步；同 Tab 分屏一起移动；冲突与结果不明要求刷新 | 真实触摸事件、隐藏 Tab、分隔符及断线测试；真实 SSH 排序 |
| 更多按键 | 全部终端按键均可执行；包含 Home／End／Delete；命令与按键面板可直接关闭 | 浏览器点击；API 固定序列测试；云端 raw TTY 逐字节检查 |
| 复制、历史与回到最新 | 终端文本可选择；另有全选／复制；上下滑动与分页读取真实保留历史；固定“回到最新” | 复制选择浏览器验收；既有真实本机／云端历史与返回最新记录 |
| 状态与布局 | 原始 ANSI 状态栏固定底部；闲置空心标记；320px 顶部统计独立成行 | 状态栏／颜色测试；四种尺寸的实际截图与布局检查 |
| 断线与连接繁忙 | 不清空输出、不重发输入；SSH 槽位暂满不把机器误报为离线；不确定排序锁定到显式刷新 | 连接限额、短期读缓存、断线及不确定结果测试 |

## 证据入口

- `probe/evidence/mobile-parity-tests.log`：全套 203 项，201 通过、2 项默认跳过。随后最终的 OMP 状态识别、路由与前端改动通过 55 项针对性检查，见 `mobile-parity-final-focused.log`。
- `mobile-parity-ui.json` 和 `mobile-parity-ui.log`：隐藏快捷键执行、面板关闭、复制、Queue、旧视口不误拦截；320x568、393x852、390x420、1280x800 无页面横向溢出或控件重叠。
- `mobile-parity-drag.log`：真实触摸拖移、隐藏 Tab、分隔符、分屏、顺序冲突、不确定结果锁定及鼠标长按。
- `mobile-parity-live.json` 和 `mobile-parity-deployed.json`：分别对应候选面板和已部署服务；覆盖 SSH 输入、图片、草稿／历史、固定编辑键、云端排序和指定目录创建。部署运行日志为 `mobile-parity-deployed.log`。
- `remote-menu-codex.png`、`remote-menu-omp.png`：等待真实模式与网页同步后截图；OMP 严格模式验证日志为 `remote-menu-omp-strict.log`。最早仅匹配 Plan 字样的探针已修正，不使用自动补全作为成功证据。
- `remote-message-parity.json`：真实 Codex／OMP 提交与 Queue。OMP 加强后的证据为 `remote-message-omp-parity.json`、`remote-message-omp-strict.log` 和 `remote-message-omp.txt`，要求真实 `After yield · 1` 队列且输入区已清空，不把测试文字自身的“QUEUED”当作成功。测试只连接云端 loopback 假 Provider；Codex 在该环境有两次普通请求，OMP 一次，均没有提前请求排队文字，不以请求数必须为一判断 Queue。
- 历史与点选的既有证据分别见 `terminal-scroll-verification-2026-10-21.md` 和 `terminal-touch-verification-2026-10-21.md`。

所有写入验收只使用本次创建的 `TEST-phone-*` 工作区、临时配置和测试图片，结束后按精确 ID／文件路径清理。浏览器使用现有 CDP 9222 的独立后台 context，不激活桌面窗口。

## 部署与登录

仅通过既有 `HerdrPhonePanel` 隐藏计划任务重载手机服务，PID 从 16728 变为 22172。没有重启 Herdr 或业务 Agent。

重载流程在检查静态资源前，已通过旧 Cookie 继续访问、183 天有效期、HTTPS、云端连接及本机焦点／布局一致性断言。随后探针错误地只接受 `no-store`，将正常的静态资源 `no-cache` 响应判为失败；修正为接受两种需重新验证／不存储的策略后，只执行 `--verify-only`，未再次重载。`mobile-parity-reload.json` 因此记录 `reloaded: false` 和 `previousCookieAccepted: null`，不把该次只读复核冒充跨重启测试。

原入口为 `https://host.tailnet.ts.net:10443/`。页面刷新会重新验证 JS／CSS；HTML 不缓存，Service Worker 不缓存页面或接口。登录签名密钥和推送订阅文件保留。

## 使用边界

- 图片上传提供可读取文件路径，尚不是各 CLI 的原生多模态附件。支持 PNG／JPEG／WebP／GIF，单张 8 MiB；HEIC 需要转换。
- 长文本请求体上限 64 MiB；本机每块 512 KiB，云端每块 8 KiB。历史只能查看终端真实保留内容，单次最多 5000 行。
- 原生 CLI 若明确拒绝运行中切换某模式，手机显示其拒绝，不自动打断任务。电脑与手机同时编辑同一输入区仍应避免竞争。
- 实体 iPhone 的长按复制菜单、软键盘、PWA 系统通知和移动网络切换仍需真机确认。现有通知后端与订阅保留，本轮未向设备额外发送测试通知。
- 桌面布局修改和关闭业务 pane 仍在电脑操作。
