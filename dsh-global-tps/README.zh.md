# `dsh-global-tps`

[English](README.md) | 中文

这是一款 DSH **Web 界面**插件，在侧边栏底部新增一个紧凑区块，显示**Host 进程中所有运行中会话**（含委派的子代理会话）的全局 Token 吞吐。

```text
              输出   非缓存输入   缓存输入
     3 秒       12            3          1
   1 分钟     34.5         12.0        4.0
  10 分钟      210           64         21
   1 小时     1200          320        105
```

区块只读，插件不提供设置、不提供 agent 工具，也不提供斜杠命令。两个半边共享的协议格式冻结在 [CONTRACT.md](CONTRACT.md)。

该插件包仅面向 Web 界面：它注册一个 `sidebar.footer.action` 条目、一个匿名只读 JSON 路由和两份语言词典。停用插件包会移除区块和路由，不影响其他功能。

## 出现位置

在侧边栏底部、**设置**行上方，位于 `sidebar.footer.action` 列表（`global-tps`，order `-10`）。原生侧边栏与设置操作保持不变。

- **宽侧边栏：** 显示 3×4 矩阵的区块——三列分别是输出、非缓存输入与缓存输入的每秒 Token 数，四行分别是 3 秒、1 分钟、10 分钟和 1 小时窗口。区块按自身宽度而不是视口宽度自适应：达到 210px 时显示完整矩阵与完整列标签（列较窄时允许换行）；130–209px 时保留列标题与四行窗口，并把列标签换成缩写（`出` / `入` / `缓存`）；低于 130px 时折叠为一行 `⚡ {tps} tok/s · {sessions} 个会话`，使用 3 秒输出速率与活跃会话数。
- **窄栏：** 侧边栏收起到 56px 窄栏时，同一条目变成一个 36px 的 `⚡` 图标。
- **卡片：** 点击区块或图标会打开一个固定定位的卡片，显示完整矩阵、标题以及 `3 / 60 / 600 / 3600 s` 说明。打开时焦点移入卡片；按 `Escape` 或点击可见的 **×** 按钮会关闭卡片并把焦点还给触发按钮；点击外部或收起侧边栏也会关闭。

收到第一份快照之前区块不渲染；侧边栏收起或 Host 短暂重启期间会保留上一次读数。

## 工作原理

- Host 半边包装进程级的 `llm/stream` 瀑布，因此能观察每个进程内会话的模型调用（含子代理会话）。输出曲线由 `text-delta`、`reasoning-delta` 和 `tool-call-delta` 的参数文本按 `字符数 / 4` 实时成形，并在结算时按提供方精确报告的 `TokenUsage.outputTokens` 重新缩放，因此曲线平滑而总量精确。
- `inputTokens`（已经是非缓存提示词数量）与 `cacheReadTokens` 是只有结算时才报告的请求侧整块用量；它们被记到请求**派发**的时刻，也就是这些提示词 Token 被消耗的时刻。`cacheWriteTokens` 不计入。
- 两个内存环保存这些桶：细环 24 × 125ms（正好 3 秒），粗环 3600 × 1 秒（正好 1 小时）。`s3` 读细环；`m1`、`m10`、`h1` 扫描粗环，并包含当前尚未结束的那一秒。速率的分母是 `min(窗口, 运行时长)`，因此刚加载的模块报告已观察历史的完整结果，而不是零。
- 只读 JSON 快照通过回环 Web 监听器提供：`GET /dsh-global-tps/state.json`，`auth: 'anonymous'`：

  ```json
  {
    "output": { "s3": 33.33, "m1": 1.67, "m10": 0.33, "h1": 0.06 },
    "input": { "s3": 0, "m1": 1.25, "m10": 1.25, "h1": 1.25 },
    "cacheRead": { "s3": 0, "m1": 0.5, "m10": 0.5, "h1": 0.5 },
    "inflight": 1,
    "sessions": 2,
    "updatedAt": 1760000000000,
    "coverage": { "usageStreams": 12, "abortedWithoutUsage": 1, "uptimeMs": 600000 }
  }
  ```

  `GET` 与 `HEAD` 返回 `200`，并带 `cache-control: no-store`；其他方法返回 `405` 和 `Allow: GET, HEAD`。所有速率都是每秒 Token 数并保留两位小数；三个序列是互不重叠的提供方桶；`sessions` 是数量而不是列表；`coverage.usageStreams` 统计带提供方用量的流，`coverage.abortedWithoutUsage` 统计未带用量就结束的流，`coverage.uptimeMs` 是分母使用的模块观察时长——从插件模块被求值起算，而不是 Host 进程自身的年龄。
- Client 半边通过一个模块级 store 每 300 毫秒轮询该路由，每次开始新请求前中止上一个请求，`document.hidden` 为真时跳过，并在失败期间保留上一次读数。store 位于模块级，因此侧边栏收起（宽内容卸载）不会重置读数。
- 数值保存在内存中，Host 重启后清零。路由只读，不提供任何写入路径。

## 注意事项

- **输入与缓存速率按请求成块跳变。** 提供方只在请求结算时报告提示词侧用量，因此大提示词会让 `input`/`cacheRead` 在派发时刻一步跳变，而不是平滑变化。
- **缓存报告取决于提供方。** 不报告 `cacheReadTokens` 的路由对缓存序列没有贡献；数值只和提供方的用量统计一样可靠。
- **中止的流会丢失用量。** 没有用量块就结束或被放弃的流会保留成形后的输出估算，但不贡献精确的输入/缓存数值。`coverage.abortedWithoutUsage` 暴露这种情况发生的次数，`usageStreams` 统计已结算的流。
- **外部子代理后端不计入。** claude-code、codex、ACP 不经过 Host 模型流，其 Token 不会进入 `llm/stream`。
- **数值是全局的，不区分会话。** 所有进程内会话写入同一组环，快照不提供按会话的拆分。
- 历史范围受环周期限制：不会保留超过一小时的数据。
- 路由匿名但只读，且不含消息内容。Web 监听器默认绑定回环；把 profile 暴露到回环之外后，任何被准入的客户端都能读取该快照。
- 没有命令行或无头显示，没有设置页，也没有按会话的配置。

## 安装

该插件是一个 profile 插件包，而不是工作区包。请从本仓库根目录用 DSH 插件管理器安装，它会把该目录链接进当前 profile 并记录插件包行：

```sh
dsh plugin --profile web add link:"$PWD/dsh-global-tps"
```

在运行中的 GUI 会话里，同一步骤是 `plugin_manager` 工具，传入 `action: install_bundle` 和 `target: <absolute path to dsh-global-tps>`；`application: "applied"` 表示 profile 已更新。Host 半边会注册路由并观察 `llm/stream`，因此需要**重启 Host** 才能载入；之后硬刷新浏览器（Cmd/Ctrl+Shift+R），让页面加载新的 Client 模块。

除本地检出外，该插件包也可以不经注册表分发：在本目录运行 `npm pack` 会生成一个本地 tarball，可经绝对路径（或 `https:` URL）安装。本仓库不会向 npm 注册表发布任何内容。

```sh
npm pack    # -> dsh-global-tps-0.3.0-rc.1.tgz (local only; nothing is published)
```

```js
plugin_manager({ action: "install_bundle", target: "/abs/path/dsh-global-tps-0.3.0-rc.1.tgz" })
```

## 校验

```sh
DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node dsh-global-tps/verify.mjs
```

该套件是封闭式的：它会解析 manifest 与插件包补丁（使用检出中的 js-yaml；不可用时明确跳过），把真实的 `index.js` `apply()` 挂到假 Host context 与受控时钟上（假会话存储、瀑布和 Web 服务器），再在 VM 中挂载真实的 `client.js`，配以假的 `window.__ModuleLoader__`、React（含 `useSyncExternalStore` 与 effect）、fetch、定时器和 `document`。它用假 chunk 驱动瀑布，断言输出曲线、精确用量重缩放、派发时记账的输入/缓存、四个窗口、运行时长分母、窗口老化、进行中流与活跃会话数以及放弃覆盖计数；随后断言侧边栏注册、词典、样式约束，并做渲染冒烟测试（矩阵、窄栏图标、点击打开卡片、Escape 与外部点击关闭）。它从不启动 Host，也不写文件。`DSH_HARNESS_CHECKOUT` 是可选的：不设置时补丁检查会明确跳过，其余检查照常运行。

## 文件

| 文件 | 作用 |
| --- | --- |
| `index.js` | Host 半边：`llm/stream` 观察器、Token 速率环、JSON 路由。 |
| `client.js` | 浏览器半边：侧边栏区块/窄栏图标、共享轮询 store、矩阵卡片。 |
| `locale/en.json`, `locale/zh.json` | 插件元数据与十一个 UI 词典键。 |
| `icon.svg` | 插件图标，在 manifest 中声明为 `icon`。 |
| `cordis.patch.yml` | 插件包补丁，插入 `global-tps` Host 行。 |
| `verify.mjs` | 针对两个半边、manifest 与补丁的封闭式自检。 |

## 限制

- 序列只覆盖最近一小时；没有持久历史。
- 速率按秒计算，不按请求或会话拆分。
- 不报告缓存 Token 数量的提供方会让 `cacheRead` 保持为零。
- `input` 与 `cacheRead` 依赖提供方报告用量；不报告时只剩成形后的输出估算。
- 卡片是固定定位弹层而不是模态框：打开时焦点移入卡片、关闭时回到触发按钮，但不把焦点困在卡片内，也不通过 portal 渲染。

## 许可证

本仓库的插件包按 **GPL-3.0-or-later** 授权。规范的 GNU GPL v3 文本以 [LICENSE](LICENSE) 随包提供；“or later”（或其后续版本）的授权体现在 `package.json` 的 `license` 字段和本声明中，而不在未改动的许可证文本里。

Copyright (c) 2026 Luchang Jin.

本仓库不会向 npm 注册表发布任何内容：安装插件包意味着使用本地检出、本地 `npm pack` 生成的 tarball，或指向本仓库的 Git URL。
