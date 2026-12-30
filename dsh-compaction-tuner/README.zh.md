# `dsh-compaction-tuner`

[English](README.md) | 中文

这是一个 DSH 插件，它在插件自己的插件详情页上为**当前 profile 里的每一个 agent 预设**的压缩策略提供**一个**控制项。一个 profile 通常会声明多个 `@deepseek-ai/dsh-agent-preset` 行，每一行都带有自己的 `compaction-basic` 子项；本插件在自己的行里掌管**完整的十九个键的 `compaction-basic` 策略面**，把它渲染成插件详情页上的**压缩调优**页面，并在**内存中**把它应用到每一个已挂载的 `compaction-basic` 项，使所有预设运行同一份调优。当前这些值要在每个预设补丁中手工编辑，一旦漏掉某个预设，它就会停留在不同的压缩行为上。

每个选项都按需求中要求的**两项**事实来记录和渲染：

- 它的**上游代码默认值**——即没有任何设置时 `compaction-basic` 自身解析出的值（`packages/compaction/compaction-basic/src/config.ts`），页面上逐字段说明，也见下方的*使用*表格；以及
- 它的**允许范围**——即它在加载期运行的断言（`validatePolicy` `config.ts:396-451`、`assertRatio` `config.ts:535-539`），而它自己的 schema 并不携带这些范围：`Config` 声明的是**没有 `.max()`**，并把两个 ratio 节点留作裸 `z.number()`（`z.number()` `packages/compaction/compaction-basic/src/index.ts:107,110,112`）；只有 token/计数节点带 `.min(0)`/`.min(1)`（`.min(1)` `index.ts:118-119,126`）。因此 `(0, 1]` 的 ratio 边界只存在于 `assertRatio` 中，而调优器自己的 schema 带有自己的边界，其校验也镜像这些断言。

**不预先写入任何值（seedless）。** 该插件包插入调优器行时不带任何存储值，因此调优器自身的默认值**就是**上游 `compaction-basic` 的代码默认值，全新安装本身不会改动任何预设：如果某个预设的 `compaction-basic` 子项已经省略这十九个键，它本来就在按这些值运行，首轮应用会跳过它且不做更新。只有当用户在页面上编辑某个值时，调优才会改变；见下方的*初始值*与*安装行为变更*。

两侧之间共享的协议格式冻结在 [CONTRACT.md](CONTRACT.md) 中。

## 安装行为变更（安装前必读）

调优器掌管**每一个** `compaction-basic` 选项，并在内存中把它存储的调优应用到每个已挂载的
`compaction-basic` 项。全新安装时，这份调优就是上游代码默认值；任何预设只要为这**十八个**键中的任意一个声明了**不同**的值，在插件安装期间就会运行调优器的值。**不会写入** profile 的 `cordis.patch.yml`：预设行保留自己声明的值，**卸载插件后下一次启动即恢复**，无需手工编辑。（已经省略这些键的预设会被跳过：对它是空操作。在持久化模型改变之前安装的 profile 仍可能在补丁中保留旧的投影值——见*初始值*。）

| 键 | 内存中的应用对一个取值不同的预设做了什么 |
| --- | --- |
| `thresholdRatio` | 用调优器的值覆盖（全新安装时代码默认值是 `0.9`） |
| `headroomTokens` | 用调优器的值覆盖（全新安装时生效值是 `32768`，因此 `1234 → 32768`；设置的余量也会成为未设置的 `maxTokens`） |
| `retainTail` | 用调优器的值覆盖（未设置时为 `false`；选择引用形式而不是原文尾部） |
| `retainRatio` | 当调优器处于 ratio 形式时应用；过期的 `retainTokens` 从内存配置中删除 |
| `retainTokens` | 当调优器处于 token 形式时应用；过期的 `retainRatio` 从内存配置中删除 |
| `quoteRatio` | 用调优器的值覆盖（全新安装时 `0.16`） |
| `quoteTokens` | 用调优器的值覆盖（全新安装时 `32768`；`0` 表示不引用对话） |
| `quoteBeforeSummary` | 用调优器的值覆盖（未设置时为 `false`） |
| `includeFailedToolCalls` | 用调优器的值覆盖（未设置时为 `false`） |
| `summarizationProvider` | 用调优器的字符串覆盖；`''` 会清除预设的本地摘要路由（`"local" → ""`） |
| `summarizationModel` | 用调优器的字符串覆盖，作为该配对的另一半 |
| `maxTokens` | 用调优器解析出的上限覆盖（`maxTokens ?? 已设置的 headroomTokens ?? 65536`；全新安装时为 `65536`） |
| `minSummaryTokens` | 用调优器的显式值覆盖；未设置时删除该键，让上游按作用域推导 `min(16384, 解析后的 maxTokens)` |
| `maxSummaryOmissions` | 用调优器的值覆盖（全新安装时 `3`；`0` 表示从不丢弃消息） |
| `summaryToolResultLimits` | 用调优器的完整对象覆盖（默认 `2048 / 1536 / 448`） |
| `maxPressureFailures` | 用调优器的值覆盖（全新安装时 `3`） |
| `maxOverflowRetries` | 用调优器的值覆盖（未设置时为 `1`，因此预设的 `0` 会被重新启用：`0 → 1`） |
| `auto` | 用调优器的值覆盖（未设置时为 `true`，因此仅手动触发的预设会被重新启用：`false → true`） |

`modelPolicies` 是刻意的例外：**空**的调优器表格不会改动每个项自己的表格（见*可选字段与保留策略的互斥关系*与页面说明），因此只有当用户输入非空表格时，各项的按模型覆盖才会在内存中被替换。

上述具体后果都是离线套件所固定的 fixture：`auto: false → true`、`summarizationProvider: "local" → ""`、`maxOverflowRetries: 0 → 1`、`headroomTokens: 1234 → 32768`，以及项的 `retainTokens` 因改用 ratio 形式而被删除。套件还固定：项的原始 config 被修改，且不发生任何 profile 补丁写入。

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

打开**插件**，选择**压缩调优**插件并打开它的详情页。页面为每个受管选项显示一个控件，顺序如下。*接受范围*列是宿主强制执行的允许范围（或 `compaction-basic` 在加载时强制执行的范围，标记为*上游*）；*代码默认值*列是上游 `compaction-basic` 解析时的回退值。**这个代码默认值也正是本次安装所运行的值**：插件包不写入任何种子值，因此调优器存储的调优从这些默认值开始，页面会一直显示它们，直到某个值被编辑并保存。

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

每个条目都要求非空的 `provider` 和 `model`，可以携带上述十七个键中的任意一个，不得携带任何其他键，也不得重复 `provider`/`model` 配对。选择器无法添加已有覆盖的配对（「添加覆盖」会被禁用）；若某个已保存覆盖的配对不在当前目录中，它仍会列出，标记为*不在当前目录中*，并且仍可编辑和移除。十七个输入框全为空的覆盖不会产生任何改动，并会在**保存时被丢弃**；如果因此不再有任何覆盖，页面会为 `modelPolicies` 提交 `unset`。页面会用自己的本地化消息拒绝越界的输入框（小数 token 预算、`retainTail` 开启时达到或超过阈值的比例、同一条目里同时出现两种保留形式、`minSummaryTokens` 超过条目上限、`summaryToolResultLimits` 不满足约束、解析后的上限为零），而宿主在写入任何预设之前会重新校验全部内容，因此被接受的表格不会在运行时中断 `compaction-basic` 自身的加载。

如果部署未暴露模型目录，页面会说明这一点（并区分「不可用」与「读取失败」），同时任何已保存的覆盖仍然有效；页面的其余部分不受影响。

编辑任意字段并选择**保存**。页面会先在本地校验草稿（越界的比例、`retainTail` 开启时达到或超过阈值的保留尾部、同时出现两种保留形式、`minSummaryTokens` 超过解析后的上限、`summaryToolResultLimits` 不满足约束、越界的按模型输入框，或小数的计数，都会被本地化消息拒绝，且不调用宿主），然后以**每个选项一个 op** 的形式，用页面最后读到的 revision 作为**一次原子写入**提交。空白的*可选*字段（`headroomTokens`、`retainRatio`、`retainTokens`、`maxTokens`、`minSummaryTokens`）会作为 `unset` op 提交——见*可选字段与保留策略的互斥关系*。**保存**在没有任何改动时、写入进行中时，以及部署报告该命名空间只读时保持禁用。保存成功**不会显示单独的确认行**——保存按钮下方的需要重启提示就是保存后的消息。存储的值对调优器自己的命名空间是准确的，但它们**并不**保证运行中 profile 的预设行会重新调优——见*保存与重载语义*。宿主的拒绝会显示本地化警告，字段会按宿主下一次报告的内容重新填充。如果部署不提供 `compaction-tuner` 命名空间，页面会说明这一点并禁用字段，而不是假装写入。

### 可选字段、保留策略互斥与 `retainTail`

`retainRatio` 与 `retainTokens` 在上游是**互斥的**（`config.ts:420-422`）：同时设置二者是加载期错误，无论 `retainTail` 是否开启。调优器把它表达为「恰好一个可以持有值」：

- **两个字段都不持有值**——调优使用 ratio 形式的代码默认值（`DEFAULT_RETAIN_RATIO` `config.ts:31`、`resolveRetention` `config.ts:314-321`），页面提交 `unset retainRatio` 和 `unset retainTokens`。
- **ratio 字段持有值**——调优处于 ratio 形式；`retainTokens` 未设置。
- **token 字段持有值**——调优处于 token 形式；`retainRatio` 未设置。

新增的 `retainTail` 键选择压缩如何保留最近的上下文。默认是 `false`，此时检查点把最近的对话和工具调用作为文本记录，并**忽略** `retainRatio`/`retainTokens`；新增的 `quoteRatio`/`quoteTokens`/`quoteBeforeSummary`/`includeFailedToolCalls` 控制这段引用。设为 `retainTail: true` 则把最新消息原文保留在检查点之后，不再引用对话，并让保留对生效；只有此时 `retainRatio` 才必须低于 `thresholdRatio`（上游仅在 `retainTail` 生效时检查，`validateRatioRetention` `config.ts:324-335`）。页面同样如此：勾选 `retainTail` 时拒绝达到或超过阈值的比例，未勾选时则接受。

`headroomTokens`、`maxTokens` 与 `minSummaryTokens` 是可选字段。`headroomTokens` 留空运行上游默认值 `32768`。`maxTokens` 留空时，如果设置了 `headroomTokens` 就跟随它，否则解析为 `65536`——正是上游的 `config.maxTokens ?? config.headroomTokens ?? 65536`（`config.ts:110`）。`minSummaryTokens` 留空表示「省略该键，让上游推导 `min(16384, 解析后的 maxTokens)`」（`resolveMinSummaryTokens` `config.ts:352-360`）；显式值不得超过其作用域解析后的 `maxTokens`（顶层或每个按模型条目），调优器对两个作用域都会校验。因此空白的可选字段**必须**写成 `unset`，而调优器自己的 `Config` 刻意不给 `retainRatio`、`retainTokens`、`headroomTokens`、`maxTokens`、`minSummaryTokens` 任何 schemastery `.default()`：物化出的 `retainRatio` 与显式的 `retainTokens` 并存会让互斥关系无法被检测，物化出的顶层 `minSummaryTokens` 会被上限更小的按模型条目继承，而物化出的 `headroomTokens` 会抹掉区分「已配置余量」与「默认余量」的信息，从而改变未设置 `maxTokens` 的解析结果（跟随余量还是 65536）。维护者若给这五者任一添加 `.default()`，就会静默破坏这条规则——离线套件会断言其不存在。

由于调优器只投影一种保留形式，一个自己声明了 `retainTokens` 的预设会被迁移到 ratio 形式（反之亦然），除非调优器自己的字段选择了另一种形式。`tunedChildConfig()` 还会在调优未设置 `minSummaryTokens` 时删除过期的该键，并删除上游现在拒绝的过期键。这就是投影会做的全部删除。

**`summaryToolResultLimits` 是受管对象，不是可选字段。** 调优器投影完整的 `{thresholdChars, headChars, tailChars}` 对象，在检查约束前先把存储的部分值合并到上游默认值之上（`DEFAULT_SUMMARY_TOOL_RESULT_LIMITS` `config.ts:40`、`mergeToolResultLimits` `config.ts:497-503`）：39 字符的裁剪标记（`PRUNE_MARKER_CHARS` `config.ts:49`）计入 `thresholdChars`，因此 `headChars + 39 + tailChars <= thresholdChars`（`assertToolResultLimitsFit` `config.ts:487-495`）。页面用三个独立输入框暴露这三个数，宿主对顶层和每个 `modelPolicies` 条目重新校验合并后的约束。未知子键会被拒绝（此处调优器刻意比上游更严，上游会忽略它们）。

**`modelPolicies` 是另一个可选字段，空表示不受管。** 当调优器自己的表格为空（默认情况）时，投影会完全省略该键：每个已挂载项都保留自己的按模型覆盖，`sameTune()` 会把该键视为相等，因此因该规则产生的跳过不会与「已经调优一致」混淆。输入非空表格会用它替换每个已挂载项的表格。刻意**不**提供显式的「清空每个预设的表格」——空表格已经表示「没有意见」，再增加第二种空含义会造成歧义。因此，移除页面上最后一张覆盖卡片会回到默认的「没有意见」状态，而不是「清空预设」。每个条目恰好接受 `provider`、`model` 与上述十七个策略键；未知键（包括上游已移除的键）都会被拒绝。

后台 token 预算在每一层都按安全整数范围校验（`Number.isSafeInteger`），这使调优器**比上游更窄**：`compaction-basic` 接受 `1e21` 并在其上静默丢失精度，而调优器拒绝任何大于 `9007199254740991` 的值以及任何非十进制输入（这里的 `0x10` 不是 `16`）。这是对静默数据损坏的刻意拒绝；见限制。

### `maxTokens` 如何推导，以及由哪一处余量决定

`maxTokens` 按**调优器行**的 `maxTokens ?? config.headroomTokens ?? 65536` 解析——这是上游自己的解析顺序（`config.maxTokens ?? config.headroomTokens` `config.ts:110`，最后回退到 `DEFAULT_SUMMARY_TOKENS` 65536），但作用于调优器的值，而不是预设的值。具体后果是：

- 全新安装不设置调优器自己的 `headroomTokens`，因此调优器投影上游生效的 `headroomTokens: 32768` **以及** `maxTokens: 65536`；它不能把这个物化出的 32768 当作已配置余量来推导上限，否则上游会读到「已配置」余量并把上限解析为 32768；
- 当调优器行设置了余量（任意值，包括 `32768`）时，未设置的 `maxTokens` 跟随该已配置余量，因此调优器 `headroomTokens: 40000` 会投影 `maxTokens: 40000`；
- 显式设置的调优器 `maxTokens` 优先于两者；
- 调优器在推导上限时不会读取子项的余量。一个 `headroomTokens: 1800` 的子项在全新调优下会被投影为 `headroomTokens: 32768` 与 `maxTokens: 65536`；在调优器 `headroomTokens: 40000` 下则为 `maxTokens: 40000`。这是有文档记录的投影规则，而非意外；改变它就等于改变「所有预设共用一份调优」的含义。
`minSummaryTokens` 只在调优显式设置时才导出；未设置时该键会从子项中删除，让上游按作用域自行推导（以及按模型条目更小的上限）决定。显式的调优值若超过某个按模型条目的解析上限，会在应用前被拒绝。

**保存后，已挂载的预设会立即更新。** 页面用粗体说明了这一点——*"保存会立即将调优应用到每个已挂载的预设。这些值不需要重启后端。"*（English: *"Saving applies the tune to every mounted preset immediately. A backend restart is not required for these values."*）——并仍然提供一个可选的**重启后端**快捷操作；调优变更并不需要它。见*保存与重载语义*。

## 重启操作

页面在**每一种**状态下都会渲染粗体的需要重启提示，并且当后端报告它可以重启自身时渲染一个**重启后端**操作。选择它会打开行内确认（绝不使用原生对话框）；确认会中断运行中的轮次、终端和打开的连接，一旦继任进程应答，页面会自行重新加载。如果继任进程没有在恢复预算内应答（旧监听器消失 20 s，随后继任进程 60 s），页面会提供手动的**重新加载页面**，而不是留下一个死标签页。卸载该区块会中止已经在传输途中的重启。

该操作会调用既有的已认证 Connection 通道 `/backend-restart`，它由独立的 `dsh-backend-restart` 插件拥有——因此这是一个**软运行时依赖，而非必需依赖**：不从该包导入任何内容，本插件在没有它时也能加载且页面可用；当该通道缺失、拒绝或报告 `restartable:false` 时，页面会降级为本地化的手动重启文案（"当前部署无法从此处重启自身。请自行重启 DSH 以应用已保存的值。"）。按错误码的拒绝（`busy`、`unsupported`、`spawn-failed`、其他任何情况）会显示为本地化文案；通道返回的诊断信息 `message` 永远不会被渲染。**传输层拒绝**会被当作可能正在重启，因为后端可能在回复到达之前就退出——`dsh-backend-restart/CONTRACT.md` 为其自身客户端设定的也是同一条规则。

完整的客户端契约冻结在 [CONTRACT.md](CONTRACT.md) 中。

## 初始值

该插件包的挂载补丁**不写入任何种子值**：它在插入调优器行时不带 `config`，因此调优器自身的默认值就是上游 `compaction-basic` 的代码默认值（`DEFAULT_THRESHOLD_RATIO` `config.ts:22`、`DEFAULT_HEADROOM_TOKENS` `config.ts:25`、`DEFAULT_SUMMARY_TOKENS` `config.ts:28`、`DEFAULT_RETAIN_RATIO` `config.ts:31`、`DEFAULT_QUOTE_RATIO` `config.ts:34`、`DEFAULT_QUOTE_TOKENS` `config.ts:37`、`DEFAULT_MIN_SUMMARY_TOKENS` `config.ts:39`、`DEFAULT_SUMMARY_TOOL_RESULT_LIMITS` `config.ts:40`），这些值在 `index.js` `OPTION_SPECS` 中记录一次，并在上方的*使用*表格中连同范围一起说明。移除种子值是刻意的改动：需求是使用系统默认值，而不是安装时的选择。

全新安装的生效值是 `thresholdRatio 0.9`、`headroomTokens 32768` 与 `maxTokens 65536`（没有配置余量时，默认余量不会成为上限）。调优器行本身不存储 `headroomTokens`；页面把它留空并以 `32768` 作为占位符显示；`maxTokens` 也留空并显示生效值（`65536`，或用户设置的余量，或显式上限），而空白的 `minSummaryTokens` 显示推导出的 `min(16384, 解析后的 maxTokens)`。投影会把 `headroomTokens: 32768` 与 `maxTokens: 65536` 物化到预设中，使生效值与上游默认值一致。

它们从来不是从某个随附预设补丁搬运来的。本文件早先的修订曾声称 `packages/bundle/web-app/presets/standard.patch.yml` 提交了这些数字；那是错误的。标准预设声明其 `compaction-basic` 子项时**没有**自带任何 config（`compaction-basic` `standard.patch.yml:83-84`），而对检出的所有 `*.yml`/`*.yaml` 做 grep，都找不到任何设置 **compaction-basic** 选项的预设或插件包行——只有 `snapshots/` 下的快照 fixture 设置了它们。（兄弟修剪器的 `thresholdChars` / `headChars` / `tailChars` **确实**由随附预设设置，例如 `tailChars` `standard.patch.yml:90-92`；本调优器不碰那个插件。）

这一后果是一个真实的行为陈述，而不是形式上的说明：因为应用会读取该行的实时值，并把它们投影到每个已挂载的 `compaction-basic` 项，所以一个不声明这些键中任何一个的项本来就已调优一致，并会**被跳过且不更新**。而一个为十八个始终受管的键中的某个键声明了不同值的项，会在内存中被覆盖为调优器的值（全新安装时即代码默认值）；见*安装行为变更*。

比较是**整体投影比较，而非逐键比较**：`sameTune()` 比较调优所管理的每一个键，只有当它们全部已经匹配时，一轮处理才会不写入。只要有任意一个不同，`tunedChildConfig()` 就会写入整个投影集合——包括值已经等于默认值的键——因此一个只有一处过期键的预设会让十八个键全部被重写（其余键写入相同的值）。

页面说明了这条规则：每个字段都在描述旁显示其上游代码默认值，字段上方的说明指出插件包不写入种子值，因此这些默认值就是全新安装所运行的值，直到某个值被编辑。`retainRatio`、`retainTokens`、`headroomTokens`、`maxTokens` 与 `minSummaryTokens` **不带** schema 默认值——以便保留策略的互斥关系和余量/上限的解析关系仍能表达「未设置」——它们的空输入会把生效值显示为占位符（`0.16`、`32768`、`65536` 或已设置的余量、`min(16384, 解析后的 maxTokens)`）。

**没有自动迁移。** 安装过本插件包早期版本的 profile 会在自己的 `cordis.patch.yml`（或 `--patch` 覆盖层）中存储 `thresholdRatio: 0.5`、`retainRatio: 0.15`，而已经投影过的预设子项会持有这些值。移除种子值不会重写任何一方：存储的行保留其值，调优器也继续投影它们，因此这样的 profile 只有在用户清除它时才会迁移到系统默认值——卸载也不会回退已写入的 profile 补丁，并且启动时不会运行任何东西。

### 恢复系统默认值（显式的手动路径）

页面在**保存**旁边有一个次要的**恢复系统默认值**操作（启用/禁用规则与保存相同：未就绪或不可写，或写入进行中）。选择它会：

1. 用**未设置**状态替换整个草稿——十九个受管字段全部清空，按模型覆盖表也清空——并**不写入任何内容**；
2. 让用户先检查，然后**保存**会发出同样的一次原子 mutate，只是现在为**全部十九个**受管键各带一个 `unset` op。关键之处正在于此：页面在其他情况下总是设置十四个物化的代码默认值，而那些显式值恰恰是让旧行继续存在的原因。设置层会把每个 `unset` 针对 `inherited` 层解析，并应用删除或设置继承值（`packages/settings/settings/src/index.ts:375-376`）；当得到的 config 与该继承层深度相等时，config 编辑器会从 profile 补丁中移除该行的 `config`——当只剩 `id`/`name` 时还会删除该行本身（它在 `packages/boot/config-editor/src/index.ts:232-249` 推导出的 `next`）。对于本插件包无种子值的挂载补丁，继承的 config 是 `{}`，因此重置后完全不留下显式覆盖；
3. 随后重新调优处理会解析代码默认值（空行上的 `projectedTune`），并重写它所管理、仍持有其他值的每一个预设子项——正是这一步把过期的 `0.5 / 0.15` 子项迁移到上游代码默认值。它仍会写入显式的代码默认键，所以 profile 补丁**并不干净**：行为变成了默认行为；文件并未被清空。

**生效点。** 调优器的 volatile 提交会触发 `loader/volatile-update`，下一轮应用会调用每个已挂载项的 `Entry.update()`，因此重置立即生效，无需重启。HMR 只监视 profile 补丁、home 补丁和 profile 的 `package.json`（`packages/boot/hmr/src/index.ts:384-385,406-407`），因此插件包代码的改动仍需要重组。

**先备份。** profile 补丁不在版本控制之下，也没有自动备份，而重置从 UI 上不可逆：请在按下它之前复制 `~/.dsh/profiles/<profile>/cordis.patch.yml`。该操作刻意保持显式且手动——**没有**自动迁移，也没有任何启发式去猜测存储值是旧种子值还是刻意的选择。

另外三个随附预设（`ptc`、`minimal`、`cordis`）不提交任何压缩配置，因此首轮处理对它们是**空操作**：它们的 `compaction-basic` 子项已经省略这十九个键，而这恰好就是全新安装时调优器自身的状态。这正是本插件的要点——所有预设共用一份调优——而且既然种子值已移除，安装本身也不再改动它们。

## 适用范围

- 当前 profile 中插件名为 `@deepseek-ai/dsh-agent-preset`、**且**已经拥有一个 `compaction-basic` 子项的每一个声明行。这包括其他插件包添加的预设；调优器按插件名匹配，绝不按硬编码的预设 id 匹配。
- 调优器只把值推入已有的子项，**绝不向预设插入行**。没有 `compaction-basic` 子项的预设不在适用范围内：它会被跳过，不写入也不警告。
- 它不是逐预设的旋钮，不是对任何其他 profile 的改动，也不是全局设置。

隔离启动运行端到端地确认了这种基于名称的匹配：一个 `--patch` 覆盖层在一次启动处理中被传播到五个预设行，其中包括第三方插件包的 `preset-lead-agent-only-leads`。

## 保存与重载语义

**保存持久化调优器行；已挂载项实时跟随。** 插件详情页的保存写入调优器自己的行（`ok:true`、`applies:"live"`、`autoGenerate:false`），其 volatile 提交在调优器 fiber 上触发 `loader/volatile-update`。下一轮应用读取当前行配置、计算投影，并对每个已挂载目标调用 `Entry.update()`。profile 补丁只增加或修改调优器行；不会写入任何预设行。

`Entry.update()` 是配置更新而不是 volatile 原地提交：`compaction-basic` 的选项是普通字段，因此加载器会销毁并重新创建该插件实例。这正是策略变更所需的粒度；旧实例上正在进行的压缩不会被迁移，下一次请求使用新值。没有变化的保存会被 `sameTune` 跳过，不会重新挂载。

**触发点。** 应用由以下事件调度：调优器行自己的 `loader/volatile-update`、作为重组兜底的 `app-boot/config-reload`，以及每个新挂载 `compaction-basic` 项的 `loader/entry-init`。预设组合位于内存中的 `PresetTree`，插件无法从 profile Loader 枚举，因此 `loader/entry-init` 是发现它们的路径。fiber 仍处于 PENDING/LOADING 的项会按有界的 `APPLY_BACKOFF` 重试，避免启动竞态把某个预设留在旧策略上。

**代际。** 新的预设代际会挂载新项并为每个项触发 `loader/entry-init`，调优器随即应用当前调优；已退役代际的项会从目标集合中移除（加载器组不再列出它们），因此已销毁的挂载不会被更新。

**直接编辑预设。** 调优器在每次触发时用自己的调优覆盖所有目标；在插件安装期间，直接编辑预设行的 `compaction-basic` config 不是受支持的覆盖方式。要回到预设声明的值，请卸载插件或使用调优器页面。

## 维护成本

调优器不再重述预设行，因此上游对预设的修改不会被副本遮蔽。剩余成本是有意为之：它依赖加载器公开的 `Entry.update()` 和用于发现预设组合的 `loader/entry-init`，并且一次调优变更会重新挂载每个 `compaction-basic` 实例（其策略字段是普通字段，不是 volatile）。如果未来的宿主不再提供这两个接缝，就需要新的内存更新路径；编译期契约见 CONTRACT.md。

## 校验

```sh
DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node dsh-compaction-tuner/verify.mjs
```

从本仓库根目录运行（或在插件目录内导出同一变量后运行）。套件是封闭的——`node:assert/strict`、假的 Context 替身、无网络、无服务器——并通过 `$DSH_HARNESS_CHECKOUT` 解析**真实的** schemastery，因此必须设置该变量，否则 schema 检查无法运行。

**实测运行——通过，而且仍是回归门禁。** 在内存重构之后，上面的命令打印 `78 passed, 0 failed, 0 skipped (78 checks)` 并以 `0` 退出。套件覆盖：manifest；两侧漂移防护；选项表与 `DEFAULT_TUNE` 对真实 schemastery 的校验；完整的 `tuneProblem()` 跨字段与安全整数规则；`projectedTune()` 与 `tunedChildConfig()`（推导 `maxTokens`、按作用域推导 `minSummaryTokens`、`summaryToolResultLimits` 约束、条件化的 `retainTail` 规则、恰好一种保留形式、保留无关键）；内存宿主机制（`applyToEntry()` 的 changed/skipped/dropped/pending 结果、目标 schema 拒绝、禁用与移除目标、空与非空 `modelPolicies`）；`apply()` 通过初始扫描和 `loader/entry-init` 发现目标、通过 `loader/volatile-update` 处理实时保存、代际替换、有界 `APPLY_BACKOFF` 重试、销毁，以及一项确认不读取任何配置编辑器、不写 profile 的检查；清空行后把代码默认值应用到内存；客户端的字段、文案对等、本地拒绝与精确的 `set`/`unset` op 组合；重启操作的基于替身的契约；以及 README/CONTRACT 的引文与选项表门禁。

`verify.mjs` 不启动真实 Host，也不启动浏览器，因此一次绿色运行本身并不证明真实的 `Entry.update()` 路径。真实证据记录在*保存与重载语义*中：一次真实的上游版本 headless 启动在内存中把调优应用到五个预设项，并保持 profile 补丁逐字节不变。

## 文件

| 文件 | 作用 |
| --- | --- |
| `index.js` | 宿主侧：`OPTION_SPECS` 一次性声明全部十九个选项（键、类型、代码默认值、允许范围、schemastery 字段）；拥有这些选项，找到每个 agent 预设行，并把调优投影到其 `compaction-basic` 子项。 |
| `client.js` | 浏览器侧：**压缩调优**详情页、每个选项一个控件、其单次原子保存，以及粗体的需要重启提示和**重启后端**操作（对 `dsh-backend-restart` 的软依赖）。 |
| `cordis.patch.yml` | 插件包补丁，以**不写入种子值**的方式插入调优器行，因此调优器运行上游代码默认值。 |
| `locale/en.json`, `locale/zh.json` | 供插件管理器与设置清单使用的插件显示元数据。 |
| `package.json` | 插件包 manifest（`dsh.bundle.patch`、带 `connection` 与模型目录注入的 `dsh.client`、`exports`、`files`）。 |
| `verify.mjs` | 针对 manifest、两侧、选项表、调优规则与重启契约的封闭式自检。 |
| `CONTRACT.md` | 冻结的接口：标识、字段、持久化、调优规则、限制。 |

## 限制

- **仅在插件安装期间存在于内存。** 调优不会写入预设行；预设行保留自己声明的值，卸载插件后下一次启动即恢复。在旧修订下已存储投影预设值的 profile 仍会在补丁中保留它们；安装期间它们不起作用，卸载后会重新出现。
- **一次调优变更会重新挂载每个 `compaction-basic` 实例。** 其策略字段是普通字段，因此 `Entry.update()` 会销毁并重新创建引擎。旧实例上正在进行的压缩不会被迁移；下一次请求使用新策略。没有变化的保存走比较并跳过路径，不会重新挂载。
- **发现依赖 `loader/entry-init`。** 预设组合位于内存中的 `PresetTree`，插件无法从 profile Loader 枚举，因此该事件是发现接缝。如果某个预设树在本插件激活之前就已挂载，且之后没有新的挂载或调优变更，它就不会被看到；正常启动（以及五预设实测）会在预设树挂载前完成监听。
- **跨字段规则不在 schema 里。** `retainTail` 开启时的 `retainRatio < thresholdRatio`、`retainRatio` 与 `retainTokens` 的互斥、摘要配对、推导出的 `maxTokens` 与 `minSummaryTokens` 边界、`summaryToolResultLimits` 的标记约束以及 `modelPolicies` 表格规则，都无法在不破坏设置表单的情况下用 schemastery 表达，因为 `volatileForm()` 只下钻纯对象根（`packages/settings/settings/src/schema.ts:37-47`）。它们由页面在写入前执行，并由 `tuneProblem()` 在应用前执行。绕过页面的直接 `settings.mutate` 可以把不一致的元组持久化进调优器自己的行；此后调优器会拒绝把它应用到任何项，并记录原因。
- **目标 schema 的拒绝是按项处理的。** 投影后的 config 在 `Entry.update()` 之前用该项自己的 `fiber.resolveConfig()` 校验；被该项拒绝的 config 会被记录，其他项仍会收到调优。下一次调优变更会重试被拒绝的项。
- **保留形式是单一开关，不是两个独立旋钮。** 应用 `retainTokens` 会从项中删除 `retainRatio`（反之亦然），因为上游拒绝二者并存（`config.ts:420-422`）。因此，声明了自己 `retainTokens` 的项会改用 ratio 形式，除非调优器设置了 `retainTokens`。
- **`retainTail` 决定哪一族键生效。** 默认 `retainTail: false` 时上游忽略 `retainRatio`/`retainTokens` 并引用最近对话；`retainTail: true` 时保留原文尾部并忽略 `quoteRatio`/`quoteTokens`/`quoteBeforeSummary`/`includeFailedToolCalls`。调优器仍会校验两族键的形状。
- **保留容量规则无法在回合开始前检查。** 「解析后的 `retainTokens` 必须低于目标 `thresholdTokens`」（`config.ts:267-291`）需要已路由模型的上下文窗口。
- **`minSummaryTokens` 按作用域推导并被继承。** 上游默认把它推导为 `min(16384, 解析后的 maxTokens)`，并按各作用域解析后的上限校验显式值。调优器对顶层和每个 `modelPolicies` 条目各自校验；未设置时投影省略该键，使上限更小的按模型条目仍可加载。
- **`summaryToolResultLimits` 是受管的完整对象，未知子键会被拒绝。** 调优器先把存储的部分值合并到默认值之上，再校验 `headChars + 39 + tailChars <= thresholdChars`；对未知子键会拒绝而不是像上游那样忽略。上游可接受的有效预算仍会原样加载。
- **每个 `modelPolicies` 条目恰好接受 `provider`、`model` 与十七个策略键。** 未知键（包括上游已移除的键）会被页面和 `tuneProblem()` 拒绝；全空的覆盖在保存时被丢弃，非空表格会替换每个项的表格。
- **`modelPolicies` 为空时不受管，非空时则是整表覆盖。** 空的调优器表格意味着「没有意见」：每个项保留自己的按模型覆盖。**非空**表格会替换每个项的表格。刻意无法表达「清空每个项的表格」：`[]` 已经表示「不要动它们」。
- **调优器的整数范围比上游更窄。** 页面和 `tuneProblem()` 都对每个整数字段以及推导出的 `maxTokens` 使用 `Number.isSafeInteger`，因此 `9007199254740993` 和 `1e21` 会被拒绝而不是被静默取整，并且只接受十进制文本（`0x10` 不会被当作 `16`）。`compaction-basic` 自身接受这些值并在写入 YAML/JSON 时丢失精度；此处的拒绝是刻意的。`-0` 只在值已存在时归一化为 `0`，绝不会为不存在的可选字段物化。
- **页面的预检查比宿主 schema 更粗。** 它接受 `(0, 1]` 内的任意 ratio，而 schema 要求 `0.01`–`1`、步长 `0.01`，因此不符合步长的值会由宿主以通用的拒绝文案拒绝。这一收窄是调优器自己的 schema：`compaction-basic` 自身接受 `(0, 1]` 内的任意有限 ratio（`config.ts:535-539`）。
- **直接编辑预设行会在下一次触发时被重新覆盖。** 在安装期间，调优器掌管调优；直接编辑预设的 `compaction-basic` config 不是受支持的按预设覆盖方式。
- **重启操作是可选的软依赖。** 调优变更实时生效，因此页面上的**重启后端**操作只是快捷方式，不是必需。它调用 `dsh-backend-restart` 的通道；没有该插件的部署仍会加载本插件，并显示手动文案。
- **兄弟 pruner 是建议的后续工作，不是遗漏。** `compaction-basic` 面是完整的（全部十九个键，含按模型范围与 `summaryToolResultLimits`）。`@deepseek-ai/dsh-compaction-tool-result-pruner` 是另一个插件，有自己的 `Config` 和三个选项（`thresholdChars`、`headChars`、`tailChars`，默认 `8192` / `4096` / `1024`），以及一个单字段 schema 无法表达的约束（`headChars + 39-codepoint PRUNE_MARKER + tailChars <= thresholdChars`）。已发布的预设已经设置它们（`tailChars` `standard.patch.yml:90-92`），这是第二个行族，而本调优器只匹配 `@deepseek-ai/dsh-compaction-basic`，从不读写 pruner 行。使其可调优是另一项有独立契约的变更。
- **实时验证是 headless 的。** 五预设运行使用真实的上游版本 DSH 进程，但没有浏览器：这里不声称真实 DOM 渲染、详情页条目或页面驱动的保存往返。重启操作的元素树与通道行为由封闭套件固定；真实进程重启与真实 `location.reload()` 未在活动 profile 上执行。
- **没有 `node_modules`。** 如果 `@deepseek-ai/schemastery` 无法从三个锚点中的任何一个解析，`Config` 为 `undefined`：加载器跳过校验，没有设置命名空间，页面显示不可用说明，而 `apply()` 仍会应用原始调优。

## 许可证

本仓库的插件包按 **GPL-3.0-or-later** 授权。规范的 GNU GPL v3 文本以 [LICENSE](LICENSE) 随包提供；“or later”（或其后续版本）的授权体现在 `package.json` 的 `license` 字段和本声明中，而不在未改动的许可证文本里。

Copyright (c) 2026 Luchang Jin.

本仓库不会向 npm 注册表发布任何内容：安装插件包意味着使用本地检出、本地 `npm pack` 生成的 tarball，或指向本仓库的 Git URL。
