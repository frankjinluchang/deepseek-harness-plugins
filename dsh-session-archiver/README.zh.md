# `dsh-session-archiver`

[English](README.md) | 中文

一个 DSH **Web 界面**插件页面，用来管理 DSH **原生**的会话归档标记：归档所选会话、
按可配置的阈值批量归档旧会话（默认 30 天）、搜索与筛选与原生侧边栏相同的顶层会话，
以及恢复已归档的会话。页面位于本插件自己的插件详情页上。

该页面**不拥有任何归档存储**。归档是工作区注册表的概念，DSH 已将其持久化在
`workspace.json` 的 `global.archivedSessionIds` 中，由
`ctx.workspaceRegistry.archiveSession()` / `unarchiveSession()` 写入
（`packages/workspace/workspace/src/index.ts`）。页面读取原生的 `sessions` 与
`workspaces` 客户端快照，并通过原生的 `uiWorkspace` 客户端服务写入，因此它切换的正是
原生会话列表使用的同一个标记。卸载此插件只会移除页面，已归档的会话保持归档。

本插件仅面向 Web 界面：没有 Agent 工具、没有斜杠命令、没有 `settings.section` 设置页、
没有 Host 路由，也没有插件自有的文件。

## 语义（归档前请阅读）

- **持久且配置全局。** 归档写入注册表的持久归档集合，重启后仍然有效，并对共享同一配置
  的所有窗口生效。
- **会清除置顶。** 注册表中置顶与归档互斥，因此归档会清除会话的置顶；恢复会话会回到它
  记录的 Workspace 位置，但**不会**恢复置顶。
- **可逆。** 恢复（取消归档）只需一次写入，会话即回到所有分组视图；归档集合从不删除会话数据。
- **运行中的会话会被拒绝。** 正在运行的会话会以 `workspace/session-active` 拒绝归档。
  页面会显示本地化的错误信息，并提供明确的 **停止活动并归档** 重试：确认后以
  `archiveSession(id, { stopActivity: true })` 重试。之后恢复该会话不会恢复被停止的工作。
- **不存在会话删除。** DSH 没有会话删除能力，本页面绝不提供。
- **原生体验保持不变。** 原生会话列表保留自己的“仅归档”筛选、行内归档/恢复操作与撤销提示；
  此页面只增加批量选择、文本筛选与按时间选择。
- **与侧边栏列出相同的会话。** 子代理（subagent）与侧边（side）会话不是顶层会话：
  原生列表会把子会话归入其父会话的子代理目录，而不是单独列成行。页面默认隐藏它们
  （并显示隐藏了多少条）；打开 **包含子代理会话** 后也可以归档或恢复它们。
  普通分叉（fork）不属于委派会话，仍会照常列出。

## 安装

本插件是一个配置 bundle，而非 workspace 包。在仓库根目录用 DSH 插件管理器安装：

```sh
dsh plugin --profile web add link:"$PWD/dsh-session-archiver"
```

在运行中的 GUI 会话中，同样一步是 `plugin_manager` 工具，使用
`action: install_bundle` 与 `target: <dsh-session-archiver 的绝对路径>`；
`application: "applied"` 表示配置已修改。插件会在下一次整页加载（`dsh web`）时生效。
本插件不发布到任何注册表：在此目录执行 `npm pack` 会生成可本地安装的压缩包。

```sh
npm pack    # -> dsh-session-archiver-0.4.1-alpha.1.tgz（仅在本地，不发布）
```

```js
plugin_manager({ action: "install_bundle", target: "/abs/path/dsh-session-archiver-0.4.1-alpha.1.tgz" })
```

## 使用

打开 **插件**，选择 **Session archive** 插件并进入其详情页。页面包含：

| 控件 | 行为 |
| --- | --- |
| **未归档 / 已归档 / 全部** 标签页 | 按 `archivedSessionIds` 成员关系筛选当前数据集。 |
| **包含子代理会话** | 默认关闭，与原生会话列表一致。开启后把委派的子代理/侧边会话加入页面的数据集，计数、搜索、按时间选择与批量操作都会包含它们。 |
| **搜索** | 对会话标题与工作目录做不区分大小写的子串匹配。 |
| **早于（天）** | 时间阈值，持久化在 localStorage（`dsh-session-archiver:age-days`），默认 30，最小 1。 |
| **选择旧会话** | 选择当前数据集中所有未归档且 `updatedAt` 早于阈值的会话（与当前标签页、搜索无关），随后把视图重置为 **未归档** 以显示已选中的行；已归档会话永远不会被按时间选中。 |
| 行复选框 | 多选；切换标签页时选择保留，每次操作后自动清理。 |
| **归档所选 / 恢复所选** | 对所选 id 逐个顺序执行原生命令，并汇总 `{succeeded, failed}`。 |
| 行内 **归档 / 恢复** | 对单行的同一原生命令。 |
| **停止活动并归档** | 仅在 `workspace/session-active` 拒绝后出现；打开确认对话框后以 `{ stopActivity: true }` 重试。 |

实时计数显示数据集总数（默认是顶层会话，开启子代理开关后是全部会话）、当前筛选/搜索
匹配数、已归档数与已选择数。列表每次渲染 100 行，并提供 **再显示**；原生会话列表可能
有数千条记录，页面不会一次性挂载全部行。
页面持续读取快照：Host 回写注册表后，行会在标签页之间移动；批量操作进行中会禁用所有操作。

## 数据与操作

| 事实 | 来源 |
| --- | --- |
| 会话行 | `sessions` 快照：`{ ids, byId, phase, projectionsBySession }`；行字段为 `id`、`title?`、`displayTitle`、`cwd?`、`updatedAt`（epoch 毫秒 = `max(createdAt, lastPromptAt)`，为 0 时显示“无活动”）、`origin?`（委派分类）与 `parentId?`。 |
| 归档成员关系 | `workspaces` 快照：`archivedSessionIds`（另有 `pinnedSessionIds`）。 |
| 归档 | `ctx.get('uiWorkspace').archiveSession(sessionId, { stopActivity? })`。 |
| 恢复 | `ctx.get('uiWorkspace').unarchiveSession(sessionId)`。 |
| 就绪条件 | `sessions.phase === 'ready'` 且 `workspaces.phase === 'ready'` 前操作保持禁用。 |

页面是以精确包名 `dsh-session-archiver` 为键的单个 `plugins.bundle.config` 单元，因此只在本插件自己的
详情页上渲染；字典命名空间为 bundle 行 id `session-archiver`。契约冻结于
[CONTRACT.md](CONTRACT.md)。

## 失败行为

- 归档被拒绝绝不静默：显示该行的本地化错误信息，成功的 id 离开选择，被拒绝的 id 保持可操作。
- `workspace/session-active` 拒绝时额外显示停止活动重试；确认会传入
  `{ stopActivity: true }`，取消不会再次调用 Host。
- 未知的传输/业务失败显示通用本地化信息（不泄露诊断文本）以及“未归档任何会话”的汇总。
- `uiWorkspace` 服务缺失会报错，而不是假装成功。
- 无效的天数输入显示本地化提示并禁用 **选择旧会话**，且不会被持久化。

## 验证

```sh
DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node verify.mjs
```

该套件完全离线：用 checkout 自带的 js-yaml 深度解析 bundle patch，在 VM 中以伪造的
`window.__ModuleLoader__`、伪造的 `sessions` / `workspaces` 快照与伪造的原生归档命令挂载真实的
`client.js`，并断言页面的完整行为、i18n 字典、清单文件与 Host/客户端标识配对。

## 限制

- 页面只能区分错误码；它把 `workspace/session-active` 与其他失败分开处理。
  `workspace/sessions-active` 属于 Workspace 级命令，本页面不调用。
- 按时间选择由浏览器基于 `updatedAt` 计算，不校正浏览器与 Host 的时钟偏差。
- 按原生标记的设计，恢复不会撤销已停止的活动。
- 委派分类依赖客户端 `SessionSummary.origin` 字段。本 DSH checkout 已投影该字段
  （`packages/api/session-controller/src/client/sessions/service.ts`），因此不需要新增
  Host 数据；若旧客户端省略该字段，开关将没有可包含的会话。
