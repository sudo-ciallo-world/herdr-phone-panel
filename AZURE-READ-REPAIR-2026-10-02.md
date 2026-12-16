# Azure OMP / Codex 手机读取修复

## 根因与边界

手机服务原先只通过本机命名管道请求 `session.snapshot` / `pane.read`。
桌面使用的 `Azure-Agent` 是另一个独立 Herdr 服务器，不会出现在本机快照中。
只读验证发现 Azure 原连接健康，包含两个 OMP 和一个 Codex；不是 agent 输出为空或手机认证失败。

本次范围是读取：连接现有已启用的 saved-machine profile，不安装、启动、重启云端服务，不创建云端面板或新的公网入口。
云端发送、模型/Plan 操作、图片上传未接入；前端明确只读，服务端全部远端写入路由返回 403，不套用 Windows native submit。

## 实现

- `remote-machines.mjs`：使用固定 CLI 参数调用 `machine list --json`、`--machine <已配置ID> api snapshot` 和 `pane read`。
- 只接受配置中固定的已启用 profile ID，使用 `execFile` 参数数组，无 shell 拼接。
- 工作区、tab、pane、terminal 均加机器命名空间；无任何失败回落本机的路径。
- 前端标记“云端”，可以切换当前视口/历史输出；返回本机会话恢复原按钮。
- 保留 ANSI 颜色。仅可识别且完整的真实 footer 才显示为独立状态栏，不伪造远端状态。
- 远端清单至少间隔 15 秒；打开远端终端约每 5 秒读取一次。并发上限 2、短缓存、同请求去重、错误退避；无调用者不自行轮询。
- 本机数据更新不等待 SSH；远端失败保留旧卡片并标记未知/离线。错误日志不记录 SSH stderr、凭据或终端正文。

## 验证

- 76 项针对性测试通过，涵盖本机交互、防重复写入、登录、白名单、远端 ID 冲突、全部远端写入拒绝、离线隔离和请求缓存。
- 专用 CDP 9222 隔离后台标签页：模拟云端和真实部署页面均验证 Codex、OMP 当前视口及历史输出，确认响应来自对应 source；393px 页面无横向溢出，ANSI span 存在。
- 真实上线 HTTP：两个 OMP、一个 Codex 均能读到 visible / recent 内容；不将终端正文存入报告。
- 已部署文件校验一致；旧 cookie 在仅重启面板后继续有效，签名密钥不变，Herdr ping 正常，管道无错误。
- 没有向真实 agent 写入、切换模型、调整 Plan 或改变前台焦点。验收仅关闭本轮两个测试标签页和模拟服务。
- 用户 iPhone 本身未直接控制，实测载体是专用浏览器手机尺寸页面及真实 Azure API。

入口不变：`http://100.64.0.1:8787/`，刷新后查找 `Azure-Agent`。
