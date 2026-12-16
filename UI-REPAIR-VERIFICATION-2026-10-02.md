# 手机 Herdr 交互与固定状态栏修复

## 已证实原因与修改

- 原 `/plan` 操作被终端已有草稿的判空检查拒绝，没有实际输入命令。
- 同一 ANSI 行的 SGR 改变未创建新 span，导致后面的文字沿用第一个黄色；现已按段创建节点。
- 不解除安全检查。新的草稿预览与 hash 确认先保留手机内存副本，再单次 Ctrl+C 清空空闲输入区；
  未确认清空则禁写，绝不再清空或追加命令。
- `/plan` 仍用已验证的 slash 路径，只在实际 footer 显示 Plan mode 后确认；不假设一定有弹窗。
- 主屏改为终端控制台，模型/Plan 与四个导航键直达；低频动作在工具抽屉。
- 桌面状态栏独立于滚动输出、固定底部，保留 ANSI truecolor；菜单、临时编辑、离线时展示带标注的本 pane 上次状态。

## 运行证据

- 55 项针对性测试通过，0 失败、0 跳过。
- CDP 9222 专用调试 Brave，只有本轮创建的后台 fixture 页面被操作：
  模型/effort 上下选、Enter、Esc、草稿取消/保留/Plan、仅本地取回、分段 RGB 均通过。
- 390×844、320×568、1280×800、390×420 四组布局无页面横向溢出；
  状态栏贴底，主操作 >=44px。420px 高度是键盘空间模拟，不是实际手机输入法验收。
- 真实独立、不聚焦的 Codex 0.160.0 + 重启后的生产 HTTP 入口：
  预览不改草稿，过期 hash 被拒，明确确认后真正进入 Plan mode，重复操作不重复提交；
  localhost 模型端点收到 0 个模型请求。
- 普通消息独立真实终端测试：Ctrl+Shift+Enter 经目标 CONIN$ 到 localhost provider 恰好 1 次；
  测试前后焦点 pane 均为 w8:pAT，无焦点 API。
- 面板 PID 28756，仅监听 127.0.0.1 与 100.64.0.1 的 8787；
  新进程健康检查 ping=true，pipe errors=0。
- 本地/实际服务 app.js、phone-ui.css、terminal-statusline.js、index.html 哈希一致。
- 登录 cookie 仍为 183 天；PC 自己的 Tailscale IP 请求仍被 403 拒绝，没有扩大手机白名单。
- 空闲 5 秒 CPU delta：单核占比 0.0%；Working Set 68.3 MiB。短窗口观察，不是全天性能承诺。

## 已知边界

- 草稿依据当前可识别输入区备份，只存在本页内存；刷新会丢失，确认前已提示，可在工具中取回。
- 没有修改用户真实 wB:p9 草稿，仅只读核实其 footer；测试只创建/关闭自有 workspace。
- Herdr 无原子 compare-and-write；电脑同时编辑的最后一瞬间竞态不能用两个 preflight 完全消除。
- 原生 Shift+Tab 切模式没有得到可靠状态确认，未上线此路径。
- 非 Codex 终端没有生成假的 statusline；显示无法识别的提示。
- 无独立 subagent，impeccable finish review 使用同线程降级流程；
  detector 缺 HTML parser，只完成退化检测，实际 RGB/布局由浏览器断言补充。
- 实际手机浏览器、输入法和键盘安全区尚未直接操作验收。

入口：`http://100.64.0.1:8787/`，需现有 Tailscale/手机白名单。
