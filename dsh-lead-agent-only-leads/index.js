/**
 * Host half of `dsh-lead-agent-only-leads`: keep a Team Lead non-blocking.
 *
 * The `lead-agent-only-leads` preset (inserted by this bundle's patch) carries the full
 * standard environment, because a teammate spawned by a Team Lead joins the
 * Lead's exact preset generation — a narrower preset would narrow the teammates
 * too, and teammates must stay ordinary agents that may block on each other.
 * The Lead-only asymmetry is therefore applied here, per Agent scope, once the
 * Agent exists.
 *
 * Per-Agent scope is what makes the asymmetry safe:
 *
 * - Tools a preset or the base bundle mounts live in the GLOBAL or an ANCESTOR
 *   layer of the Agent's scope, so `tools.restrict()` on the Agent's own scope
 *   hides them for that Agent alone. The Lead loses the file readers and
 *   writers, one-shot delegation alternatives, the web, jobs, and scheduling;
 *   `bash`/`pwsh` stay visible only behind the escalation-only pre-execute gate,
 *   and `exit_plan_mode` stays enabled without this contract mentioning or
 *   encouraging a plan. Teammates keep all of it.
 * - The Agent's OWN layer is exempt from restrictions, but the delegation and
 *   messaging tools (`subagent`, `send_message`, `list_agents`, `wait_agent`)
 *   are ordinary GLOBAL tools, not in the Agent's own layer. The four
 *   `team_task_*` tools live in an AgentToolRegistry included by
 *   `tool-agent-team`: they are inherited, but are offered to an Agent only
 *   while its root Session has Team mode on. `constrain()` names every
 *   class-`guard` row in the allow list even when the row is not visible yet,
 *   which is legal because DSH lets a restriction name an included registry's
 *   unscoped entries in advance. The tools then appear when their feature
 *   turns on, and an OFF row is refused at execution by the guard instead of
 *   vanishing. `wait_agent` is an OFF guard row for the same reason.
 * - A guard only denies; it cannot re-allow. Nothing downstream can turn the
 *   Lead's refusal to wait back into a permission.
 *
 * Delegation is `subagent` (spawn) — the same tool that starts a teammate — so
 * it is a class-`guard` row that defaults ON, not a `whitelist` row hidden by
 * default. `list_subagent_models` is an ordinary `whitelist` row that also
 * defaults ON; `subagent_fork` is an ordinary `whitelist` row that defaults
 * OFF: ON keeps it and OFF hides it.
 *
 * The deny list is the CATALOG default, not a fixed law: a profile `tools`
 * override can re-enable a guard tool, so the prompt contract below is built
 * from whatever policy `constrain()` actually resolved. The Lead never claims a
 * refusal its own scope does not enforce.
 *
 * The Lead also gets its own prompt section, ordered after the generic Agent
 * Teams policy section and stating plainly that the generic rule to wait for
 * teammates does not apply in this preset.
 *
 * @module dsh-lead-agent-only-leads
 */

import { createRequire } from 'node:module'
import { join } from 'node:path'

/**
 * Resolve the config-schema library (`@deepseek-ai/schemastery`) without a
 * bundle-local `node_modules`.
 *
 * A settings `Config` cannot be a bare standard-schema object. Three harness
 * seams decide that, and all three need the real library:
 *
 * - the loader only treats a config change as volatile-only when
 *   `schema['~standard'].vendor === 'schemastery'` and it can read the schema's
 *   `meta`/`type`/`dict` (`vendor/loader/src/config/diff.ts` `equalExceptVolatile`);
 *   any other value compares the whole raw config, so a toggle edit would remount
 *   the plugin and re-reconcile every running Lead;
 * - the settings service needs `toJSON()` plus `meta`/`type`/`dict` on the schema
 *   (`packages/settings/settings/src/index.ts` `schema()`/`describe()`, and
 *   `packages/settings/settings/src/schema.ts` `volatileForm`/`isVolatilePath`);
 * - the no-remount commit walks cosmokit `Volatile` references that the schema
 *   validator produced, in the running config (`vendor/loader/src/config/entry.ts`
 *   `_commitVolatile`).
 *
 * The bundle ships no `node_modules`, and the Host that loads it always has the
 * library in its own resolution graph, so resolve from the Host — offline, and
 * stable across restarts:
 *
 * 1. the plugin's own location, for an install that did fetch dependencies;
 * 2. the running process entry (`process.argv[1]`), which is inside the harness;
 * 3. `$DSH_HARNESS_CHECKOUT` (the offline suites) through the pnpm workspace's
 *    hoisted store.
 *
 * @returns {object|undefined} the library, or `undefined` when no anchor resolves
 *   it. `Config` is then undefined: the plugin still enforces the catalog
 *   defaults, but no settings namespace exists to render the page.
 */
function resolveSchemaLibrary() {
  const anchors = [import.meta.url, process.argv[1]]
  const checkout = process.env.DSH_HARNESS_CHECKOUT
  if (typeof checkout === 'string' && checkout.length > 0) {
    anchors.push(join(checkout, 'node_modules', '.pnpm', 'node_modules', '__dsh_plugin_anchor__.js'))
  }
  for (const anchor of anchors) {
    if (typeof anchor !== 'string' || anchor.length === 0) continue
    try {
      const loaded = createRequire(anchor)('@deepseek-ai/schemastery')
      if (typeof loaded?.object === 'function') return loaded
      if (typeof loaded?.default?.object === 'function') return loaded.default
    } catch {
      // The next anchor may be the one inside the Host installation.
    }
  }
  return undefined
}

/** Schema library `Config` is built from; `undefined` when unresolved. */
export const schemaLibrary = resolveSchemaLibrary()

/** Preset that selects a non-blocking Lead. Must match the patch's preset id. */
const PRESET_ID = 'lead-agent-only-leads'

/**
 * The catalog's whitelist-ON default keep list, in catalog order, and the
 * fallback `nameList()` uses for a MALFORMED legacy `leadTools` value — a key
 * that is present but not an array. An absent key always resolves from
 * `LEAD_TOOL_CATALOG`, which is the source of truth; mirroring it here, in the
 * same order, is what stops the fallback and the real default policy from
 * disagreeing. The reading tools are deliberately not on it: teammates read.
 * `bash`/`pwsh` are on it, but only the per-Agent escalation gate lets a call
 * through to tool-bash/tool-pwsh's own user-approval path.
 */
const DEFAULT_LEAD_TOOLS = Object.freeze([
  'ask_user_question',
  'timeline_tree',
  'timeline_tasks',
  'timeline_pull',
  'timeline_read',
  'timeline_reply',
  'bash',
  'pwsh',
  'exit_plan_mode',
  'list_subagent_models',
  'present',
])

/**
 * The Timeline planning tools, in catalog order. When any of them is visible in
 * the Lead's scope the optional `todo_write` row steps aside: Timeline IS the
 * planning tool (and a Timeline Host with `allowTodo: false` would refuse
 * `todo_write` anyway). When NONE is visible — the Timeline bundle is not
 * enabled — `todo_write` is restored as the fallback so the Lead never loses a
 * planning tool. See `applyFallbackPlanning()` in `constrain()`.
 */
const TIMELINE_TOOLS = Object.freeze([
  'timeline_tree',
  'timeline_tasks',
  'timeline_pull',
  'timeline_read',
  'timeline_reply',
])

/**
 * Catalog-external live tools that default ON.
 *
 * Empty: the optional terminal bundle's tools
 * (`@deepseek-ai/dsh-experimental-terminal-bundle`: `tool-terminal` and
 * `terminal-panel`) are catalog-external because the bundle is optional, and
 * they default OFF like every other catalog-external live tool. Both
 * `buildLiveCatalog()` and `resolveToolPolicy()` read this set as the implicit
 * whitelist default. An explicit `tools[name]` value still wins in either
 * direction.
 */
export const DEFAULT_ON_LIVE_TOOLS = Object.freeze([])

const DEFAULT_ON_LIVE_TOOL_NAMES = new Set(DEFAULT_ON_LIVE_TOOLS)

/**
 * Tools denied even though they stay listed: the class-`guard` rows whose
 * toggle is OFF. The allow list names them so they appear when their feature
 * offers them, and the guard is what refuses them.
 */
const DEFAULT_DENIED_TOOLS = Object.freeze(['wait_agent'])

/**
 * The tool universe the settings page toggles, in display order. One entry per
 * tool: `klass` is the only mechanism a toggle can use, `def` the default on/off.
 *
 * - `whitelist` — a preset-, global-, or dynamically offered tool. ON keeps the
 *   name in the Lead's allow list; OFF simply omits it (the allow list hides
 *   it).
 * - `guard` — a tool that stays on the Lead's list even when it is OFF: the
 *   Team tools and the delegation tool. Every class-`guard` name is ALWAYS in
 *   the allow list, including Team rows the tool provider offers only after
 *   Team mode turns on; a name that is OFF is refused at execution through the
 *   guard. ON removes the denial.
 * - `none` — not reachable by either mechanism (slash commands, `disabled` rows,
 *   a child-only tool). `def` is fixed `false`, the page renders the row
 *   inoperative, and this plugin ignores the name entirely.
 *
 * The client half mirrors this exact array (same names, same order, same
 * klass/def); `verify.mjs` deep-compares the two so they cannot drift.
 */
export const LEAD_TOOL_CATALOG = Object.freeze([
  // whitelist (40)
  { name: 'read', klass: 'whitelist', def: false },
  { name: 'read_image', klass: 'whitelist', def: false },
  { name: 'glob', klass: 'whitelist', def: false },
  { name: 'grep', klass: 'whitelist', def: false },
  { name: 'ask_user_question', klass: 'whitelist', def: true },
  // Optional planning rows: the five Timeline tools default ON and `todo_write`
  // is their fallback. `resolveToolPolicy` keeps all of them by default;
  // `applyFallbackPlanning()` in `constrain()` keeps exactly ONE set per scope:
  // the Timeline tools when any is visible (the Timeline bundle is enabled),
  // `todo_write` when none is. An explicit toggle on either side wins.
  { name: 'timeline_tree', klass: 'whitelist', def: true },
  { name: 'timeline_tasks', klass: 'whitelist', def: true },
  { name: 'timeline_pull', klass: 'whitelist', def: true },
  { name: 'timeline_read', klass: 'whitelist', def: true },
  { name: 'timeline_reply', klass: 'whitelist', def: true },
  { name: 'todo_write', klass: 'whitelist', def: true },
  // Shell tools default ON but are escalation-only: constrain() registers a
  // per-Agent tools/pre-execute gate that refuses normal calls. Keeping them in
  // the catalog default is what lets the Lead ask for a one-shot wider sandbox
  // through tool-bash/tool-pwsh's own approval path.
  { name: 'bash', klass: 'whitelist', def: true },
  { name: 'pwsh', klass: 'whitelist', def: true },
  { name: 'write', klass: 'whitelist', def: false },
  { name: 'edit', klass: 'whitelist', def: false },
  { name: 'job_output', klass: 'whitelist', def: false },
  { name: 'job_list', klass: 'whitelist', def: false },
  { name: 'job_kill', klass: 'whitelist', def: false },
  // Native Computer use: the preset mounts tool-cua with `cua_run_code`; the
  // Lead delegates desktop work like any other job, so the row stays OFF.
  { name: 'cua_run_code', klass: 'whitelist', def: false },
  { name: 'schedule_create', klass: 'whitelist', def: false },
  { name: 'schedule_list', klass: 'whitelist', def: false },
  { name: 'schedule_edit', klass: 'whitelist', def: false },
  { name: 'schedule_view', klass: 'whitelist', def: false },
  { name: 'skill', klass: 'whitelist', def: false },
  { name: 'get_goal', klass: 'whitelist', def: false },
  { name: 'create_goal', klass: 'whitelist', def: false },
  { name: 'update_goal', klass: 'whitelist', def: false },
  { name: 'exit_plan_mode', klass: 'whitelist', def: true },
  // Forking is an optional one-shot delegation alternative; the Lead delegates
  // with `subagent`, so the fork row defaults OFF.
  { name: 'subagent_fork', klass: 'whitelist', def: false },
  { name: 'list_subagent_models', klass: 'whitelist', def: true },
  { name: 'web_search', klass: 'whitelist', def: false },
  { name: 'web_fetch', klass: 'whitelist', def: false },
  { name: 'present', klass: 'whitelist', def: true },
  { name: 'session_search', klass: 'whitelist', def: false },
  { name: 'session_event_search', klass: 'whitelist', def: false },
  { name: 'session_event_read', klass: 'whitelist', def: false },
  { name: 'session_event_trace', klass: 'whitelist', def: false },
  { name: 'session_trace', klass: 'whitelist', def: false },
  { name: 'enter_worktree', klass: 'whitelist', def: false },
  { name: 'exit_worktree', klass: 'whitelist', def: false },
  // guard (9) — always on the Lead's list; OFF refuses instead of hiding
  { name: 'subagent', klass: 'guard', def: true },
  { name: 'send_message', klass: 'guard', def: true },
  { name: 'list_agents', klass: 'guard', def: true },
  { name: 'interrupt_agent', klass: 'guard', def: true },
  { name: 'team_task_create', klass: 'guard', def: true },
  { name: 'team_task_list', klass: 'guard', def: true },
  { name: 'team_task_get', klass: 'guard', def: true },
  { name: 'team_task_update', klass: 'guard', def: true },
  { name: 'wait_agent', klass: 'guard', def: false },
  // none (6) — rendered inoperative; no config effect
  { name: '/goal', klass: 'none', def: false },
  { name: '/plan', klass: 'none', def: false },
  { name: '/compact', klass: 'none', def: false },
  { name: 'plugin_manager', klass: 'none', def: false },
  { name: 'plugin_market', klass: 'none', def: false },
  { name: 'structured_output', klass: 'none', def: false },
])

/**
 * Every class-`guard` name, in catalog order. These stay on the Lead's list even
 * when they are OFF — the guard refuses an OFF one at execution — so `constrain()`
 * names every one of them in the allow list. Names the composition cannot offer
 * are pruned by the registry's own rejection, so an unmounted guard cannot make
 * the restriction fail.
 */
const GUARD_TOOL_NAMES = Object.freeze(
  LEAD_TOOL_CATALOG.filter(entry => entry.klass === 'guard').map(entry => entry.name),
)

/**
 * Row config. `tools` is the per-tool toggle map the settings page writes; it is
 * volatile, so a toggle edit commits into the running fiber without a remount
 * and is read by Leads constrained afterwards (never by ones already running).
 *
 * The legacy keys carry NO default and are unions with `undefined`, because
 * `z.array(z.string())` on its own normalizes an absent key to `[]` — which
 * would erase the "not configured" signal the legacy precedence rule needs.
 * They are ALSO volatile: the settings projection carries only volatile fields,
 * so without that the page could not show its "legacy override is set" notice.
 * A volatile field is wrapped, so `volatileValue()` unwraps it and `.get()` is
 * what still distinguishes absent (`undefined`) from an explicit `[]`.
 *
 * `schemaLibrary` is the Host's own copy (see `resolveSchemaLibrary`). When no
 * anchor resolves it, `Config` is undefined and only the page is lost: the
 * loader skips validation and `apply()` reads the catalog defaults.
 */
const z = schemaLibrary

export const Config = z === undefined ? undefined : z.object({
  preset: z.string(),
  leadTools: z.union([z.array(z.string()), z.const(undefined)]).volatile(),
  denyTools: z.union([z.array(z.string()), z.const(undefined)]).volatile(),
  tools: z.dict(z.boolean()).default({}).volatile(),
})

/** Section name and placement: after `TEAM_POLICY` (600), before `PTC_ONLY` (800). */
const SECTION_NAME = 'lead-agent-only-leads:contract'
const SECTION_ORDER = 650

/** Denial text per denied tool; the model reads this instead of a result. */
const DENIALS = Object.freeze({
  wait_agent: 'wait_agent is disabled for a non-blocking Lead: end your turn instead. A teammate report or the next user message starts a new turn; use send_message to steer or wake a teammate.',
  subagent: 'subagent is disabled for a non-blocking Lead in this preset: it is the only way to start a teammate, so this Lead cannot hand work out until the toggle is back on.',
  list_subagent_models: 'list_subagent_models is disabled for a non-blocking Lead by this profile override: it only lists routes for delegation tools.',
})

/**
 * Shell tools that are exposed to the Lead only so it can make a one-shot
 * escalation request. `constrain()` registers a per-Agent tools/pre-execute
 * gate for both names: normal sandboxed calls are denied, while a strictly
 * wider sandbox_permissions request is delegated to the tool's own
 * approve*Escalation approval path. The gate never asks for approval itself,
 * so one allowed request produces one user prompt.
 */
export const SHELL_TOOL_NAMES = Object.freeze(['bash', 'pwsh'])

/**
 * The sandbox modes in widening order, matching DSH's WIDER_MODES table
 * (`read-only` → `workspace-write` → `danger-full-access`). Kept local so the
 * plugin has no runtime dependency on DSH's sandbox package beyond the
 * optionally composed `sandboxPolicy` service.
 */
const SANDBOX_MODE_ORDER = Object.freeze({
  'read-only': 0,
  'workspace-write': 1,
  'danger-full-access': 2,
})

/**
 * Whether a value is one of DSH's three file-sandbox modes.
 * @param {unknown} value - candidate mode.
 * @returns {boolean} true for a known mode string.
 */
export function isSandboxMode(value) {
  return typeof value === 'string' && Object.hasOwn(SANDBOX_MODE_ORDER, value)
}

/**
 * Whether `target` is strictly wider than `current` in DSH's escalation
 * order. Equal and weaker modes are NOT escalations: tool-bash's own
 * approveEscalation treats them as a no-op and returns without asking, which
 * is why the gate must reject them before dispatch.
 * @param {unknown} target - requested sandbox mode.
 * @param {unknown} current - Session's effective sandbox mode.
 * @returns {boolean} true only for a valid strictly wider mode.
 */
export function isStrictlyWiderSandboxMode(target, current) {
  return isSandboxMode(target)
    && isSandboxMode(current)
    && SANDBOX_MODE_ORDER[target] > SANDBOX_MODE_ORDER[current]
}

/** Model-facing alternative for a refused shell call. */
const SHELL_ALTERNATIVE = 'Use the terminal tools when available, or delegate the shell work to a teammate.'

/**
 * Decide whether a shell call may proceed to the tool's own escalation
 * approval. Returns a model-facing denial reason, or `undefined` when the call
 * is eligible: the tool name is bash/pwsh, the Session's effective mode is
 * known and not already full access, `sandbox_permissions` names a mode
 * strictly wider than that effective mode, and `justification` is a non-empty
 * string. Any indeterminate input fails closed.
 *
 * Non-negotiable details:
 * - A missing/blank justification is denied even with a wider target: tool-bash
 *   only enters approve*Escalation when both fields are present, and the gate
 *   admits only calls that will reach that approval path.
 * - An equal or weaker target is denied: approveEscalation would return the
 *   effective mode without approval (the no-op bypass).
 * - `danger-full-access` sessions have no wider mode and deny every shell call.
 * - The gate returns only allow/deny. It never requests approval, so an
 *   allowed call reaches approveEscalation exactly once.
 *
 * @param {unknown} name - tool name.
 * @param {unknown} args - parsed tool arguments.
 * @param {unknown} currentMode - Session's effective sandbox mode.
 * @returns {string|undefined} denial reason, or undefined when the call may proceed.
 */
export function shellEscalationDenial(name, args, currentMode) {
  if (!SHELL_TOOL_NAMES.includes(name)) return undefined
  if (!isSandboxMode(currentMode)) {
    return `${name} is escalation-only for a non-blocking Lead, but the session's effective sandbox mode could not be determined; refusing (fail closed). ${SHELL_ALTERNATIVE}`
  }
  if (currentMode === 'danger-full-access') {
    return `${name} is escalation-only for a non-blocking Lead, but this session is already at \`danger-full-access\`: no wider sandbox mode exists to request, so ${name} is unavailable. ${SHELL_ALTERNATIVE}`
  }
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return `${name} is escalation-only for a non-blocking Lead, but the call's arguments could not be determined; refusing (fail closed). ${SHELL_ALTERNATIVE}`
  }
  const target = args.sandbox_permissions
  if (target === undefined) {
    return `${name} is escalation-only for a non-blocking Lead: normal shell calls are refused. Request a \`sandbox_permissions\` mode strictly wider than the current effective sandbox mode with a non-empty \`justification\`, so the user can approve that one command. ${SHELL_ALTERNATIVE}`
  }
  if (!isSandboxMode(target)) {
    return `${name} is escalation-only for a non-blocking Lead, but the \`sandbox_permissions\` target could not be determined; refusing (fail closed). ${SHELL_ALTERNATIVE}`
  }
  if (!isStrictlyWiderSandboxMode(target, currentMode)) {
    return `${name} is escalation-only for a non-blocking Lead: \`sandbox_permissions\` "${target}" is not strictly wider than the current effective sandbox mode "${currentMode}", so it would not trigger user approval. Request a strictly wider mode with a non-empty \`justification\`, or use the terminal tools when available or delegate the shell work to a teammate.`
  }
  const justification = args.justification
  if (typeof justification !== 'string' || justification.trim().length === 0) {
    return `${name} is escalation-only for a non-blocking Lead: a strictly wider \`sandbox_permissions\` requires a non-empty \`justification\` so the user can be asked to approve that one command. Retry with a justification, or use the terminal tools when available or delegate the shell work to a teammate.`
  }
  return undefined
}

/**
 * Resolve the Session's current effective sandbox mode through the optional
 * sandboxPolicy service. Returns undefined when the service is absent, the
 * resolution throws, or the result is not a known mode; the gate then denies
 * (fail closed).
 * @param {object} ctx - Host plugin context.
 * @param {object} agent - the Lead whose Session is resolved.
 * @returns {string|undefined} effective sandbox mode, or undefined.
 */
function currentSandboxMode(ctx, agent) {
  try {
    const sandboxPolicy = typeof ctx.get === 'function' ? ctx.get('sandboxPolicy') : undefined
    if (sandboxPolicy === undefined || typeof sandboxPolicy.resolve !== 'function') return undefined
    const policy = sandboxPolicy.resolve({ session: agent.session })
    return isSandboxMode(policy?.mode) ? policy.mode : undefined
  } catch {
    return undefined
  }
}

/**
 * Bounded attempts at a restriction whose candidate names are pruned from the
 * registry's own rejection. One attempt suffices unless the caller configured a
 * name the scope cannot restrict.
 */
const RESTRICT_ATTEMPTS = 8

/**
 * Upper bound for selections remembered before their Agent is published. The
 * window such an entry covers is the gap between a selection event and the
 * Agent's publication; a Session that never publishes an Agent would otherwise
 * leave its entry behind forever, so oldest-first eviction keeps a long-running
 * Host bounded. 64 covers any thinkable boot burst.
 */
const EARLY_SELECTION_LIMIT = 64

/** Plugin name reported to the Host loader. */
export const name = 'lead-agent-only-leads'

/** Services this plugin needs mounted before it can shrink a Lead. */
export const inject = ['agents', 'tools', 'systemPrompt']

/**
 * The logical RPC channel this plugin's settings page reads the LIVE tool
 * universe from. Absolute, channel-relative endpoint `catalog`, exactly like
 * the Timeline bundle's `/timeline` channel
 * (`packages/experimental/timeline/src/protocol.ts:19`).
 */
export const LIVE_CATALOG_CHANNEL = '/lead-agent-only-leads'
/** The one endpoint the channel serves: the live tool universe, as a payload. */
export const LIVE_CATALOG_ENDPOINT = 'catalog'

/**
 * Build the live tool universe for the settings page.
 *
 * The static `LEAD_TOOL_CATALOG` is the baseline; a bundle mounted after this
 * plugin (the Timeline bundle's five tools are the case that motivated this)
 * still has to be TOGGLED, and a toggle can only target a row that exists. The
 * universe is therefore served live:
 *
 * - a name in `LEAD_TOOL_CATALOG` keeps its catalog metadata (`klass`, `def`);
 * - a name the registry mounts but the catalog does not know becomes a
 *   `whitelist` row with `def: false` — displayed, toggleable, and OFF by
 *   default, because a mirror that silently granted new tools would widen the
 *   Lead's surface on its own;
 * - only `name` and `description` are carried from the registry: `execute` and
 *   the other runtime fields must never leave the Host.
 *
 * A missing or empty tool root is not an error: the known catalog is still the
 * universe (every catalog row stays displayed, whether mounted or not — the
 * same honesty the static page already gives), with `live: false` so the page
 * can say the mirror did not answer.
 * @param {object} [options] - the injected reads.
 * @param {() => ReadonlyArray<{ name: string, description?: string }>} [options.readAll]
 *   reads the root tool view; `ctx.tools.getAll()` with no scope. A throw (a
 *   missing root raises `ToolRegistryUnavailableError`) degrades to empty.
 * @returns {{ revision: string, live: boolean, tools: Array<{ name: string, description: string, klass: string, def: boolean, live: boolean }> }}
 *   the served payload. `revision` counts the live names, so a changed mount
 *   set changes it (cache-busting); `live` says whether the read answered.
 */
export function buildLiveCatalog({ readAll } = {}) {
  const catalogByName = new Map(LEAD_TOOL_CATALOG.map(entry => [entry.name, entry]))
  const liveByName = new Map()
  try {
    for (const definition of readAll === undefined ? [] : readAll()) {
      if (definition === null || typeof definition !== 'object') continue
      const toolName = definition.name
      if (typeof toolName !== 'string' || toolName.length === 0) continue
      if (typeof definition.description !== 'string') continue
      liveByName.set(toolName, definition.description)
    }
  } catch {
    // The root registry is unavailable (no root loaded yet, or a composition
    // throw): serve the known catalog with `live: false` instead of failing.
  }
  // Baseline order first (the catalog the page is written against), then the
  // extra live names in registry order.
  const rows = LEAD_TOOL_CATALOG.map(entry => ({
    name: entry.name,
    description: liveByName.get(entry.name) ?? '',
    klass: entry.klass,
    def: entry.def,
    live: liveByName.has(entry.name),
  }))
  const known = new Set(LEAD_TOOL_CATALOG.map(entry => entry.name))
  // Sorted, so a scope whose mount order varies still serves a deterministic
  // page (the client merge sorts the same way).
  const extraNames = [...liveByName.keys()].filter(toolName => !known.has(toolName)).sort()
  for (const toolName of extraNames) {
    rows.push({
      name: toolName,
      description: liveByName.get(toolName),
      klass: 'whitelist',
      def: DEFAULT_ON_LIVE_TOOL_NAMES.has(toolName),
      live: true,
    })
  }
  return { revision: String(liveByName.size), live: liveByName.size > 0, tools: rows }
}

/**
 * Join already-formatted names the way the contract reads them: `A`, `A and B`,
 * or `A, B, and C`. Empty input yields an empty string, so a caller can omit the
 * whole clause instead of printing a dangling list.
 * @param {readonly string[]} names - the formatted names, in display order.
 * @returns {string} the joined list, or `''` for no names.
 */
function joinQuoted(names) {
  if (names.length === 0) return ''
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`
}

/**
 * Prompt text that turns the generic Agent Teams policy into this preset's
 * contract. It states behaviour, not mechanism, and says each fact once.
 *
 * The text follows the policy `constrain()` actually resolved, so the Lead is
 * never told it cannot do something its own scope still allows:
 *
 * - `deny` is the resolved deny list. The refusal sentence names exactly those
 *   tools (0/1/many grammar) and disappears when the list is empty. The
 *   follow-on clause mentions waiting only while `wait_agent` is denied and
 *   one-shot delegation only while `subagent` is.
 * - `shellHidden` / `writersHidden` / `readersHidden` gate the shell statement,
 *   the "cannot write or edit files" claim, and the "cannot read files, search
 *   the workspace, or view images" claim on whether `bash`/`pwsh`, `write`/`edit`,
 *   and `read`/`read_image`/`glob`/`grep` are actually off the Lead's resolved
 *   allow list. When a shell tool is visible, the contract states the
 *   escalation-only rule instead of claiming the Lead cannot run shell commands.
 *
 * The text never mentions plan mode: `exit_plan_mode` stays an enabled catalog
 * tool (making a plan is allowed), but this contract neither advertises nor
 * encourages it.
 *
 * The closing sentence of the claim paragraph names the Lead's ACTUAL tools,
 * derived from the resolved allow list rather than hardcoded, so the text cannot
 * go stale when the catalog changes. The class-`guard` rows (the Team tools and
 * the delegation tool) stay a generic trailing phrase: they are the Lead's
 * coordination surface, already governed by the refusal clause, not preset tools
 * to enumerate.
 *
 * Every argument falls back to the catalog default, so a call with NO arguments
 * returns the frozen catalog-default text byte for byte, and a fact the caller
 * cannot supply never fails a boot.
 * @param {object} [options] - the resolved policy.
 * @param {readonly string[]} [options.deny] - denied tools; defaults to the catalog guard defaults.
 * @param {boolean} [options.shellHidden] - whether `bash`/`pwsh` are hidden; defaults false (the catalog default makes them visible but escalation-only).
 * @param {boolean} [options.writersHidden] - whether `write`/`edit` are hidden; defaults true.
 * @param {boolean} [options.readersHidden] - whether `read`/`read_image`/`glob`/`grep` are hidden; defaults true.
 * @param {readonly string[]} [options.tools] - the resolved allow list, named as the Lead's own tools; defaults to the catalog ON list.
 * @returns {string} the section text.
 */
export function leadContract(options = {}) {
  // An unknown fact (a non-array `deny`) falls back to the catalog defaults
  // rather than guessing, which is also the pre-options text.
  const deny = Array.isArray(options?.deny)
    ? [...new Set(options.deny.filter(entry => typeof entry === 'string' && entry.length > 0))]
    : DEFAULT_DENIED_TOOLS
  // The resolved allow list named as the Lead's own tools. An absent or
  // unreadable one falls back to the catalog ON list, the same conservative
  // stance the boolean flags take.
  const tools = Array.isArray(options?.tools)
    ? [...new Set(options.tools.filter(entry => typeof entry === 'string' && entry.length > 0))]
    : DEFAULT_LEAD_TOOLS
  // The catalog now makes shell tools visible but escalation-only. An omitted or
  // unknown shellHidden therefore keeps the escalation wording; only an explicit
  // true restores the "cannot run shell commands" claim.
  const shellHidden = options?.shellHidden === true
  const writersHidden = options?.writersHidden !== false
  const readersHidden = options?.readersHidden !== false

  const quoted = deny.map(entry => `\`${entry}\``)
  const refused = quoted.length === 0 ? '' : `${joinQuoted(quoted)} ${quoted.length === 1 ? 'is' : 'are'} refused`
  const followOn = [
    deny.includes('wait_agent') ? 'waiting' : undefined,
    deny.includes('subagent') ? 'delegation' : undefined,
  ].filter(Boolean)
  const refusal = refused === '' || followOn.length === 0
    ? refused
    : `${refused} — do not count on ${followOn.join(' or on ')}`

  const claims = []
  if (shellHidden) claims.push('You cannot run shell commands')
  if (writersHidden) claims.push('you cannot write or edit files')
  if (readersHidden) claims.push('you cannot read files, search the workspace, or view images')
  if (refusal !== '') claims.push(refusal)
  const joined = claims.length <= 1
    ? claims.join('')
    : `${claims.slice(0, -1).join(', ')}${claims.length > 2 ? ',' : ''} and ${claims[claims.length - 1]}`
  const restriction = joined === '' ? '' : ` ${joined[0].toUpperCase()}${joined.slice(1)}.`
  const shellRule = shellHidden
    ? ''
    : ' Shell commands are escalation-only: use a shell tool only with a `sandbox_permissions` mode strictly wider than the current effective sandbox mode and a non-empty `justification`; the user must approve each call, normal shell calls are refused, and a session already at full access has no wider mode.'

  // Name the Lead's actual tools, derived from the resolved allow list, so the
  // text cannot go stale when the catalog changes. An empty list must not leave
  // a dangling "are , plus".
  const toolList = joinQuoted(tools.map(entry => `\`${entry}\``))
  const ownTools = toolList === ''
    ? "You keep none of the preset's tools, plus the Team tools; everything else the preset mounts is off your list."
    : `Your own tools are ${toolList}, plus the Team tools; everything else the preset mounts is off your list.`

  return `Non-blocking Lead

You are a non-blocking Team Lead.${restriction}${shellRule} ${ownTools} This supersedes the Agent Teams instruction to wait for teammates before answering.

Hand every part of the job out, and answer the user as soon as it is out.
- Give each teammate a brief that states the goal, the exact files it may write, and how it must verify the result. To know those files or checks, you may create a reconnaissance task: deploy one teammate on a read-only task — recorded on the shared board like any other task — that states the question and asks for the facts (where the code lives, which files a change touches, how the result should be verified). End your turn; the report arrives as your next turn, and you split and brief the real work from it.
- Record ownership and dependencies on the shared task board (team_task_*), and use list_agents to see who is running.
- Use send_message to steer a teammate or to wake an inactive one; a teammate report arrives as a new turn, and the next user message can arrive at any time.
- Teammates do the reading, searching, and writing; you brief and coordinate. Use ask_user_question when the decision is the user's to make.
- Assemble the final answer from teammate reports. When a report you need is missing, send_message that teammate and end your turn.`
}

/**
 * Normalize a configured or defaulted name list.
 * @param {unknown} value - the configured value, honoured only when it is an array.
 * @param {readonly string[]} fallback - names used when `value` is absent.
 * @returns {string[]} unique, non-empty names in first-seen order.
 */
export function nameList(value, fallback) {
  const source = Array.isArray(value) ? value : fallback
  return [...new Set(source.filter(entry => typeof entry === 'string' && entry.length > 0))]
}

/**
 * Keep only the configured names currently visible in this scope.
 *
 * This is the visibility filter for the legacy keep list and for the planning
 * pair; the catalog path passes its configured names to `restrictPruning`
 * instead, because a dynamically offered tool (`team_task_*`,
 * `exit_plan_mode`) can be restrictable before it is visible. A name absent
 * here may still be named in advance in the restriction.
 * @param {readonly string[]} configured - requested tools for the Lead.
 * @param {Iterable<string>} available - tool names visible in the Lead's scope.
 * @returns {string[]} the configured names that exist in that scope.
 */
export function selectLeadTools(configured, available) {
  const known = new Set(available)
  return configured.filter(entry => known.has(entry))
}

/**
 * The catalog defaults, derived from the same array the page mirrors.
 * @returns {{keep: string[], deny: string[]}} default keep and deny lists.
 */
export function catalogDefaults() {
  return {
    keep: LEAD_TOOL_CATALOG.filter(entry => entry.klass === 'whitelist' && entry.def).map(entry => entry.name),
    deny: LEAD_TOOL_CATALOG.filter(entry => entry.klass === 'guard' && !entry.def).map(entry => entry.name),
  }
}

/**
 * Read the live toggle map.
 *
 * `config.tools` is a schemastery volatile wrapper whose `.get()` returns the
 * value currently committed into the running fiber, so calling this at constrain
 * time sees a settings edit without the plugin having been remounted. A plain
 * object is accepted too, for direct callers and tests.
 * @param {object} [config] - the row config.
 * @returns {Record<string, boolean>} the sparse per-tool override map.
 */
export function toolToggleMap(config = {}) {
  const tools = config?.tools
  if (tools === undefined || tools === null) return {}
  if (typeof tools.get === 'function') return tools.get() ?? {}
  return typeof tools === 'object' ? tools : {}
}

/**
 * Read a possibly-volatile config field.
 *
 * `.volatile()` wraps its value, so a configured legacy array and an absent key
 * are both wrapper objects; only `.get()` tells them apart (`[]` versus
 * `undefined`). Plain values pass through, for direct callers and tests.
 * @param {unknown} value - the raw or wrapped config field.
 * @returns {unknown} the underlying value, or `undefined` when absent.
 */
export function volatileValue(value) {
  if (value === undefined || value === null) return undefined
  return typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

/**
 * Resolve a config into the effective keep and deny lists.
 *
 * Catalog semantics: a `whitelist` tool is kept iff `tools[name] ?? def`, and a
 * `guard` tool is denied iff `tools[name] ?? def` is OFF. `none` entries never
 * contribute to either list.
 *
 * Catalog-EXTERNAL names: the live-mirror policy. A tool some bundle mounts
 * that `LEAD_TOOL_CATALOG` does not know is an implicit `whitelist` row. It
 * defaults OFF unless named in `DEFAULT_ON_LIVE_TOOLS` (empty: the terminal
 * bundle's tools default OFF too) — the same rule `buildLiveCatalog()` serves
 * to the settings page. An explicit `tools[name]` wins: `true` keeps the tool, `false` hides
 * it, and an unknown name with no toggle is dropped. An unknown tool gets no
 * guard semantics; only known guard rows are denied. Passing `available` (the
 * scope's tool names) scopes this to what the scope really mounts; without it
 * the rule cannot fire.
 *
 * Precedence: an explicitly configured legacy `leadTools`/`denyTools` array wins
 * WHOLESALE for its own list (backward compatibility). Absence of the key — not
 * an empty array — is what selects the catalog, which is exactly why `Config`
 * declares those keys without defaults.
 * @param {object} [config] - the row config.
 * @param {readonly string[]} [available] - tool names visible in the Lead's scope.
 * @returns {{keep: string[], deny: string[], keepConfigured: boolean, denyConfigured: boolean}}
 *   the effective lists and whether each came from the legacy key.
 */
export function resolveToolPolicy(config = {}, available) {
  const map = toolToggleMap(config)
  const legacyKeepValue = volatileValue(config.leadTools)
  const legacyDenyValue = volatileValue(config.denyTools)
  const legacyKeep = Array.isArray(legacyKeepValue) ? legacyKeepValue : undefined
  const legacyDeny = Array.isArray(legacyDenyValue) ? legacyDenyValue : undefined
  const on = entry => map[entry.name] ?? entry.def
  const catalogKeep = LEAD_TOOL_CATALOG
    .filter(entry => entry.klass === 'whitelist' && on(entry))
    .map(entry => entry.name)
  const catalogDeny = LEAD_TOOL_CATALOG
    .filter(entry => entry.klass === 'guard' && !on(entry))
    .map(entry => entry.name)
  const keep = legacyKeep === undefined ? catalogKeep : nameList(legacyKeep, DEFAULT_LEAD_TOOLS)
  if (legacyKeep !== undefined || available === undefined) {
    return {
      keep,
      deny: legacyDeny === undefined ? catalogDeny : nameList(legacyDeny, DEFAULT_DENIED_TOOLS),
      keepConfigured: legacyKeep !== undefined,
      denyConfigured: legacyDeny !== undefined,
    }
  }
  // Catalog-external, mounted, enabled by explicit toggle or by
  // `DEFAULT_ON_LIVE_TOOLS`: implicit whitelist rows. The keep list stays
  // catalog-ordered; the extra names trail it, sorted, so the list is
  // deterministic for a scope whose mount order varies.
  const known = new Set(LEAD_TOOL_CATALOG.map(entry => entry.name))
  const extra = [...new Set(available)]
    .filter(toolName => {
      if (known.has(toolName)) return false
      const configured = map[toolName]
      if (configured !== undefined) return configured === true
      return DEFAULT_ON_LIVE_TOOL_NAMES.has(toolName)
    })
    .sort()
  return {
    keep: extra.length === 0 ? keep : [...keep, ...extra],
    deny: legacyDeny === undefined ? catalogDeny : nameList(legacyDeny, DEFAULT_DENIED_TOOLS),
    keepConfigured: legacyKeep !== undefined,
    denyConfigured: legacyDeny !== undefined,
  }
}

/**
 * Parse the tool names a rejection message names, which is the registry's own
 * report of names it will not accept.
 * @param {unknown} error - the thrown rejection.
 * @returns {string[]} quoted names found in the message.
 */
export function rejectedNames(error) {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return [...message.matchAll(/"([^"]+)"/g)].map(match => match[1])
}

/**
 * Restrict a scope, pruning names the registry rejects instead of leaving the
 * Lead unrestricted.
 * @param {object} tools - the Agent-scoped Tools service.
 * @param {object} agent - the Agent, used as the scope key.
 * @param {string[]} names - candidate allow list.
 * @param {(accepted: string[]) => void} [onAccepted] - receives the names the
 *   registry accepted, after any pruning; lets the contract name only tools the
 *   restriction really keeps.
 * @returns {() => void} the restriction disposer.
 * @throws when every attempt is rejected, or when a rejection names nothing.
 */
export function restrictPruning(tools, agent, names, onAccepted) {
  let candidate = [...names]
  for (let attempt = 0; attempt < RESTRICT_ATTEMPTS; attempt += 1) {
    try {
      const dispose = tools.restrict({ allow: candidate })
      onAccepted?.([...candidate])
      return dispose
    } catch (error) {
      const rejected = rejectedNames(error)
      const kept = candidate.filter(entry => !rejected.includes(entry))
      if (kept.length === candidate.length || kept.length === 0) throw error
      candidate = kept
    }
  }
  throw new Error(`tools.restrict() was rejected for every one of: ${names.join(', ')}`)
}

/**
 * Log a warning without assuming the context carries a logger.
 * @param {object} ctx - the plugin context.
 * @param {string} message - the warning.
 */
function warn(ctx, message) {
  const logger = ctx.get?.('logger') ?? ctx.logger
  if (logger !== undefined && typeof logger.warn === 'function') logger.warn(message)
}

/**
 * Resolve the preset an Agent currently runs under.
 *
 * The authoritative source is the `agentPreset` Session projection
 * (`presets.presetForSession`), which folds the immutable creation header
 * forward through every recorded `agent-preset/selected` event. The creation
 * header alone is NOT the current preset: a blank Session can be re-presetted
 * before its first turn (a restart resumes the last blank Session, and the Web
 * composer reuses one), and the log then records a preset the header does not
 * name.
 *
 * Sources, strongest first, all read live:
 * 1. the Session projection above;
 * 2. the selection event the caller just observed (`hint`);
 * 3. the registry's composition binding for the live Agent (`composedPreset`).
 * When none can answer, the result is `resolved: false` and the caller must
 * fail closed instead of treating "cannot tell" as "not this preset".
 * @param {object} agent - the Agent to inspect.
 * @param {object|undefined} presets - the Agent-preset registry, read lazily.
 * @param {string} [hint] - preset id from an `agent-preset/selected` event.
 * @returns {{resolved: boolean, id: string|null}} the classification.
 */
function presetOf(agent, presets, hint) {
  let projected
  if (presets !== undefined && agent.session !== undefined && typeof presets.presetForSession === 'function') {
    try {
      projected = { readable: true, id: presets.presetForSession(agent.session) ?? null }
    } catch {
      // Unreadable projection: the sources below may still answer.
      projected = { readable: false, id: null }
    }
    if (projected.readable && projected.id !== null) return { resolved: true, id: projected.id }
  }
  if (typeof hint === 'string') return { resolved: true, id: hint }
  if (presets !== undefined && typeof presets.composedPreset === 'function') {
    try {
      const bound = presets.composedPreset(agent.ctx)
      if (bound !== undefined) return { resolved: true, id: bound }
    } catch {
      // Unreadable binding: the projection's null below still resolves it.
    }
  }
  if (projected?.readable === true) return { resolved: true, id: projected.id }
  return { resolved: false, id: null }
}

/**
 * Whether the Host composition could still provide the preset registry.
 *
 * Fail-closed treatment must not outlive the capability that justifies it. The
 * headless bundle deliberately composes no preset roster
 * (`packages/bundle/headless/src/index.ts` — it refuses to adopt any Session
 * that records a preset), so in such a profile an unresolvable preset will
 * never resolve, and reading it as "could be a Lead" would restrict every root
 * Agent forever. The Loader's entry tree IS the composition: a row is present
 * in it before that row starts, so an enabled `@deepseek-ai/dsh-agent-preset-registry`
 * row means the registry may still become ACTIVE, while no such row means the
 * composition never provides it.
 *
 * A Host without a Loader (an embedded composition, or a test fixture) cannot
 * be inspected and keeps the conservative `true`: the Web first-turn guarantee
 * must never depend on this probe succeeding.
 * @param {object} ctx - the plugin context.
 * @returns {boolean} true when the registry is or may become available.
 */
function presetServiceExpected(ctx) {
  if (ctx.get('agentPresets') !== undefined) return true
  const loader = ctx.get('loader')
  if (loader === undefined || typeof loader.entries !== 'function') return true
  try {
    for (const entry of loader.entries()) {
      // A group row mounts no module of its own, and a disabled row never starts.
      if (entry?.options?.group === true || entry?.disabled === true) continue
      const entryName = entry?.options?.name
      if (typeof entryName === 'string' && entryName.includes('dsh-agent-preset-registry')) return true
    }
    return false
  } catch {
    // An unreadable tree cannot prove the registry is absent.
    return true
  }
}

/**
 * Decide whether an Agent is the Lead of this preset.
 *
 * Teammates inherit the Lead's preset, so the preset alone cannot tell them
 * apart; a Team service that can answer a membership probe can. When no Team
 * service is mounted, or the mounted one exposes no such probe (the current
 * Agent Teams service does not), the root Session is the Lead by construction —
 * teammates are its descendants.
 * @param {object} agent - the Agent to classify.
 * @param {object|undefined} teams - the Agent Teams service, when mounted.
 * @returns {boolean} true only for a Lead that may be shrunk.
 */
export function isTeamLead(agent, teams) {
  if (teams === undefined || typeof teams.tryMembership !== 'function') {
    return agent.session?.header?.parentSession === undefined
  }
  try {
    return teams.tryMembership(agent)?.role === 'lead'
  } catch {
    // A membership probe that cannot answer must not shrink an Agent: a
    // teammate has to keep its ordinary tools.
    return false
  }
}

/**
 * Turn Team mode on for a constrained Lead's root Session.
 *
 * The contract hands the Lead the shared task board, and the current DSH admits
 * `team_task_*` only while the root Session has Team mode on (the base bundle
 * mounts `agent-team` with `defaultEnabled: false`). The Lead's allow list
 * already names the four tools in advance; turning the mode on makes the tool
 * provider offer them. Enabling the mode here keeps the preset self-sufficient;
 * a profile that wants plain delegation without a board should pick another
 * preset.
 *
 * Best effort by construction: the service may be absent, still mounting, or
 * refuse the write, and none of those may fail the Lead's constraint. A failure
 * is logged once per constrain and the Lead still delegates with `subagent`,
 * `send_message`, and `list_agents`.
 * @param {object} agent - the constrained Lead (the tree root).
 * @param {object} ctx - the plugin context.
 */
function ensureTeamMode(agent, ctx) {
  const teams = ctx.get('agentTeams')
  if (teams === undefined || typeof teams.isEnabled !== 'function' || typeof teams.setEnabled !== 'function') return
  let enabled
  try {
    enabled = teams.isEnabled(agent)
  } catch (error) {
    warn(ctx, `${name}: Team mode could not be read, so the shared task board may stay unavailable: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  if (enabled) return
  const failed = error => warn(ctx, `${name}: Team mode could not be enabled, so the shared task board stays unavailable: ${error instanceof Error ? error.message : String(error)}`)
  try {
    Promise.resolve(teams.setEnabled(agent, true)).catch(failed)
  } catch (error) {
    failed(error)
  }
}

/**
 * Resolve the optional planning pair: the five Timeline tools versus the single
 * `todo_write` fallback. Both default ON in the catalog, so exactly one set is
 * kept per scope:
 *
 * - at least one Timeline tool is visible → the Timeline tools are the
 *   planning tools and `todo_write` steps aside (a Timeline Host with
 *   `allowTodo: false` would refuse `todo_write` at execution anyway);
 * - no Timeline tool is visible (the Timeline bundle is not enabled) →
 *   `todo_write` is restored, so the Lead never loses a planning tool;
 * - an explicit toggle wins: a Timeline tool toggled ON stays even when none is
 *   visible, `todo_write` toggled ON stays alongside the Timeline tools, and a
 *   tool toggled OFF never comes back.
 *
 * Returns a new list; it is a subset of the input.
 * @param {readonly string[]} keep - the resolved keep list.
 * @param {readonly string[]} available - tool names visible in the Lead's scope.
 * @param {Record<string, boolean>} [toggles] - the sparse per-tool override map.
 * @returns {string[]} the resolved planning keep list.
 */
export function resolvePlanningTools(keep, available, toggles = {}) {
  const visible = new Set(available)
  const timelineVisible = TIMELINE_TOOLS.some(tool => visible.has(tool))
  if (timelineVisible) {
    // Timeline is mounted: drop the `todo_write` fallback unless it was
    // explicitly toggled ON (an explicit `tools.todo_write = true` wins).
    return keep.filter(entry => entry !== 'todo_write' || toggles[entry] === true)
  }
  // No Timeline tool is visible: put `todo_write` back, unless it was toggled
  // OFF explicitly (then the user meant to have no planning tool).
  return keep.includes('todo_write') || toggles['todo_write'] === false
    ? [...keep]
    : [...keep, 'todo_write']
}

/**
 * Register the Lead's prompt contract, restriction, and denial guard for one
 * Agent, and return the disposers that undo exactly that.
 *
 * The keep and deny lists are resolved HERE, from the live config, not at mount:
 * `config.tools` is volatile, so a settings-page edit is committed into the
 * running config in place and has to be visible to every Lead constrained after
 * it without the plugin remounting. That is also why `apply()` captures neither
 * list.
 * @param {object} agent - the Lead.
 * @param {object} config - the row config, read live.
 * @param {object} ctx - the plugin context, for diagnostics.
 * @returns {Array<() => void>} disposers, in registration order.
 */
function constrain(agent, config, ctx) {
  const disposers = []
  const scopedTools = agent.ctx.tools
  const prompt = agent.ctx.systemPrompt
  // What the Lead can reach once the restriction below has run, or `undefined`
  // when the scope could not be read. The contract text is built from THIS, so
  // it never claims a tool is hidden that the Lead actually keeps; `undefined`
  // keeps the catalog wording rather than guessing.
  let reachable
  // The scope's tool names, or `undefined` when the read failed (a missing root
  // raises). `constrain()` runs only for a Lead the services could resolve, so
  // a failure here is exceptional: the policy then resolves catalog-only and
  // the warn-and-keep path below leaves the Lead untouched — the same behavior
  // the previous shape had.
  let available
  try {
    available = scopedTools.getAll(agent).map(definition => definition.name)
  } catch {
    available = undefined
  }
  const policy = resolveToolPolicy(config, available)

  try {
    if (available === undefined) throw new Error('the Lead scope could not be read')
    reachable = available
    // Every class-`guard` row is named even when it is not visible yet: the
    // Team tools and `exit_plan_mode` are offered per Agent through an
    // AgentToolRegistry only after Team mode / plan mode turns on. DSH accepts
    // an included registry's unscoped entries in `restrict({ allow })` before an
    // Agent sees them, and `restrictPruning()` drops names this composition
    // cannot offer. An OFF guard is refused by the guard below instead of
    // vanishing from the Lead's list. A legacy `leadTools` still wins wholesale.
    // The optional planning pair, resolved against what this scope mounts: the
    // Timeline tools when any is visible, `todo_write` when none is. Both rows
    // default ON in the catalog, so this is what keeps exactly one set; a
    // legacy `leadTools` is an explicit list and is left exactly as written.
    const planningKeep = policy.keepConfigured
      ? policy.keep
      : resolvePlanningTools(policy.keep, available, toolToggleMap(config))
    const keptVisible = selectLeadTools(planningKeep, available)
    // The catalog path names every configured keep row in advance, not only the
    // rows visible at this instant. `exit_plan_mode` is the same kind of
    // dynamically offered tool as the Team rows. The legacy path keeps its
    // visible-only list semantics, and its guard rows stay wholesale-omitted.
    const kept = policy.keepConfigured ? keptVisible : [...new Set(planningKeep)]
    const guardKeep = policy.keepConfigured ? [] : [...GUARD_TOOL_NAMES]
    const allow = [...new Set([...kept, ...guardKeep])]
    const restrictToNothing = () => {
      // `restrict({ allow: [] })` is legal and hides the whole inherited surface
      // (the registry rejects only `{}`), which is the fail-closed outcome for
      // "the Lead may keep nothing".
      disposers.push(scopedTools.restrict({ allow: [] }))
      reachable = []
    }
    if (allow.length === 0) {
      if (policy.keepConfigured && policy.keep.length > 0) {
        // LEGACY explicit `leadTools` naming only tools this scope does not
        // mount: the user wrote the list for another scope, so this is the ONE
        // retained warn-and-keep path.
        warn(ctx, `${name}: no configured Lead tool exists in this scope; the Lead keeps its preset tools`)
      } else {
        // "Keep nothing" by intent: an explicit empty legacy list, or catalog
        // toggles that name nothing this scope mounts. Skipping the restriction
        // here is the fail-open that once left an all-off Lead holding every
        // tool, so restrict to nothing instead.
        const absent = planningKeep.filter(entry => !available.includes(entry))
        restrictToNothing()
        if (absent.length > 0) {
          warn(ctx, `${name}: ${absent.join(', ')} ${absent.length === 1 ? 'is' : 'are'} not mounted in this scope; the Lead keeps none of its preset tools`)
        }
      }
    } else {
      if (!policy.keepConfigured && keptVisible.length === 0 && planningKeep.length > 0) {
        // The whitelist toggles named tools this scope does not mount (e.g.
        // `pwsh` on Linux); the Lead still keeps the Team tools, but say so.
        const absent = planningKeep.filter(entry => !available.includes(entry))
        warn(ctx, `${name}: ${absent.join(', ')} ${absent.length === 1 ? 'is' : 'are'} not mounted in this scope; the Lead keeps only the Team tools`)
      }
      // Always apply the exact allow list, even when every tool visible right
      // now happens to be named. Skipping the restriction here would let an
      // unlisted tool that a provider adds later bypass the allow list
      // (fail-open); names ordered in advance keep their intended tools usable
      // when their feature turns on.
      try {
        disposers.push(restrictPruning(scopedTools, agent, allow, accepted => {
          reachable = accepted
        }))
      } catch (error) {
        // Non-empty by user intent yet zero RESTRICTABLE names: every kept
        // tool is registered in this Agent's own scope or is otherwise
        // unreachable by `restrict()`. Keep nothing rather than fail open.
        restrictToNothing()
        warn(ctx, `${name}: none of ${allow.length} configured tools for the Lead is restrictable; the Lead keeps none of its preset tools (${error instanceof Error ? error.message : String(error)})`)
      }
    }
  } catch (error) {
    warn(ctx, `${name}: restricting the Lead failed, so it keeps its preset tools: ${error instanceof Error ? error.message : String(error)}`)
  }

  ensureTeamMode(agent, ctx)

  if (policy.deny.length > 0) {
    const denied = policy.deny
    disposers.push(scopedTools.guard(execution => {
      if (!denied.includes(execution.name)) return undefined
      return DENIALS[execution.name]
        ?? `${execution.name} is disabled for a non-blocking Lead in this preset.`
    }))
  }

  // Shell tools are visible by default, but only as escalation requests. This
  // per-Agent listener is prepended so a normal sandboxed shell call is refused
  // before any later pre-execute policy can prompt the user; an eligible call
  // delegates to the tool's own approve*Escalation path, which asks once. The
  // listener never returns an `ask` decision itself, so there is no second
  // approval prompt from this plugin. A registration failure falls back to a
  // monotonic deny guard rather than leaving default-ON bash/pwsh ungated.
  let shellGateAvailable = true
  try {
    if (typeof agent.ctx.on !== 'function') {
      throw new Error('the Agent scope does not expose tools/pre-execute listeners')
    }
    const stopGate = agent.ctx.on('tools/pre-execute', async (execution, next) => {
      if (execution?.agent !== agent || !SHELL_TOOL_NAMES.includes(execution?.name)) return next()
      const mode = currentSandboxMode(ctx, agent)
      const denial = shellEscalationDenial(execution.name, execution.arguments, mode)
      return denial === undefined ? next() : { kind: 'deny', reason: denial }
    }, { prepend: true })
    if (typeof stopGate !== 'function') {
      throw new Error('the Agent scope did not return a disposer for tools/pre-execute')
    }
    disposers.push(stopGate)
  } catch (error) {
    shellGateAvailable = false
    warn(ctx, `${name}: the escalation-only shell gate could not be registered, so shell calls are refused for this Lead (${error instanceof Error ? error.message : String(error)})`)
    disposers.push(scopedTools.guard(execution => SHELL_TOOL_NAMES.includes(execution.name)
      ? 'Shell tools are unavailable for this Lead because the escalation-only gate could not be installed.'
      : undefined))
  }

  // The contract has to describe the surface the Lead really has: `deny` is the
  // resolved deny list, the shell/write/reading claims and the named tool list
  // follow the resolved allow list (`reachable === undefined` = unreadable scope,
  // so keep the catalog text).
  const shellHidden = !shellGateAvailable || (reachable === undefined
    ? false
    : !reachable.includes('bash') && !reachable.includes('pwsh'))
  const writersHidden = reachable === undefined
    ? true
    : !reachable.includes('write') && !reachable.includes('edit')
  const readersHidden = reachable === undefined
    ? true
    : !reachable.includes('read') && !reachable.includes('read_image')
      && !reachable.includes('glob') && !reachable.includes('grep')

  // The Team tools (and the delegation tool) stay a generic trailing phrase in
  // the contract, so the named list excludes every class-`guard` row the allow
  // list keeps visible.
  const named = reachable === undefined
    ? (shellGateAvailable ? undefined : DEFAULT_LEAD_TOOLS.filter(entry => !SHELL_TOOL_NAMES.includes(entry)))
    : reachable.filter(entry => !GUARD_TOOL_NAMES.includes(entry)
      && (shellGateAvailable || !SHELL_TOOL_NAMES.includes(entry)))

  try {
    disposers.push(prompt.section({
      name: SECTION_NAME,
      order: SECTION_ORDER,
      text: leadContract({ deny: policy.deny, shellHidden, writersHidden, readersHidden, tools: named }),
    }))
  } catch (error) {
    warn(ctx, `${name}: the Lead contract section was not registered: ${error instanceof Error ? error.message : String(error)}`)
  }

  return disposers
}

/**
 * Apply the non-blocking Lead contract to every Lead of the configured preset.
 * @param {import('@deepseek-ai/cordis').Context} ctx - the plugin context.
 * @param {object} [config] - row config.
 * @param {string} [config.preset] - presets that keep a non-blocking Lead, default `lead-agent-only-leads`.
 * @param {string[]} [config.leadTools] - legacy explicit keep list; wins wholesale over the catalog.
 * @param {string[]} [config.denyTools] - legacy explicit deny list; wins wholesale over the catalog.
 * @param {Record<string, boolean>} [config.tools] - volatile per-tool toggles; absent key = catalog default.
 */
export function apply(ctx, config = {}) {
  const presetId = typeof config.preset === 'string' && config.preset.length > 0 ? config.preset : PRESET_ID
  // The keep and deny lists are deliberately NOT captured here. `constrain()`
  // resolves them from this same `config` object at constrain time, so a
  // volatile `tools` edit (committed in place, without a remount) is picked up
  // by every Lead created afterwards.

  /** Agents already constrained, mapped to the disposers that undo it. */
  const constrained = new Map()
  /** Agents already warned that the authoritative preset is not resolvable. */
  const warnedUnresolved = new Set()
  /** Selections observed before their Agent was published, keyed by Session id. */
  const earlySelections = new Map()

  /**
   * Remember a selection whose Agent is not published yet, evicting the oldest
   * entry past the cap. Re-inserting moves the Session to the youngest slot.
   * @param {string} sessionId - session the selection belongs to.
   * @param {string} selected - the recorded preset id.
   */
  const rememberEarlySelection = (sessionId, selected) => {
    earlySelections.delete(sessionId)
    earlySelections.set(sessionId, selected)
    while (earlySelections.size > EARLY_SELECTION_LIMIT) {
      const oldest = earlySelections.keys().next().value
      earlySelections.delete(oldest)
    }
  }

  /**
   * Consume (and so prune) the remembered selection for one Session.
   * @param {string} sessionId - session whose Agent is being published.
   * @returns {string|undefined} the remembered preset id, if any.
   */
  const takeEarlySelection = sessionId => {
    const selected = earlySelections.get(sessionId)
    earlySelections.delete(sessionId)
    return selected
  }

  // `agentPresets`/`agentTeams` are deliberately NOT captured here. The preset
  // registry is mounted late and initializes asynchronously, so a `ctx.get()` at
  // apply time can legitimately miss it; a captured `undefined` would then be
  // permanent. Both are read lazily per decision instead, and the injections
  // below re-classify every live Agent once each service actually activates.

  // The bundle ships its own settings page, so suppress the auto-generated
  // generic config form for this same row; otherwise one namespace renders two
  // pages. This is a HOST call by construction: only the Host can register an
  // instance page policy (`settings.configure`, see the ui-settings precedent
  // packages/client/ui-settings/src/index.ts:23-24). Guarded, because a policy
  // conflict must not fail the boot.
  ctx.inject(['settings'], child => child.effect(() => {
    try {
      return child.settings.configure({ auto: false }, ctx.fiber)
    } catch (error) {
      warn(ctx, `${name}: the automatic settings page could not be suppressed: ${error instanceof Error ? error.message : String(error)}`)
      return () => {}
    }
  }))

  // Serve the LIVE tool universe to the bundle's settings page (client.js) over
  // the plugin's own logical RPC channel, so a bundle mounted after this one —
  // the Timeline bundle's five tools — shows up as toggle rows without anyone
  // hand-editing `LEAD_TOOL_CATALOG`. `connection` and `webServer` are optional
  // here: a composition without the browser transport (headless) simply has no
  // page to serve, and the static catalog still drives the enforcement. BOTH
  // services must be in the injection: Connection can become active before the
  // WebServer does, and `connection.rpc.handle` looks the WebServer up once,
  // throwing `RPC channels require a WebServer` if it is not active yet. The
  // child injection would then fail silently — the row itself stays active, so
  // the settings page still renders, but the channel is never registered and
  // its live fetch falls back to the built-in catalog. Waiting for `webServer`
  // as well makes registration wait for the service it registers with, like
  // the Timeline precedent (`packages/experimental/timeline/src/storage.ts:79`).
  // The owner check follows that same precedent (`storage.ts:81`): the catalog
  // carries no secret, but the settings page it feeds writes config, and only
  // the local owner should read the Host's mount set.
  ctx.inject(['connection', 'webServer'], child => child.effect(() => {
    const connection = child.get?.('connection') ?? child.connection
    if (connection === undefined || connection.rpc === undefined || typeof connection.rpc.handle !== 'function') return
    return connection.rpc.handle(LIVE_CATALOG_CHANNEL, async (endpoint, _payload, _signal, peer) => {
      if (endpoint !== LIVE_CATALOG_ENDPOINT || peer?.principal?.kind !== 'owner') {
        return {
          ok: false,
          error: { code: 'lead-agent-only-leads/forbidden', message: 'Only the settings catalog endpoint serves this channel.', details: {} },
        }
      }
      try {
        return { ok: true, value: buildLiveCatalog({ readAll: () => ctx.get('tools').getAll() }) }
      } catch (error) {
        // `buildLiveCatalog` already degrades a read failure to the known
        // catalog; a throw here means something else, and the client falls back
        // to its static baseline on any failure.
        warn(ctx, `${name}: the live tool catalog could not be served: ${error instanceof Error ? error.message : String(error)}`)
        return { ok: false, error: { code: 'lead-agent-only-leads/request-failed', message: error instanceof Error ? error.message : 'The live tool catalog could not be built.', details: {} } }
      }
    })
  }))

  /**
   * Undo this plugin's contribution for one Agent, leaving any other scope
   * registration alone.
   * @param {object} agent - the Agent to release.
   */
  const release = agent => {
    const disposers = constrained.get(agent)
    if (disposers === undefined) return
    constrained.delete(agent)
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch (error) {
        warn(ctx, `${name}: releasing a Lead failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /**
   * Bring one Agent in line with its current preset and Team role. Idempotent:
   * the same Agent is constrained once, and a preset change releases it again.
   *
   * The preset is resolved from the live services HERE, not from a handle
   * captured at mount. When it cannot be resolved, this fails CLOSED: an Agent
   * that may be a Lead by Team role keeps (or gets) the restriction, and only an
   * Agent that is provably not a Lead is released. A missing handle is never
   * read as "someone else's preset".
   * @param {object} agent - the Agent to reconcile.
   * @param {string} [hint] - preset id from an `agent-preset/selected` event.
   */
  const reconcile = (agent, hint) => {
    const current = presetOf(agent, ctx.get('agentPresets'), hint)
    const lead = isTeamLead(agent, ctx.get('agentTeams'))
    if (!current.resolved) {
      // Fail closed only while the Host could still provide the projection. A
      // composition that never composes the registry has no preset to enforce,
      // so keeping every root Agent restricted there would be a permanent
      // overreach; a registry row that is present but not yet ACTIVE keeps the
      // strict behaviour that makes the Web first turn safe.
      if (!lead || !presetServiceExpected(ctx)) {
        warnedUnresolved.delete(agent)
        release(agent)
        return
      }
      // Warn once per unresolved episode, even if this Agent already carries
      // the restriction from an earlier episode; the set is what makes it once.
      if (!warnedUnresolved.has(agent)) {
        warnedUnresolved.add(agent)
        warn(ctx, `${name}: the current Agent preset is not resolvable yet, so this potential Lead is kept restricted until the preset registry answers`)
      }
      if (constrained.has(agent)) return
      constrained.set(agent, constrain(agent, config, ctx))
      return
    }
    // A resolved decision ends the unresolved episode, whether it restricts or
    // releases, so the warning is armed again if the service disappears later.
    warnedUnresolved.delete(agent)
    const wanted = current.id === presetId && lead
    if (!wanted) {
      release(agent)
      return
    }
    if (constrained.has(agent)) return
    constrained.set(agent, constrain(agent, config, ctx))
  }

  /** Re-classify every live Agent, e.g. when an optional service arrives. */
  const reconcileAll = () => {
    for (const agent of ctx.agents.list()) reconcile(agent)
  }

  ctx.effect(() => () => {
    for (const agent of [...constrained.keys()]) release(agent)
  }, `${name}: per-Agent restrictions`)

  for (const agent of ctx.agents.list()) reconcile(agent)
  ctx.on('agent/created', ({ agent }) => reconcile(agent, takeEarlySelection(agent.id)))
  ctx.on('agent/disposed', ({ agent }) => {
    // Drop both per-Agent bookkeepings: a disposed Agent must not stay
    // referenced by the warning set, and a recycled object must be warned anew
    // if its fresh episode is unresolved again.
    earlySelections.delete(agent.id)
    warnedUnresolved.delete(agent)
    release(agent)
  })
  // A live but unused Session can be re-presetted (the Web composer reuses a
  // blank Session, and a restart resumes the last blank one), so the preset
  // bound at creation is not the last word. The registry's re-emit carries the
  // selection as its second argument.
  ctx.on('agent-preset/selected', (sessionId, selected) => {
    const id = typeof sessionId === 'string' ? sessionId : sessionId?.id
    if (id === undefined) return
    const hint = typeof selected === 'string' ? selected : undefined
    const agent = ctx.agents.get(id)
    if (agent !== undefined) {
      reconcile(agent, hint)
      return
    }
    // The setup-time selection can precede the Agent's publication.
    if (hint !== undefined) rememberEarlySelection(id, hint)
  })
  // The selection is recorded in the Session log before some listeners observe
  // the Agent, so reconciling on the session event covers that window too.
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'agent-preset/selected') return
    const id = typeof session?.id === 'string' ? session.id : undefined
    if (id === undefined) return
    const hint = typeof event.data?.agentPreset === 'string' ? event.data.agentPreset : undefined
    const agent = ctx.agents.get(id)
    if (agent !== undefined) {
      reconcile(agent, hint)
      return
    }
    if (hint !== undefined) rememberEarlySelection(id, hint)
  })
  // Both services are optional and mount late with asynchronous activation, so
  // the plugin may apply before either can be read. Re-classify when each one
  // becomes available; `agentTeams` is intentionally not required, because a
  // profile without the Team bundle still runs this plugin (a root Session is
  // then the Lead by construction).
  ctx.inject(['agentPresets'], () => reconcileAll())
  ctx.inject(['agentTeams'], () => reconcileAll())
}
