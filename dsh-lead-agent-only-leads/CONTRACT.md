# CONTRACT — dsh-lead-agent-only-leads

Frozen interface of the `Lead agent only leads` preset and the host plugin that keeps a
Team Lead non-blocking. Public names here are referenced by the profile's
`package.json` and by the preset picker in the Web UI.

## Why this exists

A Team Lead that can block is a Team Lead the user cannot talk to. `wait_agent`,
a long `bash` job, or a half-written file all hold the turn open, and the user's
next message has to wait behind them. The `Lead agent only leads` preset exists to remove
that: the Lead hands work out and returns to the user immediately.

## Why the preset carries the whole standard environment

A teammate spawned by a Team Lead joins the **Lead's exact preset generation**
(the subagent runtime mounts the parent's composed preset when the activation
names none — and the Team roster never names one). Anything the preset omits
would be missing for teammates too, and teammates must stay ordinary agents:
they may block, they may wait on each other, they write the files.

So the asymmetry is not in the preset. The preset is the `standard` row list
verbatim — same plugins, same order, same configs — and the Lead-only reduction
is applied per **Agent scope** at runtime, by the host plugin this bundle also
mounts. `verify.mjs` fails if the preset's rows or their configs ever drift from the
shipped `standard` preset's.

## Why per-Agent scope is the right seam

- Tools a preset mounts live in an **ancestor** layer of every Agent scope bound
  to that preset, and `tools.restrict()` filters exactly what a scope inherits.
  A restriction on the Lead's own scope therefore hides preset tools from the
  Lead and from nobody else.
- A scope's **own** layer is exempt from its own restriction, but the delegation
  and messaging tools (`subagent`, `send_message`, `list_agents`, `wait_agent`)
  are NOT registered there: the base bundle mounts `tool-subagent-control` and
  `tool-subagent` in the Host composition, so they are ordinary global rows a
  restriction reaches. The four `team_task_*` tools are inherited too, from the
  `AgentToolRegistry` that `tool-agent-team` includes globally, but that provider
  offers them to an Agent only while its root Session has Team mode on.
  `exit_plan_mode` is likewise offered per Agent by plan mode only while plan mode
  is selected. DSH permits `tools.restrict({ allow })` to name an included
  registry's unscoped entries **before** an Agent sees them, so `constrain()`
  names all nine class-`guard` rows — and the catalog keep names, including
  `exit_plan_mode` — in the allow list even when they are not visible yet.
  `restrictPruning()` drops names the composition cannot offer. Each guard row
  then appears as soon as its provider offers it, and one whose toggle is OFF is
  refused at execution by the guard instead of disappearing (`wait_agent` by
  default; `subagent` defaults ON, because `spawn_teammate` no longer exists and
  `subagent` is how a teammate is started).
- `list_subagent_models` is an ordinary `whitelist` row that defaults ON, while
  `subagent_fork` is an ordinary `whitelist` row that defaults OFF: ON keeps
  the fork, OFF hides it.
- A guard can only deny. Nothing after this plugin can turn the Lead's refusal
  to wait back into a permission.

## How the plugin finds its Leads

Two live facts decide whether an Agent gets the contract: the preset its Session
currently runs, and its role in the Team.

The preset comes from the **authoritative live projection**,
`presets.presetForSession(session)` — the `agentPreset` Session projection, which
the registry initializes from the creation header and advances on every
`agent-preset/selected` event
(`packages/preset/agent-preset-registry/src/session.ts:29-38`, read through
`packages/preset/agent-preset-registry/src/index.ts:142`). A session's header
`agentPreset` is a **creation fact**, as the registry's module header puts it:
"The frozen header describes only the starting preset. Selection stays open
until a turn runs under a recorded preset"
(`packages/preset/agent-preset-registry/src/session.ts:2-3`). It is stamped at
creation and never re-stamped — not on resume, not when a blank session is
re-presetted — so it must never decide the current preset. The plugin does not
read it for classification at all.

Two weaker **live** sources answer only when the projection yields no preset
(unreadable, or read as `null`): the `agent-preset/selected` payload the registry
re-emits as `(sessionId, agentPreset)`, and the registry's
`composedPreset(agent.ctx)` binding for the live Agent. Both describe the current
run; neither is a creation fact.

The role is the Team roster's (`teams.tryMembership(agent)?.role`) when the
mounted service exposes that probe. The current Agent Teams service does not, so
the classification falls back to the root Session (no `header.parentSession`) —
the Lead by construction, because every teammate is its descendant. A teammate
keeps its full surface either way.

Service resolution is deliberately lazy. The preset registry is its own plugin
row whose `Service.init` is async, so at this plugin's `apply()` the handle is
legitimately absent — `ctx.get()` is strict and only returns a service whose
provider fiber is ACTIVE (`vendor/cordis/src/reflect.ts:300-315`). The plugin
therefore resolves the services at classification time, re-runs reconciliation
when they become available (`ctx.inject(['agentPresets'], ...)` and, because a
profile may have no Team bundle, `ctx.inject(['agentTeams'], ...)`), and
re-reconciles every live Agent on Agent creation, on the registry's
`agent-preset/selected` event, and on the same event as recorded in the Session
log (`session/event`). On Agent disposal the restriction is released and the
Agent's bookkeeping dropped — no re-reconcile. A selection observed before its
Agent is published is remembered — bounded to 64 entries, oldest-first evicted,
consumed once at publication, dropped on disposal — and applied at creation. No
handle is captured once and trusted forever.

Fail closed means "cannot tell" is never read as "not my preset". While the
authoritative preset is unknown, an Agent whose Team role is Lead — so it could
be this preset's Lead — is kept constrained, and a not-yet-constrained one is
constrained with a single warning; a composition that can still provide the
registry never releases it. Apart from the exemption below, only an Agent that is
provably not a Lead (a teammate, or a child Session when no roster is mounted) is
released unresolved.
A resolved decision re-arms the one-shot warning, so each unresolved episode
warns exactly once. The decision is retried when the registry activates and
on the preset events. The cost of that ordering is a short window in which a root
Session of another preset is held restricted; the resolved projection releases it
as soon as it answers. When a Lead is constrained mid-session, the kernel
rebuilds the tool list for the next step and emits a `request/header` change plus
a `tool-removal` developer message, so the reduction appears without a restart.

Fail-closed applies only while the composition could still answer. The hold is
justified by a registry that exists and is merely late, so before treating
"cannot tell" as "could be a Lead" the plugin reads the Host's composition —
read-only, through the Loader entry tree: when no enabled
`@deepseek-ai/dsh-agent-preset-registry` row is composed, no preset projection
will ever arrive, and Agents are left alone instead of being held restricted
forever. The headless bundle, which composes no preset roster and refuses to
adopt any Session that records a preset, is therefore unaffected; the Web bundle
keeps the guarantee that a Lead is constrained from its first turn. A Host with
no Loader to inspect (an embedded composition, or a test fixture) cannot prove
the registry absent and keeps the conservative hold. A registry mounted through
the Loader under a module name that does not contain
`dsh-agent-preset-registry` is not recognized as a capability; every Agent is
still classified correctly once the service is ACTIVE, so only the transient
boot-window hold is skipped.

That rule replaced a real, permanent failure. A Session created under `standard`
and later run under `lead-agent-only-leads` — a resumed old session, or a blank
one re-presetted after creation — kept `standard` in its header while the
projection said lead. A plugin that trusted the header never constrained it for
its whole life (one 52-tool `initial` header, no `change` header, no contract
section). Restarting DSH did not heal that session; the session that "worked
after the restart" was a different, newly minted one whose header named the Lead
preset.

## Host rows

| Row id | Plugin | Purpose |
| --- | --- | --- |
| `lead-agent-only-leads` | `dsh-lead-agent-only-leads` | Applies the contract to each Lead of the preset. |
| `preset-lead-agent-only-leads` | `@deepseek-ai/dsh-agent-preset` | Declares the `lead-agent-only-leads` preset (`Lead agent only leads`, order 6, after every built-in). |

## The Lead's surface

Kept from the preset (the catalog `whitelist` default): `ask_user_question`,
the five Timeline tools (`timeline_tree`, `timeline_tasks`, `timeline_pull`,
`timeline_read`, `timeline_reply`) when the Timeline bundle is enabled, or the
`todo_write` fallback when it is not, `bash`, `pwsh`, `exit_plan_mode`,
`list_subagent_models`, `present`. The five
Timeline tools and `todo_write` are a mutually exclusive planning pair: while
any Timeline tool is visible it is the planning tool and `todo_write` steps
aside; with no Timeline tool visible (the Timeline bundle not enabled)
`todo_write` is restored so the Lead never loses a planning tool. The Lead
cannot read, search, write, or view images: what it needs to know arrives in a
teammate's report. `bash`/`pwsh` are visible only through the per-Agent
escalation-only gate described below, never for a normal sandboxed call.
`exit_plan_mode`
stays an enabled tool — making a plan is allowed — but the contract never mentions
plan mode or planning: it only names the tool inside the resolved tool list. Plan
mode itself is session state the user enters (the `/plan` command or the composer).
`present` lets a Lead show the finished work as a file or image card in the
conversation.

A Lead's briefs are written in two steps, because the Lead cannot inspect anything
itself. The brief bullet therefore carries the reconnaissance flow: when the Lead does
not yet know a brief's exact files, write scopes, or checks, it **may create a
reconnaissance task** — one teammate on a read-only task, recorded on the shared task
board like any other task, that states the question and asks for the facts (where the
code lives, which files a change touches, how the result should be verified). The
Lead then ends its turn; the report arrives as its next turn, and it splits and briefs
the real work from what the report establishes. Nothing blocks: the Lead never waits
on the scout.

Kept from the global Team surface (the catalog `guard` default): `subagent` — the
tool that starts a teammate — plus `send_message`, `list_agents`,
`interrupt_agent`, `team_task_create`, `team_task_list`, `team_task_get`, and
`team_task_update`. The board tools are admitted only while the root Session has
Team mode on, and the plugin turns that mode on for a Lead (see *Team mode*
below).

Refused while it stays listed (the catalog `guard` default): `wait_agent`. Every
class-`guard` row is named in the allow list so it stays visible, and an OFF one
is denied by the guard at execution — a monotonic guard is the seam, and it
reaches a global tool.

Team mode. The four `team_task_*` tools are admitted only while the Lead's root
Session has Team mode on, and the base bundle mounts `agent-team` with
`defaultEnabled: false`. The contract tells the Lead to record tasks, so
`constrain()` enables the mode for the Lead's root Session
(`agentTeams.setEnabled(agent, true)`) — best effort: a missing service, an
unreadable mode, or a refused write logs one warning and leaves the Lead
delegating without the board. The allow list already names all four task tools,
so when `tool-agent-team` observes the mode change and offers them, the Lead sees
them without being re-constrained. A mode switched off mid-session removes the
tools; switching it back on restores them for the same reason.

That one-name list is the catalog default, not a fixed law: a profile `tools`
override can empty it. The Lead's prompt
contract is generated from the policy `constrain()` actually resolved, so it
cannot contradict the Lead's own permissions: its refusal sentence names only the
tools present in the resolved deny list (singular/plural grammar, and the clause
is omitted entirely for an empty list), its "do not count on waiting" clause
appears only while `wait_agent` is denied, its "delegation" clause only
while `subagent` is (a profile toggle or a legacy `denyTools` can deny it), and its "cannot run shell
commands" claim appears only while both `bash` and `pwsh` are off the resolved
allow list or the gate could not be installed; while either shell tool is visible
with the gate active it instead states the
escalation-only rule (strictly wider `sandbox_permissions`, non-empty
`justification`, user approval, no wider mode at full access). The "cannot
write or edit files" and "cannot read files, search the workspace, or view
images" claims appear only while `write`/`edit` and
`read`/`read_image`/`glob`/`grep` are off the resolved allow list. The closing
sentence of that paragraph names the Lead's **actual** tools, derived from the same
resolved allow list (1/2/many joining; the Team tools stay a generic trailing phrase),
and an empty list is stated as "none of the preset's tools" rather than a dangling
list. The text never mentions plan mode: `exit_plan_mode` appears only as a tool name
inside that list, whatever the resolved list keeps. `leadContract()` called with no
arguments still returns the catalog-default text byte for byte.

Hidden, because the preset or the base bundle mounts them and the restriction
filters them: `read`, `read_image`, `glob`, `grep`, `write`,
`edit`, `job_*`, `schedule_*`, `web_search`, `web_fetch`,
`enter_worktree`, `exit_worktree`, `skill`. A tool that is not visible is also
absent from the prompt, because each tool's own prompt section gates on its
visibility. (`list_subagent_models` is kept by default as an ordinary `whitelist`
row, while `subagent_fork` defaults OFF. Plan mode is not in this list and not in the text:
making a plan stays allowed through `exit_plan_mode`, which the contract never
advertises.)

## Escalation-only shell

`bash` and `pwsh` are catalog `whitelist` rows that default ON, but they are not
normal sandboxed tools for a Lead. For each constrained Lead, `constrain()`
registers a prepended per-Agent `tools/pre-execute` listener
(`agent.ctx.on(...)`). It applies only when `exec.agent === agent` and
`exec.name` is `bash` or `pwsh`; other tools and teammates pass through
untouched.

At call time the listener resolves the Session's current effective sandbox mode
through the optional `sandboxPolicy` service:
`sandboxPolicy.resolve({ session: agent.session }).mode`. It denies when:

- the arguments are not an object, or `sandbox_permissions` is not one of the
  known sandbox modes;
- the Session is already at `danger-full-access`, because no mode is wider (the
  Full access preset also sets approval policy `never`);
- `sandbox_permissions` is absent, equal to, or weaker than the effective mode,
  so an equal/weaker no-op escalation cannot bypass the gate;
- `justification` is missing or blank, because tool-bash/tool-pwsh only call
  their approval path when both fields are present;
- the `sandboxPolicy` service or effective mode cannot be read at all (fail
  closed).

Only a strictly wider valid `sandbox_permissions` with a non-empty
`justification` delegates to `next()`. The gate never returns an `ask` decision
and never calls approval itself. The eligible call reaches tool-bash or
tool-pwsh, whose `approve*Escalation` calls `ctx.approval` once for that one
call. Because the listener is prepended, a normal call is refused before later
pre-execute policy can prompt; because the gate returns no `ask`, it adds no
second approval prompt of its own.

Refusal reasons are the model-facing strings in `shellEscalationDenial()`: a
normal call is told to request a strictly wider `sandbox_permissions` with a
non-empty `justification`; a full-access Session is told no wider mode exists;
unknown mode/arguments fail closed. Every reason offers the terminal tools
(when available) or delegation as the alternative. If the per-Agent listener
cannot be registered, `constrain()` logs one warning and registers a monotonic
`tools.guard` that denies both shell names for that Lead, so default-ON shell
tools never become ungated; the contract then uses its hidden-shell branch for
that Lead. Toggle `tools.bash`/`tools.pwsh` false to hide the
escalation path entirely for Leads constrained afterwards. The gate and the
default-ON catalog rows are host-plugin code: a running Host must restart so the
plugin reloads and existing Leads are re-constrained; a profile `tools` edit
alone does not remount the plugin.

## Per-tool toggles (the detail page)

`LEAD_TOOL_CATALOG` in `index.js` is the single source of truth for the tool
universe: 55 entries of `{ name, klass, def }`, fixed order, `klass` ∈
`whitelist` | `guard` | `none`. The client half (`client.js`) mirrors the array
verbatim and `verify.mjs` deep-compares the two.

| Class | Count | Toggle effect |
| --- | --- | --- |
| `whitelist` | 40 | ON ⇒ the name joins the Lead's allow list; OFF ⇒ omitted (the allow list hides it). |
| `guard` | 9 | Always named in the allow list ⇒ stays listed; OFF ⇒ denied by the guard; ON ⇒ no denial. |
| `none` | 6 | No effect. Rendered inoperative: `/goal`, `/plan`, `/compact` (commands, not tools), `plugin_manager`, `plugin_market` (disabled rows), `structured_output` (child-only). |

Defaults — ON is what the Lead can use today (12 + 8):

- ON: `ask_user_question`, `timeline_tree`, `timeline_tasks`, `timeline_pull`,
  `timeline_read`, `timeline_reply`, `todo_write`, `bash`, `pwsh`,
  `exit_plan_mode`, `list_subagent_models`, `present`
  (whitelist; `bash`/`pwsh` only through the
  escalation-only gate)
  and `subagent`, `send_message`, `list_agents`, `interrupt_agent`,
  `team_task_create`, `team_task_list`, `team_task_get`, `team_task_update`
  (guard).
- OFF: `subagent_fork`, `read`, `read_image`, `glob`, `grep`, native Computer use
  (`cua_run_code`, the tool the standard preset's `tool-cua` row exposes), and
  every other `whitelist` row except those above;
  `wait_agent` (guard).

Semantics. A `whitelist` tool is kept iff `tools[name] ?? def`; a `guard` tool is
always named in the allow list and denied iff `tools[name] ?? def` is OFF. The
page writes one dictionary key per toggle
(`{ op: 'set', path: ['tools', name], value }`); an absent key means "use the
catalog default", so new catalog entries inherit theirs.

The live tool universe. The static catalog cannot know about a tool some **other
bundle** mounts after this plugin was written (the Timeline bundle's five tools
were such a case, hand-added to the catalog). So the page also asks the running
Host for its **live** mount set: `index.js` registers the logical RPC channel
`/lead-agent-only-leads` with the one endpoint `catalog` (the plugin's own
`connection` and `webServer`, both optional — a headless composition simply has
no page to serve; registration waits for both so it never runs before the
WebServer it registers with),
served by `buildLiveCatalog({ readAll })` as
`{ revision: string, live: boolean, tools: Array<{ name, description, klass, def, live }> }`.
Rows are plain metadata — the registry's `execute`/`output` fields never cross
the wire — and a read failure (the registry's unavailable error) degrades to the
full known catalog with `live: false` instead of failing; `revision` counts the
live names so a changed mount set is cache-bustable. The endpoint is **owner-only**
(the Timeline storage precedent): a foreign principal or any other endpoint gets
`{ ok: false, error: { code: 'lead-agent-only-leads/forbidden' } }`.

The client page fetches the payload once per mount (3 s timeout) and **merges**
it into the static baseline: known names keep their catalog class/default and
gain the served description, catalog-external names append after the baseline,
sorted, as `whitelist` rows. Catalog-external rows default OFF and
render an "extra row, OFF by default" note. That includes the eight tools of
`@deepseek-ai/dsh-experimental-terminal-bundle`
(`terminal_close`, `terminal_list`, `terminal_open`, `terminal_read`,
`terminal_send`, `terminal_signal`, `user_terminal_list`, `user_terminal_read`):
they are catalog-external and default OFF too. Both halves carry the same
`DEFAULT_ON_LIVE_TOOLS` set (empty: no catalog-external tool defaults ON) —
`buildLiveCatalog()` serves `def: true` only for names in that set and the
client's `mergeLiveRows()` computes the same default by name — so a fresh page
and a fresh Lead agree. A malformed
payload, a refused or timed-out call, or a missing connection/webServer falls
back to the static baseline with a one-line notice; the enforcement below is
independent of the page, so a failed read changes nothing the Lead experiences.

Display grouping. The page renders **package sections**, not class sections.
`client.js` carries `TOOL_PROVIDERS`, generated from the Tool Package Map in
DSH's generated `docs/tool-catalog.md` for names that catalog attributes to one
package, plus the Timeline bundle and the first-party command definitions. DSH's
tool registry exposes no registering fiber/plugin/package for a live tool (a
`ToolDefinition` carries schema and runtime fields only, and `tools/change` has
no payload), so this table is a *shipped-catalog* association, not live
ownership. Names the catalog attributes to more than one package (`bash`,
`pwsh`) or does not name are rendered under the trailing localized **Other
tools** group instead of being guessed. `PROVIDER_GROUP_ALIASES` folds the
terminal bundle's `tool-terminal` and `terminal-panel` packages into the one
`@deepseek-ai/dsh-experimental-terminal-bundle` group a reader sees as the
plugin. Rows keep their `klass`, which still drives the toggle; guard rows
carry a badge, not-toggleable rows keep their
action badge, and a page note explains the three behaviors. Grouping changes
neither the merge order nor the enforcement rule.

Enforcement follows the same rule: a **catalog-external** tool the scope really
mounts is kept when `tools[name]` is true (or when the name is in
`DEFAULT_ON_LIVE_TOOLS`, which is empty today); it trails the catalog-ordered
keep list, sorted. An untoggled extra stays hidden — OFF by default — and an
explicit `tools[name] = false` hides an opted-in extra. A
legacy `leadTools` still wins wholesale, so the implicit rule never fires on top
of an explicit list.

Two honest limits. First, the merge runs only when the page mounts and only the
RPC answers: tools mounted later than that are invisible until a re-mount or a
Host restart, and a Lead constrained before a toggle edit keeps its old surface
(the usual volatile-config timing). Second, `constrain()` reads the scope once at
Agent creation, but it names the catalog keep and guard rows in advance. Tools
from an already-included AgentToolRegistry that appear only after their feature
turns on (the Team tools, `exit_plan_mode`) therefore remain usable. A tool name
from a bundle mounted **after** a given Lead was created, or a catalog-external
tool that was not configured, is not in that Lead's allow list; a toggle edit
only reaches Leads constrained afterwards.

Precedence. An explicitly configured legacy `leadTools`/`denyTools` array wins
**wholesale** for its own list, and the catalog is not consulted for that list —
so a legacy `leadTools` also drops the always-kept `guard` rows, and the page
shows a notice while one is set. Absence of the key — not an empty array — is
what selects the catalog, which is why both keys are declared volatile and
**without** a schema default.

Prompt preview. The page leads with the contract text the current selection
produces, quoted above the package groups. `client.js` carries a hand-kept mirror
of `leadContract()` plus a mirror of the keep/deny resolution (catalog toggles, or
a legacy `leadTools`/`denyTools` array wholesale — the quote follows the override,
since the toggles do not drive policy then), and `verify.mjs` asserts the two
builders agree byte for byte — the frozen no-argument text included — for the
catalog default, an `ask_user_question`-off selection, a `bash`/`pwsh`-off
selection (which pins the hidden-shell branch), a `grep`-only selection (which
pins the `readersHidden` branch), and
a legacy override. Honest limitation: the host derives
`shellHidden`/`writersHidden`/`readersHidden` and the named tool list from the
live `reachable` scope `constrain()` reads, which the client cannot see; the
preview reports the resolved keep list as if every name were mounted, so it can
name a tool the profile does not mount, while the live prompt drops it. The
preview is a reading aid, not a second source of policy: nothing reads it back and
it changes no behaviour.

Apply timing. `tools` (and the two legacy keys) are volatile, so a page edit is
committed into the running config in place and does not remount the plugin. The
keep and deny lists are resolved inside `constrain()` from that live config, so a
change reaches **Leads constrained afterwards**; a Lead that is already
constrained keeps the surface it was constrained with and is not re-constrained by
a config edit. A preset change is reconciled live instead (see *How the plugin
finds its Leads*). First-time discovery of the
client half needs one Host restart; later `client.js` edits hot-reload.

Fail-open fix. An outcome that resolves to no keepable name still calls
`restrict({ allow: [] })` — hiding the whole inherited surface — instead of
leaving the Lead holding every tool. The **origin** of the keep list decides what
a zero result means:

The exact allow list is applied even when it happens to name every currently
visible tool. Skipping the restriction in that case would leave the Lead open to
an unlisted tool a provider offers later. Conversely, an allow name the registry
does not know is pruned rather than making the restriction fail, so
`team_task_*` and `exit_plan_mode` are admitted in advance when their included
registries can offer them, and dropped when their feature is not mounted.

- an empty keep list — an explicit empty `leadTools` — restricts to nothing;
- every `whitelist` toggle off keeps exactly the class-`guard` rows (the
  delegation tool and the Team tools), never the whole surface;
- a **toggle-derived** list whose names are all absent from the scope (every
  whitelist toggle off except `pwsh`, say, on Linux) behaves the same way, and the
  warning names the tools that are not mounted. This path is reachable from the
  page, so it fails closed rather than handing the Lead `bash` and `write`;
- names known but **none restrictable** (an Agent-scope tool) also keeps
  nothing;
- the **one** retained warn-and-keep path is an explicit legacy `leadTools` row
  config whose names are all absent from the scope: the user spoke in tool names
  about a scope the plugin did not choose, so the preset surface is left intact
  and a warning is logged.

The page is the bundle's keyed `plugins.bundle.config` cell, with
`key: 'dsh-lead-agent-only-leads'`, registered by the client half on this plugin's own detail page; the Host suppresses the
auto-generated generic config page for this row
(`settings.configure({ auto: false })`, `index.js`).

Schema resolution. `Config` needs the real `@deepseek-ai/schemastery`, not a bare
standard-schema object: the loader decides "volatile-only, no remount" from
`~standard.vendor === 'schemastery'` plus the schema's `meta`/`type`/`dict`
(`vendor/loader/src/config/diff.ts`), the settings service needs `toJSON()` and
the same node shape (`packages/settings/settings/src/index.ts` `schema()`), and
the commit walks cosmokit `Volatile` references (`vendor/loader/src/config/entry.ts`
`_commitVolatile`). The bundle ships **no `node_modules`**; `resolveSchemaLibrary()`
in `index.js` loads the library from the Host that loaded the plugin — the
plugin's own location first (a marketplace install that fetched dependencies),
then the running process entry, then `$DSH_HARNESS_CHECKOUT` through the pnpm
workspace's hoisted store. If none resolves, `Config` is `undefined`: the loader
skips validation, `apply()` still enforces the catalog defaults, and the settings
page is absent because no namespace is served.

## Config

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `preset` | `string` | `lead-agent-only-leads` | Preset whose Leads get the contract. |
| `tools` | `Record<string, boolean>` (volatile) | `{}` — catalog defaults | Per-tool overrides; an absent key means "use the catalog default". |
| `leadTools` | `string[]` (volatile, no default) | catalog whitelist ON | Legacy explicit keep list; wins wholesale when present. Names the scope cannot restrict are pruned. An explicit empty array keeps nothing. |
| `denyTools` | `string[]` (volatile, no default) | catalog guard OFF (`wait_agent`) | Legacy explicit deny list; wins wholesale when present. `[]` removes the guard. |

## Invariants

1. Only Agents composed under the configured preset are touched, and only the
   **Lead** of one: the preset is read from the live session projection
   (`presetForSession`), the role from the Team roster. A teammate, an unrelated
   preset, and a provider-owned worker keep their full surface.
2. A Lead's session may be re-presetted while it is still blank, and a session
   whose creation header names an older preset is still classified by the preset
   it currently runs. The plugin listens for the preset change, re-reads the
   projection, and both applies and **lifts** its contribution.
3. Everything this plugin adds is released on preset change, on Agent disposal,
   and on plugin unload. Nothing is registered on the Host composition, so an
   uninstall leaves no residue.
4. `wait_agent` remains in the model's tool list. While the resolved deny list
   contains it (the catalog default), it is refused with actionable text:
   "wait_agent is disabled for a non-blocking Lead: end your turn instead." A
   profile `tools` override that turns it back on removes both the denial and the
   contract's refusal sentence.
5. The Lead's prompt section is named `lead-agent-only-leads:contract` and ordered 650 —
   after `TEAM_POLICY` (600), which is where the generic "The Lead must wait for
   required teammates before giving the final answer" lives. The section names
   that instruction and supersedes it. Its body is generated from the resolved
   keep/deny lists, so it describes the surface the Lead actually has: the
   refusal sentence, the shell statement, the writer/reading claims, and the resolved tool list it
   closes with each follow the policy `constrain()` resolved, and an unreadable
   scope keeps the conservative catalog wording. The text never mentions plan mode
   (only the `exit_plan_mode` tool name may appear, inside that list). The
   no-argument `leadContract()` text is the frozen catalog-default text (2004 UTF-8
   bytes, sha256
   `13460d4c0a889438aa4a2943bdcf942c5822d527127610ced58ed2e78dee6fdc`), and
   `verify.mjs` asserts those exact values.
6. The plugin fails safe. A configured name the registry rejects is dropped and
   the remaining allow list still applies. Everything that resolves to "keep
   nothing" restricts the Lead to nothing rather than leaving it unrestricted: an
   empty keep list (all `whitelist` toggles off, or an explicit empty
   `leadTools`), a toggle-derived list whose names are all absent from the scope,
   and a list whose names are known but none restrictable. The only retained
   warn-and-keep path is an explicit legacy `leadTools` whose names are all
   absent from the scope, which keeps the preset tools and logs a warning. The
   Host never fails to boot because of this plugin.
7. The plugin never decides from a stale creation fact or a once-captured service
   handle. When the preset cannot be resolved yet, the classification is retried
   — on service availability and on preset/session events — and an Agent that
   could be this preset's Lead is kept constrained rather than released as "not
   this preset"; a resolved non-Lead preset, a resolved non-Lead role, or a
   composition that can never provide the preset registry releases it (see *How
   the plugin finds its Leads*).
8. The tool universe the page shows is the running Host's, not just this file's:
   `buildLiveCatalog()` serves it over the plugin's own RPC channel, owner-only,
   degrading to the known catalog on a failed read. Catalog-external tools the
   scope mounts are implicit `whitelist` rows. `DEFAULT_ON_LIVE_TOOLS` is empty,
   so every catalog-external tool (including the terminal bundle's) is **OFF by
   default and never granted implicitly**; an explicit `tools[name] = true`
   opts one in, and `tools[name] = false` hides it. A non-empty
   `DEFAULT_ON_LIVE_TOOLS` would make named extras default ON when mounted. Both
   defaults apply only to Leads constrained
   afterwards. The page's fallback (malformed payload, refused call, timeout, no
   connection) is the static baseline, and no failure path changes enforcement.
9. Default-ON `bash`/`pwsh` are escalation-only. The per-Agent `tools/pre-execute`
   gate permits a call only when the Session's current effective mode resolves,
   `sandbox_permissions` is a valid mode strictly wider than that mode, and
   `justification` is a non-empty string; otherwise it denies before any approval.
   It never returns `ask`, so the eligible call reaches tool-bash/tool-pwsh's
   `approve*Escalation` exactly once. A `danger-full-access` Session has no wider
   mode and denies every shell call. Missing/throwing/unknown `sandboxPolicy`,
   malformed arguments, and gate-registration failure all fail closed. The gate is
   per-Agent and released with the Lead; teammates are unaffected.

## Non-goals

- It does not remove `wait_agent` from the catalog. Achieving that would mean
  disabling the profile-wide Agent Teams tool plugin and re-registering all nine
  Team tools here, changing every other session's Team tools for one catalog
  entry that is already refused.
- It does not stop teammates from waiting on each other. That is their job.
- It does not let the Lead run normal sandboxed shell commands. `bash`/`pwsh`
  default ON only to request a strictly wider permission with the user's
  one-shot approval; every other shell call is refused, and a session already at
  `danger-full-access` has no wider mode to request.
- It does not make the Lead permanently blind. `read`, `read_image`, `glob`, and
  `grep` stay in the catalog and on the detail page, so a profile can turn them
  back on for the Lead; by default they are OFF, and a teammate does the reading
  and searching.
