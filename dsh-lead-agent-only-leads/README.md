# dsh-lead-agent-only-leads

English | [中文](README.zh.md)

A DeepSeek Harness bundle that adds a **Lead agent only leads** preset: a Team Lead
that hands every job to teammates and stays available to the user. Shell tools are
available only as one-shot escalation requests approved by the user; normal
sandboxed shell calls are refused. The Lead cannot read or search the workspace,
cannot view images, cannot write files, and cannot wait for a teammate to finish —
but it keeps every tool it needs to start a teammate, steer it, present the result,
and answer:

| | Standard Lead | Lead agent only leads |
| --- | --- | --- |
| Shell (`bash`, `pwsh`) | yes | escalation requests only — strictly wider `sandbox_permissions` + `justification`, then user approval; normal calls refused |
| File writes (`write`, `edit`) | yes | **no** |
| Reading and search (`read`, `read_image`, `glob`, `grep`) | yes | **no** |
| Jobs, scheduling, web | yes | **no** |
| Computer use (`cua_run_code`) | yes | **no** |
| `ask_user_question`, planning | yes | yes — Timeline tools (`timeline_tree` … `timeline_reply`) when the Timeline bundle is enabled, otherwise `todo_write` |
| Plan mode (`exit_plan_mode`) | yes | yes — the tool stays enabled; the contract neither mentions nor encourages planning |
| `present` (file and image cards) | yes | yes |
| `subagent` (starts a teammate), `send_message`, `list_agents`, `interrupt_agent`, task board | yes | yes |
| `wait_agent` | yes | listed; **refused** by default |
| `subagent_fork` | yes | no — default OFF; an explicit toggle keeps it |
| `list_subagent_models` | yes | yes — default ON |
| Teammates | standard | **standard** |

`bash` and `pwsh` are **ON by default but escalation-only**. `constrain()` registers
a per-Agent `tools/pre-execute` gate for both names. A normal call is denied; a
call is allowed only when `sandbox_permissions` is strictly wider than the
Session's current effective sandbox mode (resolved through `sandboxPolicy`) and
`justification` is a non-empty string. That allowed call then reaches
tool-bash/tool-pwsh's own `approve*Escalation` path, which asks the user for that
one call; the gate never asks itself, so there is no double prompt. Equal or
weaker targets, a missing/blank justification, unreadable arguments, an unknown
mode, and any session already at `danger-full-access` (where no wider mode
exists) are refused. If the effective mode cannot be resolved, or if the gate
cannot be installed, shell calls are refused (fail closed). The gate is
per-Agent: teammates keep their normal bash surface. The terminal tools are
separate, catalog-external, and default OFF; an explicit toggle opts one in.

In the current DSH the delegation and messaging tools (`subagent`, `send_message`,
`list_agents`, `wait_agent`) are ordinary **global** tools: the base bundle mounts
`tool-subagent-control` and `tool-subagent` in the Host composition, and a
teammate is started with `subagent` — `spawn_teammate` no longer exists. The four
`team_task_*` tools are inherited too, but `tool-agent-team` registers them in an
`AgentToolRegistry` and offers them to an Agent only while its root Session has
Team mode on; `exit_plan_mode` is offered by plan mode only while plan mode is
selected. DSH permits an allow list to name an included registry's unscoped
entries **in advance**, before the Agent sees them, so the catalog treats every
coordination tool as a `guard` row. `constrain()` names all nine guard rows — and
the catalog keep names, including `exit_plan_mode` — in the allow list even when
they are not visible yet. The Team tools become visible as soon as Team mode
turns on, and `exit_plan_mode` appears when plan mode starts. A row that is OFF
is **refused at execution** by the guard instead of disappearing. `wait_agent` is
an OFF-by-default guard row, so it stays listed and its refusal names the
replacement (`send_message` / ending the turn); `subagent` is an ON-by-default
guard row, because handing work out is the Lead's entire job.

The Lead's **prompt contract is generated from the resolved policy**, so its
refusal sentence names only the tools actually denied, its shell statement,
writer, and reading claims follow the resolved allow list, and its closing claim
sentence names the Lead's **actual preset tools** — derived from that same allow
list, with the Team tools and the delegation tool kept as a generic phrase — so
the text cannot go stale when the catalog changes. When a shell tool is visible
and its gate is installed, the contract states the escalation-only rule (strictly wider
`sandbox_permissions`, non-empty `justification`, user approval, and no wider
mode at full access); when both shell tools are hidden — or the gate could not be
installed and the fallback guard denies them — it says the Lead cannot run shell
commands. It never contradicts the permissions the Lead really has.
`exit_plan_mode` stays an enabled tool — making a plan is allowed — but the
contract never mentions plan mode or planning; it only names the tool inside the
resolved list. `list_subagent_models` is an ordinary `whitelist` row that
defaults ON, while `subagent_fork` is an ordinary `whitelist` row that defaults
OFF: an explicit ON keeps the fork, and the default hides it. `list_subagent_models`
is registered only when a preset mounts the delegation tool with
`modelDiscovery: true`, so a profile whose delegation row omits it has no such
tool.

Teammates are ordinary agents: they may block, they may wait on each other, and
they do the writing. The restriction and the guard apply to the Lead's own Agent
scope only, so nothing else in the profile changes.

## Install

The bundle is a normal workspace plugin. Point the installer at the directory:

```
plugin_manager({ action: "install_bundle", target: "/path/to/deepseek-harness-plugins/dsh-lead-agent-only-leads" })
```

That registers the bundle in the profile, links the package, and appends its
patch. Restart the Host so the new patch is loaded, then pick **Lead agent only
leads** when starting a session in the Web UI.

**Upgrading an installed profile.** The Web editor writes a full
`preset-lead-agent-only-leads` row (its `config.plugins` list included) into the
profile's own `cordis.patch.yml`, and that user layer overrides the bundle row by
id. A row saved under an earlier bundle revision keeps the retired
`tool-subagent-list-agents` row and the old `modelSelectionSettings` config, so
delete that row from the profile patch (or re-save the preset in the Web editor)
after upgrading. The bundle patch itself already carries the current `standard`
rows and configs.

Beyond a local checkout, the bundle travels by tarball or Git: `npm pack` in this directory
produces a tarball that installs by absolute path (or an `https:` URL), and a clone installs by Git with a
subdirectory selector, because this repository has no root `package.json`. Only the path/`link:` route is
registry-free, because the Host supplies the dependency; a tarball or Git install also resolves its one
declared dependency, `@deepseek-ai/schemastery@3.20.1`, from the registry, so it needs a reachable
registry, or that dependency already present on the host:

```sh
npm pack    # -> dsh-<name>-<version>.tgz (local only; nothing is published)
```

```js
plugin_manager({ action: "install_bundle", target: "/abs/path/dsh-<name>-<version>.tgz" })
plugin_manager({ action: "install_bundle", target: "git+https://github.com/jinluchang/deepseek-harness-plugins.git#<commit>&path:/dsh-<name>" })
```

Nothing here is published to an npm registry.

## Use

Start a new session and choose the `Lead agent only leads` preset (the composer's preset
seat lists it as *Lead agent only leads*). The shared task board exists only while the root
Session has Team mode on, so the plugin turns it on when it constrains a Lead — the same
selection as **Use Agent Teams** in the model and reasoning menu. Switch it off mid-session
and the Team tools disappear from the Lead and its tree; switch it back on and they return
without another constrain, because the Lead's allow list already names them. The delegation,
messaging, and `list_agents` controls work either way. The Lead
will delegate: give it a task, and it briefs a teammate and comes straight back to
you. Teammate reports arrive as new turns, so you can keep talking while work is in
flight.

Because the Lead cannot read, search, or list the repository, it may not know a
brief's exact files or checks up front. Its contract therefore folds reconnaissance
into the brief bullet: to know those files or checks it **may create a reconnaissance
task** — one teammate on a **read-only task**, recorded on the shared board like any
other task, that states the question and asks for the facts (where the code lives,
which files a change touches, how the result should be verified). The Lead then ends
its turn: the report arrives as its next turn, and it splits and briefs the real work
from what that report establishes. Nothing blocks: the Lead never waits on the scout.

## How a Lead is identified

Two live facts decide whether an Agent gets the contract: the preset its session
runs **right now**, and whether it is a Team Lead. The preset is read from the Host's
live preset projection for the session (`presetForSession`), not from the
session's creation header. The header records what the session was created under
and is never re-stamped, so a session created as `standard` and later resumed or
re-presetted under **Lead agent only leads** still carries `standard` in its
header for its whole life even though every turn runs under the Lead
composition. Trusting that header is what once let such a Lead run unrestricted
for an entire session; restarting DSH did not heal it, it merely started a
different session whose header named the Lead preset.

Those lookups rely on Host services that can start after this plugin does, so the
plugin resolves them lazily, re-checks every Agent when they appear, and
re-reconciles whenever a session switches preset. While the authoritative preset
cannot be read it fails closed rather than guessing: "cannot tell yet" is never
treated as "not this preset", a Lead that is already constrained is not released
because a lookup was temporarily unavailable, and an Agent that could be the
Lead is kept constrained and re-checked instead of being left unrestricted. If
the preset then turns out to be another one, that Agent is released. The Team side asks
the roster when the mounted Team service exposes a membership probe; the current
Agent Teams service does not, so the plugin falls back to the root Session — the
Lead by construction, because every teammate is its descendant. That hold
applies only where the composition could still provide the preset: a Host that
never mounts the preset registry (the headless bundle) has no preset to enforce,
so its Agents are left alone rather than held restricted, while the Web profile,
which does mount it, keeps the first-turn guarantee. Once the decision lands, the
next step's tool list reflects it — no Host restart needed. (A step already in
flight finishes first.)

## Detail page

The bundle ships a **Lead agent only leads** page on this plugin's own Plugins detail
page (keyed config cell `dsh-lead-agent-only-leads`), driven by the Host's `configForms` namespace for the
`lead-agent-only-leads` row. It lists the whole tool universe grouped by the plugin
package (or multi-package bundle) that ships each tool in DSH's generated tool catalog, with a per-row
description, class badge, and default, and writes one dictionary key per toggle.
DSH's tool registry exposes no registering fiber/plugin for a live tool, so this is a
*shipped-catalog* grouping: a name the catalog attributes to more than one package
(`bash`, `pwsh`) or that only the live registry reports is placed in the trailing
**Other tools** group rather than attributed by guesswork. The terminal bundle's
`tool-terminal` and `terminal-panel` packages fold into one
`@deepseek-ai/dsh-experimental-terminal-bundle` group, because the bundle is the
plugin a reader sees.

The toggles still fall into three mechanisms (the page labels guard rows and
not-toggleable rows; the group headers are packages):

- **Whitelist** (40) — preset-, global-, or dynamically offered tools; ON keeps
  the tool, OFF hides it. Defaults ON: `ask_user_question`, the five Timeline tools
  (`timeline_tree`, `timeline_tasks`, `timeline_pull`, `timeline_read`,
  `timeline_reply`), `todo_write`, `bash`, `pwsh`, `exit_plan_mode`,
  `list_subagent_models`, `present`;
  every other row — `subagent_fork`, the four reading tools (`read`, `read_image`,
  `glob`, `grep`), and native Computer use (`cua_run_code`) included — defaults
  OFF. `bash` and `pwsh` are visible only through the
  escalation-only gate described above; turning them OFF is still the way to hide
  the escalation path entirely.

  The five Timeline tools and `todo_write` are a mutually exclusive planning
  pair: while the Timeline bundle is enabled (any Timeline tool visible) the
  Timeline tools are the planning tools and `todo_write` steps aside; with the
  bundle off, `todo_write` is restored so the Lead never loses a planning tool.
  An explicit toggle wins either way.
- **Guard** (9) — the delegation tool and the eight Team tools. They are named
  in the Lead's allow list even while a Team row is not yet offered; OFF refuses
  them through the guard instead of hiding them. Defaults ON: `subagent` and
  the seven steered Team controls. Defaults OFF: `wait_agent`.
- **No effect** (6) — `/goal`, `/plan`, `/compact` (commands, not tools),
  `plugin_manager`, `plugin_market` (not mounted in this profile), and
  `structured_output` (only appears inside a delegated child). Shown disabled,
  with a *not toggleable* badge where the switch would be. These rows no longer
  render a `default on/off` line: that label was inert, because the plugin
  ignores `none` entries entirely, so only togglable rows show their default.

The page also reflects the **live** tool universe, not just the built-in catalog: on mount it
fetches the running Host's mount set over the plugin's own RPC channel
(`/lead-agent-only-leads`, endpoint `catalog`, owner-only) and merges it into the static
baseline — known rows gain their served description, and a tool some other bundle mounts that
the catalog does not know appears as an extra row, sorted after the baseline, flagged as
*live-registry row*. Extra rows join the group of their shipped package when the catalog names
one; the rest, and the ambiguous shell names, stay under **Other tools**. Ordinary extras are
OFF by default and render an *OFF by default* note; the eight tools shipped by
`@deepseek-ai/dsh-experimental-terminal-bundle` (`terminal_close`, `terminal_list`,
`terminal_open`, `terminal_read`, `terminal_send`, `terminal_signal`, `user_terminal_list`,
`user_terminal_read`) are catalog-external too and default OFF like every other extra.
Enforcement follows the same rule: a catalog-external tool is kept only when you explicitly
turn it ON. The default applies only to Leads constrained
afterwards. A failed, refused, or timed-out read falls back to the built-in catalog
with a one-line notice, and no failure path changes what the Lead actually experiences.
`buildLiveCatalog()` never ships the registry's runtime fields (`execute`/`output`) over the
wire, and a registry that cannot be read degrades to `live: false` instead of erroring.

The page **leads with the Lead contract prompt the current selection produces**, shown as a
quote above the groups: it is the text `constrain()` hands the Lead's system prompt, so the
page can be read as "this is what the Lead will be told". `client.js` mirrors the host's
`leadContract()` and the same keep/deny resolution (catalog toggles, or a legacy
`leadTools`/`denyTools` array wholesale — the quote follows that override too, because the
toggles stop driving policy then), and `verify.mjs` compares the two builders byte for byte for
the catalog default, an `ask_user_question`-off selection, a `bash`/`pwsh`-off selection (which
pins the hidden-shell branch), a `grep`-only selection (which pins the `readersHidden` branch),
and a legacy override. Honest limit: the client derives the shell statement, the writer/reading claims, and the named tool list
from this page's catalog plus the toggles and cannot read the host's live `reachable` scope, so
a tool the profile does not mount still appears in the preview, where the live prompt drops it.
The quote updates with every toggle, because it is computed from the same live snapshot the rows
render.

Toggles are **volatile**: an edit is committed into the running config without
remounting the plugin, so it applies to **Leads constrained afterwards**; a Lead
that is already constrained keeps the surface it was constrained with. The
escalation-only shell gate and the default-ON shell rows are **host plugin code**:
restart the Host so the running plugin reloads and existing Leads are
re-constrained. The first install needs one Host restart for the client half to be
discovered; later `client.js` edits hot-reload.

The bundle ships **no `node_modules`**. `index.js` resolves the config-schema
library (`@deepseek-ai/schemastery`) from the Host that loaded it: a normal
import first (a marketplace install that fetched dependencies), then the running
process entry, then `$DSH_HARNESS_CHECKOUT` through the workspace's hoisted store.
Offline and restart-safe. If none resolves, the plugin still enforces the catalog
defaults; only the detail page is absent, because no config namespace exists.

Turning every whitelist toggle off hides every preset tool: the restriction still
runs and the Lead keeps exactly the guard rows (its delegation and Team tools) —
never the whole surface. A toggle list whose tools are not mounted in this scope
(everything off except `pwsh`, say, on Linux) behaves the same way, and the
warning names the tools that are not mounted. The only path that leaves the
preset surface intact is an explicit legacy `leadTools` row config whose names
are all absent from the scope. An explicitly configured legacy
`leadTools`/`denyTools` array still wins wholesale over the catalog for its own
list — a legacy `leadTools` list also drops the always-kept guard rows, so write
one only if you mean it — and the page shows a notice while one is set.

## Files

| File | What it is |
| --- | --- |
| `cordis.patch.yml` | Two host rows: the plugin, and the preset declaration. |
| `index.js` | The plugin: per-Agent restriction, denial guard, escalation-only shell gate, prompt contract, catalog, `Config`. |
| `client.js` | Client half: the `Lead agent only leads` detail page and the mirrored `LEAD_TOOL_CATALOG`. |
| `locale/*.json` | Marketplace metadata (title/description). |
| `verify.mjs` | Offline check suite — `node verify.mjs`. |
| `CONTRACT.md` | Frozen interface, invariants, non-goals. |
| `package.json` | Bundle manifest (`dsh.bundle.patch`, `dsh.client`). |

## Configure

Row config, in the profile patch. The detail page writes `tools`; these keys
are the manual equivalent:

```yaml
- id: lead-agent-only-leads
  config:
    preset: lead-agent-only-leads     # which preset gets the contract
    tools:                            # per-tool toggles; absent key = catalog default
      bash: false                     # optional: hide the escalation-only shell path (default ON)
    leadTools: [ask_user_question, todo_write]   # legacy: explicit keep list, wins wholesale
    denyTools: []                     # legacy: explicit deny list; [] removes the guard
```

`tools` and the two legacy keys are volatile, so an edit reaches Leads created
afterwards without a plugin remount. Every `leadTools` name the scope cannot
restrict is pruned rather than fatal; an explicit empty `leadTools` keeps
**nothing** (the "all off" intent), and `denyTools: []` removes the guard.

## Verify

```
node verify.mjs
```

The checks cover the pure helpers, the `Config` schema shape, the catalog and its
defaults (the reading tools and `subagent_fork` off, `bash`/`pwsh`,
`exit_plan_mode`, `list_subagent_models`, and `present` on, in catalog order), the
live-universe merge (`buildLiveCatalog()`: catalog order kept, extras appended
sorted with all catalog-external tools default OFF including the terminal bundle,
graceful degradation on a throwing root), the live-mirror enforcement rule (an
explicitly toggled-ON catalog-external tool survives `constrain()`, an untoggled
ordinary extra stays hidden, mounted terminal-bundle tools stay hidden by default
and honor an explicit ON), the RPC channel (owner-only,
forbidden for a foreign principal, optional when no connection is mounted), and the
config-aware contract text
(the frozen no-argument bytes and hash, the no-plan-mode invariant, the merged
reconnaissance bullet asserted byte for byte, the resolved-tool-list sentence and its
1/2/many/empty renderings, an empty deny list, a `subagent`-only deny, the gated
shell/writer/reading claims, and the text the plugin
actually registers under a delegation opt-in override shape), the plugin's
behaviour against a model of the inherited surface (the preset rows plus the base
bundle's inherited Team rows, tools that their provider offers only after Team or
plan mode turns on, and a scope that does not mount `exit_plan_mode`), the
escalation-only shell gate (normal/equal/weaker calls denied, strictly wider
`workspace-write`/`danger-full-access` requests delegated, missing/blank
justification and malformed arguments refused, per-Session mode resolution,
full-access refusal, missing/throwing/unknown `sandboxPolicy` failing closed, a
teammate left ungated, and install failure falling back to a deny guard), the
toggle→keep/deny mapping including the all-off, explicit-`subagent_fork`-ON, and
unknown-names cases, the
classification contract (the creation header never decides, the Session
projection does, a registry that activates after apply re-reconciles and releases
a genuine non-Lead, the selection payload and `session/event` both re-reconcile,
a selection observed before the Agent is published applies at creation and its
memory is bounded — consumed once, evicted oldest-first past 64 entries, dropped
on disposal — with a one-shot unresolved warning re-armed by a resolved decision,
and fail-closed follows composition capability so a registry-less Host is not
over-restricted), a
deep-parse of the patch that proves this preset mounts the shipped
`standard` rows in the same order and config, with exactly one documented
difference — the deliberate plan-mode `section` text override, pinned
paragraph for paragraph so an accidental edit still fails — and a real load of `client.js` through a stubbed
module loader that deep-compares the host and client catalogs, mirrors the
contract-preview builder byte for byte, and exercises the live-universe fetch
(merge, malformed-payload fallback, refused/absent connection). The suite needs no live Host; it
reads the harness checkout for `js-yaml` and `standard.patch.yml`, and the one
aggregate deep-parse check is skipped when the checkout is unreachable.

## Why it is built this way

The preset deliberately duplicates the `standard` plugin list instead of being
narrow. A teammate inherits the Lead's preset generation, so a narrow preset
would make the teammates non-standard too; the reduction has to happen per Agent
scope at runtime. `CONTRACT.md` explains the seam, what it can and cannot do, and
why the catalog refuses `wait_agent` with a guard while keeping
`list_subagent_models` as a default-ON ordinary whitelist row and
`subagent_fork` as a default-OFF one.

## License and third-party notices

This bundle is licensed under **GPL-3.0-or-later**; the canonical GNU GPL v3 text ships with it as
[LICENSE](LICENSE), and the "or later" grant lives in the `license` field of `package.json` and in this
notice, not in the unchanged license text.

Copyright (c) 2026 Luchang Jin.

`cordis.patch.yml` contains an 11-line plan-mode system-prompt section adapted from DeepSeek Harness:
its third paragraph is this plugin's documented Timeline-routing override and the rest is reproduced
unchanged. DeepSeek Harness is licensed under the MIT License (Copyright (c) 2026 DeepSeek); that
license applies to the adapted text alone and does not extend to the rest of this bundle. Provenance:
`packages/bundle/web-app/presets/standard.patch.yml:65`. The embedded 11-line block is 2,610 bytes
without a trailing LF (sha256
`f13bccea2cc4c416527fa57e14d0ba9d90d2a15ee10df383f755c308c459f29d`) or 2,611 bytes with one (sha256
`a4e1527d6e4b0edb9abdac0d8598687cb59bb4de9d86e3a450c5402f2021129e`); the upstream text is 2,361/2,362
bytes (sha256 `8b0eb8781e632179d861645688dedb1302e5b3aca904d7579f1adb1d02a2dd62` /
`eab4c75ea563561b1b70dec5ec228564281b979f3b610ec0adacadb435c08951`). See
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for the complete notice; the MIT text follows.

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
