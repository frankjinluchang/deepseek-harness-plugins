# `dsh-compaction-tuner`

[English](README.md) | 中文

这是一个 DSH 插件，它在插件自己的插件详情页上为**当前 profile 里的每一个 agent 预设**的压缩策略提供**一个**控制项。一个 profile 通常会声明多个 `@deepseek-ai/dsh-agent-preset` 行，每一行都带有自己的 `compaction-basic` 子项；本插件在自己的行里掌管**完整的十九个键的 `compaction-basic` 策略面**，把它渲染成插件详情页上的**压缩调优**页面，并在**内存中**把它应用到每一个已挂载的 `compaction-basic` 项，使所有预设运行同一份调优。当前这些值要在每个预设补丁中手工编辑，一旦漏掉某个预设，它就会停留在不同的压缩行为上。

每个选项都按需求中要求的**两项**事实来记录和渲染：

- 它的**上游代码默认值**——即没有任何设置时 `compaction-basic` 自身解析出的值（`packages/compaction/compaction-basic/src/config.ts`），页面上逐字段说明，也见下方的*使用*表格；以及
- 它的**允许范围**——即它在加载期运行的断言（`validatePolicy` `config.ts:396-451`、`assertRatio` `config.ts:535-539`），而它自己的 schema 并不携带这些范围：`Config` 声明的是**没有 `.max()`**，并把两个 ratio 节点留作裸 `z.number()`（`z.number()` `packages/compaction/compaction-basic/src/index.ts:107,110,112`）；只有 token/计数节点带 `.min(0)`/`.min(1)`（`.min(1)` `index.ts:118-119,126`）。因此 `(0, 1]` 的 ratio 边界只存在于 `assertRatio` 中，而调优器自己的 schema 带有自己的边界，其校验也镜像这些断言。

**插件包不写入种子值，调优器也不写入任何默认值。** 插入的行不带任何存储值。每个调优器字段都是显式覆盖：有存储值的字段会把该值写入每个 `compaction-basic` 子项；**空白字段会从每个子项中移除该受管键**，从而由上游自己的默认值生效。全新安装时十九个字段全为空，因此首轮处理会移除预设子项声明的这十九个键中的任意一个；一个都不声明的子项会被跳过。调优器的代码默认值只是校验、占位符和文档用的元数据，绝不会代替用户写入。只有用户在页面上编辑某个值时，调优才会改变；见下方的*初始值*与*安装行为变更*。

两侧之间共享的协议格式冻结在 [CONTRACT.md](CONTRACT.md) 中。

## 安装行为变更（安装前必读）

调优器掌管**每一个** `compaction-basic` 选项。存储的调优值会写入每个已挂载子项；**空白的调优器字段会从子项中移除该受管键**，由上游解析自己的代码默认值。全新安装时每个字段都为空，因此首轮处理会移除预设子项声明的这十九个键中的任意一个。不会把任何内容写入 profile 的 `cordis.patch.yml` 的预设行：预设行保留自己声明的值，**卸载插件后下一次启动即恢复**，无需手工编辑。（一个都不声明这些键的子项会被跳过：对它是空操作。已经存储了调优器覆盖的 profile 会保留它们；见*初始值*。）

| 键 | 对每个已挂载子项的作用 |
| --- | --- |
| `thresholdRatio` | 设置：写入；空白：移除（上游代码默认值 `0.9`） |
| `headroomTokens` | 设置：写入；空白：移除（上游默认值 `32768`）。设置的值也会通过上游解析成为未设置 `maxTokens` 的上限 |
| `retainTail` | 设置：写入；空白：移除（上游默认值 `false`） |
| `retainRatio` | 设置：写入；空白：移除。设置 `retainRatio` 会移除 `retainTokens`；设置 `retainTokens` 会移除 `retainRatio` |
| `retainTokens` | 设置：写入；空白：移除。与 `retainRatio` 适用同一互斥规则 |
| `quoteRatio` | 设置：写入；空白：移除（上游默认值 `0.16`） |
| `quoteTokens` | 设置：写入；空白：移除（上游默认值 `32768`；`0` 表示不引用对话） |
| `quoteBeforeSummary` | 设置：写入；空白：移除（上游默认值 `false`） |
| `includeFailedToolCalls` | 设置：写入；空白：移除（上游默认值 `false`） |
| `summarizationProvider` | 设置：写入；空白：移除（上游默认值 `''`，继承路由目标） |
| `summarizationModel` | 设置：写入；空白：移除，作为该配对的另一半 |
| `maxTokens` | 设置：写入；空白：移除（上游解析 `maxTokens ?? 已设置的 headroomTokens ?? 65536`；调优器不推导它） |
| `minSummaryTokens` | 设置：写入；空白：移除，让上游按作用域推导 `min(16384, 解析后的 maxTokens)` |
| `maxSummaryOmissions` | 设置：写入；空白：移除（上游默认值 `3`；`0` 表示从不丢弃消息） |
| `summaryToolResultLimits` | 设置：只写入显式提供的成员；空白：移除（上游默认值 `2048 / 1536 / 448`） |
| `maxPressureFailures` | 设置：写入；空白：移除（上游默认值 `3`） |
| `maxOverflowRetries` | 设置：写入；空白：移除（上游默认值 `1`） |
| `auto` | 设置：写入；空白：移除（上游默认值 `true`） |

`modelPolicies` 是刻意的例外：**空**的调优器表格不会改动每个预设自己的表格（只会从条目中剥离已知过期键），因此只有当用户输入非空表格时，各项的按模型覆盖才会在内存中被替换。

已知过期键——`retainAs`、`quotePosition` 与 `compactionRetries`——会从每个已发现的已调优子项和保存的调优器行中移除（见*初始值*），而显式的有效值（例如 `thresholdRatio: 0.3` 或 `headroomTokens: 65536`）会被保留。携带这些键的子项若仍在等待激活，会在激活前被清理；已发现的 FAILED 子项会通过内存中的 `Entry.update()` 修复；未被发现或修复后仍被拒绝的子项不在此清理范围内（见*限制*）。离线套件固定了这些后果：空白的调优器字段会移除子项自己的值，显式调优值会被写入，过期键会被清理，只有非空 `modelPolicies` 才会被替换，并且不会为预设行写入 profile 补丁。

## 安装

本插件是一个 profile 插件包，而不是工作区包。请从此仓库根目录用 DSH 插件管理器安装它；插件管理器会把该目录链接到当前 profile 中，并记录插件包行：

```sh
dsh plugin --profile web add link:"$PWD/dsh-compaction-tuner"
```

在运行中的 GUI 会话里，同样的步骤是 `plugin_manager` 工具，参数为 `action: install_bundle` 和 `target: <absolute path to dsh-compaction-tuner>`；`application: "applied"` 表示 profile 已发生变化。随后插件会在下一次整页加载时载入。

兄弟插件包的 README 指出，首次安装需要重启一次宿主，客户端侧才会被发现；并且用 `link:` 链接的客户端插件包在重新构建后需要重新加载页面。本插件的这套 reload/HMR 行为**未**重新验证（见限制）。

除本地检出外，该插件包也可以不经注册表分发：在本目录运行 `npm pack` 会生成一个 tarball，可经绝对路径（或 `https:` URL）安装；由于本仓库没有根 `package.json`，克隆本仓库后还可以用 Git 加子目录选择器安装：

```sh
npm pack    # -> dsh-<name>-<version>.tgz (local only; nothing is published)
```

```js
plugin_manager({ action: "install_bundle", target: "/abs/path/dsh-<name>-<version>.tgz" })
plugin_manager({ action: "install_bundle", target: "git+https://github.com/jinluchang/deepseek-harness-plugins.git#<commit>&path:/dsh-<name>" })
```

本仓库不会向 npm 注册表发布任何内容。

## 使用

打开**插件**，选择**压缩调优**插件并打开它的详情页。页面为每个受管选项显示一个控件，顺序如下。*接受范围*列是宿主强制执行的允许范围（或 `compaction-basic` 在加载时强制执行的范围，标记为*上游*）；*代码默认值*列是上游 `compaction-basic` 解析时的回退值。该代码默认值只是**元数据，不是调优器写入的值**：空白字段把它显示为占位符并提交 `unset`，由上游解析；已存储的值显示在字段中。

| 选项 | 含义 | 接受范围 | 代码默认值 |
| --- | --- | --- | --- |
| `thresholdRatio` | 触发压缩时所占上下文预算的比例。 | 取值范围 (0, 1]，步长 0.01；上游接受任意有限的 `(0, 1]` 比例，调优器 schema 只接受 0.01 的整数倍 | `0.9` |
| `headroomTokens` | 在测量压力之前额外保留的 token 余量。留空则使用上游默认值；设置的值也会成为未设置的 `maxTokens`。 | 整数 >= 0 | unset（上游默认值 32768） |
| `retainTail` | 在检查点之后保留最新消息；关闭时改用引用最近对话的形式。 | true 或 false | `false` |
| `retainRatio` | 在 `retainTail` 开启时，消息预算中作为原文尾部保留的比例。 | 取值范围 (0, 1]，步长 0.01；仅在 `retainTail` 开启时须小于 `thresholdRatio`；与 `retainTokens` 互斥 | `0.16` |
| `retainTokens` | 在 `retainTail` 开启时，原文尾部的绝对 token 预算。 | 整数 >= 0；与 `retainRatio` 互斥；`retainTail` 开启时解析后的值必须低于目标 `thresholdTokens`（上游行为，取决于容量） | unset（由 retainRatio 的默认值 0.16 决定） |
| `quoteRatio` | 在 `retainTail` 关闭时，限制所引用最近对话的整个上下文窗口占比。 | 取值范围 (0, 1]，步长 0.01 | `0.16` |
| `quoteTokens` | 在 `retainTail` 关闭时，所引用最近对话的绝对 token 上限；`0` 表示不引用。 | 整数 >= 0（`0` 表示不引用对话） | `32768` |
| `quoteBeforeSummary` | 在 `retainTail` 关闭时，把引用的对话放在摘要之前而不是之后。 | true 或 false | `false` |
| `includeFailedToolCalls` | 在 `retainTail` 关闭时，把失败的工具调用记为 `[Tool error]` 而不是略去。 | true 或 false | `false` |
| `summarizationProvider` | 撰写摘要的 provider。 | 任意字符串；必须与 `summarizationModel` 作为空对或非空对一起设置 | `''`（继承路由目标） |
| `summarizationModel` | 撰写摘要的 model。 | 任意字符串；与 `summarizationProvider` 遵循同一配对规则 | `''`（继承路由目标） |
| `maxTokens` | 摘要请求的 provider 生成上限。 | 整数 >= 1；未设置时在 `headroomTokens` 已设置时跟随它，否则为 65536 | unset（65536，或设置的压力余量）——显式上限优先；未设置余量时解析为 65536 |
| `minSummaryTokens` | 发送摘要请求时使用的最小输出上限。 | 整数 >= 1；未设置时推导 min(16384, 解析后的 maxTokens)；显式值不得超过解析后的 maxTokens | unset（推导 min(16384, 解析后的 maxTokens)） |
| `maxSummaryOmissions` | 一次压缩从放不下的摘要请求中丢弃最旧消息的最多次数。 | 整数 >= 0（`0` 表示从不丢弃消息） | `3` |
| `summaryToolResultLimits` | 裁剪长工具参数与结果的字符预算。 | 对象 {thresholdChars 整数 >= 1, headChars 整数 >= 0, tailChars 整数 >= 0}；headChars + 39 + tailChars <= thresholdChars | thresholdChars 2048, headChars 1536, tailChars 448 |
| `maxPressureFailures` | 同一模型上连续失败的步骤边界压缩次数，达到后停止请求摘要。 | 整数 >= 1 | `3` |
| `maxOverflowRetries` | 发生标准的上下文溢出后的尝试次数；`0` 表示禁用溢出恢复。 | 整数 >= 0；`0` 禁用溢出恢复 | `1` |
| `modelPolicies` | 精确目标的覆盖表（页面上有 provider/model 选择器）。 | `{provider, model, ...policy}` 的数组；每个条目的 `provider` 与 `model` 非空且唯一；条目内的策略字段遵循与顶层相同的规则；条目内的上限遵循解析后的上限规则 | `[]` |
| `auto` | 自动的步骤边界压力监听器与溢出恢复监听器。 | true 或 false | `true` |

`modelPolicies` 是唯一的结构化选项，页面无需任何 JSON 即可编辑它：**provider** 与 **model** 下拉框由部署自身的模型目录填充（通过关联服务 `ctx.get('remote:models')` 读取，`models.catalog()`——没有硬编码任何 provider 或 model id），**添加覆盖**会追加所选的配对，每张覆盖卡片为十七个策略键各提供一个带标签的输入框（`summaryToolResultLimits` 使用三个小输入框）——

```
thresholdRatio, headroomTokens, retainTail, retainRatio, retainTokens, quoteRatio,
quoteTokens, quoteBeforeSummary, includeFailedToolCalls, summarizationProvider,
summarizationModel, maxTokens, minSummaryTokens, maxSummaryOmissions,
summaryToolResultLimits, maxPressureFailures, maxOverflowRetries
```

——因此页面提交的条目恰好是

```json
[
  { "provider": "openai", "model": "gpt-5", "thresholdRatio": 0.7 },
  { "provider": "anthropic", "model": "claude-sonnet-4", "retainTail": true, "retainTokens": 4096, "quoteTokens": 8192 }
]
```

每个条目都要求非空的 `provider` 和 `model`，可以携带上述十七个键中的任意一个，且不得重复 `provider`/`model` 配对。除已知过期键（`retainAs`、`quotePosition`、`compactionRetries`）会在存储条目被规范化时剥离外，任何其他键都会被拒绝；只包含 `provider`/`model` 的条目会保留。选择器无法添加已有覆盖的配对（「添加覆盖」会被禁用）；若某个已保存覆盖的配对不在当前目录中，它仍会列出，标记为*不在当前目录中*，并且仍可编辑和移除。十七个输入框全为空的覆盖会作为仅 `provider`/`model` 的条目保留；如果整张表格为空，页面会为 `modelPolicies` 提交 `unset`。页面会用自己的本地化消息拒绝越界的输入框（小数 token 预算、`retainTail` 开启时达到或超过阈值的比例、同一条目里同时出现两种保留形式、`minSummaryTokens` 超过条目上限、`summaryToolResultLimits` 不满足约束、解析后的上限为零），而宿主在写入任何预设之前会重新校验全部内容，因此被接受的表格不会在运行时中断 `compaction-basic` 自身的加载。

如果部署未暴露模型目录，页面会说明这一点（并区分「不可用」与「读取失败」），同时任何已保存的覆盖仍然有效；页面的其余部分不受影响。

编辑任意字段并选择**保存**。页面会先在本地校验草稿（越界的比例、`retainTail` 开启时达到或超过阈值的保留尾部、同时出现两种保留形式、`minSummaryTokens` 超过解析后的上限、`summaryToolResultLimits` 不满足约束、越界的按模型输入框，或小数的计数，都会被本地化消息拒绝，且不调用宿主），然后以**每个选项一个 op** 的形式，用页面最后读到的 revision 作为**一次原子写入**提交。**每个空白字段**都会作为 `unset` op 提交，使调优器不再写入该键；存储的顶层过期键（`retainAs`、`quotePosition`、`compactionRetries`）也会在同一次写入中得到 `unset` op，`modelPolicies` 中的已知过期键会被剥离——见*可选字段与保留策略的互斥关系*。**保存**在没有任何改动且没有过期键需要清理时、写入进行中时，以及部署报告该命名空间只读时保持禁用。保存成功**不会显示单独的确认行**——保存按钮下方的需要重启提示就是保存后的消息。已挂载的预设会在下一轮应用时实时跟随——见*保存与重载语义*。宿主的拒绝会显示本地化警告，字段会按宿主下一次报告的内容重新填充。如果部署不提供 `compaction-tuner` 命名空间，页面会说明这一点并禁用字段，而不是假装写入。

### 可选字段、保留策略互斥与 `retainTail`

每个字段都是显式覆盖：空白表示「从每个子项中移除该受管键」。`retainRatio` 与 `retainTokens` 在上游是**互斥的**（`config.ts:420-422`）：同时设置二者是加载期错误，无论 `retainTail` 是否开启。调优器把它表达为「恰好一个可以持有值」：

- **两个字段都不持有值**——两个键都从子项移除，上游使用 ratio 形式的代码默认值（`DEFAULT_RETAIN_RATIO` `config.ts:31`、`resolveRetention` `config.ts:314-321`）；页面提交 `unset retainRatio` 和 `unset retainTokens`。
- **ratio 字段持有值**——调优处于 ratio 形式；`retainTokens` 被移除。
- **token 字段持有值**——调优处于 token 形式；`retainRatio` 被移除。

新增的 `retainTail` 键选择压缩如何保留最近的上下文。默认是 `false`，此时检查点把最近的对话和工具调用作为文本记录，并**忽略** `retainRatio`/`retainTokens`；新增的 `quoteRatio`/`quoteTokens`/`quoteBeforeSummary`/`includeFailedToolCalls` 控制这段引用。设为 `retainTail: true` 则把最新消息原文保留在检查点之后，不再引用对话，并让保留对生效；只有此时 `retainRatio` 才必须低于 `thresholdRatio`（上游仅在 `retainTail` 生效时检查，`validateRatioRetention` `config.ts:324-335`）。页面同样如此：勾选 `retainTail` 时拒绝达到或超过阈值的比例，未勾选时则接受。

`headroomTokens`、`maxTokens` 与 `minSummaryTokens` 留空时，对应键会被移除，由上游解析：`headroomTokens` 默认 `32768`；`maxTokens` 遵循 `config.maxTokens ?? config.headroomTokens ?? 65536`（`config.ts:110`）；`minSummaryTokens` 由上游推导 `min(16384, 解析后的 maxTokens)`（`resolveMinSummaryTokens` `config.ts:352-360`），显式值不得超过其作用域解析后的 `maxTokens`（顶层或每个按模型条目），调优器对两个作用域都会校验。空白字段**必须**写成 `unset`，而调优器的 `Config` 中**没有任何字段**带有具体 schema 默认值：物化出的 `retainRatio` 会与显式 `retainTokens` 并存而使互斥关系无法被检测，物化出的顶层 `minSummaryTokens` 会被上限更小的按模型条目继承，物化出的 `headroomTokens` 会抹掉区分「已配置余量」与「默认余量」的信息，从而改变未设置 `maxTokens` 的解析结果（跟随余量还是 65536）。两个容器字段（`summaryToolResultLimits` 与 `modelPolicies`）调用 `.default(undefined)` 以清除 schemastery 自动生成的空容器默认值。离线套件断言所有十九个字段都不带具体默认值，并且解析稀疏行不会物化任何值。

当调优器设置 `retainRatio` 时，一个自己声明了 `retainTokens` 的预设会被迁移到 ratio 形式（反之亦然）；当调优器两个都留空时，两个键都会从子项移除，由上游的 ratio 默认值生效。`tunedChildConfig()` 会删除调优未设置的每个受管键，并删除已知过期键（`retainAs`、`quotePosition`、`compactionRetries`）——这就是删除规则。

**`summaryToolResultLimits` 是显式对象。** 存储的部分值只投影它提供的成员；缺失成员不会被写入，由上游默认值（`DEFAULT_SUMMARY_TOOL_RESULT_LIMITS` `config.ts:40`、`mergeToolResultLimits` `config.ts:497-503`）解析。空白字段会移除整个键。校验仍会把提供的成员合并到上游默认值之上来检查约束（`assertToolResultLimitsFit` `config.ts:487-495`）：39 字符的裁剪标记（`PRUNE_MARKER_CHARS` `config.ts:49`）计入 `thresholdChars`，因此 `headChars + 39 + tailChars <= thresholdChars`。页面用三个独立输入框暴露这三个数，宿主对顶层和每个 `modelPolicies` 条目重新校验合并后的约束。未知子键会被拒绝（此处调优器刻意比上游更严，上游会忽略它们）。

**`modelPolicies` 是另一个可选字段，空表示不受管。** 当调优器自己的表格为空（默认情况）时，投影会完全省略该键：每个已挂载项都保留自己的按模型覆盖（其条目中的已知过期键仍会被剥离），`sameTune()` 在没有过期键时会把该键视为相等，因此因该规则产生的跳过不会与「已经调优一致」混淆。输入非空表格会用它替换每个已挂载项的表格，并剥离条目中的已知过期键；只包含 `provider`/`model` 的条目会保留。刻意**不**提供显式的「清空每个预设的表格」——空表格已经表示「没有意见」，再增加第二种空含义会造成歧义。因此，移除页面上最后一张覆盖卡片会回到默认的「没有意见」状态，而不是「清空预设」。每个条目接受 `provider`、`model` 与上述十七个策略键；已知过期键（`retainAs`、`quotePosition`、`compactionRetries`）会在存储数据中被容忍并剥离，任何其他未知键都会被拒绝。

后台 token 预算在每一层都按安全整数范围校验（`Number.isSafeInteger`），这使调优器**比上游更窄**：`compaction-basic` 接受 `1e21` 并在其上静默丢失精度，而调优器拒绝任何大于 `9007199254740991` 的值以及任何非十进制输入（这里的 `0x10` 不是 `16`）。这是对静默数据损坏的刻意拒绝；见限制。

### `maxTokens` 如何推导，以及由哪一处余量决定

调优器**不推导也不物化** `maxTokens`。它只在字段有存储值时写入 `maxTokens`，否则从子项移除该键；上游随后根据子项自身的 config 解析 `config.maxTokens ?? config.headroomTokens ?? 65536`（`config.ts:110`，最后回退到 `DEFAULT_SUMMARY_TOKENS` 65536）。具体后果是：

- 全新安装时 `headroomTokens` 与 `maxTokens` 都留空，因此两个键都从子项移除；上游把上限解析为 `65536`（默认余量 32768 不是已配置余量，不会成为上限）；
- 当调优器行设置了余量（任意值，包括 `32768`）时，未设置的 `maxTokens` 跟随该已配置余量，因此调优器 `headroomTokens: 40000` 下上限解析为 `40000`；
- 显式设置的调优器 `maxTokens` 优先于两者；
- 调优器不会读取子项的余量。子项自己的 `headroomTokens` 会被移除（调优器留空时）或由调优器值覆盖。这是有文档记录的显式覆盖规则，而非意外。
`minSummaryTokens` 只在调优显式设置时才导出；未设置时该键会从子项中删除，让上游按作用域自行推导（以及按模型条目更小的上限）决定。显式的调优值若超过某个按模型条目的解析上限，会在应用前被拒绝。

**保存后，已挂载的预设会立即更新。** 页面用粗体说明了这一点——*"保存会立即将调优应用到每个已挂载的预设。这些值不需要重启后端。"*（English: *"Saving applies the tune to every mounted preset immediately. A backend restart is not required for these values."*）——并仍然提供一个可选的**重启后端**快捷操作；调优变更并不需要它。见*保存与重载语义*。

## 重启操作

页面在**每一种**状态下都会渲染粗体的需要重启提示，并且当后端报告它可以重启自身时渲染一个**重启后端**操作。选择它会打开行内确认（绝不使用原生对话框）；确认会中断运行中的轮次、终端和打开的连接，一旦继任进程应答，页面会自行重新加载。如果继任进程没有在恢复预算内应答（旧监听器消失 20 s，随后继任进程 60 s），页面会提供手动的**重新加载页面**，而不是留下一个死标签页。卸载该区块会中止已经在传输途中的重启。

该操作会调用既有的已认证 Connection 通道 `/backend-restart`，它由独立的 `dsh-backend-restart` 插件拥有——因此这是一个**软运行时依赖，而非必需依赖**：不从该包导入任何内容，本插件在没有它时也能加载且页面可用；当该通道缺失、拒绝或报告 `restartable:false` 时，页面会降级为本地化的手动重启文案（"当前部署无法从此处重启自身。请自行重启 DSH 以应用已保存的值。"）。按错误码的拒绝（`busy`、`unsupported`、`spawn-failed`、其他任何情况）会显示为本地化文案；通道返回的诊断信息 `message` 永远不会被渲染。**传输层拒绝**会被当作可能正在重启，因为后端可能在回复到达之前就退出——`dsh-backend-restart/CONTRACT.md` 为其自身客户端设定的也是同一条规则。

完整的客户端契约冻结在 [CONTRACT.md](CONTRACT.md) 中。

## 初始值

该插件包的挂载补丁**不写入任何种子值**：它在插入调优器行时不带 `config`，页面只显示已存储的覆盖值。上游 `compaction-basic` 的代码默认值（`DEFAULT_THRESHOLD_RATIO` `config.ts:22`、`DEFAULT_HEADROOM_TOKENS` `config.ts:25`、`DEFAULT_SUMMARY_TOKENS` `config.ts:28`、`DEFAULT_RETAIN_RATIO` `config.ts:31`、`DEFAULT_QUOTE_RATIO` `config.ts:34`、`DEFAULT_QUOTE_TOKENS` `config.ts:37`、`DEFAULT_MIN_SUMMARY_TOKENS` `config.ts:39`、`DEFAULT_SUMMARY_TOOL_RESULT_LIMITS` `config.ts:40`）在 `index.js` `OPTION_SPECS` 中记录一次，并在上方的*使用*表格中连同范围一起说明。它们只是元数据：调优器绝不会代替用户写入。空白字段会从每个子项移除其受管键，由上游解析默认值。

全新安装时每个字段都为空，因此首轮处理会移除预设子项声明的十九个键中的任意一个；一个都不声明的子项会被跳过。页面把所有字段留空，并在适用处把上游默认值显示为占位符（`0.9`、`32768`、`65536` 或已设置的余量、`min(16384, 解析后的 maxTokens)` 等）。调优器行和子项中都不会物化任何值。

它们从来不是从某个随附预设补丁搬运来的。本文件早先的修订曾声称 `packages/bundle/web-app/presets/standard.patch.yml` 提交了这些数字；那是错误的。标准预设声明其 `compaction-basic` 子项时**没有**自带任何 config（`compaction-basic` `standard.patch.yml:83-84`），而对检出的所有 `*.yml`/`*.yaml` 做 grep，都找不到任何设置 **compaction-basic** 选项的预设或插件包行——只有 `snapshots/` 下的快照 fixture 设置了它们。（兄弟修剪器的 `thresholdChars` / `headChars` / `tailChars` **确实**由随附预设设置，例如 `tailChars` `standard.patch.yml:90-92`；本调优器不碰那个插件。）

这一后果是一个真实的行为陈述，而不是形式上的说明：`projectedTune()` 只导出**显式设置的键**（空调优导出 `{}`），`tunedChildConfig()` 会移除调优未设置的每个受管键（不受管的 `modelPolicies` 表除外）以及已知过期键，然后合并显式值。`sameTune()` 要求每个已设置键匹配，且每个未设置的受管键（不受管的 `modelPolicies` 除外）**不存在**于子项中，并要求已知过期键不存在；全部满足的项会被**跳过且不更新**。一个声明了调优器留空的受管键的项属于未调优一致，该键会被移除，由上游默认值生效；见*安装行为变更*。

比较是**显式投影比较**：`sameTune()` 要求每个已设置键匹配，且每个未设置的受管键（不受管的 `modelPolicies` 除外）不存在，并要求已知过期键不存在；只有全部满足时一轮处理才会不写入。只要有一处不同，`tunedChildConfig()` 就会先移除每个未设置的受管键和已知过期键，再合并显式值，因此一个只有一处过期键的子项会更新一次以删除它，然后被跳过。

页面说明了这条规则：每个字段都在描述旁显示其上游代码默认值；空白字段会移除该受管键，因此上游默认值会生效，已存储的值显示在字段中。带具体上游默认值的空白数字或字符串字段会把生效值显示为占位符（`0.9`、`0.16`、`32768`、`65536` 或已设置的余量、`min(16384, 解析后的 maxTokens)` 等），而布尔字段渲染为未勾选，复合字段初始为空。每个布尔字段以及每个按模型布尔输入框都提供一个**默认**操作，可将其清除回未设置状态，因此显式的 `true` 或 `false` 无需使用全局重置即可回到上游默认值。`Config` 中没有任何字段带有具体 schema 默认值——以便保留策略的互斥关系和余量/上限的解析关系仍能表达「未设置」。

**已知过期键自动清理，有效值不迁移。** 安装过本插件包早期版本的 profile 可能存储 `retainAs`、`quotePosition`、`compactionRetries`（顶层或 `modelPolicies` 内）。这三个已知过期键会从每个已发现的已调优子项和保存的调优器行中移除；显式的有效值（包括旧的 `thresholdRatio: 0.5`、`retainRatio: 0.15`、`headroomTokens: 65536` 等）会被保留：没有启发式去猜测某个存储值是旧默认值还是刻意的选择。清理机制是：`Config` 把这三个过期键声明为隐藏的 volatile 遗留字段，使 `settings.describe()` 能在原始 `user` 层看到它们、`settings.mutate()` 能接受对它们的 `unset`；`apply()` 在加载时通过 `settings.mutate()` 执行有界清理（对顶层过期键发出 `unset`，并重写不含过期条目的 `modelPolicies`，使用读到的 revision）。每个周期共三次尝试，中间有 50 ms 和 100 ms 的定时重试；行缺失、revision 冲突或写入失败会触发重试，后续 loader 处理会重新开启一个周期，设置服务出现时也会触发新周期。周期耗尽后会发出警告，并等待下一次触发或页面的保存/重置。页面的**保存**和**重置**仍是后备路径，会为 `snapshot.user` 中的顶层过期键发出 `unset`，并剥离 `modelPolicies` 中的过期键；即使字段没有变化，只要存在过期键，**保存**就会启用。已知列表之外的未知键会在子项中保留（上游仍可能拒绝）；只有已知过期集合会被移除。显式的**恢复系统默认值**操作会清除调优器已存储的选择，并从每个已挂载子项移除本插件管理的键；它不会编辑任何预设行，因此预设自己的不受管 `modelPolicies` 表会保留并仍然生效。

### 恢复系统默认值（显式的手动路径）

页面在**保存**旁边有一个次要的**恢复系统默认值**操作（启用/禁用规则与保存相同：未就绪或不可写，或写入进行中）。选择它会：

1. 用**未设置**状态替换整个草稿——十九个受管字段全部清空，按模型覆盖表也清空——并**不写入任何内容**；
2. 让用户先检查，然后**保存**会发出同样的一次原子 mutate，只是现在为**全部十九个**受管键各带一个 `unset` op，并为任何已存储的顶层过期键各带一个 `unset` op。设置层会把每个 `unset` 针对 `inherited` 层解析，并应用删除或设置继承值（`packages/settings/settings/src/index.ts:375-376`）；当得到的 config 与该继承层深度相等时，config 编辑器会从 profile 补丁中移除该行的 `config`——当只剩 `id`/`name` 时还会删除该行本身（它在 `packages/boot/config-editor/src/index.ts:232-249` 推导出的 `next`）。对于本插件包无种子值的挂载补丁，继承的 config 是 `{}`，因此重置后完全不留下显式覆盖；
3. 随后 `loader/volatile-update` 触发下一轮处理。空行上的 `projectedTune()` 为 `{}`，因此 `tunedChildConfig()` 会从每个已挂载的 `compaction-basic` 子项中移除每个受管键和已知过期键，然后上游代码默认值生效。profile 补丁的预设行不受影响：行为变为默认值，文件未被编辑。

**生效点。** 调优器的 volatile 提交会触发 `loader/volatile-update`，下一轮应用会调用每个已挂载项的 `Entry.update()`，因此重置立即生效，无需重启。HMR 只监视 profile 补丁、home 补丁和 profile 的 `package.json`（`packages/boot/hmr/src/index.ts:384-385,406-407`），因此插件包代码的改动仍需要重组。

**先备份。** profile 补丁不在版本控制之下，也没有自动备份，而重置从 UI 上不可逆：请在按下它之前复制 `~/.dsh/profiles/<profile>/cordis.patch.yml`。该操作刻意保持显式且手动；自动清理仅限于三个已知过期键，不会猜测有效存储值是旧种子值还是刻意的选择。

其他随附预设（`standard`、`chat`、`ptc`、`minimal`、`cordis`）不提交任何压缩配置，因此它们的 `compaction-basic` 子项不声明任何受管键，首轮处理会跳过它们。这正是本插件的要点——所有预设共用一份调优。一个确实声明了受管键的预设 profile 会被全新空白调优改变：该键会被移除，由上游默认值生效。

## 适用范围

- 每个**已挂载**的 `@deepseek-ai/dsh-compaction-basic` 项，包括 Host 中的、profile Loader 中的以及每个预设组合的内存 Loader 树中的项。调优器按插件名匹配，绝不按硬编码的预设 id 或行 id 匹配。
- 它只把值应用到已有项，**绝不向预设插入行**。没有 `compaction-basic` 子项的预设不在适用范围内：它没有目标。
- 它不是逐预设的旋钮，不是对任何其他 profile 的改动，也不是全局设置。

隔离启动运行端到端地确认了发现过程：在早先版本的一次启动中，调优器通过 `loader/entry-init` 看到五个 `compaction-basic` 项（全部五个随附预设），在内存中更新了每一个，并保持 profile 补丁逐字节不变。

## 保存与重载语义

**保存持久化调优器行；已挂载项实时跟随。** 插件详情页的保存写入调优器自己的行（`ok:true`、`applies:"live"`、`autoGenerate:false`），其 volatile 提交在调优器 fiber 上触发 `loader/volatile-update`。下一轮应用读取当前行配置、计算投影，并对每个已挂载目标调用 `Entry.update()`。profile 补丁只增加或修改调优器行；不会写入任何预设行。

`Entry.update()` 是配置更新而不是 volatile 原地提交：`compaction-basic` 的选项是普通字段，因此加载器会销毁并重新创建该插件实例。这正是策略变更所需的粒度；旧实例上正在进行的压缩不会被迁移，下一次请求使用新值。没有变化的保存会被 `sameTune` 跳过，不会重新挂载。

**触发点。** 应用由以下事件调度：调优器行自己的 `loader/volatile-update`、作为重组兜底的 `app-boot/config-reload`，以及每个新挂载 `compaction-basic` 项的 `loader/entry-init`。预设组合位于内存中的 `PresetTree`，插件无法从 profile Loader 枚举，因此 `loader/entry-init` 是发现它们的路径。fiber 仍处于 PENDING/LOADING 的项会按有界的 `APPLY_BACKOFF` 重试，避免启动竞态把某个预设留在旧策略上。

**过期键也会在激活前清理。** 一个 `loader/entry-init` 项的原始 config 若仍带有已知过期键，会在延后的发现微任务中、其 fiber 尚不存在时剥离该键，从而避免上游校验在调优器应用前失败。已有 fiber 的 PENDING/LOADING 项也会获得同样的原始 config 清理，且不会强制调用 `init()`；该清理通过真实 Fiber 的直写 `rawConfig` 访问器完成，而不是在 Loader 包装对象上创建遮蔽属性，因此激活读到的是清理后的值。若 LOADING 激活在清理前已经读取了过期 config 并因此失败，下一轮处理仍会尝试修复该项。已发现的 FAILED 项若 config 仍带过期键，会通过 `Entry.update({ config }, false)` 在内存中修复：清理后的 config 先由 `fiber.resolveConfig()` 校验，加载器的更新会重启失败的 fiber；只有 fiber 变为 ACTIVE 时该轮处理才报告 `changed`。没有过期键的 FAILED 项、被目标 schema 拒绝的修复，或未达到 ACTIVE 的修复都会被警告并保持原样。从未被发现的项（例如在本插件之前挂载且之后未重新挂载的预设树）不会被修复。

**过期的根级或 profile 层行会在更新时被清理。** `loader/patch-context` 会在 `Entry.update()` 激活 `compaction-basic` 项之前，从其原始 config 中剥离已知过期键。因此，profile reconcile 重新应用一个过期的根级或 profile 层行时，不会因这些键失败并拒绝调优器自己的保存行清理写入；子项会以清理后的配置激活，调优器行也能提交。调优器仍然只写自己的行：已保存的根级/profile 层行本身保留过期键，其子项会在每次激活/更新时再次被清理。

**代际。** 新的预设代际会挂载新项并为每个项触发 `loader/entry-init`，调优器随即应用当前调优；已退役代际的项会从目标集合中移除（加载器组不再列出它们），因此已销毁的挂载不会被更新。

**直接编辑预设。** 调优器在每次触发时应用自己的调优；在插件安装期间，直接编辑预设行的 `compaction-basic` config 不是受支持的覆盖方式。调优器设置的键以调优器值为准；调优器留空的键会从子项移除，因此对它的直接预设编辑也会被移除。要回到预设声明的值，请卸载插件或使用调优器页面。

## 维护成本

调优器不再重述预设行，因此上游对预设的修改不会被副本遮蔽。剩余成本是有意为之：它依赖加载器公开的 `Entry.update()` 和用于发现预设组合的 `loader/entry-init`，并且一次调优变更会重新挂载每个 `compaction-basic` 实例（其策略字段是普通字段，不是 volatile）。如果未来的宿主不再提供这两个接缝，就需要新的内存更新路径；编译期契约见 CONTRACT.md。

## 校验

```sh
DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node dsh-compaction-tuner/verify.mjs
```

从本仓库根目录运行（或在插件目录内导出同一变量后运行）。套件是封闭的——`node:assert/strict`、假的 Context 替身、无网络、无服务器——并通过 `$DSH_HARNESS_CHECKOUT` 解析**真实的** schemastery，因此必须设置该变量，否则 schema 检查无法运行。其中一项回归检查还会导入检出中已构建的 vendor Cordis/Loader 库以驱动真实 Loader；若检出缺少这些已构建文件，该检查会直接失败。

**实测运行——通过，而且仍是回归门禁。** 在显式覆盖与过期键清理之后，上面的命令打印 `99 passed, 0 failed, 0 skipped (99 checks)` 并以 `0` 退出。套件覆盖：manifest；两侧漂移防护；选项表、`DEFAULT_TUNE` 与无具体 schema 默认值对真实 schemastery 的校验；隐藏的 volatile 遗留字段与完整的 `tuneProblem()` 跨字段、安全整数规则；仅显式的 `projectedTune()`（空调优导出 `{}`）、`tunedChildConfig()` 移除每个未设置受管键和每个过期键同时保留显式值与不受管键、`summaryToolResultLimits` 约束、条件化的 `retainTail` 规则、恰好一种保留形式、只含 provider/model 的条目保留以及嵌套过期键剥离；内存宿主机制（`applyToEntry()` 的 changed/skipped/dropped/pending 结果、目标 schema 拒绝、禁用与移除目标、空与非空 `modelPolicies`、只有过期键的子项更新一次、FAILED 过期子项经 `Entry.update()` 修复、无过期键的 FAILED 子项保持不动、被拒绝/更新失败/未激活的修复报告失败，以及 PENDING/LOADING 原始 config 清理，包括清理后的 LOADING 失败修复）；`apply()` 通过初始扫描和 `loader/entry-init`（包括激活前剥离过期键）发现目标、reconcile 风格的 `loader/patch-context` 更新在激活前被清理、通过 `loader/volatile-update` 处理实时保存、代际替换、有界 `APPLY_BACKOFF` 重试、销毁，以及一项确认除调优器行自身的有界过期键清理外不读取任何配置编辑器、不写 profile 的检查；保存行的自动清理（unset 顶层过期键、清理 `modelPolicies`、干净行不写入、行缺失定时重试与有界耗尽、后续处理重新开启、使用新 revision 的冲突重试与嵌套表、重复写入失败耗尽、设置服务延迟出现，以及清理触发处理时不产生写入循环）；清空行后从子项移除每个受管键；客户端从原始 `snapshot.user` 播种、字段、文案对等、本地拒绝、精确的 `set`/`unset` op 组合、过期键的保存/重置清理、占位符，以及顶层与按模型布尔字段的**默认**操作把显式 true/false 清除回未设置；从检出加载的真实 Loader 激活被清理的过期子项、修复先前 FAILED 的子项、清理真实包装对象上的 PENDING 子项，并处理 reconcile 风格的过期更新；重启操作的基于替身的契约；以及 README/CONTRACT 的引文与选项表门禁。

`verify.mjs` 不启动真实 Host，也不启动浏览器，因此一次绿色运行本身并不证明真实的 `Entry.update()` 路径。真实证据记录在*保存与重载语义*中：一次真实的上游版本 headless 启动在内存中把调优应用到五个预设项，并保持 profile 补丁逐字节不变。

## 文件

| 文件 | 作用 |
| --- | --- |
| `index.js` | 宿主侧：`OPTION_SPECS` 一次性声明全部十九个选项（键、类型、代码默认值、允许范围、schemastery 字段）；拥有这些选项，找到每个已挂载的 `compaction-basic` 项，只在内存中应用显式设置的值，移除未设置的受管键和已知过期键，并清理本插件保存的行。 |
| `client.js` | 浏览器侧：**压缩调优**详情页、每个选项一个控件、其单次原子保存，以及粗体的需要重启提示和**重启后端**操作（对 `dsh-backend-restart` 的软依赖）。 |
| `cordis.patch.yml` | 插件包补丁，以**不写入种子值**的方式插入调优器行：所有字段初始为空，因此每个受管键都会从子项移除，上游默认值生效。 |
| `locale/en.json`, `locale/zh.json` | 供插件管理器与设置清单使用的插件显示元数据。 |
| `package.json` | 插件包 manifest（`dsh.bundle.patch`、带 `connection` 与模型目录注入的 `dsh.client`、`exports`、`files`）。 |
| `verify.mjs` | 针对 manifest、两侧、选项表、仅显式投影、过期键清理、内存应用机制与重启契约的封闭式自检。 |
| `CONTRACT.md` | 冻结的接口：标识、字段、持久化、调优规则、限制。 |

## 限制

- **仅在插件安装期间存在于内存。** 调优不会写入预设行；预设行保留自己声明的值，卸载插件后下一次启动即恢复。安装期间，显式的调优值优先于预设声明的值；空白的调优字段会从子项移除该受管键（因此预设自己声明的该键值也会被移除）。在旧修订下已存储投影预设值的 profile 仍会在补丁中保留它们；安装期间它们不起作用，卸载后会重新出现。
- **调优器行会在加载时自动清理。** 当存储的行带有已知过期键（`retainAs`、`quotePosition`、`compactionRetries`）时，`apply()` 会通过 `settings.mutate()` 对 profile 补丁中调优器自己的行执行有界写入（unset 顶层过期键，并重写不含嵌套过期键的 `modelPolicies`，使用读到的 revision）。每个周期共三次尝试，中间有 50 ms 和 100 ms 的定时重试；行缺失、revision 冲突或写入失败会重试，后续 loader 处理会重新开启一个周期，设置服务出现时也会触发新周期。周期耗尽后会发出警告，并等待下一次触发或页面的保存/重置后备路径。持续只读的命名空间同样最终交给保存/重置。只有这三个已知键会被移除；未知的非过期键会保留，上游仍可能拒绝它们。
- **一次调优变更会重新挂载每个 `compaction-basic` 实例。** 其策略字段是普通字段，因此 `Entry.update()` 会销毁并重新创建引擎。旧实例上正在进行的压缩不会被迁移；下一次请求使用新策略。没有变化的保存走比较并跳过路径，不会重新挂载。
- **发现依赖 `loader/entry-init`。** 预设组合位于内存中的 `PresetTree`，插件无法从 profile Loader 枚举，因此该事件是发现接缝。如果某个预设树在本插件激活之前就已挂载，且之后没有新的挂载或调优变更，它就不会被看到；正常启动（以及五预设实测）会在预设树挂载前完成监听。
  该未被发现的预设树中的子项（包括携带过期键的 FAILED 子项）不会被本插件修复。
- **过期键子项修复受发现与目标校验限制。** 已发现的项若 fiber 仍不存在，会在激活前被清理；携带过期键的 FAILED 项只有在 `fiber.resolveConfig()` 接受清理后的 config 且 fiber 达到 ACTIVE 时，才会通过 `Entry.update()` 修复。PENDING/LOADING 清理会写入真实 Fiber 的原始 config；若 LOADING 激活已经读取过期 config 并随后失败，下一轮处理仍会尝试修复。没有过期键的 FAILED 项、仍被拒绝的 config，或未达到 ACTIVE 的修复都会被警告并保持原样；未知的非过期键仍可能让上游校验失败。
- **过期的根级或 profile 层行的已保存 config 不会被重写。** 调优器只写自己的行。`loader/patch-context` 会在每次激活或更新前清理其子项，使过期行无法拒绝 profile reconcile，但该行的过期键仍留在其插件包/profile 补丁中。
- **跨字段规则不在 schema 里。** `retainTail` 开启时的 `retainRatio < thresholdRatio`、`retainRatio` 与 `retainTokens` 的互斥、摘要配对、推导出的 `maxTokens` 与 `minSummaryTokens` 边界、`summaryToolResultLimits` 的标记约束以及 `modelPolicies` 表格规则，都无法在不破坏设置表单的情况下用 schemastery 表达，因为 `volatileForm()` 只下钻纯对象根（`packages/settings/settings/src/schema.ts:37-47`）。它们由页面在写入前执行，并由 `tuneProblem()` 在应用前执行。绕过页面的直接 `settings.mutate` 可以把不一致的元组持久化进调优器自己的行；此后调优器会拒绝把它应用到任何项，并记录原因。
- **目标 schema 的拒绝是按项处理的。** 投影后的 config 在 `Entry.update()` 之前用该项自己的 `fiber.resolveConfig()` 校验；被该项拒绝的 config 会被记录，其他项仍会收到调优。下一次调优变更会重试被拒绝的项。
- **保留形式是单一开关，不是两个独立旋钮。** 应用 `retainTokens` 会从项中删除 `retainRatio`（反之亦然），因为上游拒绝二者并存（`config.ts:420-422`）。因此，声明了自己 `retainTokens` 的项会改用 ratio 形式，除非调优器设置了 `retainTokens`；当调优器两个都留空时，两个键都会从子项移除，由上游的 ratio 默认值生效。
- **`retainTail` 决定哪一族键生效。** 默认 `retainTail: false` 时上游忽略 `retainRatio`/`retainTokens` 并引用最近对话；`retainTail: true` 时保留原文尾部并忽略 `quoteRatio`/`quoteTokens`/`quoteBeforeSummary`/`includeFailedToolCalls`。调优器仍会校验两族键的形状。
- **保留容量规则无法在回合开始前检查。** 「解析后的 `retainTokens` 必须低于目标 `thresholdTokens`」（`config.ts:267-291`）需要已路由模型的上下文窗口。
- **`minSummaryTokens` 按作用域推导并被继承。** 上游默认把它推导为 `min(16384, 解析后的 maxTokens)`，并按各作用域解析后的上限校验显式值。调优器对顶层和每个 `modelPolicies` 条目各自校验；未设置时投影省略该键，使上限更小的按模型条目仍可加载。
- **`summaryToolResultLimits` 只投影它提供的成员，未知子键会被拒绝。** 部分存储值只写入那些成员（缺失成员由上游解析）；调优器仍先把提供的成员合并到默认值之上，再校验 `headChars + 39 + tailChars <= thresholdChars`；对未知子键会拒绝而不是像上游那样忽略。上游可接受的有效预算仍会原样加载。
- **每个 `modelPolicies` 条目接受 `provider`、`model` 与十七个策略键。** 已知过期键（`retainAs`、`quotePosition`、`compactionRetries`）会在存储数据中被容忍并剥离；任何其他未知键会被页面和 `tuneProblem()` 拒绝。只含 `provider`/`model` 的条目会保留，非空表格会替换每个项的表格。
- **`modelPolicies` 为空时不受管，非空时则是整表覆盖。** 空的调优器表格意味着「没有意见」：每个项保留自己的按模型覆盖（其条目中的已知过期键仍会被剥离）。**非空**表格会替换每个项的表格。刻意无法表达「清空每个项的表格」：`[]` 已经表示「不要动它们」。
- **调优器的整数范围比上游更窄。** 页面和 `tuneProblem()` 都对每个整数字段以及推导出的 `maxTokens` 使用 `Number.isSafeInteger`，因此 `9007199254740993` 和 `1e21` 会被拒绝而不是被静默取整，并且只接受十进制文本（`0x10` 不会被当作 `16`）。`compaction-basic` 自身接受这些值并在写入 YAML/JSON 时丢失精度；此处的拒绝是刻意的。`-0` 只在值已存在时归一化为 `0`，绝不会为不存在的可选字段物化。
- **页面的预检查比宿主 schema 更粗。** 它接受 `(0, 1]` 内的任意 ratio，而 schema 要求 `0.01`–`1`、步长 `0.01`，因此不符合步长的值会由宿主以通用的拒绝文案拒绝。这一收窄是调优器自己的 schema：`compaction-basic` 自身接受 `(0, 1]` 内的任意有限 ratio（`config.ts:535-539`）。
- **直接编辑预设行会在下一次触发时被重新覆盖。** 在安装期间，调优器掌管调优；直接编辑预设的 `compaction-basic` config 不是受支持的按预设覆盖方式。调优器留空的键会被移除，因此对它的直接编辑也会被移除。
- **重启操作是可选的软依赖。** 调优变更实时生效，因此页面上的**重启后端**操作只是快捷方式，不是必需。它调用 `dsh-backend-restart` 的通道；没有该插件的部署仍会加载本插件，并显示手动文案。
- **兄弟 pruner 是建议的后续工作，不是遗漏。** `compaction-basic` 面是完整的（全部十九个键，含按模型范围与 `summaryToolResultLimits`）。`@deepseek-ai/dsh-compaction-tool-result-pruner` 是另一个插件，有自己的 `Config` 和三个选项（`thresholdChars`、`headChars`、`tailChars`，默认 `8192` / `4096` / `1024`），以及一个单字段 schema 无法表达的约束（`headChars + 39-codepoint PRUNE_MARKER + tailChars <= thresholdChars`）。已发布的预设已经设置它们（`tailChars` `standard.patch.yml:90-92`），这是第二个行族，而本调优器只匹配 `@deepseek-ai/dsh-compaction-basic`，从不读写 pruner 行。使其可调优是另一项有独立契约的变更。
- **实时验证是 headless 的。** 五预设运行使用真实的上游版本 DSH 进程，但没有浏览器：这里不声称真实 DOM 渲染、详情页条目或页面驱动的保存往返。重启操作的元素树与通道行为由封闭套件固定；真实进程重启与真实 `location.reload()` 未在活动 profile 上执行。
- **没有 `node_modules`。** 如果 `@deepseek-ai/schemastery` 无法从三个锚点中的任何一个解析，`Config` 为 `undefined`：加载器跳过校验，没有设置命名空间，页面显示不可用说明，而 `apply()` 仍会应用原始调优。

## 许可证

本仓库的插件包按 **GPL-3.0-or-later** 授权。规范的 GNU GPL v3 文本以 [LICENSE](LICENSE) 随包提供；“or later”（或其后续版本）的授权体现在 `package.json` 的 `license` 字段和本声明中，而不在未改动的许可证文本里。

Copyright (c) 2026 Luchang Jin.

本仓库不会向 npm 注册表发布任何内容：安装插件包意味着使用本地检出、本地 `npm pack` 生成的 tarball，或指向本仓库的 Git URL。
