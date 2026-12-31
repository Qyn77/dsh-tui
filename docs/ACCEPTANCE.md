# rc.5 功能验收

本次在 `codex/dsh-base-0.2.1-rc.5` 实现已批准的功能方向。三种欢迎区保留；更大幅度的配色、边框和排版重设计按“先保功能”的决定暂缓。本文是验收入口，长期状态仍以 [SPEC.md](SPEC.md) Part 2 为准。

## 启动

退出旧进程，再执行：

```sh
dsh --profile tui-rc5
```

本机这个 profile 安装的是本分支打包的版本。只需体验时不用重新构建。开发修改源码后则必须 `pnpm run build`、重新安装包并重启；旧进程不会自动加载新 bundle。`/language zh` 可切换中文。

## 明日人工体验

在 macOS Terminal.app 和 VS Code 集成终端各完成一遍，建议从 120×31 左右开始，再缩窄/缩矮。

| 检查 | 操作与预期 |
| --- | --- |
| 全宽布局 | 发送中英短消息、多行文本；输入 `/`，过滤并移动选择。消息框填满内容列，菜单与输入框边缘对齐，选中背景填满行，无旧边框残留。 |
| 欢迎区 | 新会话下分别调整为宽、窄、矮窗口；三种品牌布局均保留，输入框可见。 |
| 内容滚动 | 请求超过两屏的回复。用触控板、滚轮、PageUp/PageDown 浏览，顶部状态栏和底部输入框固定，中间内容可从头看到尾。浏览时新输出不强制拉回底部。 |
| 鼠标与选字 | `/mouse auto`（默认）下各终端都可直接拖选复制；`/mouse on` 或 F2 开启上报（Terminal.app 需在配置中启用 Allow Mouse Reporting），`/mouse off` 或 F2 恢复原生选字。VS Code 也对比这两种模式。 |
| 过程与时间 | 请求含工具调用的任务；执行时过程可见，结束后保留最终结果和耗时。开启上报后点击摘要，或 `/activity 1` 独立切换；`all`/`none` 控制全部。重启接续后耗时仍在。 |
| 搜索与定位 | `/search 关键词` 获取编号，`/jump N` 定位，`/jump next`/`prev` 遍历匹配，`/jump user`/`tool`/`error` 查看前一条对应内容。 |
| 完整查看与复制 | `/inspect N` 查看完整条目，滚动后 Esc 返回；`/copy N` 复制指定内容。实际粘贴确认剪贴板，OSC 52 发送没有回执。 |
| 会话选择 | 输入 `/sessions ` 或 `/resume `（保留空格），按标题、目录、编号过滤，Enter 接续；切换后旧会话的查看选择不会串到新会话。 |
| 文件修改 | 在临时项目里让模型修改文件；有可用参数和 presenter 时审批卡显示拟议 diff；执行后 `/diff` 或 `/diff N` 查看记录的修改。 |
| 图片草稿 | 拖入图片路径，提交前显示名称、数量、大小；Ctrl-X 移除光标所在图片，否则移除最后一张，其他文本保留。 |
| 恢复 | 中断一个请求，`/retry` 查看结束原因和已成功工具，`/retry draft` 恢复请求文本；`/retry continue` 明确请求模型基于现有结果继续。 |
| 导出 | `/export ./review.md` 导出完整会话，`--entry=N` 导出单条；确认隐藏/收起内容仍可导出，已有文件不会被覆盖。 |
| 分支 | 空闲时 `/branch 1` 从结束的第 1 轮建立新会话；原会话仍可接续，新会话继承记录和耗时。工作文件不会恢复到过去状态。 |
| 收尾 | 浏览历史、打开菜单、切换会话后多次缩放，再打开 `/help`；提示框、帮助开头和滚动应正常。`/exit` 返回 shell 后选字、粘贴、换行正常。 |

## 已有脚本证据

2026-11-04，本机 Node 22.23.1、dsh-base/launcher `0.2.1-rc.5`：

- 完整测试：88 个文件、1415 项通过；类型检查和构建通过。
- lint 退出码 0，仍有警告；包检查通过，无陈旧声明或 source map。
- 隔离 `DSH_HOME`，实际启动安装的 npm tarball，通过真实模型的一次只读目录工具调用，验证流式过程、自动收起和最终结果。
- node-pty + VT 累积屏幕的 20 项流程检查通过：启动、诊断静默、任务点击/命令展开、原生分支、继承内容搜索、完整查看、OSC 52、Markdown 导出、会话过滤和 Enter 接续、选择重置、图片预览/移除、鼠标模式、缩放和长帮助、退出、重启分支及耗时。
- 同一完整组合路径追加连续三次通过；独立会话连续 20 次窄宽缩放并打开长帮助通过。

一次较早的组合脚本出现过缩放后空白画面。后来相同路径和新会话复验均未复现，根因尚未确认，不能据此声称该偶发症状已被修复。若人工体验再次出现，请记录终端应用、尺寸、上一条操作和是否切换过会话。

## 证据边界

PTY/VT 验收不等于 Terminal.app/VS Code 的原生触控板和真实颜色验收，Windows Terminal 本轮也未实测。

diff 依赖运行时提供的元数据；缺少旧内容时明确标记不可用。审批前无法获取参数时显示原有参数/原因卡，不能保证每个第三方工具都有 diff。

恢复是新一次明确的继续请求，不是运行时事务回滚，也不会直接重放工具；模型后续决策仍按正常权限/审批执行。分支只继承对话，不回滚文件或外部操作。

诊断在 Ink 挂载后写入 `DSH_HOME/tui.log`；警告/错误进入消息区。挂载前的 launcher 或插件输出不属于这条路由。

## 下一轮：提醒、队列、任务总览

| 检查 | 操作与预期 |
| --- | --- |
| 提醒设置 | `/notify bell` 后 `/notify test`，确认终端响铃/视觉铃设置；`desktop` 在受支持终端发送 OSC 9，Terminal.app 退回响铃。`off` 关闭，重启保持偏好。 |
| 实际提醒 | 完成、失败或等待审批时提醒；恢复历史不应补发旧提醒。提醒不含对话正文，前台也会触发。 |
| 排队与插话 | 长任务运行时普通 Enter 为插话，`/queue add 后续任务` 为后续独立一轮；输入下方显示待执行数量。 |
| 修改/撤回 | `/queue` 获取 ID，`/queue edit ID 新文字` 更新尚未领取的任务，`remove ID` 移除；已领取则拒绝，不会改动另一条。 |
| 清空与取消 | `/queue clear` 仅清空后续独立任务，保留当前执行与插话；Esc/Ctrl-C 取消任务仍遵循 dsh 原有清空 inbox 语义。 |
| 修改总览 | 在临时项目中做多次修改和命令调用；结束摘要显示文件/命令数，`/changes` 或 `/changes N` 可看到路径、可用的净增删行、命令及结果，并可用 `/inspect` 检查完整记录。 |
| 历史与边界 | 隐藏历史后仍可查看已完成任务总览；缺失旧内容不伪造计数；切换会话不携带旧队列，不补发旧提醒。 |

工具状态 `ok` 不能代替测试输出的验收；修改总览来自已记录的工具结果，不能代替 Git 检查。队列编辑只改文字，保留已有附件；替换附件请移除任务再添加。

本轮自动验证：91 个测试文件、1428 项通过；类型检查、构建、包检查通过；lint 无错误，仍有警告。

真实 launcher + node-pty + VT 累积屏幕的本地固定模型夹具通过 16 项检查：启动、偏好重启保留、提醒探针、首轮等待、原生队列、编辑、撤回、实际审批卡及提醒、后续任务按编辑后的内容执行、两轮结束提醒、撤回消息未执行且临时文件已修改、文件/命令总览、队列排空、缩放长帮助、正常退出。夹具只修改隔离目录并执行 Node 版本检查，不调用付费模型。通知的实际声音/桌面呈现仍依赖系统设置，脚本验证的是新通知信号被发送。

## 草稿、撤销重做与会话整理

| 检查 | 操作与预期 |
| --- | --- |
| 草稿与光标 | 输入未发送文字和图片路径，移动光标，等待 200 ms；退出后接续同一会话，应恢复文字、路径和光标。新会话使用独立草稿。 |
| 带草稿切换 | Ctrl-G 打开会话选择器，Esc 返回原输入；选择其他会话后各自的草稿保持独立。恢复失败也不应丢掉原输入。 |
| 统一撤销 | Ctrl-Z 撤销，Ctrl-Y/Ctrl-R 重做；检查输入、Ctrl-W/Ctrl-U/Ctrl-K、补全、历史回溯和 Ctrl-X 图片移除。Vim normal 模式 `u` 使用相同历史。 |
| 多段粘贴 | 粘贴中英多行文本，一次撤销应移除整个 bracketed paste，再重做恢复；不会发送其中的换行。 |
| 边界 | 新编辑清除 redo 分支；光标移动不清除。提交后 Undo 不恢复已发送请求。重启只恢复草稿，不恢复撤销栈。 |
| 审批快捷键 | 等待审批时 Ctrl-Y、Ctrl-N、Alt-Y 不会接受或拒绝；普通 y/n 与 Esc 仍有效。 |
| 命名 | `/sessions rename current 项目迁移` 命名；也可用完整 ID 或至少 8 字符的唯一前缀。`--reset` 恢复原摘要。 |
| 收藏 | `/sessions favorite current on` 收藏置顶，`off` 取消；列表和选择器均显示星号，接续 ID 不受影响。 |
| 归档 | `/sessions archive current on` 归档，默认列表与选择器隐藏；`/sessions archived` 只看归档，`/sessions all` 看全部。`archive ID off` 取消归档。 |
| 原始记录 | 命名、收藏和归档写入本地备注，不改动原始对话或待执行输入；归档不是删除，仍可显式接续。 |
| 故障 | 存储不可写或草稿超过 2 MiB 时提示并继续编辑；会话备注损坏时保留原文件、拒绝覆盖，并让会话继续可被发现。 |

2026-11-04 自动验证：95 个测试文件、1448 项通过；类型检查、构建与包检查通过；lint 无错误，仍有警告。真实 launcher + PTY + VT 累积屏幕通过 29 项组合流程检查，覆盖独立草稿/光标、Ctrl-G 切换、Ctrl-Z/Ctrl-Y、命名收藏归档、重启、缩放和退出。追加 8 项检查覆盖图片路径移除/撤销、保存后的 SIGKILL 恢复、提交后清除及重启边界。两组流程均未调用模型。

本机 `tui-rc5` 已安装该构建。原生 Terminal.app / VS Code 的实际按键映射、颜色与触控板行为仍由用户体验验收；前面记录的偶发缩放空白没有据此标记为已定位修复。

## Clipboard image input · 2026-11-04

101 files / 1476 tests pass. Tests cover helper selection, bounds, deduplication, private cache permissions, storage failures, missing helper, empty/invalid output, empty bracketed-paste signals, forwarded Meta-V, compact attachment rendering, undo/redo and pending-read submission exclusion. An actual macOS named-pasteboard integration round trip produced byte-identical PNG bytes in the private cache; the general user clipboard was neither read nor changed. The macOS test requires pasteboard IPC outside the sandbox. Windows/Linux adapters remain platform/manual checks. In Terminal.app, plain Cmd-V is owned by the terminal; Control-Command-V or Ctrl-V is the supported image shortcut.

## External editor · 2026-11-04

98 files / 1458 tests, typecheck and build pass. Pure command parsing does not evaluate shell expressions. Private temp-file round trips, cleanup, nonzero/missing commands, invalid UTF-8 and oversized files are exercised, together with prompt undo/redo and cancel preservation. A failing handoff test exposed the readable-mode pause transition; the fix now passes. Actual installed rc.5 launcher + node-pty + xterm/headless + vi passed save/return, whole-edit undo/redo, a second round trip, Ctrl-C while vi owns the TTY, resize during editing, nonzero cancellation, and normal /exit. The model fixture is local; no paid requests. Windows notepad and GUI editor waiting remain platform/manual checks.

## Context inspection and final usability checks · 2026-11-04

99 files / 1465 tests pass; typecheck, build, lint (warnings remain) and pack verification (100 files) pass. Context tests cover read-only dispatch, canonical surface replacement, source/attachment rendering, CJK width, active-session loop filtering, pass-through behavior, separate request/current views, schema details, full 80-line scrolling and Esc return. Inspector snapshots omit provider replay metadata and do not invoke prompt assembly.

The installed rc.5 launcher was driven through node-pty and xterm/headless with an isolated DSH_HOME and a local deterministic adapter. Before a request the viewer reports no captured request. After a real loop call, the captured input excludes its subsequent reply, while the canonical current view contains that reply. Full request detail reaches line 80, Esc restores conversation, actual tool declarations open, resizing retains context content and the fixed prompt, and /exit completes. Auxiliary title calls do not replace the snapshot. These are runtime-level requests, not provider wire payloads or proof of external delivery.

macOS named-pasteboard QA also passed valid PNG byte preservation, native TIFF-to-PNG conversion, and empty-clipboard handling, without reading or modifying the general clipboard. The initial TIFF fixture was invalid; replacing the test image with CRC-valid PNG data resolved that fixture-only failure. Earlier vi acceptance includes save/return, undo/redo, cancellation, Ctrl-C, resize and clean exit. Windows/Linux clipboard adapters, Windows/GUI editors, native Terminal.app/VS Code selection/trackpad behavior and the previously unconfirmed intermittent resize symptom remain manual acceptance items; this round does not claim they were reproduced or resolved.

Final artifact installed in `tui-rc5`: `qiao-qyn-dsh-tui-0.2.1-rc.5-clipboard-editor-context.tgz`. Local and installed `lib/index.js` SHA-256 both equal `5d59192b5771c666f710caf566ca98b62cafd55918cf4fbdd7ec9ff779c6872d`. The final artifact, not only an intermediate build, passed the actual launcher vi and context PTY scripts again. Restart the running launcher to load it.

## Terminal adapter acceptance

Run `pnpm run test:terminal` on macOS/Linux for reproducible PTY input checks.
Use `/terminal` in each actual terminal and record adapter, transport, requested
mode and observed events. Repeat task disclosure, text selection, multiline/image
paste, streaming scroll, short-window resize, editor handoff and exit cleanup.
Native terminal shortcut interception and actual OS clipboard behavior still
require real application testing; see [the adapter matrix](TERMINAL-ADAPTERS.md).

## Focused terminal/clipboard bug audit — 2026-11-06

Each confirmed bug has its own fix commit and a failing-before/passing-after regression:

| Commit | Reproduction and corrected behavior |
| --- | --- |
| `bbc9b58` | Delayed clipboard provider used to discard typed/pasted text; editing remains live, send waits, Ctrl-C invalidates late results. |
| `862a62e` | A same-size corrupted hash-named PNG was reused; bytes are now verified and repaired even in a full cache. Symlink targets remain unchanged. |
| `1848f41` | Disposing an external-editor handoff used to reattach input/raw mode when the editor returned; disposal is now final. |
| `6bdffe8` | APC payloads and DCS content following BEL leaked into the draft; control strings remain isolated across all byte splits and overflow. |
| `23d2507` | Coalesced Ctrl-A/Ctrl-K and other control keys became text; each key is now decoded in order outside paste. |

Final gates: 105 files / 1,563 tests pass; typecheck, declaration/runtime build
and package verification pass (106 allowed files). Lint exits successfully with
zero errors; warning-level diagnostics remain. The real Unix PTY replay passes
apple, vscode and generic profiles, including coalesced controls and raw-mode
restoration. It uses a fixture agent, not a model call.

Native macOS check: a unique named NSPasteboard containing fixture PNG bytes was
read through the production `MAC_IMAGE_SCRIPT` and `pasteClipboardImage`; the
cached bytes matched. After corrupting the file, another read repaired it. The
board was released and the temporary cache removed. The general clipboard was
not accessed or modified.

Terminal.app Command-V image paste remains **unsupported without a native
bridge**. The user chose Ctrl-V and declined extra system permissions; this
round installs no bridge and does not claim Command-V is fixed. GUI acceptance
for actual terminal-specific shortcuts remains separate from PTY coverage.

Protocol references for control-string framing:
[Kitty graphics replies](https://sw.kovidgoyal.net/kitty/graphics-protocol/) and
[XTerm control sequences](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html).

## Guided command menus — 2026-11-06

- `25878c4`: reusable command tree, keyboard navigation, filtering, current
  settings, non-executable empty pages, bilingual labels and design contract.
- `d7a054d`: runtime task/message/session/queue choices, provider → model,
  MCP/plugin actions, context records, recovery/branch/export choices; free-text
  handoff and complete-command input remain available. Fixed the short-terminal
  palette budget and preserved Ctrl-G quick resume with its draft.
- Automated suite: 107 files / 1,578 tests passed. Typecheck and lint passed
  (zero lint errors; existing warnings remain). Declaration/runtime build and
  package allowlist check passed.
- Frame regressions exercise Enter/Tab/Esc, localized filtering, empty results,
  nested session navigation, free-title/path handoff, manual command dispatch,
  and a 50-entry menu at 70×19 with the first selection visible and executable.
- Real Unix PTY: apple, vscode and generic profiles passed. The script now
  selects a theme, navigates nested session rename menus, discards the draft,
  and checks clean shutdown/raw-mode restoration alongside the existing paste,
  pointer and resize checks. It uses a fixture agent and never calls a model.
- These are automated terminal checks, not native Terminal.app / VS Code GUI
  acceptance. Human checks: try `/theme`, `/sessions`, `/activity`, `/copy`,
  `/provider`, `/queue` and `/export` in both terminals; verify readability,
  keyboard navigation and actual runtime catalogs. Terminal.app image import
  remains Control-V; no macOS permission bridge was added.
