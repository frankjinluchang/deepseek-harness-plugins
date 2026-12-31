# dsh-lead-agent-only-leads

[English](README.md) | 中文

一个 DeepSeek Harness 插件包，新增 **Lead 只负责带领**预设：一个把每项工作都交给 teammate、自己始终对用户可用的 Team Lead。Shell 工具仅可用作需用户批准的一次性提权请求；普通沙箱 shell 调用会被拒绝。它不能读取或搜索工作区、不能查看图片、不能写文件、不能等待 teammate 完成——但它保留了启动 teammate、引导它、呈现结果和回答所需的全部工具：

| | 标准 Lead | Lead 只负责带领 |
| --- | --- | --- |
| Shell（`bash`、`pwsh`） | 是 | 仅限提权请求——严格更宽的 `sandbox_permissions` + `justification`，再由用户批准；普通调用会被拒绝 |
| 文件写入（`write`、`edit`） | 是 | **否** |
| 读取与搜索（`read`、`read_image`、`glob`、`grep`） | 是 | **否** |
| 作业、调度、web | 是 | **否** |
| Computer use（`cua_run_code`） | 是 | **否** |
| `ask_user_question`、规划工具 | 是 | 是——启用 Timeline 插件包时为 Timeline 工具（`timeline_tree` … `timeline_reply`），否则为 `todo_write` |
| Plan 模式（`exit_plan_mode`） | 是 | 是——该工具保持启用；约定既不提及也不鼓励规划 |
| `present`（文件与图片卡片） | 是 | 是 |
| `subagent`（启动 teammate）、`send_message`、`list_agents`、`interrupt_agent`、任务板 | 是 | 是 |
| `wait_agent` | 是 | 列出；默认被**拒绝** |
| `subagent_fork` | 是 | 否——默认关闭；显式开启时保留 |
| `list_subagent_models` | 是 | 是——默认开启 |
| Teammate | 标准 | **标准** |

`bash` 与 `pwsh` **默认 ON，但仅限提权调用**。`constrain()` 会为这两个名字注册按 Agent 隔离的 `tools/pre-execute` 闸门：普通调用被拒绝；只有 `sandbox_permissions` 严格宽于该 Session 当前生效的沙箱模式（通过 `sandboxPolicy` 解析），且 `justification` 是非空字符串时才放行。放行后的调用会进入 tool-bash/tool-pwsh 自身的 `approve*Escalation` 路径，由用户针对那一次调用批准；闸门本身绝不发起 approval，因此不会出现双重提示。相等或更弱的目标、缺失或空白的 `justification`、无法读取的参数、未知模式，以及已经处于 `danger-full-access` 的 Session（不存在更宽模式）都会被拒绝。若无法解析当前生效模式，或闸门无法安装，shell 调用一律被拒绝（fail closed）。闸门按 Agent 隔离：teammate 保留正常的 bash 工具面。终端工具是另一套机制，属于目录外工具，默认关闭；显式开关才会打开它们。

在当前 DSH 中，委派与消息工具（`subagent`、`send_message`、`list_agents`、`wait_agent`）是普通的**全局**工具：基础插件包在 Host 组合里挂载 `tool-subagent-control` 与 `tool-subagent`，而 teammate 由 `subagent` 启动——`spawn_teammate` 已不存在。四个 `team_task_*` 工具同样是继承工具，但 `tool-agent-team` 把它们注册在 `AgentToolRegistry` 中，并且只在根会话开启 Team 模式时才提供给 Agent；`exit_plan_mode` 同样只在 plan 模式被选中时由 plan 模式提供。DSH 允许允许列表**提前**命名被包含注册表中尚未向 Agent 可见的条目，因此 catalog 把每个协调工具都当作 `guard` 行。`constrain()` 即使在它们尚不可见时也会把全部九个 guard 行以及 catalog 保留名（包括 `exit_plan_mode`）写进允许列表。Team 模式一开启，Team 工具就会立即可见；plan 模式开始时，`exit_plan_mode` 会出现。处于 OFF 的行会在执行时被守卫**拒绝**，而不是消失。`wait_agent` 是默认 OFF 的 guard 行，因此它仍被列出，且拒绝信息指出替代做法（`send_message` / 结束本轮次）；`subagent` 是默认 ON 的 guard 行，因为把工作交出去正是 Lead 的全部职责。

Lead 的**提示词约定由解析后的策略生成**，因此它的拒绝句只列出真正被拒绝的工具，其 shell 陈述、写入与读取论断都跟随解析后的允许列表，结尾那句论断列出的是 Lead 的**实际预设工具**——同样由那份允许列表推导，并让 Team 工具与委派工具保持为泛称——所以当 catalog 变化时文本不会过时。当某个 shell 工具可见且闸门已安装时，约定会说明仅限提权请求的规则（严格更宽的 `sandbox_permissions`、非空 `justification`、需要用户批准，且 full access 下不存在更宽模式）；当两个 shell 工具都被隐藏——或闸门无法安装、回退守卫拒绝它们——时，它声明 Lead 不能运行 shell 命令。它从不与 Lead 真正拥有的权限相矛盾。`exit_plan_mode` 仍是启用的工具——允许制定计划——但约定从不提及 plan 模式或规划；它只在解析后的列表中列出该工具。`list_subagent_models` 是默认开启的普通 `whitelist` 行，而 `subagent_fork` 是默认关闭的普通 `whitelist` 行：显式 ON 才保留分叉，默认隐藏它。`list_subagent_models` 只有在预设以 `modelDiscovery: true` 挂载委派工具时才被注册，因此省略它的 profile 没有这个工具。

Teammate 是普通 agent：它们可以阻塞、可以互相等待，并且由它们来写。限制与守卫只作用于 Lead 自己的 Agent 作用域，所以 profile 中的其他东西都不变。

## 安装

该插件包是普通的工作区插件。把安装器指向该目录：

```
plugin_manager({ action: "install_bundle", target: "/path/to/deepseek-harness-plugins/dsh-lead-agent-only-leads" })
```

这会把插件包注册进 profile、链接该包并追加它的补丁。重启 Host 以加载新的补丁，然后在 Web UI 里启动会话时选择 **Lead 只负责带领**。

**升级已安装的 profile。** Web 编辑器会把一整行 `preset-lead-agent-only-leads`（包含其 `config.plugins` 列表）写入 profile 自己的 `cordis.patch.yml`，而那一用户层会按 id 覆盖插件包行。以更早的插件包版本保存的行会保留已退役的 `tool-subagent-list-agents` 行和旧的 `modelSelectionSettings` 配置，因此升级后请从 profile 补丁中删除该行（或在 Web 编辑器中重新保存该预设）。插件包补丁本身已经带有当前的 `standard` 行与配置。

除本地检出外，该插件包可经 tarball 或 Git 分发：在本目录运行 `npm pack` 会生成一个 tarball，可经绝对路径（或 `https:` URL）安装；由于本仓库没有根 `package.json`，克隆本仓库后还可以用 Git 加子目录选择器安装。只有路径/`link:` 这条路线不需要 registry，依赖由宿主提供；tarball 或 Git 安装还会从 registry 解析它唯一声明的依赖 `@deepseek-ai/schemastery@3.20.1`，因此需要可达的 registry，或宿主上已存在该依赖：

```sh
npm pack    # -> dsh-<name>-<version>.tgz (local only; nothing is published)
```

```js
plugin_manager({ action: "install_bundle", target: "/abs/path/dsh-<name>-<version>.tgz" })
plugin_manager({ action: "install_bundle", target: "git+https://github.com/jinluchang/deepseek-harness-plugins.git#<commit>&path:/dsh-<name>" })
```

本仓库不会向 npm 注册表发布任何内容。

## 使用

启动新会话并选择 `Lead agent only leads` 预设（输入框的预设位显示为 *Lead 只负责带领*）。共享任务板只在根会话开启 Team 模式时存在，因此插件在约束一个 Lead 时会替它开启该模式——等同于在模型与推理菜单中选择 **Use Agent Teams**。若你在会话中途关掉它，Team 工具会从 Lead 及其树中消失；再次打开时它们会立即恢复，无需重新约束——Lead 的允许列表已经提前命名了它们。委派、消息与 `list_agents` 控件在两种状态下都可用。Lead 会负责委派：给它一个任务，它会向 teammate 交代简报，然后立刻回到你这里。Teammate 的报告会作为新的轮次到达，因此工作还在进行时你可以继续对话。

由于 Lead 不能读取、搜索或列举仓库，它可能事先并不知道某份简报中确切的文件或检查项。因此它的约定把侦察并入了简报条目：为了知道那些文件或检查项，它**可以创建一个侦察任务**——让一个 teammate 承担一项**只读任务**，与其他任务一样记录在共享任务板上，写明问题并索取事实（代码在哪里、某次改动涉及哪些文件、结果应如何校验）。随后 Lead 结束自己的轮次：报告作为它的下一个轮次到达，它再依据该报告确立的内容拆分并交代真正的工作。没有任何环节被阻塞：Lead 从不等待侦察者。

## Lead 是如何被识别的

两个实时事实决定一个 Agent 是否获得该契约：其会话**此刻**运行的预设，以及它是否为 Team Lead。预设读自 Host 为该会话维护的实时预设投影（`presetForSession`），而不是会话的创建头。创建头记录的是会话创建时所处的预设，且永不被重新写入；因此一个以 `standard` 创建、之后被恢复或改选为 **Lead 只负责带领** 的会话，其创建头在整个生命周期里仍写着 `standard`，尽管每一轮实际都运行在 Lead 组合之下。正是信任了该创建头，才曾让这样的 Lead 在整个会话里不受限制；重启 DSH 并没有治好它，只是启动了另一个创建头恰好写着 Lead 预设的新会话。

这些查询依赖可能在本插件之后才启动的 Host 服务，因此插件惰性解析它们，在服务出现时重新检查每个 Agent，并在会话切换预设时重新协调。在读到权威预设之前它选择失败关闭而非猜测：「暂时无法判断」永远不会被当作「不是本预设」，一个已被约束的 Lead 不会因为一次暂时不可用的查询而被释放，而一个**可能**是 Lead 的 Agent 会被保持约束并重新检查，而不是放任其不受限制；若随后确认预设是另一个，它会被释放。Team 一侧在已挂载的 Team 服务提供成员查询时向成员名册询问；当前的 Agent Teams 服务没有该查询，因此插件退回到根会话——按构造它就是 Lead，因为每个 teammate 都是它的后代。这种保持只适用于宿主组合仍可能提供该预设的情形：从未挂载 preset registry 的 Host（headless 插件包）没有可执行的预设，因此不会约束它的 Agent，而不是把它们长期保持受限；而确实挂载了 registry 的 Web profile 仍保有首轮即约束的保证。判断落地后，下一步的工具列表就会反映它——无需重启 Host。（已经在进行中的那一步会先跑完。）

## 详情页

该插件包在插件自己的插件详情页上提供一个 **Lead 只负责带领**页面（以包名为键的 `plugins.bundle.config` 单元 `dsh-lead-agent-only-leads`），由 Host 针对 `lead-agent-only-leads` 行的 `configForms` 命名空间驱动。它按 DSH 生成的工具目录中随附每个工具的插件包（或包含多个包的工具包）分组，每行带说明、类别徽标与默认值，并为每个开关写入一个字典键。DSH 的工具注册表不会暴露实时工具的注册 fiber/插件，因此这属于*随附目录*分组：目录归属到多个包的名字（`bash`、`pwsh`）或仅由实时注册表报告的名字，会放在末尾的**其他工具**组，而不是靠猜测归属。终端工具包的 `tool-terminal` 与 `terminal-panel` 两个包会合并到同一个 `@deepseek-ai/dsh-experimental-terminal-bundle` 分组，因为读者看到的是这个插件包。

开关仍然分为三类机制（页面会标出 guard 行与不可切换行；分组标题是包名）：

- **Whitelist**（40）——预设/全局层或动态提供的工具；ON 保留该工具，OFF 隐藏它。默认 ON：`ask_user_question`、五个 Timeline 工具（`timeline_tree`、`timeline_tasks`、`timeline_pull`、`timeline_read`、`timeline_reply`）、`todo_write`、`bash`、`pwsh`、`exit_plan_mode`、`list_subagent_models`、`present`；其余每一行——`subagent_fork`、四个读取工具（`read`、`read_image`、`glob`、`grep`）与原生 Computer use（`cua_run_code`）——默认 OFF。`bash` 与 `pwsh` 只能通过上文所述的仅限提权闸门使用；把它们关掉仍是彻底隐藏提权路径的方法。

  五个 Timeline 工具与 `todo_write` 是互斥的规划对：Timeline 插件包启用（任一 Timeline 工具可见）时，Timeline 工具就是规划工具，`todo_write` 让位；插件包未启用时，`todo_write` 作为回退被恢复，Lead 永远不会失去规划工具。显式开关在两种情况下都优先。
- **Guard**（9）——委派工具与八个 Team 工具。即使某个 Team 行尚未被提供，它们也会被写进 Lead 的允许列表；OFF 时由守卫拒绝而不是隐藏。默认 ON：`subagent` 与七个受控 Team 控件。默认 OFF：`wait_agent`。
- **No effect**（6）——`/goal`、`/plan`、`/compact`（命令，不是工具）、`plugin_manager`、`plugin_market`（未挂载进此 profile），以及 `structured_output`（只出现在被委派的子进程里）。显示为禁用，并在开关位置显示 *不可切换* 徽标。这些行不再渲染 `default on/off` 行：该标签是无效的，因为插件完全忽略 `none` 条目，所以只有可切换的行才显示默认值。

该页面同时反映**实时**工具全集，而不只是内置目录：挂载时它会通过插件自己的 RPC 通道（`/lead-agent-only-leads`，endpoint `catalog`，仅限 owner）拉取运行中 Host 的挂载集，并合并进静态基线——已知行获得其实时说明，而其他插件包挂载的、目录中不存在的工具会作为额外行出现在基线之后（按名排序），并标注*实时注册表行*。当目录能指出唯一的随附包时，额外行会归入该包的分组；其余行以及归属有歧义的 shell 工具名保留在**其他工具**组。额外行默认关闭，并显示*默认关闭*说明；`@deepseek-ai/dsh-experimental-terminal-bundle` 随附的八个工具（`terminal_close`、`terminal_list`、`terminal_open`、`terminal_read`、`terminal_send`、`terminal_signal`、`user_terminal_list`、`user_terminal_read`）同样是目录外工具，也默认关闭。执行侧遵循同一规则：目录外工具只有在你显式打开时才会被保留。该默认值只对此后建立的 Lead 生效。读取失败、被拒绝或超时都会回退到内置目录并显示一行提示；任何失败路径都不会改变 Lead 实际经历的工具面。`buildLiveCatalog()` 绝不把注册表的运行时字段（`execute`/`output`）送过网络，注册表读不到时以 `live: false` 降级而不是报错。

该页面**以当前选择所生成的 Lead 约定提示词开头**，作为引用块显示在分组之上：它就是 `constrain()` 交给 Lead 系统提示词的文本，因此可以把该页面读作「这就是将要告诉 Lead 的内容」。`client.js` 镜像了宿主端的 `leadContract()` 以及同一套保留/拒绝解析（catalog 开关，或按整体生效的旧版 `leadTools`/`denyTools` 数组——当开关不再驱动策略时，引用也随之遵循该覆盖），`verify.mjs` 则对两个构建器逐字节比较：catalog 默认值、关闭 `ask_user_question` 的选择、关闭 `bash`/`pwsh` 的选择（它钉住隐藏 shell 的分支）、仅 `grep` 的选择（它钉住 `readersHidden` 分支），以及一次旧版覆盖。诚实的限制：客户端只根据本页 catalog 加开关推导 shell 陈述、写入/读取论断与具名工具列表，无法读取宿主实时的 `reachable` 作用域，因此 profile 未挂载的工具仍会出现在预览里，而实时提示词会把它丢掉。引用随每次开关注更新，因为它由各行所渲染的同一份实时快照计算得出。

开关是**易变的**：一次编辑会提交进运行中的配置而无需重挂插件，因此它作用于**此后被约束的 Lead**；已被约束的 Lead 保持它被约束时的工具面。仅限提权的 shell 闸门与默认 ON 的 shell 行属于 **Host 插件代码**：请重启 Host，让运行中的插件重新加载，并让现有 Lead 重新受约束。首次安装需要重启一次 Host，客户端半边才会被发现；之后的 `client.js` 编辑会热重载。

该插件包**不附带 `node_modules`**。`index.js` 从加载它的 Host 解析配置 schema 库（`@deepseek-ai/schemastery`）：先走普通 import（从市场安装并已拉取依赖的情形），然后是运行进程入口，最后通过工作区的提升存储读 `$DSH_HARNESS_CHECKOUT`。离线可用且重启安全。若都解析不到，插件仍会强制 catalog 默认值；只是详情页缺席，因为不存在配置命名空间。

把每个 whitelist 开关都关掉会隐藏所有预设工具：限制照常执行，Lead 只保留那些 guard 行（委派工具与 Team 工具），绝不会重新握有全部工具面。开关列表中的工具未在本作用域挂载的情形（比如在 Linux 上除 `pwsh` 外全部关闭）结果相同，并且警告会列出未挂载的工具。唯一能让预设工具面保持完整的路径，是一条显式的旧版 `leadTools` 行配置，且其中所有名字在本作用域中都不存在。显式配置的旧版 `leadTools`/`denyTools` 数组仍会针对它自己的列表整体胜过 catalog——旧版 `leadTools` 列表同时会丢掉始终保留的 guard 行，所以只有确实想要时才这样写——并且在设置它时页面会显示提示。

## 文件

| 文件 | 内容 |
| --- | --- |
| `cordis.patch.yml` | 两个 host 行：插件本身，以及预设声明。 |
| `index.js` | 插件本体：按 Agent 的限制、拒绝守卫、仅限提权的 shell 闸门、提示词约定、catalog、`Config`。 |
| `client.js` | 客户端半边：`Lead agent only leads` 详情页与镜像的 `LEAD_TOOL_CATALOG`。 |
| `locale/*.json` | 市场元数据（标题/描述）。 |
| `verify.mjs` | 离线检查套件——`node verify.mjs`。 |
| `CONTRACT.md` | 冻结的接口、不变量与非目标。 |
| `package.json` | 插件包 manifest（`dsh.bundle.patch`、`dsh.client`）。 |

## 配置

行配置，写在 profile 补丁里。详情页写入 `tools`；以下这些键是手工等价物：

```yaml
- id: lead-agent-only-leads
  config:
    preset: lead-agent-only-leads     # which preset gets the contract
    tools:                            # per-tool toggles; absent key = catalog default
      bash: false                     # optional: hide the escalation-only shell path (default ON)
    leadTools: [ask_user_question, todo_write]   # legacy: explicit keep list, wins wholesale
    denyTools: []                     # legacy: explicit deny list; [] removes the guard
```

`tools` 与两个旧版键都是易变的，因此一次编辑无需重挂插件就能到达此后被约束的 Lead。`leadTools` 中本作用域无法限制的每个名字都会被裁掉而不是致命；显式为空的 `leadTools` 会**什么都不保留**（即「全关」意图），而 `denyTools: []` 会移除守卫。

## 校验

```
node verify.mjs
```

在 `js-yaml` 可达的检出上，检查覆盖：纯辅助函数、`Config` schema 形状、catalog 及其默认值（读取工具与 `subagent_fork` 关闭，`bash`/`pwsh`、`exit_plan_mode`、`list_subagent_models` 与 `present` 开启，按 catalog 顺序）、实时全集合并（`buildLiveCatalog()`：保持目录顺序、额外行按名排序且包括终端工具包在内的全部额外行默认关闭、根读取抛错时优雅降级）、实时镜像的执行规则（显式打开的目录外工具能在 `constrain()` 后存活，已挂载的终端工具包工具默认隐藏并遵循显式开启，普通未打开额外行保持隐藏）、RPC 通道（仅限 owner、外部 principal 被拒、未挂载 connection 时可选），以及感知配置的约定文本（冻结的无参字节与哈希、无 plan 模式不变量、逐字节断言的合并侦察条目、解析后工具列表句及其 1/2/多/空渲染、空拒绝列表、仅拒绝 `subagent`、按门控的 shell/写入/读取论断，以及插件在委派默认开启的形态下实际注册的文本）、插件在“继承工具面”模型下的行为（预设行加上基础插件包的继承 Team 行、在 Team/plan 模式开启后才由提供方提供的工具，以及一个未挂载 `exit_plan_mode` 的作用域）、仅限提权的 shell 闸门（普通/相等/更弱调用被拒绝，严格更宽的 `workspace-write`/`danger-full-access` 请求被委托给工具自身批准，缺失或空白 `justification` 及畸形参数被拒绝，按 Session 解析模式，full access 被拒绝，缺失/抛错/未知 `sandboxPolicy` 时 fail closed，teammate 不受闸门限制，以及安装失败时回退到拒绝守卫）、开关→保留/拒绝映射（含全关、显式 `subagent_fork` 开启与未知名字的情形）、预设分类契约（创建头从不决定当前预设、会话投影才决定、在 apply 之后才激活的 registry 会重新协调并释放真正的非 Lead、选择负载与 `session/event` 都会重新协调、Agent 发布之前观察到的选择会在创建时生效且其记录有界——一次消费、超过 64 条时按最旧优先淘汰、Agent 销毁时丢弃，未解析警告每个事件期只出现一次并由一次已解析的决定重新武装——以及失败关闭遵循宿主组合能力，因此未组合 preset registry 的 Host 不会被过度限制）、对补丁的深度解析（证明该预设按相同顺序与配置挂载随附的 `standard` 行，且只有一处文档化的差异——刻意改写的 plan-mode `section` 文本，逐段落钉死，因此意外改动仍会失败），以及通过桩模块加载器真实加载 `client.js`，深度比较 host 与 client 的 catalog、逐字节镜像约定预览构建器，并演练实时全集拉取（合并、畸形负载回退、被拒/缺席的 connection）。该套件不需要实时 Host；它从 harness 检出读取 `js-yaml` 与 `standard.patch.yml`，当检出不可达时会跳过那一项聚合深度解析检查。

## 为何如此设计

该预设刻意复制 `standard` 插件列表，而不是把自己收窄。teammate 会继承 Lead 的预设代际，因此一个狭窄的预设会让 teammate 也变得非标准；缩减必须在运行时的按 Agent 作用域上发生。`CONTRACT.md` 解释了该 seam、它能做什么与不能做什么，以及为什么 catalog 用守卫拒绝 `wait_agent`，却把 `list_subagent_models` 作为默认开启的普通 whitelist 行、`subagent_fork` 作为默认关闭的普通 whitelist 行保留。

## 许可证与第三方声明

本插件包按 **GPL-3.0-or-later** 授权；规范的 GNU GPL v3 文本以 [LICENSE](LICENSE) 随包提供，“or later”（或其后续版本）的授权体现在 `package.json` 的 `license` 字段和本声明中，而不在未改动的许可证文本里。

Copyright (c) 2026 Luchang Jin.

`cordis.patch.yml` 包含一段改编自 DeepSeek Harness 的 11 行 plan 模式系统提示词：第三段是本插件文档化的 Timeline 路由改写，其余段落原样保留。DeepSeek Harness 以 MIT 许可证授权（Copyright (c) 2026 DeepSeek）；该许可证仅适用于这段改编文本，不延伸到本插件包的其余部分。出处：`packages/bundle/web-app/presets/standard.patch.yml:65`。嵌入的 11 行文本在无结尾 LF 时为 2,610 字节（sha256 `f13bccea2cc4c416527fa57e14d0ba9d90d2a15ee10df383f755c308c459f29d`），有结尾 LF 时为 2,611 字节（sha256 `a4e1527d6e4b0edb9abdac0d8598687cb59bb4de9d86e3a450c5402f2021129e`）；上游原文为 2,361/2,362 字节（sha256 `8b0eb8781e632179d861645688dedb1302e5b3aca904d7579f1adb1d02a2dd62` / `eab4c75ea563561b1b70dec5ec228564281b979f3b610ec0adacadb435c08951`）。完整声明见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)；下方为 MIT 全文。

```text
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
