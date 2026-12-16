---
name: Herdr Phone Panel
description: 手机上的本机终端控制台
colors:
  primary: "#95c5ff"
  neutral-bg: "#10141b"
  neutral-surface: "#19212b"
  neutral-panel: "#131a23"
  neutral-border: "#334151"
  text: "#e3eaf2"
  text-muted: "#aebdce"
  danger: "#ffa4ab"
typography:
  body:
    fontFamily: 'system-ui, -apple-system, "Segoe UI", "Noto Sans SC", sans-serif'
    fontSize: "15px"
    lineHeight: 1.45
  title:
    fontSize: "14px"
    fontWeight: 600
  terminal:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "12px"
    lineHeight: 1.5
  statusline:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "11px"
    lineHeight: "17px"
rounded:
  control: "9px"
  input: "10px"
spacing:
  control-gap: "6px"
  group-gap: "8px"
  inset: "12px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "#102239"
    rounded: "{rounded.control}"
    height: "46px"
  button-secondary:
    backgroundColor: "{colors.neutral-surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    height: "44px"
---

# Design System: Herdr Phone Panel

## Overview

**Creative North Star: "终端控制台"**

按已实现页面提取的工作型界面：石墨色输出区、slate 控制区、蓝色主动作。
布局服务于真实终端操作，不用模拟状态代替本机数据。外观仍待用户真实手机确认。

**Key Characteristics:**

- 输出优先，低频工具渐进展开。
- 主动作和真实模式结果分开表达。
- 状态栏保留本机分段色。

## Colors

### Primary

蓝色用于发送、明确确认和键盘焦点。

### Neutral

石墨色承载终端，slate 承载控制；浅色正文与淡色元信息保持层次。

**The Terminal Owns Color Rule.** 终端与 statusline 的 ANSI 色由输入数据决定，不用主色或黄色覆盖整行。

## Typography

操作区用系统 sans；终端和原始 statusline 用 monospace。
输入框保持 16px，避免手机聚焦自动放大。终端有 10/12/14/16px 选项。
主标题 14px，常用按钮 12–13px，辅助状态 10–11px；没有营销式展示层级。

## Layout

竖向 flex 工作面，只有输出、菜单列表和工具内部滚动。
header 与命令 rail 在顶部；导航、composer 和桌面底栏在底部。
状态栏常态显示有限行数，可滚动或展开查看完整内容。
720px 起主面板最大宽度 1100px；320px 和低于 600px 高度时收起辅助文字，不隐藏主控件。
visualViewport resize/scroll 更新当前可视高度，缩放时不干预辅助功能。

## Elevation & Depth

常态平面由色阶和细边界区分。只有工具抽屉使用向上柔和阴影；
原生 dialog backdrop 保护设置操作的焦点。

## Shapes

控件柔和小圆角、1px 边界；抽屉仅上角较大。SVG 使用统一 1.8 stroke，不用 emoji 图标。

## Components

- Buttons：主动作实色蓝；次动作 slate；hover/active/focus/disabled 均有状态。
- Navigation：上选、下选、确定、返回始终可见，目标高度至少 44px。
- Plan：只有真实终端 footer 确认后显示绿底“Plan 已开启”。
- Draft resolution：内联预览和明确确认，hash 校验原输入区；内存保留的刷新风险先展示。
- Statusline：固定底部，ANSI 节点逐段渲染；菜单/临时编辑/离线时标记“上次已确认”。
- Frequent actions：图片、命令、提问在终端导航上方直接可达，图片不放进抽屉；上传中的禁用和进度沿用原按钮与消息区域，不另增工具栏。
- Tools：“更多”按会话、消息、终端、设置分组；字号、跟随、换行、草稿取回和历史在原生 bottom sheet。组合键与直接输入渐进展开，全部受限键位仍可访问。
- Command browser：搜索与普通草稿分离，选命令仅填入空草稿；菜单文字输入只发文字，确认使用常驻 Enter。

## Do's and Don'ts

- Do 保留真实底栏色与信息；缓存时明确标注，不生成假的模型/上下文状态。
- Do 让失败提示包含恢复动作，主控件保持触摸尺寸。
- Don't 自动清空或发送已有草稿，不在状态未确认时自动重试。
- Don't 把低频设置重新堆成常态多排工具栏。

## Desktop Display Sync

2026-10-10：会话列表以本机 Herdr 的 `ui.sidebar.agents.rows` 和
`rows_by_agent` 为显示依据；本地与云端采用相同分段规则，云端来源另行标注。
保留自定义名称、标题、短模型名、任务标签，以及条件隐藏、颜色、bold/dim。
分隔行不作为可操作会话，普通会话保持独立触摸目标和 8px 圆角。
桌面配置在有请求时最多每 2 秒检查一次，仅变更后重新解析；无额外后台定时器。
OMP 宽/窄版真实底栏与 Codex 带/不带 Context 字段的底栏均保留 ANSI；
历史视图另读当前视口，不能用历史正文伪装实时状态。
