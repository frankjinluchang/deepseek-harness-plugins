#!/usr/bin/env node
/**
 * Offline verification for `dsh-lead-agent-only-leads`.
 *
 * Runs without a live Host and checks four things:
 *
 * 1. the pure helpers `index.js` exports;
 * 2. the behaviour of `apply()` against a model of the inherited surface, where
 *    a restriction applies, including tools an AgentToolRegistry offers only
 *    after its feature turns on. The model proves both that dynamic Team tools
 *    become usable when they appear and that `wait_agent` survives the
 *    restriction, which is why the guard exists;
 * 3. the structure of `cordis.patch.yml`, deep-parsed with the harness's own
 *    js-yaml when the checkout is reachable. The decisive check is that this
 *    preset mounts the same rows, in the same order, as the shipped `standard`
 *    preset: teammates inherit this preset, so anything narrower would make them
 *    non-standard;
 * 4. the preset-classification contract: the immutable creation header never
 *    decides the current preset, the authoritative Session projection does, the
 *    late-mounting registry triggers a re-reconcile, and an unresolvable preset
 *    fails closed instead of reading as "someone else's preset".
 *
 * Usage: `node verify.mjs` — exit code 0 means every check passed.
 *
 * @module dsh-lead-agent-only-leads/verify
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const HARNESS = process.env.DSH_HARNESS_CHECKOUT ?? join(HERE, '..', '..', 'deepseek-harness')
const STANDARD_PRESET = join(HARNESS, 'packages/bundle/web-app/presets/standard.patch.yml')
const manifest = JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8'))

// index.js resolves `@deepseek-ai/schemastery` from the Host installation (it
// ships no node_modules). Point it at the same checkout this suite already reads
// for js-yaml before it is evaluated; the env var is the offline anchor.
process.env.DSH_HARNESS_CHECKOUT ??= HARNESS

const {
  apply,
  buildLiveCatalog,
  Config,
  catalogDefaults,
  DEFAULT_ON_LIVE_TOOLS,
  isTeamLead,
  LEAD_TOOL_CATALOG,
  leadContract,
  nameList,
  rejectedNames,
  resolvePlanningTools,
  resolveToolPolicy,
  restrictPruning,
  schemaLibrary,
  selectLeadTools,
  toolToggleMap,
  volatileValue,
  LIVE_CATALOG_CHANNEL,
  LIVE_CATALOG_ENDPOINT,
} = await import('./index.js')

/**
 * The four Team board tools. In the current Host `tool-agent-team` registers
 * them in an AgentToolRegistry that it includes globally, but offers each one
 * to an Agent only while that Agent's root Session has Team mode on. The
 * restriction can nevertheless name them before they appear, because DSH lets
 * an allow list name an included registry's unscoped entries in advance.
 */
const TEAM_TOOL_NAMES = [
  'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update',
]

/**
 * The eight tools shipped by `@deepseek-ai/dsh-experimental-terminal-bundle`
 * (its `tool-terminal` and `terminal-panel` packages), confirmed against the
 * installed DSH checkout. They are catalog-external and default OFF like every
 * other catalog-external tool; an explicit `tools[name] = true` opts one in.
 */
const TERMINAL_BUNDLE_TOOLS = [
  'terminal_close', 'terminal_list', 'terminal_open', 'terminal_read',
  'terminal_send', 'terminal_signal', 'user_terminal_list', 'user_terminal_read',
]

/**
 * Catalog-external tools that default ON. Empty: the terminal-bundle tools
 * default OFF like every other catalog-external tool.
 */
const EXPECTED_TERMINAL_BUNDLE_TOOLS = []

/**
 * Tool names an Agent of this profile inherits — every row a restriction can
 * reach: the preset rows AND the base bundle's global rows. The delegation and
 * messaging tools are ordinary global rows. The Team task tools are inherited
 * too, but are offered dynamically by Team mode; `exit_plan_mode` is inherited
 * and offered dynamically by plan mode. A restriction filters all of them once
 * they are visible. The plan-mode row registers only `exit_plan_mode`: plan
 * mode itself is session state the user enters (the `/plan` command or the
 * composer), not a tool.
 *
 * The five Timeline tools are registered by the OPTIONAL Timeline bundle
 * (`@deepseek-ai/dsh-timeline`), so they are deliberately NOT part of the
 * inherited surface: a profile without that bundle never mounts them, and the
 * plugin falls back to `todo_write` there. Tests that need them model them as
 * an extra scope row (see `TIMELINE_TOOLS` below).
 */
const INHERITED_SURFACE = [
  'bash', 'pwsh', 'read', 'read_image', 'write', 'edit', 'glob', 'grep',
  'job_list', 'job_output', 'job_kill', 'cua_run_code', 'schedule_create', 'schedule_edit',
  'schedule_list', 'schedule_view',
  'subagent', 'subagent_fork', 'list_subagent_models', 'todo_write',
  'ask_user_question', 'web_search', 'web_fetch', 'present', 'skill', 'exit_plan_mode',
  'send_message', 'list_agents', 'interrupt_agent', 'wait_agent',
  ...TEAM_TOOL_NAMES,
]

/**
 * The optional planning tools, in catalog order. `timeline_tree` +
 * `timeline_tasks` are the core; `timeline_pull` joins the default allow list;
 * `timeline_read`/`timeline_reply` are included because the Timeline contract
 * (guidance.ts) tells the plan owner to read discussion context and save replies
 * itself. `todo_write` is the fallback kept when NONE of these is visible.
 */
const TIMELINE_TOOLS = [
  'timeline_tree', 'timeline_tasks', 'timeline_pull', 'timeline_read', 'timeline_reply',
]

/**
 * Catalog-default keep list: every `whitelist` row whose `def` is true, in
 * catalog order. This is what `resolveToolPolicy({})` and `catalogDefaults()`
 * must return — including the whole planning pair (the five Timeline tools AND
 * `todo_write`): the pair is resolved per scope in `constrain()`
 * (`resolvePlanningTools`), so the catalog default keeps both and the
 * restriction keeps exactly one set. A Lead talks to the user, plans on
 * Timeline (or falls back to Todo), and can submit a plan; it cannot read,
 * search, or write, and shell tools are reachable only to make one-shot
 * escalation requests.
 */
const KEPT_BY_DEFAULT = [
  'ask_user_question',
  'timeline_tree',
  'timeline_tasks',
  'timeline_pull',
  'timeline_read',
  'timeline_reply',
  'todo_write',
  'bash',
  'pwsh',
  'exit_plan_mode',
  'list_subagent_models',
  'present',
]

/**
 * Every class-`guard` name, in catalog order: the delegation tool and the Team
 * tools. `constrain()` always names these in the allow list, so an OFF row stays
 * on the Lead's list and is refused by the guard instead of disappearing.
 */
const GUARD_NAMES = LEAD_TOOL_CATALOG.filter(entry => entry.klass === 'guard').map(entry => entry.name)

/** The allow list a fresh Lead gets WITH the Timeline bundle mounted: the
 * catalog keep list (minus the `todo_write` fallback, which the planning-pair
 * resolution drops while any Timeline tool is visible), then every guard name. */
const DEFAULT_ALLOW = [...KEPT_BY_DEFAULT.filter(name => name !== 'todo_write'), ...GUARD_NAMES]

/**
 * The default allow list a Lead gets on a scope WITHOUT the Timeline bundle:
 * the catalog keep list minus the five absent Timeline tools — `todo_write`
 * restored by `resolvePlanningTools` — then every guard name. The absent
 * Timeline tools are NOT warned about: their absence is the trigger for the
 * fallback, not a misconfiguration.
 */
const DEFAULT_ALLOW_NO_TIMELINE = [
  ...KEPT_BY_DEFAULT.filter(name => !TIMELINE_TOOLS.includes(name)),
  ...GUARD_NAMES,
]

/** The catalog's guard-off defaults, i.e. the deny list a fresh Lead gets. */
const DENIED_BY_DEFAULT = ['wait_agent']

/** Every class-`whitelist` toggle turned OFF — the all-off intent. */
const ALL_WHITELIST_OFF = Object.fromEntries(
  LEAD_TOOL_CATALOG.filter(entry => entry.klass === 'whitelist').map(entry => [entry.name, false]),
)

let sequence = 0

/**
 * Model one Agent's tool layers.
 * @param {object} [options] - preset id, Team role, extra session header,
 *   initially visible surface, and inherited tools the registry already knows
 *   but the Agent does not see yet (`deferred`).
 * @returns {object} the agent plus readers for what was registered on it.
 */
function makeAgent({
  preset = 'lead-agent-only-leads',
  role = 'lead',
  header = {},
  surface = INHERITED_SURFACE,
  deferred = [],
} = {}) {
  let allow
  const guards = []
  const sections = new Map()
  const preExecute = []
  // A deferred tool is mounted and restrictable, but its feature has not
  // offered it to this Agent yet (Team mode off, plan mode inactive). DSH lets
  // `restrict({ allow })` name such an included entry in advance; it becomes
  // visible only after the provider adds it for this Agent.
  const offered = new Set(surface)
  const restrictable = new Set([...surface, ...deferred])
  const agent = { id: `session-${sequence += 1}`, __role: role, session: { header: { agentPreset: preset, ...header } } }
  // The Agent's view: offered tools filtered by any restriction. A restriction
  // cannot make an unoffered tool visible, so allow-list names in advance do not
  // show up until `offer()` models the provider adding them.
  const visible = () => [...offered].filter(name => allow === undefined || allow.includes(name))
  const tools = {
    getAll: () => visible().map(name => ({ name })),
    restrict: filter => {
      const names = filter.allow ?? []
      const rejected = names.filter(name => !restrictable.has(name))
      if (rejected.length > 0) {
        const quoted = rejected.map(name => `"${name}"`).join(', ')
        throw new Error(`tools.restrict() names unknown global tool ${quoted}; known global tools: ${[...restrictable].sort().join(', ')}`)
      }
      allow = [...names]
      return () => { allow = undefined }
    },
    guard: guard => {
      guards.push(guard)
      return () => { const at = guards.indexOf(guard); if (at >= 0) guards.splice(at, 1) }
    },
  }
  const systemPrompt = {
    section: section => {
      if (sections.has(section.name)) throw new Error(`prompt section "${section.name}" is already registered in this scope`)
      sections.set(section.name, section)
      return () => sections.delete(section.name)
    },
  }
  // The real registry binds a preset to the Agent's scope, so the preset id
  // travels on the scope, not on the session header.
  agent.ctx = {
    tools,
    systemPrompt,
    __preset: preset,
    on: (event, listener, options) => {
      if (event !== 'tools/pre-execute') return () => false
      if (options === true || options?.prepend === true) preExecute.unshift(listener)
      else preExecute.push(listener)
      return () => {
        const at = preExecute.indexOf(listener)
        if (at < 0) return false
        preExecute.splice(at, 1)
        return true
      }
    },
  }
  return {
    agent,
    guards,
    sections,
    preExecute,
    activeAllow: () => allow,
    names: visible,
    offer: (...names) => { for (const name of names) offered.add(name) },
    deny: name => guards.map(guard => guard({ name })).find(reason => reason !== undefined),
  }
}

/**
 * Model the Cordis context this plugin is applied to.
 * @param {object} [options] - live agents plus the optional services (the
 *   Loader entry tree doubles as the composition-readability capability probe).
 * @returns {object} the context, an event emitter, and a teardown helper.
 */
function makeHost({ agents = [], presets, teams, settings, loader, tools, sandboxPolicy } = {}) {
  const listeners = new Map()
  const effects = []
  const warnings = []
  /** `settings.configure({ auto })` calls the plugin made, with their owner. */
  const presentations = []
  /** Optional services, mutable so a test can simulate a late activation. */
  const services = new Map()
  if (presets !== undefined) services.set('agentPresets', presets)
  // The plugin needs `tools` mounted to read the scope's universe (the live
  // catalog RPC reads it too); model it as the first agent's registry unless
  // a dedicated tools face overrides it.
  if (agents.length > 0) services.set('tools', agents[0].ctx.tools)
  if (tools !== undefined) services.set('tools', tools)
  if (teams !== undefined) services.set('agentTeams', teams)
  if (settings !== undefined) services.set('settings', settings)
  if (loader !== undefined) services.set('loader', loader)
  if (sandboxPolicy !== undefined) services.set('sandboxPolicy', sandboxPolicy)
  /** `ctx.inject` children waiting for every dependency to appear. */
  const injections = []
  const settingsFace = {
    configure: (policy, owner) => {
      presentations.push({ policy, owner })
      return () => {
        const at = presentations.findIndex(entry => entry.policy === policy)
        if (at >= 0) presentations.splice(at, 1)
      }
    },
  }
  /** Run one injection whose dependencies are all provided, once. */
  const runInjection = entry => {
    if (entry.started) return
    if (!entry.deps.every(dep => services.get(dep) !== undefined)) return
    entry.started = true
    entry.dispose = entry.callback(entry.child)
  }
  const host = {
    agents: { list: () => [...agents], get: id => agents.find(agent => agent.id === id) },
    fiber: { id: 'model-fiber' },
    get: service => services.get(service),
    on: (event, listener) => {
      listeners.set(event, [...listeners.get(event) ?? [], listener])
    },
    effect: callback => {
      const dispose = callback()
      effects.push(dispose)
      return dispose
    },
    // Optional-service injection: the callback runs only when the host provides
    // every dependency, and runs when one of them appears later, mirroring Cordis.
    inject: (deps, callback) => {
      const child = {
        effect: host.effect,
        get: name => services.get(name),
      }
      Object.defineProperty(child, 'settings', {
        get: () => services.get('settings') === undefined ? undefined : settingsFace,
      })
      const entry = { deps, callback, child, started: false, dispose: undefined }
      injections.push(entry)
      runInjection(entry)
      return child
    },
    logger: { warn: message => warnings.push(String(message)), info: () => {} },
  }
  host.emit = (event, ...payload) => {
    for (const listener of listeners.get(event) ?? []) listener(...payload)
  }
  /** Provide one optional service, as the late-mounting registry does. */
  host.provide = (service, value) => {
    services.set(service, value)
    for (const entry of injections) runInjection(entry)
  }
  /** Remove one optional service, as a Host unloading that row would. */
  host.retract = service => {
    services.delete(service)
  }
  host.unload = () => {
    for (const dispose of effects.reverse()) if (typeof dispose === 'function') dispose()
  }
  return { host, warnings, presentations }
}

/**
 * Run one Agent's tools/pre-execute waterfall in registration order.
 * The fake `ctx.on` records listeners in that order; `prepend` listeners sit
 * first, matching the real Cordis waterfall. A listener that returns a
 * decision without calling `next` short-circuits, exactly as in the pipeline.
 * @param {object} face - a makeAgent() result.
 * @param {object} [execution] - tool name, arguments, and optional agent.
 * @returns {Promise<{kind: string, reason?: string}>} the first decision.
 */
function runPreExecute(face, execution = {}) {
  const exec = { agent: face.agent, ...execution }
  let index = 0
  const next = () => {
    const listener = face.preExecute[index++]
    if (listener === undefined) return Promise.resolve({ kind: 'allow' })
    return Promise.resolve(listener(exec, next))
  }
  return next()
}

/**
 * A mutable fake sandboxPolicy service: its mode can change between calls, and
 * the special mode "throw" models a resolver failure. The gate must resolve per
 * call, never cache this at constrain time.
 * @param {string} [mode] - initial effective mode.
 * @returns {{mode: string, resolve: () => {mode: string}}} the fake service.
 */
function makeSandboxPolicy(mode = 'workspace-write') {
  return {
    mode,
    resolve() {
      if (this.mode === 'throw') throw new Error('sandbox policy unavailable')
      return { mode: this.mode }
    },
  }
}

const results = []
/**
 * Record one check.
 * @param {string} label - what is being asserted.
 * @param {() => void} body - the assertions.
 */
function check(label, body) {
  try {
    body()
    results.push({ label, ok: true })
  } catch (error) {
    results.push({ label, ok: false, error: `${error instanceof Error ? error.stack ?? error.message : String(error)}` })
  }
}

/** Async counterpart of `check()` for waterfall and other awaited behaviour. */
async function checkAsync(label, body) {
  try {
    await body()
    results.push({ label, ok: true })
  } catch (error) {
    results.push({ label, ok: false, error: `${error instanceof Error ? error.stack ?? error.message : String(error)}` })
  }
}

/** A preset registry whose binding is the one recorded on the scope. */
const presetRegistry = { composedPreset: agentCtx => agentCtx.__preset }
/** A Team roster that reads the role recorded on the agent. */
const roster = { tryMembership: agent => ({ role: agent.__role ?? 'lead' }) }

// --- manifest ---------------------------------------------------------------

check('the manifest pins the 0.4.1-alpha.1 version and engines', () => {
  assert.equal(manifest.version, '0.4.1-alpha.1', `version drifted to ${String(manifest.version)}`)
  assert.equal(manifest.engines?.dsh, '^0.4.1-alpha.1', `engines.dsh drifted to ${String(manifest.engines?.dsh)}`)
})

check('both locale files declare a detail document that exists', () => {
  for (const file of ['locale/en.json', 'locale/zh.json']) {
    const detail = JSON.parse(readFileSync(join(HERE, file), 'utf8')).meta?.detail
    assert.equal(typeof detail, 'string', `${file} has no meta.detail`)
    assert.ok(existsSync(join(HERE, detail)), `${file} names ${detail}, which does not exist`)
  }
})

// --- pure helpers -----------------------------------------------------------

check('nameList dedupes, drops junk, and falls back only when unset', () => {
  assert.deepEqual(nameList(['read', 'read', 7, '', 'glob'], []), ['read', 'glob'])
  assert.deepEqual(nameList(undefined, ['fallback']), ['fallback'])
  assert.deepEqual(nameList('read', ['fallback']), ['fallback'])
})

check('selectLeadTools keeps only names the scope knows', () => {
  assert.deepEqual(selectLeadTools(['read', 'list_agents', 'nope'], ['read', 'glob']), ['read'])
})

check('rejectedNames reads the quoted offenders, not the unquoted known list', () => {
  const error = new Error('tools.restrict() names unknown global tool "a", "b"; known global tools: bash, read')
  assert.deepEqual(rejectedNames(error), ['a', 'b'])
})

check('restrictPruning prunes rejected names instead of giving up', () => {
  const calls = []
  const tools = {
    restrict: filter => {
      calls.push(filter.allow)
      if (filter.allow.includes('list_agents')) {
        throw new Error('tools.restrict() names unknown global tool "list_agents"; known global tools: read, glob')
      }
      return () => {}
    },
  }
  restrictPruning(tools, {}, ['read', 'list_agents', 'glob'])
  assert.deepEqual(calls, [['read', 'list_agents', 'glob'], ['read', 'glob']])
})

check('restrictPruning rethrows a rejection it cannot attribute to a name', () => {
  const tools = { restrict: () => { throw new Error('tools.restrict({}) is a no-op') } }
  assert.throws(() => restrictPruning(tools, {}, ['read']), /no-op/)
})

check('isTeamLead trusts the roster, and the root Session without one', () => {
  assert.equal(isTeamLead({ session: { header: {} } }, roster), true)
  assert.equal(isTeamLead({ session: { header: {} }, __role: 'teammate' }, roster), false)
  assert.equal(isTeamLead({ session: { header: {} } }, undefined), true)
  assert.equal(isTeamLead({ session: { header: { parentSession: 'x' } } }, undefined), false)
  assert.equal(isTeamLead({ session: { header: {} } }, { tryMembership: () => undefined }), false)
  assert.equal(isTeamLead({ session: { header: {} } }, { tryMembership: () => { throw new Error('gone') } }), false)
})

check('leadContract states the non-blocking contract and supersedes the wait rule', () => {
  const text = leadContract()
  assert.match(text, /non-blocking Team Lead/i)
  assert.match(text, /wait_agent/)
  assert.match(text, /supersedes/i)
  assert.match(text, /end your turn/i)
})

/**
 * The contract text the catalog defaults produce, embedded so the check needs
 * neither git state nor a historical copy. `leadContract()` with no arguments,
 * `leadContract({})`, and `leadContract({ deny: catalog.deny })` must all return
 * it byte for byte.
 */
const FROZEN_CONTRACT_TEXT = "Non-blocking Lead\n\nYou are a non-blocking Team Lead. You cannot write or edit files, you cannot read files, search the workspace, or view images, and `wait_agent` is refused — do not count on waiting. Shell commands are escalation-only: use a shell tool only with a `sandbox_permissions` mode strictly wider than the current effective sandbox mode and a non-empty `justification`; the user must approve each call, normal shell calls are refused, and a session already at full access has no wider mode. Your own tools are `ask_user_question`, `timeline_tree`, `timeline_tasks`, `timeline_pull`, `timeline_read`, `timeline_reply`, `bash`, `pwsh`, `exit_plan_mode`, `list_subagent_models`, and `present`, plus the Team tools; everything else the preset mounts is off your list. This supersedes the Agent Teams instruction to wait for teammates before answering.\n\nHand every part of the job out, and answer the user as soon as it is out.\n- Give each teammate a brief that states the goal, the exact files it may write, and how it must verify the result. To know those files or checks, you may create a reconnaissance task: deploy one teammate on a read-only task — recorded on the shared board like any other task — that states the question and asks for the facts (where the code lives, which files a change touches, how the result should be verified). End your turn; the report arrives as your next turn, and you split and brief the real work from it.\n- Record ownership and dependencies on the shared task board (team_task_*), and use list_agents to see who is running.\n- Use send_message to steer a teammate or to wake an inactive one; a teammate report arrives as a new turn, and the next user message can arrive at any time.\n- Teammates do the reading, searching, and writing; you brief and coordinate. Use ask_user_question when the decision is the user's to make.\n- Assemble the final answer from teammate reports. When a report you need is missing, send_message that teammate and end your turn."

/**
 * The frozen text for a scope WITHOUT the Timeline bundle: the frozen
 * catalog-default text with the resolved planning list narrowed to
 * `ask_user_question`, `todo_write`, `exit_plan_mode`,
 * `list_subagent_models`, and `present` —
 * what `leadContract()` (the host's no-arg default) registers for such a
 * scope, derived by removing the five Timeline rows from the keep list.
 */
const FROZEN_CONTRACT_TEXT_NO_TIMELINE = (() => {
  const keep = catalogDefaults().keep.filter(name => !TIMELINE_TOOLS.includes(name))
  return leadContract({ deny: catalogDefaults().deny, tools: keep })
})()

/** The user's exact reconnaissance wording, embedded so it is asserted byte for byte. */
const RECON_BULLET = '- Give each teammate a brief that states the goal, the exact files it may write, and how it must verify the result. To know those files or checks, you may create a reconnaissance task: deploy one teammate on a read-only task — recorded on the shared board like any other task — that states the question and asks for the facts (where the code lives, which files a change touches, how the result should be verified). End your turn; the report arrives as your next turn, and you split and brief the real work from it.'

/** The wording task-14 deleted; it must not survive anywhere in the contract. */
const DELETED_RECON_SENTENCE = 'You cannot read, search, or list the repository, so you may not know those files or checks yet. That is what reconnaissance is for:'

/**
 * Whether a contract text talks about planning at all. Naming the `exit_plan_mode`
 * TOOL is required by the resolved-tool-list sentence (the tool stays enabled), so
 * that backticked name is stripped first: what must never appear is "plan mode",
 * "planning", or any other bare "plan".
 * @param {string} text - a contract text.
 * @returns {boolean} true when the text talks about planning beyond naming the tool.
 */
function mentionsPlanning(text) {
  return /plan/i.test(text.split('`exit_plan_mode`').join(''))
}

check('leadContract() with no arguments is the frozen catalog-default text', () => {
  const text = leadContract()
  assert.equal(text, FROZEN_CONTRACT_TEXT)
  assert.equal(Buffer.byteLength(text, 'utf8'), 2004, 'the frozen text is 2004 UTF-8 bytes')
  assert.equal(createHash('sha256').update(text, 'utf8').digest('hex'), '13460d4c0a889438aa4a2943bdcf942c5822d527127610ced58ed2e78dee6fdc')
  assert.equal(leadContract({}), FROZEN_CONTRACT_TEXT, 'an empty options object must also keep the frozen text')
  // The contract must not read as if it mentioned or encouraged planning, even
  // though `exit_plan_mode` stays an enabled catalog tool and is therefore named
  // by the resolved-tool-list sentence.
  assert.equal(/plan mode|planning/i.test(text), false, 'the contract must never say "plan mode" or "planning"')
  assert.equal(mentionsPlanning(text), false, 'the only "plan" in the text may be the `exit_plan_mode` tool name')
  // The brief bullet carries the reconnaissance flow, byte for byte and once.
  assert.equal(text.split(RECON_BULLET).length - 1, 1, 'the reconnaissance bullet must appear exactly once, byte-identical')
  assert.equal(text.includes(DELETED_RECON_SENTENCE), false, 'the deleted sentence must not survive')
  assert.match(text, /you may create a reconnaissance task/, 'the reconnaissance flow lives inside the brief bullet')
  assert.equal(/\bwait|\bblock/i.test(RECON_BULLET), false, 'the reconnaissance bullet must not introduce blocking language')
  // The claim paragraph names the resolved tools and the generic Team-tools phrase.
  assert.match(text, /Your own tools are `ask_user_question`, `timeline_tree`, `timeline_tasks`, `timeline_pull`, `timeline_read`, `timeline_reply`, `bash`, `pwsh`, `exit_plan_mode`, `list_subagent_models`, and `present`, plus the Team tools; everything else the preset mounts is off your list\./)
})

check('leadContract({ deny: [] }) states no refusal clause at all', () => {
  const text = leadContract({ deny: [] })
  assert.equal(text.includes('is refused'), false, 'an empty deny list must not claim a tool refusal')
  assert.equal(text.includes('wait_agent'), false)
  assert.equal(text.includes('`subagent` is refused'), false, 'an empty deny list must not refuse subagent')
  assert.equal(text.includes('`list_subagent_models` is refused'), false, 'an empty deny list must not refuse list_subagent_models')
  assert.match(text, /You cannot write or edit files and you cannot read files, search the workspace, or view images\./)
  assert.match(text, /Shell commands are escalation-only:/)
  assert.match(text, /supersedes the Agent Teams instruction/i)
})

check('leadContract({ deny: ["subagent"] }) names only subagent and keeps the delegation clause', () => {
  const text = leadContract({ deny: ['subagent'] })
  assert.match(text, /`subagent` is refused/)
  assert.match(text, /do not count on delegation/)
  assert.equal(text.includes('wait_agent'), false, 'a tool outside `deny` must not be named')
  assert.equal(text.includes('`list_subagent_models` is refused'), false, 'a tool outside `deny` must not be refused')
  assert.equal(text.includes('count on waiting'), false, 'waiting is only refused while wait_agent is denied')
})

check('leadContract defaults follow the catalog; deny grammar and hidden flags are faithful', () => {
  const catalog = catalogDefaults()
  assert.equal(leadContract({ deny: catalog.deny }), FROZEN_CONTRACT_TEXT, 'the catalog deny list must reproduce the frozen text')
  for (const denied of catalog.deny) {
    assert.equal(leadContract().includes(`\`${denied}\``), true, `the default text must name ${denied}`)
  }
  // 0/1/many grammar for the refusal sentence.
  assert.equal(leadContract({ deny: [] }).includes('is refused'), false)
  assert.match(leadContract({ deny: ['subagent'] }), /`subagent` is refused/)
  assert.match(leadContract({ deny: ['wait_agent', 'subagent'] }), /`wait_agent` and `subagent` are refused/)
  const bare = leadContract({ deny: ['wait_agent'], shellHidden: false, writersHidden: false })
  assert.match(bare, /`wait_agent` is refused — do not count on waiting\./)
  assert.match(bare, /Shell commands are escalation-only:/, 'shellHidden: false must state the escalation rule')
  assert.equal(bare.includes('You cannot run shell commands'), false, 'shellHidden: false must drop the hidden-shell claim')
  assert.equal(bare.includes('write or edit files'), false, 'writersHidden: false must drop the writer claim')
  // An omitted flag keeps the catalog text (shell tools are visible by default).
  assert.equal(leadContract({ deny: ['wait_agent'], shellHidden: undefined }), leadContract({ deny: ['wait_agent'] }))
})

check('the catalog defaults keep the user-facing tools, the planner, and present, in catalog order', () => {
  const catalog = catalogDefaults()
  // Both planning sets default ON at catalog level; the per-scope resolution
  // (`resolvePlanningTools`) keeps exactly one of them in the restriction.
  assert.deepEqual(catalog.keep, [
    'ask_user_question', 'timeline_tree', 'timeline_tasks', 'timeline_pull',
    'timeline_read', 'timeline_reply', 'todo_write', 'bash', 'pwsh',
    'exit_plan_mode', 'list_subagent_models', 'present',
  ])
  assert.deepEqual(catalog.deny, ['wait_agent'], 'only the wait tool is denied by default')
  const onRows = LEAD_TOOL_CATALOG.filter(entry => entry.klass === 'whitelist' && entry.def).map(entry => entry.name)
  assert.deepEqual(catalog.keep, onRows, 'the keep list must follow catalog order')
  const resolved = resolveToolPolicy({})
  assert.deepEqual(resolved.keep, catalog.keep)
  assert.deepEqual(resolved.deny, catalog.deny)
  assert.equal(resolved.keepConfigured, false)
  assert.equal(resolved.denyConfigured, false)
  // The four reading tools are OFF by default and stay `whitelist` rows.
  // `exit_plan_mode` stays ON (making a plan is allowed; the contract simply
  // never mentions it) and so does `present`.
  for (const reader of ['read', 'read_image', 'glob', 'grep']) {
    const entry = LEAD_TOOL_CATALOG.find(candidate => candidate.name === reader)
    assert.equal(entry.klass, 'whitelist', `${reader} must stay a whitelist row`)
    assert.equal(entry.def, false, `${reader} must default OFF`)
  }
  const planner = LEAD_TOOL_CATALOG.find(candidate => candidate.name === 'exit_plan_mode')
  assert.equal(planner.klass, 'whitelist')
  assert.equal(planner.def, true, 'exit_plan_mode must default ON')
  // `subagent_fork` is an optional one-shot delegation alternative and
  // defaults OFF; `list_subagent_models` stays ON.
  const fork = LEAD_TOOL_CATALOG.find(candidate => candidate.name === 'subagent_fork')
  assert.equal(fork.klass, 'whitelist', 'subagent_fork must stay a whitelist row')
  assert.equal(fork.def, false, 'subagent_fork must default OFF')
  const lister = LEAD_TOOL_CATALOG.find(candidate => candidate.name === 'list_subagent_models')
  assert.equal(lister.klass, 'whitelist', 'list_subagent_models must stay a whitelist row')
  assert.equal(lister.def, true, 'list_subagent_models must default ON')
  const presenter = LEAD_TOOL_CATALOG.find(candidate => candidate.name === 'present')
  assert.equal(presenter.klass, 'whitelist')
  assert.equal(presenter.def, true, 'present must default ON')
})

check('the reading claim follows its flag, and no contract text mentions planning', () => {
  const base = leadContract()
  assert.equal(leadContract({}), base, 'an empty options object is the frozen text')
  assert.equal(leadContract({ deny: catalogDefaults().deny }), base, 'the catalog deny list reproduces it')
  // An unknown flag (anything but an explicit `false`) keeps the claim.
  assert.equal(leadContract({ readersHidden: undefined }), base)

  const readable = leadContract({ readersHidden: false })
  assert.equal(readable.includes('read files'), false, 'readersHidden: false must drop the reading claim')
  assert.equal(readable.includes('search the workspace'), false)
  assert.equal(readable.includes('view images'), false)
  assert.match(readable, /You cannot write or edit files and `wait_agent`/)

  const bare = leadContract({ readersHidden: false, shellHidden: false, writersHidden: false })
  assert.equal(bare.includes('read files'), false)
  assert.equal(bare.includes('You cannot run shell commands'), false)
  assert.match(bare, /Shell commands are escalation-only:/)
  assert.equal(bare.includes('write or edit files'), false)
  assert.match(bare, /You are a non-blocking Team Lead\. `wait_agent`/)

  const hiddenShell = leadContract({ deny: [], shellHidden: true, tools: [] })
  assert.match(hiddenShell, /You cannot run shell commands/)
  assert.equal(hiddenShell.includes('escalation-only'), false, 'shellHidden: true must drop the escalation rule')

  // No option drops the reconnaissance bullet, and `planEnabled` is not an
  // option at all any more: none of these texts may mention planning.
  for (const text of [base, readable, bare, leadContract({ deny: [] }), leadContract({ planEnabled: false })]) {
    assert.equal(mentionsPlanning(text), false, 'no contract text may mention planning')
    assert.match(text, /read-only task/, 'the reconnaissance-first bullet survives every flag combination')
  }
})

check('the claim paragraph names the actual resolved tool list', () => {
  const text = leadContract()
  // Default: exactly the catalog ON list (both planning sets, in catalog order),
  // plus the generic phrase.
  assert.match(text, /Your own tools are `ask_user_question`, `timeline_tree`, `timeline_tasks`, `timeline_pull`, `timeline_read`, `timeline_reply`, `bash`, `pwsh`, `exit_plan_mode`, `list_subagent_models`, and `present`, plus the Team tools;/)
  assert.deepEqual(catalogDefaults().keep, [
    'ask_user_question', 'timeline_tree', 'timeline_tasks', 'timeline_pull',
    'timeline_read', 'timeline_reply', 'todo_write', 'bash', 'pwsh',
    'exit_plan_mode', 'list_subagent_models', 'present',
  ])
  // 1/2/many joining, in the order given, and never enumerating the Team tools.
  assert.match(leadContract({ tools: ['todo_write'] }), /Your own tools are `todo_write`, plus the Team tools;/)
  assert.match(leadContract({ tools: ['read', 'todo_write'] }), /Your own tools are `read` and `todo_write`, plus the Team tools;/)
  assert.match(leadContract({ tools: ['ask_user_question', 'todo_write', 'exit_plan_mode', 'present'] }), /Your own tools are `ask_user_question`, `todo_write`, `exit_plan_mode`, and `present`, plus the Team tools;/)
  assert.equal(text.includes('spawn_teammate'), false, 'the Team tools stay a generic phrase, never enumerated')
  // An EMPTY resolved list must not print a dangling list.
  const empty = leadContract({ tools: [] })
  assert.equal(empty.includes('Your own tools are'), false)
  assert.match(empty, /You keep none of the preset's tools, plus the Team tools; everything else the preset mounts is off your list\./)
  assert.equal(/are\s*,/.test(empty), false, 'an empty list must not leave a dangling "are ,"')
  // A non-array falls back to the catalog ON list.
  assert.equal(leadContract({ tools: 'nope' }), text)
  // The sentence follows the policy: re-enabling the reader drops the claim and names read.
  const readable = leadContract({ tools: ['read', 'todo_write'], readersHidden: false })
  assert.match(readable, /Your own tools are `read` and `todo_write`, plus the Team tools;/)
  assert.equal(readable.includes('you cannot read files'), false, 're-enabling read must drop the reading claim')
  // Dropping present removes it from the list.
  const noPresent = leadContract({ tools: ['ask_user_question', 'todo_write', 'exit_plan_mode'] })
  assert.match(noPresent, /Your own tools are `ask_user_question`, `todo_write`, and `exit_plan_mode`, plus the Team tools;/)
  assert.equal(noPresent.includes('`present`'), false)
  // The merged reconnaissance bullet is unchanged in every variant.
  for (const variant of [text, empty, readable, noPresent]) {
    assert.equal(variant.split(RECON_BULLET).length - 1, 1, 'exactly one merged brief bullet')
  }
})

check('selectLeadTools drops exit_plan_mode when the scope does not mount it', () => {
  // The planning-pair keep list for a scope without the Timeline bundle: the
  // catalog keep minus the five Timeline rows (selectLeadTools is pair-agnostic).
  const keep = catalogDefaults().keep.filter(name => !TIMELINE_TOOLS.includes(name))
  assert.deepEqual(selectLeadTools(keep, ['ask_user_question', 'todo_write', 'present']), ['ask_user_question', 'todo_write', 'present'])
  assert.deepEqual(selectLeadTools(keep, ['ask_user_question', 'todo_write', 'bash', 'pwsh', 'exit_plan_mode', 'list_subagent_models', 'present']), keep)
  assert.deepEqual(selectLeadTools(keep, ['exit_plan_mode']), ['exit_plan_mode'])
  assert.deepEqual(selectLeadTools(keep, ['present']), ['present'])
  assert.deepEqual(selectLeadTools(keep, ['read', 'glob']), [], 'a scope with only the reading tools keeps none of them')
})

check('the registered contract follows the resolved policy (delegation defaults ON)', () => {
  // No Timeline bundle in this model: the fallback `todo_write` is the planner.
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead', surface: INHERITED_SURFACE })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  // The delegation tool is a guard row that defaults ON, so it stays visible and
  // allowed without a profile override; `list_subagent_models` is a whitelist
  // row that defaults ON too, only `wait_agent` is denied, and the prompt names
  // the preset tools the Lead actually keeps (the Team tools and `subagent`
  // stay the generic trailing phrase).
  apply(host, {})
  assert.deepEqual(lead.activeAllow(), [
    'ask_user_question', 'todo_write', 'bash', 'pwsh', 'exit_plan_mode', 'list_subagent_models', 'present',
    ...GUARD_NAMES,
  ])
  assert.equal(lead.deny('subagent'), undefined, 'the delegation tool defaults on, so it is not denied')
  assert.equal(lead.deny('list_subagent_models'), undefined)
  assert.match(lead.deny('wait_agent'), /disabled for a non-blocking Lead/)
  const text = lead.sections.get('lead-agent-only-leads:contract').text
  assert.match(text, /`wait_agent` is refused — do not count on waiting\./)
  assert.equal(text.includes('`subagent`'), false, 'the delegation tool stays a generic trailing phrase')
  assert.match(text, /`list_subagent_models`/)
  assert.match(text, /Shell commands are escalation-only:/, 'the resolved allow list shows bash/pwsh, so the contract states the escalation rule')
  assert.equal(text.includes('You cannot run shell commands'), false, 'the shell claim must follow the resolved allow list')
  assert.match(text, /you cannot read files, search the workspace, or view images/, 'the resolved allow list hides the reading tools')
  assert.match(text, /Your own tools are `ask_user_question`, `todo_write`, `bash`, `pwsh`, `exit_plan_mode`, `list_subagent_models`, and `present`, plus the Team tools;/, 'the named list is the resolved keep list')
  // `exit_plan_mode` stays in the resolved allow list, but the contract text
  // never mentions it or planning at all.
  assert.equal(lead.activeAllow().includes('exit_plan_mode'), true, 'making a plan stays allowed')
  assert.equal(mentionsPlanning(text), false, 'the registered contract must not mention planning')
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)
})

check('a scope that does not mount exit_plan_mode names only the tools it really keeps', () => {
  // Not mounted means plan-mode is absent from the composition, so the tool is
  // neither visible nor restrictable — unlike a mounted plan-mode whose tool is
  // merely not offered until plan mode starts.
  const lead = makeAgent({
    preset: 'lead-agent-only-leads',
    role: 'lead',
    surface: INHERITED_SURFACE.filter(name => name !== 'exit_plan_mode'),
  })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, {})
  assert.deepEqual(lead.activeAllow(), ['ask_user_question', 'todo_write', 'bash', 'pwsh', 'list_subagent_models', 'present', ...GUARD_NAMES], 'the unmounted planner is pruned from the keep list')
  const text = lead.sections.get('lead-agent-only-leads:contract').text
  assert.match(text, /Your own tools are `ask_user_question`, `todo_write`, `bash`, `pwsh`, `list_subagent_models`, and `present`, plus the Team tools;/, 'the pruned tool is not named')
  assert.equal(text.includes('exit_plan_mode'), false, 'the contract must not offer a tool this scope does not mount')
  assert.match(text, /you cannot read files, search the workspace, or view images/, 'the reading claim is unaffected')
  assert.equal(text.split(RECON_BULLET).length - 1, 1, 'the merged reconnaissance bullet is unaffected')
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)
})

// --- config schema and catalog ----------------------------------------------

check('the config schema library resolves from the Host, with no bundle-local node_modules', () => {
  assert.notEqual(schemaLibrary, undefined, 'index.js must resolve @deepseek-ai/schemastery from the Host installation')
  assert.equal(typeof schemaLibrary.object, 'function', 'the resolved value must be the schema library')
  assert.notEqual(Config, undefined, 'Config exists whenever the library resolves')
  // The loader decides "volatile-only, no remount" from this tag
  // (vendor/loader/src/config/diff.ts), so it has to be the real library.
  assert.equal(Config['~standard'].vendor, 'schemastery', 'the loader keys volatile-only updates off this vendor tag')
})

check('Config declares a volatile tools dict and default-free volatile legacy keys', () => {
  const json = Config.toJSON()
  const outer = json.refs[json.uid]
  assert.equal(outer.type, 'object')
  assert.deepEqual(Object.keys(outer.dict).sort(), ['denyTools', 'leadTools', 'preset', 'tools'])
  const tools = json.refs[outer.dict.tools]
  assert.equal(tools.type, 'dict')
  assert.deepEqual(tools.meta.default, {}, 'tools must default to an empty map')
  assert.equal(tools.meta.volatile, true, 'tools must be volatile so an edit commits without a remount')
  // The legacy keys must be volatile too (the settings projection carries only
  // volatile fields, which is what the page's legacy-override notice reads) and
  // must carry NO default, so absent stays distinguishable from an explicit [].
  for (const key of ['leadTools', 'denyTools']) {
    const node = json.refs[outer.dict[key]]
    assert.equal(node.meta.volatile, true, `${key} must be volatile for the settings projection`)
    assert.equal(node.meta.default, undefined, `${key} must not carry a schema default`)
  }
  const parsed = Config({})
  assert.equal(parsed.preset, undefined)
  assert.equal(volatileValue(parsed.leadTools), undefined, 'an absent volatile legacy key unwraps to undefined')
  assert.equal(volatileValue(parsed.denyTools), undefined)
  assert.deepEqual(parsed.tools.get(), {})
  assert.deepEqual(Config({ tools: { bash: true } }).tools.get(), { bash: true })
  assert.deepEqual(volatileValue(Config({ leadTools: ['read'] }).leadTools), ['read'], 'a configured legacy key unwraps to its array')
  assert.deepEqual(volatileValue(Config({ denyTools: [] }).denyTools), [], 'an explicit empty deny list must survive validation')
})

check('LEAD_TOOL_CATALOG has the frozen shape, classes, defaults, and order', () => {
  assert.equal(LEAD_TOOL_CATALOG.length, 55)
  const by = klass => LEAD_TOOL_CATALOG.filter(entry => entry.klass === klass)
  assert.equal(by('whitelist').length, 40)
  assert.equal(by('guard').length, 9)
  assert.equal(by('none').length, 6)
  // The five Timeline planning tools: one whitelist block, right after
  // `ask_user_question` and before `todo_write`, all defaulting ON.
  const timelineRows = LEAD_TOOL_CATALOG.filter(entry => TIMELINE_TOOLS.includes(entry.name))
  assert.deepEqual(timelineRows.map(entry => entry.name), TIMELINE_TOOLS, 'the five Timeline rows must be exactly the frozen set, in order')
  for (const entry of timelineRows) {
    assert.equal(entry.klass, 'whitelist', `${entry.name} is a whitelist row`)
    assert.equal(entry.def, true, `${entry.name} must default ON`)
  }
  const catalogNames = LEAD_TOOL_CATALOG.map(entry => entry.name)
  assert.equal(
    catalogNames.indexOf('todo_write') - catalogNames.indexOf('timeline_reply'),
    1,
    'todo_write must directly follow timeline_reply',
  )
  assert.equal(catalogNames.indexOf('timeline_tree') - catalogNames.indexOf('ask_user_question'), 1, 'the Timeline block starts right after ask_user_question')
  // The delegation tool is a guard row: the current Host starts a teammate with
  // `subagent`, so hiding it would leave the Lead unable to hand work out, and a
  // guard row stays visible and is REFUSED when its toggle is off.
  assert.deepEqual(by('guard').map(entry => entry.name), [
    'subagent', 'send_message', 'list_agents', 'interrupt_agent',
    'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update', 'wait_agent',
  ])
  assert.equal(LEAD_TOOL_CATALOG.find(entry => entry.name === 'subagent').def, true, 'the delegation tool must default ON')
  assert.equal(LEAD_TOOL_CATALOG.some(entry => entry.name === 'spawn_teammate'), false, 'spawn_teammate no longer exists in the Host')
  for (const entry of LEAD_TOOL_CATALOG) {
    assert.deepEqual(Object.keys(entry).sort(), ['def', 'klass', 'name'], `entry ${entry.name} must be exactly {name, klass, def}`)
    assert.equal(typeof entry.def, 'boolean')
    assert.ok(['whitelist', 'guard', 'none'].includes(entry.klass), `bad class for ${entry.name}`)
  }
  assert.equal(new Set(LEAD_TOOL_CATALOG.map(entry => entry.name)).size, LEAD_TOOL_CATALOG.length, 'catalog names must be unique')
  for (const entry of by('none')) assert.equal(entry.def, false, `none row ${entry.name} must default false`)
  // The catalog defaults must reproduce the legacy default lists exactly.
  assert.deepEqual(catalogDefaults(), { keep: KEPT_BY_DEFAULT, deny: DENIED_BY_DEFAULT })
})

check('resolveToolPolicy maps toggles to keep/deny and leaves none rows inert', () => {
  assert.deepEqual(resolveToolPolicy({}), {
    keep: KEPT_BY_DEFAULT,
    deny: DENIED_BY_DEFAULT,
    keepConfigured: false,
    denyConfigured: false,
  })
  const flipped = resolveToolPolicy({ tools: { bash: true, wait_agent: true, team_task_list: false } })
  assert.ok(flipped.keep.includes('bash'), 'a whitelist tool toggled ON must join the keep list')
  assert.ok(!flipped.deny.includes('wait_agent'), 'a guard tool toggled ON must leave the deny list')
  assert.ok(flipped.deny.includes('team_task_list'), 'a guard tool toggled OFF must join the deny list')
  assert.ok(!flipped.keep.includes('team_task_list'), 'a guard row never joins the whitelist keep list')
  const none = resolveToolPolicy({
    tools: { '/goal': true, '/plan': true, '/compact': true, plugin_manager: true, plugin_market: true, structured_output: true },
  })
  assert.deepEqual(none.keep, KEPT_BY_DEFAULT, 'none rows must never be kept')
  assert.deepEqual(none.deny, DENIED_BY_DEFAULT, 'none rows must never be denied')
  const legacy = resolveToolPolicy({ leadTools: ['read'], denyTools: [], tools: { bash: true } })
  assert.deepEqual(legacy.keep, ['read'], 'legacy leadTools wins wholesale over the map')
  assert.deepEqual(legacy.deny, [], 'an explicit empty denyTools wins wholesale and drops the guard')
  assert.equal(legacy.keepConfigured, true)
  assert.equal(legacy.denyConfigured, true)
})

check('an explicit subagent_fork ON keeps the default-OFF whitelist row', () => {
  const resolved = resolveToolPolicy({ tools: { subagent_fork: true } })
  assert.equal(resolved.keep.includes('subagent_fork'), true, 'an explicit ON must join the keep list')
  assert.deepEqual(
    resolved.keep.filter(name => name !== 'subagent_fork'),
    KEPT_BY_DEFAULT,
    'an explicit ON must add only subagent_fork to the catalog default',
  )
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, { tools: { subagent_fork: true } })
  assert.equal(lead.names().includes('subagent_fork'), true, 'the explicitly enabled fork must stay visible')
  assert.equal(lead.activeAllow().includes('subagent_fork'), true, 'the explicitly enabled fork must stay allowed')
  const text = lead.sections.get('lead-agent-only-leads:contract').text
  assert.match(text, /`subagent_fork`/, 'the resolved contract must name the explicitly enabled fork')
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)
})

check('toolToggleMap reads through a live volatile wrapper on every call', () => {
  assert.deepEqual(toolToggleMap({}), {})
  assert.deepEqual(toolToggleMap({ tools: { bash: true } }), { bash: true })
  let live = { read: false }
  assert.deepEqual(toolToggleMap({ tools: { get: () => live } }), { read: false })
  live = { read: true }
  assert.deepEqual(toolToggleMap({ tools: { get: () => live } }), { read: true }, 'a later call must see the new value')
})

// --- the live tool universe: buildLiveCatalog() and its enforcement rule ----

/** A fake root registry: one row per name, descriptions from a map. */
function makeRootTools(descriptions) {
  return {
    getAll: () => [...descriptions].map(([name, description]) => ({
      name,
      description,
      // The runtime fields must never be carried into the served payload.
      execute: () => {},
      output: {},
    })),
  }
}

check('DEFAULT_ON_LIVE_TOOLS is empty: no catalog-external tool defaults ON', () => {
  assert.deepEqual([...DEFAULT_ON_LIVE_TOOLS], EXPECTED_TERMINAL_BUNDLE_TOOLS,
    'no catalog-external live tool may default ON')
  assert.deepEqual(EXPECTED_TERMINAL_BUNDLE_TOOLS, [], 'the expected default-ON set is empty')
  assert.equal(TERMINAL_BUNDLE_TOOLS.length, 8, 'the terminal bundle still ships eight tools')
})

check('buildLiveCatalog merges the registry into the static baseline, in catalog order', () => {
  const root = makeRootTools([
    ['bash', 'Runs shell commands.'],
    ['read', 'Reads a file.'],
    // A catalog-external, live-mounted tool: the late-mounting-bundle case.
    ['timeline_tree', 'Starts and selects the Timeline task tree.'],
    ['zz_extra', 'Mounted by a future bundle.'],
    ['alpha_extra', 'Another future tool.'],
  ])
  const served = buildLiveCatalog({ readAll: () => root.getAll() })
  assert.equal(served.live, true, 'a read that answered is live')
  assert.equal(served.revision, '5', 'the revision counts the live names')
  // Every catalog name appears exactly once, in catalog order, carrying the
  // registry description when mounted.
  const baseline = served.tools.slice(0, LEAD_TOOL_CATALOG.length)
  assert.deepEqual(baseline.map(row => row.name), LEAD_TOOL_CATALOG.map(entry => entry.name), 'the baseline must be the catalog, in order')
  const bashRow = baseline.find(row => row.name === 'bash')
  assert.equal(bashRow.description, 'Runs shell commands.', 'a mounted row carries the served description')
  assert.equal(bashRow.klass, 'whitelist')
  assert.equal(bashRow.def, true, 'a catalog row keeps its catalog default, not a registry fact')
  assert.equal(bashRow.live, true)
  const absentRow = baseline.find(row => row.name === 'write')
  assert.equal(absentRow.description, '', 'an unmounted catalog row carries no description')
  assert.equal(absentRow.live, false)
  // Every served row must be serializable metadata only.
  for (const row of served.tools) {
    assert.deepEqual(Object.keys(row).sort(), ['def', 'description', 'klass', 'live', 'name'], `row ${row.name} must be plain metadata`)
  }
  // Extra names follow the baseline, sorted, as whitelist rows; unknown extras
  // stay OFF by default.
  const extras = served.tools.slice(LEAD_TOOL_CATALOG.length)
  assert.deepEqual(extras.map(row => row.name), ['zz_extra', 'alpha_extra'].sort(), 'extras trail the baseline, sorted')
  for (const row of extras) {
    assert.equal(row.klass, 'whitelist', `extra ${row.name} is a whitelist row`)
    assert.equal(row.def, false, `extra ${row.name} is OFF by default: a mirror must never grant a tool implicitly`)
  }
})

check('buildLiveCatalog serves terminal-bundle extras OFF by default like other extras', () => {
  const root = makeRootTools([
    ...TERMINAL_BUNDLE_TOOLS.map(name => [name, `Serves ${name}.`]),
    ['brand_new_tool', 'Mounted by a future bundle.'],
  ])
  const served = buildLiveCatalog({ readAll: () => root.getAll() })
  const extras = served.tools.slice(LEAD_TOOL_CATALOG.length)

  assert.deepEqual(
    extras.map(row => row.name),
    [...TERMINAL_BUNDLE_TOOLS, 'brand_new_tool'].sort(),
    'terminal-bundle extras and other extras trail the baseline, sorted',
  )
  for (const name of TERMINAL_BUNDLE_TOOLS) {
    const row = extras.find(entry => entry.name === name)
    assert.equal(row.def, false, `${name} must be served as default-OFF`)
    assert.equal(row.klass, 'whitelist')
    assert.equal(row.live, true)
    assert.equal(row.description, `Serves ${name}.`, 'the served description is still carried')
  }
  assert.equal(extras.find(row => row.name === 'brand_new_tool').def, false, 'other unknown extras stay OFF by default')
})

check('buildLiveCatalog degrades gracefully: a throwing or absent root still serves the catalog', () => {
  // A root that raises (the registry's unavailable error) is not an error here.
  const throwing = buildLiveCatalog({ readAll: () => { throw new Error('The selected tool registry is unavailable.') } })
  assert.equal(throwing.live, false, 'a failed read is not live')
  assert.equal(throwing.revision, '0')
  assert.deepEqual(throwing.tools.slice(0, LEAD_TOOL_CATALOG.length).map(row => row.name),
    LEAD_TOOL_CATALOG.map(entry => entry.name), 'the known catalog is still served')
  assert.equal(throwing.tools.every(row => row.live === false), true, 'no row claims to be live')
  // No readAll at all: the same graceful answer.
  const absent = buildLiveCatalog()
  assert.equal(absent.live, false)
  assert.equal(absent.tools.length, LEAD_TOOL_CATALOG.length)
  // Junk rows are skipped, never crash the merge.
  const junky = buildLiveCatalog({ readAll: () => [null, 42, { name: '' }, { name: 'ok', description: 5 }, { name: 'ok', description: 'fine' }] })
  assert.equal(junky.live, true)
  assert.deepEqual(junky.tools.find(row => row.name === 'ok').description, 'fine')
})

check('resolveToolPolicy keeps a catalog-external mounted tool that was toggled ON', () => {
  // The live-mirror rule: an unknown name mounted by the scope, explicitly
  // toggled ON, joins the keep list (trailing, sorted) instead of being
  // dropped as unknown.
  const available = [...INHERITED_SURFACE, 'brand_new_tool']
  const toggled = resolveToolPolicy({ tools: { brand_new_tool: true } }, available)
  assert.ok(toggled.keep.includes('brand_new_tool'), 'an ON toggle for a mounted unknown tool must be kept')
  assert.deepEqual(toggled.keep.slice(KEPT_BY_DEFAULT.length), ['brand_new_tool'], 'extras trail the catalog-ordered keep list')
  // Untoggled: OFF by default, never implicitly kept.
  const untouched = resolveToolPolicy({ tools: { brand_new_tool: false } }, available)
  assert.equal(untouched.keep.includes('brand_new_tool'), false, 'an unknown tool is OFF unless toggled ON')
  const omitted = resolveToolPolicy({}, available)
  assert.equal(omitted.keep.includes('brand_new_tool'), false, 'an untoggled unknown tool is not kept implicitly')
  // Not mounted: a toggle for a name the scope does not mount stays out.
  const unmounted = resolveToolPolicy({ tools: { brand_new_tool: true } }, INHERITED_SURFACE)
  assert.equal(unmounted.keep.includes('brand_new_tool'), false, 'an unmounted unknown tool is not kept')
  // A legacy list wins wholesale: the implicit rule never fires on top of it.
  const legacy = resolveToolPolicy({ leadTools: ['read'], tools: { brand_new_tool: true } }, available)
  assert.deepEqual(legacy.keep, ['read'], 'legacy leadTools still wins wholesale')
  // Known names are unaffected by the new parameter.
  assert.deepEqual(resolveToolPolicy({}, available).keep, KEPT_BY_DEFAULT)
})

check('terminal-bundle extras default OFF; explicit true keeps one; other extras stay OFF', () => {
  const available = [...INHERITED_SURFACE, ...TERMINAL_BUNDLE_TOOLS, 'brand_new_tool']
  const fresh = resolveToolPolicy({}, available)
  for (const name of TERMINAL_BUNDLE_TOOLS) {
    assert.equal(fresh.keep.includes(name), false, `${name} is OFF by default when mounted`)
  }
  assert.deepEqual(fresh.keep, KEPT_BY_DEFAULT, 'no catalog-external tool joins the catalog keep list by default')
  assert.equal(fresh.keep.includes('brand_new_tool'), false, 'other unknown mounted extras stay OFF by default')

  const kept = resolveToolPolicy({ tools: { terminal_open: true } }, available)
  assert.equal(kept.keep.includes('terminal_open'), true, 'explicit tools.terminal_open=true must keep it')
  assert.deepEqual(kept.keep.slice(KEPT_BY_DEFAULT.length), ['terminal_open'], 'the explicit extra trails the catalog keep list, sorted')
  for (const name of TERMINAL_BUNDLE_TOOLS.filter(entry => entry !== 'terminal_open')) {
    assert.equal(kept.keep.includes(name), false, `${name} stays OFF when only terminal_open is turned on`)
  }
  assert.equal(kept.keep.includes('brand_new_tool'), false)

  const unmounted = resolveToolPolicy({}, INHERITED_SURFACE)
  for (const name of TERMINAL_BUNDLE_TOOLS) {
    assert.equal(unmounted.keep.includes(name), false, `${name} is not kept when the composition does not mount it`)
  }

  const explicitOn = resolveToolPolicy({ tools: { brand_new_tool: true } }, available)
  assert.equal(explicitOn.keep.includes('brand_new_tool'), true, 'an explicit ON still keeps another unknown extra')
})

check('a toggled-ON catalog-external tool SURVIVES constrain() instead of being dropped', () => {
  const surface = [...INHERITED_SURFACE, ...TIMELINE_TOOLS, 'brand_new_tool']
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead', surface })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  // The Timeline tools are MOUNTED (their bundle is enabled) but every toggle
  // is off, so they win the planning pair over the `todo_write` fallback.
  apply(host, { tools: { ...ALL_WHITELIST_OFF, timeline_tree: true, brand_new_tool: true } })
  const allow = lead.activeAllow()
  assert.ok(allow.includes('brand_new_tool'), 'an ON toggle for a live-only tool must reach the restriction')
  assert.ok(allow.includes('timeline_tree'), 'the explicitly ON Timeline tool is kept')
  assert.equal(allow.includes('todo_write'), false, 'a mounted Timeline tool wins the planning pair')
  assert.equal(allow.includes('bash'), false, 'still everything else off')
  // The guard rows are always named.
  for (const own of GUARD_NAMES) assert.ok(allow.includes(own), `${own} stays on the list`)
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)
})

check('an untoggled catalog-external tool is hidden by default (OFF-by-default mirror)', () => {
  const surface = [...INHERITED_SURFACE, ...TIMELINE_TOOLS, 'brand_new_tool']
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead', surface })
  const { host } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, {})
  assert.equal(lead.activeAllow().includes('brand_new_tool'), false, 'an unknown mounted tool must be hidden until toggled ON')
})

check('mounted terminal-bundle tools stay hidden by default; explicit true keeps one', () => {
  const surface = [...INHERITED_SURFACE, ...TERMINAL_BUNDLE_TOOLS, 'brand_new_tool']
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead', surface })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, {})

  const allow = lead.activeAllow()
  for (const name of TERMINAL_BUNDLE_TOOLS) {
    assert.equal(allow.includes(name), false, `${name} must be hidden from a fresh Lead`)
    assert.equal(lead.names().includes(name), false, `${name} must not be visible to a fresh Lead`)
  }
  assert.equal(allow.includes('brand_new_tool'), false, 'other unknown extras stay OFF for a fresh Lead')
  const text = lead.sections.get('lead-agent-only-leads:contract').text
  assert.equal(text.includes('`terminal_open`'), false, 'the Lead contract does not name a hidden terminal-bundle tool')
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)

  // An explicit profile override still wins in the other direction.
  const on = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead', surface })
  const onHost = makeHost({ agents: [on.agent], presets: presetRegistry, teams: roster })
  apply(onHost.host, { tools: { terminal_open: true } })
  assert.equal(on.activeAllow().includes('terminal_open'), true, 'explicit terminal_open=true must keep it for the Lead')
  assert.equal(on.names().includes('terminal_open'), true, 'the opted-in terminal tool must be visible')
  for (const name of TERMINAL_BUNDLE_TOOLS.filter(entry => entry !== 'terminal_open')) {
    assert.equal(on.activeAllow().includes(name), false, `${name} stays OFF when only terminal_open is turned on`)
  }
  const onText = on.sections.get('lead-agent-only-leads:contract').text
  assert.ok(onText.includes('`terminal_open`'), 'the Lead contract names the opted-in terminal-bundle tool')
  assert.match(onText, /`present`, and `terminal_open`, plus the Team tools;/, 'the opted-in terminal tool joins the named keep list')
  assert.equal(onHost.warnings.length, 0, `no warnings expected, got: ${onHost.warnings.join(' | ')}`)
})

// --- behaviour on a Lead ----------------------------------------------------

// The Timeline bundle mounted: the five planning tools are ordinary global rows
// the restriction can reach, exactly like the preset's own tools.
const TIMELINE_SURFACE = [...INHERITED_SURFACE, ...TIMELINE_TOOLS]

check('planning pair resolves: Timeline tools visible, todo_write fallback steps aside', () => {
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead', surface: TIMELINE_SURFACE })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, {})

  assert.deepEqual(lead.activeAllow(), DEFAULT_ALLOW, 'the Timeline tools replace the todo_write fallback')
  const names = lead.names()
  for (const tool of TIMELINE_TOOLS) {
    assert.equal(names.includes(tool), true, `${tool} must stay visible when the Timeline bundle is mounted`)
  }
  assert.equal(names.includes('todo_write'), false, 'todo_write must be dropped while any Timeline tool is visible')
  const text = lead.sections.get('lead-agent-only-leads:contract').text
  assert.match(text, /Your own tools are `ask_user_question`, `timeline_tree`, `timeline_tasks`, `timeline_pull`, `timeline_read`, `timeline_reply`, `bash`, `pwsh`, `exit_plan_mode`, `list_subagent_models`, and `present`, plus the Team tools;/,
    'the contract names the resolved Timeline planning set, never the dropped fallback')
  assert.equal(text.includes('`todo_write`'), false, 'the dropped fallback must not be offered')
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)
})

check('planning pair resolves: no Timeline tool visible, todo_write is restored as the fallback', () => {
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, {})

  assert.deepEqual(lead.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'the fallback keep list keeps todo_write and none of the absent Timeline tools')
  const names = lead.names()
  assert.equal(names.includes('todo_write'), true, 'todo_write must survive when the Timeline bundle is not enabled')
  for (const tool of TIMELINE_TOOLS) {
    assert.equal(names.includes(tool), false, `${tool} is not mounted and must not appear`)
  }
  const text = lead.sections.get('lead-agent-only-leads:contract').text
  assert.match(text, /Your own tools are `ask_user_question`, `todo_write`, `bash`, `pwsh`, `exit_plan_mode`, `list_subagent_models`, and `present`, plus the Team tools;/,
    'the contract names the fallback planner, not the absent Timeline tools')
  assert.equal(text.includes('timeline_tree'), false, 'absent Timeline tools must not be offered')
  assert.equal(warnings.length, 0, `the absent Timeline tools are the fallback trigger, not a misconfiguration: no warning expected, got: ${warnings.join(' | ')}`)
})

check('an explicit planning toggle wins over the pair resolution', () => {
  // todo_write explicitly ON: it stays alongside the Timeline tools.
  const on = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead', surface: TIMELINE_SURFACE })
  const { host: hostOn } = makeHost({ agents: [on.agent], presets: presetRegistry, teams: roster })
  apply(hostOn, { tools: { todo_write: true } })
  assert.equal(on.names().includes('todo_write'), true, 'an explicit todo_write toggle ON must keep the fallback')
  assert.equal(on.names().includes('timeline_tree'), true, 'the Timeline tools stay too')

  // A Timeline tool explicitly OFF: it steps aside even though Timeline is mounted.
  const off = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead', surface: TIMELINE_SURFACE })
  const { host: hostOff } = makeHost({ agents: [off.agent], presets: presetRegistry, teams: roster })
  apply(hostOff, { tools: { timeline_tree: false, timeline_tasks: false, timeline_pull: false, timeline_read: false, timeline_reply: false } })
  for (const tool of TIMELINE_TOOLS) {
    assert.equal(off.names().includes(tool), false, `${tool} toggled OFF must stay out`)
  }
  assert.equal(off.names().includes('todo_write'), false, 'todo_write stays dropped: Timeline is still mounted, the user turned the tools off deliberately')

  // todo_write explicitly OFF with Timeline mounted: stays out.
  const dropped = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead', surface: TIMELINE_SURFACE })
  const { host: hostDropped } = makeHost({ agents: [dropped.agent], presets: presetRegistry, teams: roster })
  apply(hostDropped, { tools: { todo_write: false } })
  assert.equal(dropped.names().includes('todo_write'), false)
  assert.equal(dropped.names().includes('timeline_tasks'), true, 'the Timeline tools are unaffected')

  // todo_write explicitly OFF without Timeline: the user meant no planning tool.
  const none = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host: hostNone } = makeHost({ agents: [none.agent], presets: presetRegistry, teams: roster })
  apply(hostNone, { tools: { todo_write: false } })
  assert.equal(none.names().includes('todo_write'), false, 'an explicit OFF must not be resurrected by the fallback')
})

check('resolvePlanningTools is a pure, explicit rule', () => {
  const base = ['ask_user_question', 'timeline_tree', 'timeline_tasks', 'timeline_pull', 'timeline_read', 'timeline_reply', 'todo_write', 'exit_plan_mode', 'present']
  // Timeline visible: drop the fallback.
  assert.deepEqual(
    resolvePlanningTools(base, TIMELINE_SURFACE),
    base.filter(name => name !== 'todo_write'),
  )
  // An explicit ON keeps it.
  assert.deepEqual(
    resolvePlanningTools(base, TIMELINE_SURFACE, { todo_write: true }),
    base,
  )
  // No Timeline visible: restore the fallback.
  assert.deepEqual(
    resolvePlanningTools(base.filter(name => !TIMELINE_TOOLS.includes(name)), INHERITED_SURFACE),
    base.filter(name => !TIMELINE_TOOLS.includes(name)),
  )
  // An explicit OFF is honoured.
  assert.deepEqual(
    resolvePlanningTools(base.filter(name => !TIMELINE_TOOLS.includes(name) && name !== 'todo_write'), INHERITED_SURFACE, { todo_write: false }),
    base.filter(name => !TIMELINE_TOOLS.includes(name) && name !== 'todo_write'),
  )
  // Never invents a name that was not requested (the input is a subset rule).
  assert.deepEqual(resolvePlanningTools(['bash'], INHERITED_SURFACE), ['bash', 'todo_write'])
})

check('Lead of this preset: preset tools hidden, Team tools kept, wait_agent refused', () => {
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, {})

  assert.deepEqual(lead.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'the restriction is the configured keep list')
  assert.equal(lead.preExecute.length, 1, 'the Lead gets one per-Agent shell escalation gate')
  const names = lead.names()
  for (const hidden of ['write', 'edit', 'read', 'read_image', 'glob', 'grep', 'schedule_edit', 'schedule_view']) {
    assert.equal(names.includes(hidden), false, `${hidden} must be hidden from the Lead`)
  }
  for (const escalationOnly of ['bash', 'pwsh']) {
    assert.equal(names.includes(escalationOnly), true, `${escalationOnly} stays visible for escalation requests`)
  }
  for (const kept of DEFAULT_ALLOW_NO_TIMELINE) {
    assert.equal(names.includes(kept), true, `${kept} must stay visible`)
  }
  assert.equal(names.includes('subagent'), true, 'the delegation tool must stay visible: it starts the teammate')
  assert.equal(names.includes('wait_agent'), true, 'wait_agent stays listed and is refused at execution')
  assert.match(lead.deny('wait_agent'), /disabled for a non-blocking Lead/)
  assert.equal(lead.deny('subagent'), undefined, 'the delegation tool defaults ON, so it is not denied')
  assert.equal(lead.deny('list_subagent_models'), undefined, 'list_subagent_models defaults ON, so it is not denied')
  assert.equal(lead.deny('read'), undefined, 'the guard denies one tool, not every tool')

  const section = lead.sections.get('lead-agent-only-leads:contract')
  assert.notEqual(section, undefined, 'the Lead gets its own contract section')
  // No Timeline bundle in this surface: the registered contract is the fallback
  // text that names `todo_write` instead of the Timeline tools.
  assert.equal(section.text, FROZEN_CONTRACT_TEXT_NO_TIMELINE, 'the catalog default must register the frozen contract text')
  assert.equal(section.order > 600 && section.order < 800, true, 'it is ordered after TEAM_POLICY (600)')
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)

  host.emit('agent/created', { agent: lead.agent })
  assert.equal(lead.guards.length, 1, 'reconciling twice registers one guard')
  assert.equal(lead.preExecute.length, 1, 'reconciling twice registers one shell gate')
  assert.equal(lead.sections.size, 1, 'reconciling twice registers one section')

  host.unload()
  assert.equal(lead.activeAllow(), undefined, 'unloading releases the restriction')
  assert.equal(lead.guards.length, 0, 'unloading releases the guard')
  assert.equal(lead.preExecute.length, 0, 'unloading releases the shell gate')
  assert.equal(lead.sections.size, 0, 'unloading releases the section')
})

check('Teammate inherits the full standard surface, untouched', () => {
  const mate = makeAgent({ preset: 'lead-agent-only-leads', role: 'teammate', header: { parentSession: 'session-0' } })
  const { host } = makeHost({ agents: [mate.agent], presets: presetRegistry, teams: roster })
  apply(host, {})
  assert.equal(mate.activeAllow(), undefined)
  assert.deepEqual(mate.names(), INHERITED_SURFACE)
  assert.deepEqual([...mate.sections.keys()], [])
  assert.equal(mate.guards.length, 0)
  assert.equal(mate.preExecute.length, 0, 'the shell gate only applies to a constrained Lead')
  assert.equal(mate.deny('subagent'), undefined, 'the guard is per constrained Lead, so a teammate keeps subagent')
  assert.equal(mate.deny('list_subagent_models'), undefined)
  assert.equal(mate.deny('wait_agent'), undefined)
})

check('Another preset is left alone', () => {
  const other = makeAgent({ preset: 'standard', role: 'lead' })
  const { host } = makeHost({ agents: [other.agent], presets: presetRegistry, teams: roster })
  apply(host, {})
  assert.equal(other.activeAllow(), undefined)
  assert.equal(other.guards.length, 0)
})

check('A live re-preset applies and lifts the contract', () => {
  const agent = makeAgent({ preset: 'standard', role: 'lead' })
  const { host } = makeHost({ agents: [agent.agent], presets: presetRegistry, teams: roster })
  apply(host, {})
  assert.equal(agent.activeAllow(), undefined)

  agent.agent.ctx.__preset = 'lead-agent-only-leads'
  host.emit('agent-preset/selected', agent.agent.id)
  assert.deepEqual(agent.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE)
  assert.equal(agent.preExecute.length, 1, 'the shell gate applies with the preset')

  agent.agent.ctx.__preset = 'standard'
  host.emit('agent-preset/selected', agent.agent.id)
  assert.equal(agent.activeAllow(), undefined, 'moving away releases the restriction')
  assert.equal(agent.guards.length, 0, 'moving away releases the guard')
  assert.equal(agent.preExecute.length, 0, 'moving away releases the shell gate')
  assert.equal(agent.sections.size, 0, 'moving away releases the section')
})

// --- escalation-only shell gate ----------------------------------------------

await checkAsync('Lead escalation-only shell gate: normal calls are denied, wider calls delegate to tool approval', async () => {
  const policy = makeSandboxPolicy('workspace-write')
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host, warnings } = makeHost({
    agents: [lead.agent], presets: presetRegistry, teams: roster, sandboxPolicy: policy,
  })
  apply(host, {})
  assert.equal(lead.preExecute.length, 1, 'constrain() registers exactly one per-Agent shell gate')
  // Append a downstream listener after the prepended gate to observe whether an
  // eligible call reaches the rest of pre-execute (and therefore the tool body
  // and its own approval path).
  let downstream = 0
  lead.preExecute.push((_execution, next) => {
    downstream += 1
    return next()
  })
  const command = { command: 'echo hi', description: 'Print hi' }

  const normal = await runPreExecute(lead, { name: 'bash', arguments: command })
  assert.equal(normal.kind, 'deny', 'normal sandboxed bash must be refused')
  assert.match(normal.reason, /escalation-only/)
  assert.match(normal.reason, /sandbox_permissions/)
  assert.match(normal.reason, /justification/)
  assert.match(normal.reason, /terminal tools/)
  assert.equal(downstream, 0, 'a denied normal call must not reach later pre-execute listeners or approval')

  const equal = await runPreExecute(lead, {
    name: 'bash',
    arguments: { ...command, sandbox_permissions: 'workspace-write', justification: 'equals the current mode' },
  })
  assert.equal(equal.kind, 'deny', 'an equal sandbox_permissions must not bypass the gate')
  assert.match(equal.reason, /not strictly wider/)
  assert.equal(downstream, 0)

  const weaker = await runPreExecute(lead, {
    name: 'bash',
    arguments: { ...command, sandbox_permissions: 'read-only', justification: 'weaker than the current mode' },
  })
  assert.equal(weaker.kind, 'deny', 'a weaker sandbox_permissions must not bypass the gate')
  assert.match(weaker.reason, /not strictly wider/)
  assert.equal(downstream, 0)

  const missingJustification = await runPreExecute(lead, {
    name: 'bash', arguments: { ...command, sandbox_permissions: 'danger-full-access' },
  })
  assert.equal(missingJustification.kind, 'deny', 'a wider target without justification must be refused')
  assert.match(missingJustification.reason, /non-empty `justification`/)
  assert.equal(downstream, 0)

  const blankJustification = await runPreExecute(lead, {
    name: 'bash',
    arguments: { ...command, sandbox_permissions: 'danger-full-access', justification: '   ' },
  })
  assert.equal(blankJustification.kind, 'deny', 'a blank justification must be refused')
  assert.match(blankJustification.reason, /non-empty `justification`/)
  assert.equal(downstream, 0)

  const wider = await runPreExecute(lead, {
    name: 'bash',
    arguments: {
      ...command,
      sandbox_permissions: 'danger-full-access',
      justification: 'Write a generated file outside the session workspace.',
    },
  })
  assert.deepEqual(wider, { kind: 'allow' }, 'a strictly wider bash request must reach the tool approval path unchanged')
  assert.equal(downstream, 1, 'an eligible call must continue through pre-execute so the tool can ask for approval')

  const pwshWider = await runPreExecute(lead, {
    name: 'pwsh',
    arguments: {
      command: 'Write-Output hi',
      description: 'Print hi',
      sandbox_permissions: 'danger-full-access',
      justification: 'Write a generated file outside the session workspace.',
    },
  })
  assert.deepEqual(pwshWider, { kind: 'allow' }, 'pwsh gets the same escalation-only gate as bash')
  assert.equal(downstream, 2)

  const nonShell = await runPreExecute(lead, { name: 'read', arguments: { path: 'README.md' } })
  assert.deepEqual(nonShell, { kind: 'allow' }, 'the gate must not affect non-shell tools')
  assert.equal(downstream, 3)

  // The effective mode is resolved per call. A read-only session may escalate
  // to workspace-write (strictly wider), and approval remains the tool's job.
  policy.mode = 'read-only'
  const fromReadOnly = await runPreExecute(lead, {
    name: 'bash',
    arguments: { ...command, sandbox_permissions: 'workspace-write', justification: 'Write inside the session workspace.' },
  })
  assert.deepEqual(fromReadOnly, { kind: 'allow' }, 'read-only → workspace-write is a valid wider request')
  assert.equal(downstream, 4)
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)
})

await checkAsync('Lead escalation-only shell gate: fail closed on malformed arguments, unknown modes, and full access', async () => {
  const policy = makeSandboxPolicy('workspace-write')
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host } = makeHost({
    agents: [lead.agent], presets: presetRegistry, teams: roster, sandboxPolicy: policy,
  })
  apply(host, {})
  const command = { command: 'echo hi', description: 'Print hi' }

  for (const badArgs of [null, 'not-an-object', []]) {
    const decision = await runPreExecute(lead, { name: 'bash', arguments: badArgs })
    assert.equal(decision.kind, 'deny', `malformed arguments ${JSON.stringify(badArgs)} must be denied`)
    assert.match(decision.reason, /arguments could not be determined/)
  }
  const unknownTarget = await runPreExecute(lead, {
    name: 'bash', arguments: { ...command, sandbox_permissions: 'root', justification: 'Unknown target.' },
  })
  assert.equal(unknownTarget.kind, 'deny')
  assert.match(unknownTarget.reason, /target could not be determined/)

  policy.mode = 'danger-full-access'
  const normalAtFull = await runPreExecute(lead, { name: 'bash', arguments: command })
  assert.equal(normalAtFull.kind, 'deny', 'a full-access session must deny normal bash')
  assert.match(normalAtFull.reason, /already at `danger-full-access`/)
  assert.match(normalAtFull.reason, /no wider sandbox mode/)
  assert.match(normalAtFull.reason, /terminal tools/)
  const targetAtFull = await runPreExecute(lead, {
    name: 'bash',
    arguments: { ...command, sandbox_permissions: 'danger-full-access', justification: 'Already full access.' },
  })
  assert.equal(targetAtFull.kind, 'deny', 'danger-full-access is not wider than itself')
  assert.match(targetAtFull.reason, /no wider sandbox mode/)

  policy.mode = 'throw'
  const resolverThrows = await runPreExecute(lead, { name: 'bash', arguments: command })
  assert.equal(resolverThrows.kind, 'deny', 'a resolver failure must fail closed')
  assert.match(resolverThrows.reason, /effective sandbox mode could not be determined/)
  policy.mode = 'root'
  const unknownMode = await runPreExecute(lead, { name: 'bash', arguments: command })
  assert.equal(unknownMode.kind, 'deny', 'an unknown effective mode must fail closed')
  assert.match(unknownMode.reason, /effective sandbox mode could not be determined/)

  // No sandboxPolicy service at all: the gate still registers and fails closed.
  const noPolicyLead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host: noPolicyHost } = makeHost({
    agents: [noPolicyLead.agent], presets: presetRegistry, teams: roster,
  })
  apply(noPolicyHost, {})
  const noPolicy = await runPreExecute(noPolicyLead, { name: 'bash', arguments: command })
  assert.equal(noPolicy.kind, 'deny', 'a missing sandboxPolicy service must fail closed')
  assert.match(noPolicy.reason, /effective sandbox mode could not be determined/)
})

await checkAsync('Lead escalation-only shell gate is per-Agent/per-Session and install failure fails closed', async () => {
  // Per-Session modes: resolving through the Session, not a captured default.
  const modes = new Map()
  const policy = {
    resolve: ({ session }) => ({ mode: modes.get(session) ?? 'workspace-write' }),
  }
  const first = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const second = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const mate = makeAgent({
    preset: 'lead-agent-only-leads', role: 'teammate', header: { parentSession: 'session-0' },
  })
  modes.set(first.agent.session, 'read-only')
  modes.set(second.agent.session, 'danger-full-access')
  const { host, warnings } = makeHost({
    agents: [first.agent, second.agent, mate.agent],
    presets: presetRegistry, teams: roster, sandboxPolicy: policy,
  })
  apply(host, {})
  assert.equal(first.preExecute.length, 1)
  assert.equal(second.preExecute.length, 1)
  assert.equal(mate.preExecute.length, 0, 'a teammate gets no shell gate')

  const command = { command: 'echo hi', description: 'Print hi' }
  const firstWider = await runPreExecute(first, {
    name: 'bash',
    arguments: { ...command, sandbox_permissions: 'workspace-write', justification: 'Write in the workspace.' },
  })
  assert.deepEqual(firstWider, { kind: 'allow' }, 'the first Lead resolves its read-only Session mode')
  const secondNormal = await runPreExecute(second, { name: 'bash', arguments: command })
  assert.equal(secondNormal.kind, 'deny', 'the second Lead resolves its full-access Session mode')
  assert.match(secondNormal.reason, /already at `danger-full-access`/)
  const mateNormal = await runPreExecute(mate, { name: 'bash', arguments: command })
  assert.deepEqual(mateNormal, { kind: 'allow' }, 'the teammate keeps its normal bash surface')

  // Even if the first Lead's gate somehow receives a teammate execution (the
  // scoped listener should not), the identity check passes it through.
  const crossed = await runPreExecute(first, { agent: mate.agent, name: 'bash', arguments: command })
  assert.deepEqual(crossed, { kind: 'allow' }, 'the gate refuses only its own Agent')
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)

  // Registration failure must not leave default-ON bash/pwsh ungated: the
  // fallback guard refuses every shell call for that Lead.
  const broken = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  broken.agent.ctx.on = () => { throw new Error('No event API') }
  const brokenHost = makeHost({
    agents: [broken.agent], presets: presetRegistry, teams: roster, sandboxPolicy: makeSandboxPolicy('workspace-write'),
  })
  apply(brokenHost.host, {})
  assert.equal(broken.preExecute.length, 0)
  assert.match(broken.deny('bash'), /escalation-only gate could not be installed/)
  assert.match(broken.deny('pwsh'), /escalation-only gate could not be installed/)
  assert.match(brokenHost.warnings.join(' | '), /escalation-only shell gate could not be registered/)
  const brokenContract = broken.sections.get('lead-agent-only-leads:contract').text
  assert.match(brokenContract, /You cannot run shell commands/, 'the fallback contract must not promise an unavailable shell path')
  assert.equal(brokenContract.includes('escalation-only'), false)
})

check('Without a Team service, only a root Session is a Lead', () => {
  const root = makeAgent({ preset: 'lead-agent-only-leads', header: {} })
  const child = makeAgent({ preset: 'lead-agent-only-leads', header: { parentSession: 'session-0' } })
  const { host } = makeHost({ agents: [root.agent, child.agent], presets: presetRegistry })
  apply(host, {})
  assert.deepEqual(root.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE)
  assert.equal(child.activeAllow(), undefined)
})

check('Config can narrow the keep list and drop the guard', () => {
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, { leadTools: ['read', 'glob'], denyTools: [] })
  assert.deepEqual(lead.activeAllow(), ['read', 'glob'])
  assert.equal(lead.guards.length, 0)
})

check('A keep list naming a tool the registry rejects is pruned, not fatal', () => {
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  // An Agent-scope tool: `tools.restrict()` cannot name it, so the candidate
  // list is pruned from the registry's own rejection instead of giving up.
  lead.agent.ctx.tools.getAll = () => [...INHERITED_SURFACE, 'action_card'].map(name => ({ name }))
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, { leadTools: ['read', 'action_card', 'glob'] })
  assert.deepEqual(lead.activeAllow(), ['read', 'glob'])
  assert.equal(warnings.length, 0)
})

// --- empty-keep outcomes: the fail-open fix and the case left unchanged -------

// Empty-keep outcomes. The ORIGIN of the keep list decides the result: a
// catalog/toggle-derived list knows the scope is not the issue and fails closed,
// while an explicit legacy `leadTools` keeps the warn-and-keep path. These
// replace the old check "A Lead with no restrictable tool keeps its tools and
// warns", whose scenario is now case (b).

check('(b) LEGACY leadTools naming only absent tools keeps the preset tools and warns', () => {
  const lead = makeAgent({
    preset: 'lead-agent-only-leads',
    role: 'lead',
    surface: INHERITED_SURFACE.filter(name => name !== 'pwsh'),
  })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, { leadTools: ['pwsh'] })
  assert.equal(lead.activeAllow(), undefined, 'an explicit legacy keep list is the ONE retained warn-and-keep path')
  assert.match(warnings.join(' | '), /no configured Lead tool/)
  assert.equal(lead.names().includes('bash'), true, 'this path deliberately leaves the preset surface intact')
})

check('(a) TOGGLE-derived keep list of only absent tools keeps only the Team tools and warns', () => {
  // A scope without `pwsh` (platform-conditional row); every whitelist toggle is
  // off, so the only kept names are the always-named guard rows.
  const lead = makeAgent({
    preset: 'lead-agent-only-leads',
    role: 'lead',
    surface: INHERITED_SURFACE.filter(name => name !== 'pwsh'),
  })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, { tools: { ...ALL_WHITELIST_OFF, pwsh: true } })
  assert.deepEqual(lead.activeAllow(), GUARD_NAMES, 'a toggle-derived list resolving to no preset tool still fails closed onto the Team tools')
  const names = lead.names()
  assert.equal(names.includes('bash'), false, 'bash must not survive')
  assert.equal(names.includes('write'), false, 'write must not survive either')
  assert.equal(names.includes('subagent_fork'), false, 'a hidden whitelist tool stays hidden')
  for (const own of GUARD_NAMES) {
    assert.equal(names.includes(own), true, `${own} must stay visible`)
  }
  assert.match(warnings.join(' | '), /pwsh is not mounted in this scope/, 'the warning must name the absent tool')
  assert.match(warnings.join(' | '), /keeps only the Team tools/, 'the warning must state what the Lead still keeps')
})

check('(c) MIXED toggle list of known and absent tools restricts to the known name only', () => {
  const lead = makeAgent({
    preset: 'lead-agent-only-leads',
    role: 'lead',
    surface: INHERITED_SURFACE.filter(name => name !== 'pwsh'),
  })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, { tools: { ...ALL_WHITELIST_OFF, read: true, pwsh: true } })
  assert.deepEqual(lead.activeAllow(), ['read', ...GUARD_NAMES], 'the known name is kept, the absent one is dropped, and the guard rows stay')
  assert.equal(warnings.length, 0, `the mixed case must not warn; got: ${warnings.join(' | ')}`)
})

check('ALL-WHITELIST-OFF intent: every preset tool hidden, the Team tools kept, no fail-open', () => {
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, { tools: ALL_WHITELIST_OFF })
  assert.deepEqual(lead.activeAllow(), GUARD_NAMES, 'the restriction still runs; it keeps exactly the always-named guard rows')
  const names = lead.names()
  for (const kept of KEPT_BY_DEFAULT) {
    assert.equal(names.includes(kept), false, `${kept} must be hidden when its toggle is off`)
  }
  for (const own of GUARD_NAMES) {
    assert.equal(names.includes(own), true, `${own} must stay visible`)
  }
  assert.equal(warnings.length, 0, `the all-off case must not warn; got: ${warnings.join(' | ')}`)
})

check('ZERO RESTRICTABLE: a keep list of only own-scope names keeps none of the preset tools', () => {
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  // Two tools the Agent's own scope registers: `restrict()` cannot name either.
  lead.agent.ctx.tools.getAll = () => [...INHERITED_SURFACE, 'action_card', 'structured_output'].map(name => ({ name }))
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, { leadTools: ['action_card', 'structured_output'] })
  assert.deepEqual(lead.activeAllow(), [], 'non-empty intent with zero restrictable names must keep nothing')
  assert.match(warnings.join(' | '), /none of 2 configured tools for the Lead is restrictable/)
})

check('an explicit empty legacy leadTools now keeps nothing (documented change)', () => {
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, { leadTools: [] })
  assert.deepEqual(lead.activeAllow(), [], 'an explicit empty keep list is a "keep nothing" intent')
})

// --- per-tool toggles drive the two lists ------------------------------------

check('a whitelist toggle ON joins the keep list and OFF leaves it', () => {
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, { tools: { bash: true, read: false } })
  const allow = lead.activeAllow()
  assert.ok(allow.includes('bash'), 'bash toggled ON must be kept')
  assert.ok(!allow.includes('read'), 'read toggled OFF must be dropped')
})

check('a guard toggle ON removes the denial and OFF adds it', () => {
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, { tools: { wait_agent: true, team_task_list: false } })
  assert.equal(lead.deny('wait_agent'), undefined, 'wait_agent toggled ON must not be denied')
  assert.match(lead.deny('team_task_list'), /team_task_list is disabled/, 'an OFF guard row must be denied through the guard')
  assert.equal(lead.activeAllow().includes('team_task_list'), true, 'an OFF guard row must stay on the Lead list so the refusal is visible')
})

check('constraining a Lead turns Team mode on for its root Session, once', () => {
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const calls = []
  let enabled = false
  const teams = {
    tryMembership: () => ({ role: 'lead' }),
    isEnabled: () => enabled,
    setEnabled: (agent, value) => {
      calls.push([agent.id, value])
      enabled = value
      return Promise.resolve()
    },
  }
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams })
  apply(host, {})
  assert.deepEqual(calls, [[lead.agent.id, true]], 'a fresh Lead Session must get Team mode on so the board tools exist')
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)

  // Already on: no second write when the Agent is reconciled again.
  host.emit('agent/created', { agent: lead.agent })
  assert.deepEqual(calls, [[lead.agent.id, true]], 'an enabled Session must not be written again')

  // A Team service without the mode controls (or no service at all) is left alone.
  const plain = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const bare = makeHost({ agents: [plain.agent], presets: presetRegistry, teams: roster })
  apply(bare.host, {})
  assert.deepEqual(plain.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'the Lead is still constrained without the mode controls')
  assert.equal(bare.warnings.length, 0, `no warnings expected, got: ${bare.warnings.join(' | ')}`)
})

check('Team tools absent at first constrain become usable when Team mode offers them', () => {
  const surface = INHERITED_SURFACE.filter(name => !TEAM_TOOL_NAMES.includes(name))
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead', surface, deferred: TEAM_TOOL_NAMES })
  const calls = []
  let enabled = false
  let visibleBeforeOffer
  let allowBeforeOffer
  const teams = {
    tryMembership: () => ({ role: 'lead' }),
    isEnabled: () => enabled,
    setEnabled: (agent, value) => {
      calls.push([agent.id, value])
      enabled = value
      // Snapshot after `constrain()` has installed the restriction, before the
      // Team tool provider would add the tools for this Agent.
      visibleBeforeOffer = TEAM_TOOL_NAMES.filter(name => lead.names().includes(name))
      allowBeforeOffer = lead.activeAllow()
      lead.offer(...TEAM_TOOL_NAMES)
      return Promise.resolve()
    },
  }
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams })
  apply(host, {})

  assert.deepEqual(calls, [[lead.agent.id, true]], 'the Lead asks the Team service to turn Team mode on')
  assert.deepEqual(visibleBeforeOffer, [], 'the Team tools are not visible before their provider offers them')
  for (const name of TEAM_TOOL_NAMES) {
    assert.equal(allowBeforeOffer.includes(name), true, `${name} must be named in the allow list before it appears`)
    assert.equal(lead.names().includes(name), true, `${name} must become usable once Team mode offers it`)
  }
  assert.equal(lead.deny('team_task_list'), undefined, 'a default-ON Team tool stays allowed once it appears')
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)
})

check('exit_plan_mode is kept for a mounted plan-mode; unlisted late tools stay hidden', () => {
  const surface = INHERITED_SURFACE.filter(name => name !== 'exit_plan_mode')
  const lead = makeAgent({
    preset: 'lead-agent-only-leads',
    role: 'lead',
    surface,
    // plan-mode is mounted, so its AgentToolRegistry can allow the tool in
    // advance, but does not offer it until plan mode starts. The unrelated late
    // tool is mounted/restrictable yet never configured for the Lead.
    deferred: ['exit_plan_mode', 'late_unlisted_tool'],
  })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, {})

  assert.equal(lead.activeAllow().includes('exit_plan_mode'), true, 'the plan-mode tool must be named in advance so entering plan mode keeps exit_plan_mode usable')
  assert.equal(lead.names().includes('exit_plan_mode'), false, 'plan mode has not offered the tool yet')
  lead.offer('exit_plan_mode', 'late_unlisted_tool')
  assert.equal(lead.names().includes('exit_plan_mode'), true, 'exit_plan_mode becomes usable when plan mode offers it')
  assert.equal(lead.names().includes('late_unlisted_tool'), false, 'an inherited tool outside the allow list stays hidden (fail closed)')
  assert.equal(lead.activeAllow().includes('late_unlisted_tool'), false, 'the restriction names only Lead tools')
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)
})

check('a guard row the composition does not mount is pruned, not fatal', () => {
  const lead = makeAgent({
    preset: 'lead-agent-only-leads',
    role: 'lead',
    surface: INHERITED_SURFACE.filter(name => name !== 'interrupt_agent'),
  })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, {})

  assert.deepEqual(
    lead.activeAllow(),
    DEFAULT_ALLOW_NO_TIMELINE.filter(name => name !== 'interrupt_agent'),
    'the unmounted guard row is dropped while the rest of the allow list still applies',
  )
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)
})

check('an allow list covering the current surface still hides a later unlisted tool', () => {
  // Every tool visible right now is allowed, so skipping the restriction would
  // fail open when a provider offers an unrelated tool later.
  const currentSurface = ['ask_user_question', 'todo_write', 'exit_plan_mode', 'present', ...GUARD_NAMES]
  const lead = makeAgent({
    preset: 'lead-agent-only-leads',
    role: 'lead',
    surface: currentSurface,
    deferred: ['late_unlisted_tool'],
  })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, {})

  assert.deepEqual(lead.names(), currentSurface, 'the current surface is fully allowed')
  lead.offer('late_unlisted_tool')
  assert.equal(lead.names().includes('late_unlisted_tool'), false, 'the exact allow list still applies after the surface grows')
  assert.equal(lead.activeAllow().includes('late_unlisted_tool'), false)
  assert.equal(warnings.length, 0, `no warnings expected, got: ${warnings.join(' | ')}`)
})

check('a class-none toggle has no effect on either list', () => {
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, { tools: { '/plan': true, plugin_manager: true, structured_output: true } })
  assert.deepEqual(lead.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE)
  assert.match(lead.deny('wait_agent'), /disabled for a non-blocking Lead/, 'guard defaults still apply')
})

check('a volatile toggle edit reaches a Lead created afterwards, without a remount', () => {
  let live = {}
  const config = { tools: { get: () => live } }
  const first = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const agents = [first.agent]
  const { host } = makeHost({ agents, presets: presetRegistry, teams: roster })
  apply(host, config)
  assert.deepEqual(first.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'precondition: the first Lead got the defaults')
  // A settings-page write commits into the running config in place; `apply` is
  // not re-run, so the running Lead must keep its surface.
  live = { bash: true }
  assert.deepEqual(first.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'a running Lead must not be re-reconciled')
  const second = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  agents.push(second.agent)
  host.emit('agent/created', { agent: second.agent })
  assert.ok(second.activeAllow().includes('bash'), 'a Lead created after the edit must see the toggled tool')
})

check('apply suppresses the automatic settings page only when a settings service is mounted', () => {
  const withSettings = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const mounted = makeHost({ agents: [withSettings.agent], presets: presetRegistry, teams: roster, settings: {} })
  apply(mounted.host, {})
  assert.equal(mounted.presentations.length, 1, 'the auto-generated page must be suppressed for this row instance')
  assert.deepEqual(mounted.presentations[0].policy, { auto: false })
  assert.equal(mounted.presentations[0].owner, mounted.host.fiber, 'the policy must be owned by this plugin fiber')
  mounted.host.unload()
  assert.equal(mounted.presentations.length, 0, 'unload must release the page policy')

  // A composition without the settings service must still boot cleanly.
  const bare = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const without = makeHost({ agents: [bare.agent], presets: presetRegistry, teams: roster })
  apply(without.host, {})
  assert.equal(without.presentations.length, 0)
  assert.equal(without.warnings.length, 0, `no warnings expected without a settings service; got: ${without.warnings.join(' | ')}`)
})

// --- the live-catalog RPC channel: handler behaviour on a fake ctx -----------

/**
 * Build a minimal `connection` face that records the registered handler, so a
 * test can invoke the channel exactly as the transport would.
 * @returns {{ connection: object, handlers: Map<string, Function> }} the face and its handlers.
 */
function makeConnectionFace() {
  const handlers = new Map()
  return {
    handlers,
    connection: {
      rpc: {
        handle: (channel, handler) => {
          handlers.set(channel, handler)
          return () => handlers.delete(channel)
        },
      },
    },
  }
}

const OWNER_PEER = { principal: { kind: 'owner' } }
const FOREIGN_PEER = { principal: { kind: 'guest' } }

const LIVE_RPC_LABEL = 'the settings page RPC channel serves the live catalog to the owner only'
try {

  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead', surface: [...INHERITED_SURFACE, ...TIMELINE_TOOLS] })
  const face = makeConnectionFace()
  const { host, warnings } = makeHost({
    agents: [lead.agent],
    presets: presetRegistry,
    teams: roster,
    // A dedicated tools face so the RPC read is independent of the agent scope.
    tools: makeRootTools([['bash', 'Runs shell commands.'], ['brand_new_tool', 'Future bundle tool.']]),
  })
  host.provide('connection', face.connection)
  apply(host, {})

  // Connection can become active before the WebServer. Registering at that
  // point makes `connection.rpc.handle` throw inside the child effect, which
  // leaves this row active (and its settings page mounted) with no channel;
  // the injection must therefore wait for the WebServer it registers with.
  assert.equal(face.handlers.get(LIVE_CATALOG_CHANNEL), undefined, 'registration must wait for webServer, not only connection')
  host.provide('webServer', {})

  const handler = face.handlers.get(LIVE_CATALOG_CHANNEL)
  assert.equal(typeof handler, 'function', 'apply must register the catalog handler on the channel')

  // Owner + catalog endpoint: the live universe.
  const ok = await handler(LIVE_CATALOG_ENDPOINT, {}, undefined, OWNER_PEER)
  assert.equal(ok.ok, true, 'the owner read must succeed')
  assert.equal(ok.value.live, true)
  const names = ok.value.tools.map(row => row.name)
  assert.equal(names.length, LEAD_TOOL_CATALOG.length + 1, 'the catalog plus the one extra mounted tool')
  assert.ok(names.includes('brand_new_tool'), 'the extra mounted tool is served')
  assert.ok(names.includes('timeline_tree'), 'the Timeline tools are served too (their root rows exist in this scope)')
  assert.equal(ok.value.tools.find(row => row.name === 'bash').description, 'Runs shell commands.')
  // The runtime fields never cross the wire.
  for (const row of ok.value.tools) {
    assert.equal(row.execute, undefined, 'a served row must not carry execute')
  }

  // A foreign principal is refused.
  const denied = await handler(LIVE_CATALOG_ENDPOINT, {}, undefined, FOREIGN_PEER)
  assert.equal(denied.ok, false)
  assert.equal(denied.error.code, 'lead-agent-only-leads/forbidden')
  // A wrong endpoint is refused.
  const wrong = await handler('other', {}, undefined, OWNER_PEER)
  assert.equal(wrong.ok, false)

  // A root that raises degrades to the known catalog with `live: false`.
  host.retract('tools')
  host.provide('tools', { getAll: () => { throw new Error('The selected tool registry is unavailable.') } })
  const degraded = await handler(LIVE_CATALOG_ENDPOINT, {}, undefined, OWNER_PEER)
  assert.equal(degraded.ok, true)
  assert.equal(degraded.value.live, false)
  assert.equal(degraded.value.tools.length, LEAD_TOOL_CATALOG.length)
  assert.equal(warnings.length, 0, `a degraded read must not warn; got: ${warnings.join(' | ')}`)

  host.unload()
  results.push({ label: LIVE_RPC_LABEL, ok: true })
} catch (error) {
  results.push({ label: LIVE_RPC_LABEL, ok: false, error: error instanceof Error ? error.stack ?? error.message : String(error) })
}

check('the RPC channel is optional: a composition without connection boots silently', () => {
  const lead = makeAgent({ preset: 'lead-agent-only-leads', role: 'lead' })
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: presetRegistry, teams: roster })
  apply(host, {})
  assert.deepEqual(lead.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'enforcement is independent of the channel')
  assert.equal(warnings.length, 0, `no warnings expected without a connection; got: ${warnings.join(' | ')}`)
})

// --- preset classification: projection authority and fail-closed -------------

// `index.js` must classify from the live Session projection, never from the
// immutable creation header, and must recover when the late-mounting registry
// appears. The checks below cover the source-level rules and then the behaviour.

/** Source of the host half, read once for the classification guards. */
const INDEX_SOURCE = readFileSync(join(HERE, 'index.js'), 'utf8')

/**
 * A preset registry whose authoritative projection is recorded per Session.
 * `composedPreset` deliberately reports the creation-time binding, so a check
 * that changes only the projection proves which source decides.
 */
const projectionRegistry = {
  presetForSession: session => session.__projectedPreset ?? session.header.agentPreset ?? null,
  composedPreset: agentCtx => agentCtx.__preset,
}

check('index.js classifies via the projection, never via the creation header', () => {
  assert.equal(/\.header\s*\?*\.\s*agentPreset/.test(INDEX_SOURCE), false, 'the creation header must not decide the current preset')
  assert.equal(INDEX_SOURCE.includes('header.agentPreset'), false)
  assert.match(INDEX_SOURCE, /presetForSession/, 'the authoritative Session projection must be used')
  assert.match(INDEX_SOURCE, /resolved:\s*false/, 'a "cannot tell" classification state must exist')
  assert.match(INDEX_SOURCE, /ctx\.get\('agentPresets'\)/, 'the registry handle must be resolved lazily')
  assert.equal(INDEX_SOURCE.includes("const presets = ctx.get('agentPresets')"), false, 'the registry handle must not be captured once at apply')
  assert.match(INDEX_SOURCE, /ctx\.inject\(\s*\[\s*'agentPresets'\s*\]/, 'a late-arriving registry must trigger a re-reconcile')
  assert.match(INDEX_SOURCE, /ctx\.inject\(\s*\[\s*'agentTeams'\s*\]/, 'a late-arriving Team roster must trigger a re-reconcile')
})

check('the live-catalog RPC waits for the WebServer its registration requires', () => {
  assert.match(
    INDEX_SOURCE,
    /ctx\.inject\(\s*\[\s*'connection'\s*,\s*'webServer'\s*\]/,
    'registration must inject both connection and webServer so it cannot run before the WebServer is active',
  )
})

check('a preset registry that activates after apply re-reconciles the Lead', () => {
  const lead = makeAgent({ preset: 'standard', role: 'lead' })
  const { host, warnings } = makeHost({ agents: [lead.agent], teams: roster })
  apply(host, {})
  // No registry yet: an unresolvable preset must not read as "not ours".
  assert.deepEqual(lead.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'an unresolvable preset must keep a possible Lead restricted')
  assert.match(warnings.join(' | '), /not resolvable yet/, 'the unresolved path must warn instead of falling back silently')
  // The registry activates; its projection names this Lead.
  lead.agent.session.__projectedPreset = 'lead-agent-only-leads'
  host.provide('agentPresets', projectionRegistry)
  assert.deepEqual(lead.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'the resolved projection must keep the restriction')
  assert.equal(lead.guards.length, 1, 're-reconciling must not duplicate the guard')
  assert.equal(lead.sections.size, 1, 're-reconciling must not duplicate the section')
})

check('a late-arriving registry releases a genuine non-Lead', () => {
  const other = makeAgent({ preset: 'standard', role: 'lead' })
  const { host } = makeHost({ agents: [other.agent], teams: roster })
  apply(host, {})
  assert.deepEqual(other.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'precondition: fail-closed while the preset is unresolved')
  other.agent.session.__projectedPreset = 'standard'
  host.provide('agentPresets', projectionRegistry)
  assert.equal(other.activeAllow(), undefined, 'a resolved non-Lead preset must be released')
  assert.equal(other.guards.length, 0)
  assert.equal(other.sections.size, 0)
})

check('the projection decides the first turn, not the creation header', () => {
  // Created under `standard`, but the live projection says the Lead preset: the
  // exact failure a resumed blank Session produced.
  const lead = makeAgent({ preset: 'standard', role: 'lead' })
  lead.agent.session.__projectedPreset = 'lead-agent-only-leads'
  const { host, warnings } = makeHost({ agents: [lead.agent], presets: projectionRegistry, teams: roster })
  apply(host, {})
  assert.deepEqual(lead.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'the projected Lead must be constrained on its first turn')
  assert.equal(lead.guards.length, 1)
  assert.equal(warnings.length, 0, `no warnings expected once the projection answers; got: ${warnings.join(' | ')}`)
})

check('a genuine non-Lead is never restricted', () => {
  const other = makeAgent({ preset: 'standard', role: 'lead' })
  const { host } = makeHost({ agents: [other.agent], presets: projectionRegistry, teams: roster })
  apply(host, {})
  assert.equal(other.activeAllow(), undefined, 'a resolved non-Lead preset must stay untouched')
  assert.equal(other.guards.length, 0)

  const teammate = makeAgent({ preset: 'lead-agent-only-leads', role: 'teammate', header: { parentSession: 'session-0' } })
  const teamHost = makeHost({ agents: [teammate.agent], presets: projectionRegistry, teams: roster })
  apply(teamHost.host, {})
  assert.equal(teammate.activeAllow(), undefined, 'a teammate keeps the full preset surface')
  assert.deepEqual(teammate.names(), INHERITED_SURFACE)
})

check('the agent-preset/selected payload classifies while the projection is unreadable', () => {
  const agent = makeAgent({ preset: 'standard', role: 'lead' })
  const { host } = makeHost({ agents: [agent.agent], teams: roster })
  apply(host, {})
  assert.deepEqual(agent.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'precondition: fail-closed without a projection')
  // The registry re-emits `(sessionId, agentPreset)`; without a projection the
  // payload is the secondary signal.
  host.emit('agent-preset/selected', agent.agent.id, 'standard')
  assert.equal(agent.activeAllow(), undefined, 'a payload naming another preset must release')
  host.emit('agent-preset/selected', agent.agent.id, 'lead-agent-only-leads')
  assert.deepEqual(agent.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'a payload naming the Lead preset must constrain')
})

check('session/event reconciles a selection recorded in the session log', () => {
  const lead = makeAgent({ preset: 'standard', role: 'lead' })
  const { host } = makeHost({ agents: [lead.agent], presets: projectionRegistry, teams: roster })
  apply(host, {})
  assert.equal(lead.activeAllow(), undefined, 'precondition: not constrained yet')
  lead.agent.session.__projectedPreset = 'lead-agent-only-leads'
  host.emit('session/event', { id: lead.agent.id }, { type: 'agent-preset/selected', data: { agentPreset: 'lead-agent-only-leads' } })
  assert.deepEqual(lead.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'the session event must reconcile the Agent')
})

check('a selection observed before the Agent is published applies at creation', () => {
  const agents = []
  const { host } = makeHost({ agents, teams: roster })
  apply(host, {})
  const lead = makeAgent({ preset: 'standard', role: 'lead' })
  host.emit('agent-preset/selected', lead.agent.id, 'lead-agent-only-leads')
  assert.equal(lead.activeAllow(), undefined, 'the Agent does not exist yet')
  agents.push(lead.agent)
  host.emit('agent/created', { agent: lead.agent })
  assert.deepEqual(lead.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'the early selection must be applied when the Agent appears')
})

// --- per-Agent bookkeeping: bounded, pruned, and capability-aware -------------

check('index.js prunes per-Agent bookkeeping and bounds early selections', () => {
  const deletions = (INDEX_SOURCE.match(/warnedUnresolved\.delete\(/g) ?? []).length
  assert.equal(deletions >= 3, true, `warnedUnresolved must be cleaned on every non-warning path and on disposal; saw ${deletions} deletion(s)`)
  assert.match(INDEX_SOURCE, /const EARLY_SELECTION_LIMIT = \d+/, 'remembered early selections need an explicit cap')
  assert.match(INDEX_SOURCE, /while \(earlySelections\.size > EARLY_SELECTION_LIMIT\)/, 'the cap must evict, not just exist')
  assert.match(INDEX_SOURCE, /earlySelections\.delete\(oldest\)/, 'eviction must drop the oldest entry')
  assert.match(INDEX_SOURCE, /const takeEarlySelection = sessionId =>/, 'publication must consume the remembered selection')
  assert.match(INDEX_SOURCE, /presetServiceExpected/, 'fail-closed must be capability-aware')
  assert.match(INDEX_SOURCE, /loader\.entries\(\)/, 'the capability probe must read the Loader composition')
})

check('unresolved warnings are one-shot per episode and re-armed by a resolved decision', () => {
  const lead = makeAgent({ preset: 'standard', role: 'lead' })
  const { host, warnings } = makeHost({ agents: [lead.agent], teams: roster })
  apply(host, {})
  const unresolvedWarnings = () => warnings.filter(message => /not resolvable yet/.test(message)).length
  assert.equal(unresolvedWarnings(), 1, 'the first unresolved decision warns once')
  host.emit('agent/created', { agent: lead.agent })
  assert.equal(unresolvedWarnings(), 1, 'a repeated unresolved decision must not spam')
  // Resolving ends the episode; a fresh unresolved one warns again.
  lead.agent.session.__projectedPreset = 'lead-agent-only-leads'
  host.provide('agentPresets', projectionRegistry)
  assert.deepEqual(lead.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE)
  host.retract('agentPresets')
  host.emit('agent/created', { agent: lead.agent })
  assert.equal(unresolvedWarnings(), 2, 'a resolved decision must re-arm the warning entry')
  assert.deepEqual(lead.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'the fresh episode fails closed again')
})

check('a disposed Agent leaves no bookkeeping behind', () => {
  const lead = makeAgent({ preset: 'standard', role: 'lead' })
  const { host, warnings } = makeHost({ agents: [lead.agent], teams: roster })
  apply(host, {})
  const unresolvedWarnings = () => warnings.filter(message => /not resolvable yet/.test(message)).length
  assert.equal(unresolvedWarnings(), 1)
  host.emit('agent/disposed', { agent: lead.agent })
  assert.equal(lead.activeAllow(), undefined, 'disposal releases the fail-closed restriction')
  // A new episode for the same object can only warn again if disposal dropped it.
  host.emit('agent/created', { agent: lead.agent })
  assert.equal(unresolvedWarnings(), 2, 'disposal must drop the warning entry')
})

check('remembered pre-publication selections stay bounded and are consumed once', () => {
  const agents = []
  const { host } = makeHost({ agents, teams: roster })
  apply(host, {})
  // Overflow the bound with Sessions that never publish an Agent. The Host stays
  // bounded (static guard above) and keeps serving fresh selections.
  for (let index = 0; index < 200; index += 1) {
    host.emit('agent-preset/selected', `ghost-${index}`, 'standard')
  }
  const lead = makeAgent({ preset: 'standard', role: 'lead' })
  host.emit('agent-preset/selected', lead.agent.id, 'lead-agent-only-leads')
  agents.push(lead.agent)
  host.emit('agent/created', { agent: lead.agent })
  assert.deepEqual(lead.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'a remembered selection must still classify at publication')

  // Consumed, not merely read: the first publication resolves to the payload,
  // and a second reconcile has no hint left (so the unresolved state returns).
  const second = makeAgent({ preset: 'standard', role: 'lead' })
  host.emit('agent-preset/selected', second.agent.id, 'standard')
  agents.push(second.agent)
  host.emit('agent/created', { agent: second.agent })
  assert.equal(second.activeAllow(), undefined, 'the remembered non-Lead selection releases at publication')
  host.emit('agent/created', { agent: second.agent })
  assert.deepEqual(second.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'a second publication must not see a stale remembered selection')
})

// The Loader entry tree is the composition, so the harness can model the two
// shipped hosts exactly: Web composes the registry row, headless does not.
const HEADLESS_LOADER = {
  entries: () => [
    { options: { id: 'lead-agent-only-leads', name: 'dsh-lead-agent-only-leads' } },
    { options: { id: 'preset-lead-agent-only-leads', name: '@deepseek-ai/dsh-agent-preset' } },
  ],
}
const WEB_LOADER = {
  entries: () => [
    { options: { id: 'lead-agent-only-leads', name: 'dsh-lead-agent-only-leads' } },
    { options: { id: 'agent-preset-registry', name: '@deepseek-ai/dsh-agent-preset-registry' } },
  ],
}

check('fail-closed follows composition capability, so a registry-less Host is not over-restricted', () => {
  // Headless composes no preset roster: no preset can ever resolve, so a root
  // Agent must not be held restricted forever.
  const headlessLead = makeAgent({ preset: 'standard', role: 'lead' })
  const headless = makeHost({ agents: [headlessLead.agent], teams: roster, loader: HEADLESS_LOADER })
  apply(headless.host, {})
  assert.equal(headlessLead.activeAllow(), undefined, 'a composition with no registry row must not be restricted')
  assert.equal(headlessLead.guards.length, 0)
  assert.equal(headless.warnings.length, 0, `no warning without a registry to expect; got: ${headless.warnings.join(' | ')}`)

  // The same unresolved preset on Web (row present, not ACTIVE yet) keeps the
  // strict hold that guarantees the Lead's first turn.
  const webLead = makeAgent({ preset: 'standard', role: 'lead' })
  const web = makeHost({ agents: [webLead.agent], teams: roster, loader: WEB_LOADER })
  apply(web.host, {})
  assert.deepEqual(webLead.activeAllow(), DEFAULT_ALLOW_NO_TIMELINE, 'a composed-but-pending registry must keep the first-turn guarantee')
  assert.equal(web.warnings.filter(message => /not resolvable yet/.test(message)).length, 1)

  // A disabled registry row never starts, so it is not a capability either.
  const disabledLead = makeAgent({ preset: 'standard', role: 'lead' })
  const disabled = makeHost({
    agents: [disabledLead.agent],
    teams: roster,
    loader: { entries: () => [{ options: { name: '@deepseek-ai/dsh-agent-preset-registry' }, disabled: true }] },
  })
  apply(disabled.host, {})
  assert.equal(disabledLead.activeAllow(), undefined, 'a disabled registry row must not justify a permanent hold')
})

// --- patch ------------------------------------------------------------------

check('Patch declares both rows and no leftover of the standard preset', () => {
  const text = readFileSync(join(HERE, 'cordis.patch.yml'), 'utf8')
  for (const needle of [
    '- id: lead-agent-only-leads',
    "name: 'dsh-lead-agent-only-leads'",
    '- id: preset-lead-agent-only-leads',
    "name: '@deepseek-ai/dsh-agent-preset'",
    'id: lead-agent-only-leads',
    'name: Lead agent only leads',
    'order: 6',
  ]) {
    assert.equal(text.includes(needle), true, `patch must contain ${JSON.stringify(needle)}`)
  }
  assert.equal(text.includes('preset-standard'), false)
  assert.equal(text.includes('id: standard'), false)
})

let yaml
try {
  const require = createRequire(join(HARNESS, 'package.json'))
  yaml = require('js-yaml')
} catch {
  yaml = undefined
}

/**
 * Load the harness's loader dialect: `!!js` is its own tag, so a plain schema
 * rejects it.
 * @param {string} path - patch file to parse.
 * @returns {object} the parsed patch document.
 */
function loadPatch(path) {
  const jsTag = new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar',
    resolve: () => true,
    construct: data => ({ js: data }),
  })
  const schema = yaml.DEFAULT_SCHEMA.extend([jsTag])
  return yaml.load(readFileSync(path, 'utf8'), { schema })
}

if (yaml === undefined) {
  results.push({ label: 'Deep patch parse (skipped: js-yaml not reachable from the harness checkout)', ok: true, skipped: true })
} else {
  check('Patch deep-parses into two rows with the Lead agent only leads preset', () => {
    const doc = loadPatch(join(HERE, 'cordis.patch.yml'))
    assert.equal(Array.isArray(doc), true)
    const rows = doc[0].insert
    assert.deepEqual(rows.map(row => [row.id, row.name]), [
      ['lead-agent-only-leads', 'dsh-lead-agent-only-leads'],
      ['preset-lead-agent-only-leads', '@deepseek-ai/dsh-agent-preset'],
    ])
    const config = rows[1].config
    assert.equal(config.id, 'lead-agent-only-leads')
    assert.equal(config.name, 'Lead agent only leads')
    assert.equal(config.order, 6)
    assert.equal(Array.isArray(config.plugins), true)
    assert.equal(config.plugins.every(row => row.group === true ? Array.isArray(row.config) : row.name !== undefined), true)
    assert.equal(config.plugins.find(row => row.id === 'tool-bash').disabled.js, "process.platform === 'win32'", 'the platform guard survives as a JS expression')
  })

  // The one deliberate difference from the shipped standard environment: this
  // preset rewrites the plan-mode `section` text (cordis.patch.yml, the
  // `planning` group) so the plan-mode prompt routes planning through the
  // Timeline tools and keeps `todo_write` as the implementation-phase tracker.
  // The parity check below allows exactly that one key, pinned to the intended
  // wording here, so any other drift — or an accidental edit of the override
  // itself — still fails.
  const PLAN_MODE_OVERRIDE = 'The tool catalog stays the same across modes for request-cache stability. These plan-mode rules override any later tool description or guidance that suggests using mutation tools; those tools remain listed to keep the tool catalog unchanged. Planning this phase runs on the Timeline tools (timeline_tree, timeline_tasks, timeline_pull, timeline_read, timeline_reply) when they are mounted — todo_write is only the fallback for a session without them. Do not use todo_write to track this planning phase when the Timeline tools are available: it tracks implementation after an approved plan, while the plan itself belongs in exit_plan_mode.'

  check('This preset mounts the shipped standard rows, in the same order and config', () => {
    const ours = loadPatch(join(HERE, 'cordis.patch.yml'))[0].insert[1].config.plugins
    const standard = loadPatch(STANDARD_PRESET)[0].insert[0].config.plugins
    assert.equal(ours.length, standard.length, 'the preset must mount exactly the standard row count')
    for (let index = 0; index < standard.length; index += 1) {
      const oursRow = ours[index]
      const standardRow = standard[index]
      assert.equal(oursRow?.id, standardRow?.id, `row ${index} must keep the standard id and position`)
      if (oursRow.id !== 'planning') {
        assert.deepEqual(oursRow, standardRow, `row ${index} (${oursRow.id}) must be byte-identical to the standard row`)
        continue
      }
      // The one allowed difference: the plan-mode section override.
      assert.equal(oursRow.name, standardRow.name, 'the planning group name must match')
      assert.deepEqual(oursRow.isolate, standardRow.isolate, 'the planning group isolate must match')
      assert.deepEqual(oursRow.config.map(entry => entry.id), standardRow.config.map(entry => entry.id), 'the planning group members must match')
      for (let member = 0; member < standardRow.config.length; member += 1) {
        const oursMember = oursRow.config[member]
        const standardMember = standardRow.config[member]
        assert.equal(oursMember.id, standardMember.id, `planning member ${member} must keep the standard id`)
        assert.equal(oursMember.name, standardMember.name, `planning member ${member} must keep the standard package`)
        if (oursMember.id === 'plan-mode') {
          const oursSection = oursMember.config.section
          const standardSection = standardMember.config.section
          // The override must be the shipped text with exactly the planning
          // paragraph replaced, paragraph for paragraph — nothing else moves.
          const oursParagraphs = oursSection.split('\n\n')
          const standardParagraphs = standardSection.split('\n\n')
          assert.equal(oursParagraphs.length, standardParagraphs.length, 'the override must keep the shipped paragraph structure')
          const differing = oursParagraphs
            .map((paragraph, paragraphIndex) => paragraph === standardParagraphs[paragraphIndex] ? -1 : paragraphIndex)
            .filter(paragraphIndex => paragraphIndex !== -1)
          assert.deepEqual(differing, [2], 'exactly the planning paragraph may differ from the shipped text')
          assert.equal(oursParagraphs[2], PLAN_MODE_OVERRIDE, 'the plan-mode override must match the intended Timeline-planning wording exactly')
        } else {
          assert.deepEqual(oursMember, standardMember, `planning member ${member} (${oursMember.id}) must be byte-identical to the standard member`)
        }
      }
    }
  })
}

// --- host <-> client catalog parity -----------------------------------------

// `client.js` is a plain browser bundle: it self-registers on
// `window.__ModuleLoader__` and takes its one module-table entry through the
// factory's `require`. Load it that same way and compare the catalog it exposes
// with the host's, so the two halves cannot drift. A stub React suffices —
// nothing renders here.
const CLIENT_PATH = join(HERE, 'client.js')
/** Label for the catalog-parity result below. */
const CATALOG_PARITY_LABEL = `Host and client LEAD_TOOL_CATALOG are deep-equal (${LEAD_TOOL_CATALOG.length} entries, same order)`
/** Label for the client-side contract-preview parity result below. */
const CONTRACT_PREVIEW_LABEL = 'the client contract preview mirrors the host builder (6 selection cases)'
/** Label for the client-side live-universe fetch and fallback result below. */
const CLIENT_LIVE_LABEL = 'the client page merges the live catalog and falls back to the static baseline on failure'
if (!existsSync(CLIENT_PATH)) {
  results.push({ label: `${CATALOG_PARITY_LABEL} (skipped: client.js is absent)`, ok: true, skipped: true })
} else {
  const stub = new Proxy(function () {}, {
    get: (_target, property) => property === 'then' ? undefined : stub,
    apply: () => stub,
    construct: () => stub,
  })
  try {
    let registration
    const required = []
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    globalThis.window = { __ModuleLoader__: { load: value => { registration = value } } }
    try {
      await import(`${pathToFileURL(CLIENT_PATH).href}?parity=${Date.now()}`)
    } finally {
      if (previousWindow === undefined) delete globalThis.window
      else Object.defineProperty(globalThis, 'window', previousWindow)
    }
    assert.notEqual(registration, undefined, 'client.js must self-register with window.__ModuleLoader__.load')
    assert.equal(registration.id, 'dsh-lead-agent-only-leads', 'the client bundle id must match the package name')
    assert.equal(typeof registration.factory, 'function', 'the registration must expose a factory')
    const face = registration.factory(specifier => {
      required.push(specifier)
      return stub
    })
    assert.ok(required.includes('react'), `the client must take React from the module table; required: ${required.join(', ') || 'nothing'}`)
    assert.notEqual(face?.LEAD_TOOL_CATALOG, undefined, 'the client module face must expose LEAD_TOOL_CATALOG')
    assert.deepEqual(face.LEAD_TOOL_CATALOG, LEAD_TOOL_CATALOG, 'the host and client catalogs must be identical')
    results.push({ label: CATALOG_PARITY_LABEL, ok: true })
    // The page quotes the contract, so the client mirror must reproduce the host
    // builder byte for byte, and its selection resolution must match the host's
    // (the host derives the three hides from its live `reachable` scope; the
    // client approximates that scope with the resolved keep list).
    try {
      assert.equal(face.contractPreview(), FROZEN_CONTRACT_TEXT, 'the no-argument preview must be the frozen catalog-default text')
      const cases = [
        { label: 'catalog default', config: {} },
        { label: 'ask_user_question OFF', config: { tools: { ask_user_question: false } } },
        { label: 'bash ON', config: { tools: { bash: true } } },
        { label: 'bash and pwsh OFF', config: { tools: { bash: false, pwsh: false } } },
        // Keeps `grep` as the ONLY reader, so the readersHidden branch is covered:
        // without this case, dropping a term from that flag's `&&` chain would not
        // change any of the other four texts.
        { label: 'grep ON only', config: { tools: { grep: true, glob: false, read: false, read_image: false } } },
        { label: 'legacy leadTools/denyTools override', config: { leadTools: ['read', 'bash'], denyTools: [] } },
      ]
      for (const { label, config } of cases) {
        const policy = resolveToolPolicy(config)
        const inputs = {
          deny: policy.deny,
          shellHidden: !policy.keep.includes('bash') && !policy.keep.includes('pwsh'),
          writersHidden: !policy.keep.includes('write') && !policy.keep.includes('edit'),
          readersHidden: !policy.keep.includes('read') && !policy.keep.includes('read_image')
            && !policy.keep.includes('glob') && !policy.keep.includes('grep'),
          tools: policy.keep,
        }
        assert.equal(face.contractPreview(inputs), leadContract(inputs), `${label}: the client builder must mirror leadContract byte for byte`)
        assert.equal(face.contractPreviewFor(config), leadContract(inputs), `${label}: the client selection preview must match the host contract`)
      }
      results.push({ label: CONTRACT_PREVIEW_LABEL, ok: true })
    } catch (error) {
      results.push({ label: CONTRACT_PREVIEW_LABEL, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
    // The live-universe fetch and its baseline fallback.
    try {
      assert.equal(typeof face.staticRows, 'function', 'the face must expose staticRows')
      assert.equal(typeof face.mergeLiveRows, 'function', 'the face must expose mergeLiveRows')
      assert.equal(typeof face.fetchLiveRows, 'function', 'the face must expose fetchLiveRows')
      assert.notEqual(face.DEFAULT_ON_LIVE_TOOLS, undefined, 'the face must expose DEFAULT_ON_LIVE_TOOLS')
      assert.deepEqual(face.DEFAULT_ON_LIVE_TOOLS, DEFAULT_ON_LIVE_TOOLS,
        'the client and host default-ON sets must match exactly')
      assert.deepEqual([...face.DEFAULT_ON_LIVE_TOOLS], [], 'the client default-ON set is empty: no catalog-external tool defaults ON')
      // The static fallback is exactly the catalog, with no live claims.
      const baseline = face.staticRows()
      assert.deepEqual(baseline.map(row => row.name), LEAD_TOOL_CATALOG.map(entry => entry.name))
      assert.equal(baseline.every(row => row.live === false && row.description === ''), true)
      // A served payload merges: baseline order kept, extras appended sorted.
      const served = buildLiveCatalog({ readAll: () => [
        { name: 'brand_new_tool', description: 'Future bundle tool.' },
        { name: 'bash', description: 'Runs shell commands.' },
      ] })
      const merged = face.mergeLiveRows(served)
      assert.equal(merged.ok, true)
      assert.deepEqual(merged.rows.map(row => row.name), [...LEAD_TOOL_CATALOG.map(entry => entry.name), 'brand_new_tool'])
      assert.equal(merged.rows.find(row => row.name === 'bash').description, 'Runs shell commands.')
      const extraRow = merged.rows.find(row => row.name === 'brand_new_tool')
      assert.equal(extraRow.klass, 'whitelist')
      assert.equal(extraRow.def, false, 'an extra row is OFF by default on the client too')
      // Terminal-bundle extras default OFF on the client, even if an older Host
      // payload still carries def:true for them.
      const terminalPayload = {
        tools: TERMINAL_BUNDLE_TOOLS.map(name => ({
          name, description: `Serves ${name}.`, klass: 'whitelist', def: true, live: true,
        })),
      }
      const terminalMerged = face.mergeLiveRows(terminalPayload)
      for (const name of TERMINAL_BUNDLE_TOOLS) {
        const row = terminalMerged.rows.find(entry => entry.name === name)
        assert.equal(row.def, false, `client row ${name} must default OFF`)
        assert.equal(row.extra, true, `client row ${name} is still a live-registry extra`)
      }
      // Malformed or absent payloads degrade to the static baseline.
      for (const junk of [undefined, null, {}, { tools: 'nope' }, 42]) {
        const degraded = face.mergeLiveRows(junk)
        assert.equal(degraded.ok, false, 'a malformed payload must not count as served')
        assert.deepEqual(degraded.rows, baseline, 'the fallback rows are the static baseline')
      }
      // A payload whose `tools` array holds only unusable rows is still a
      // well-formed answer: it renders the full baseline, nothing extra.
      const junky = face.mergeLiveRows({ tools: [null, 1, { name: 5 }] })
      assert.equal(junky.ok, true, 'a well-formed but empty tools array is a valid (empty) live answer')
      assert.deepEqual(junky.rows, baseline, 'an empty live answer still renders the full baseline')
      // fetchLiveRows: no connection, a throwing call, a rejected call (the
      // transport's abort lands here), a non-ok result, and a successful call
      // each resolve to the documented shape — never a throw.
      const absent = await face.fetchLiveRows({ get: () => undefined })
      assert.deepEqual(absent, { ok: false }, 'no connection service resolves to the fallback')
      const throwing = await face.fetchLiveRows({ get: () => ({ rpc: { call: () => { throw new Error('boom') } } }) })
      assert.deepEqual(throwing, { ok: false }, 'a throwing call resolves to the fallback')
      const aborted = await face.fetchLiveRows({ get: () => ({ rpc: { call: () => Promise.reject(new Error('aborted')) } }) })
      assert.deepEqual(aborted, { ok: false }, 'an aborted call resolves to the fallback')
      const refused = await face.fetchLiveRows({ get: () => ({ rpc: { call: async () => ({ ok: false, error: { code: 'x', message: 'y', details: {} } }) } }) })
      assert.deepEqual(refused, { ok: false }, 'a refused call resolves to the fallback')
      const good = await face.fetchLiveRows({ get: () => ({ rpc: { call: async () => ({ ok: true, value: served }) } }) })
      assert.equal(good.ok, true, 'a served call resolves to the merged rows')
      assert.deepEqual(good.rows, merged.rows)
      // Display grouping: known names group by their shipped-catalog package;
      // names the catalog does not attribute to one package (including the
      // ambiguous `bash`/`pwsh`, shipped by two packages each) land in the
      // trailing fallback group instead of being guessed.
      assert.equal(typeof face.groupRows, 'function', 'the face must expose groupRows')
      assert.notEqual(face.TOOL_PROVIDERS, undefined, 'the face must expose the shipped-catalog provider table')
      assert.deepEqual(face.TOOL_PROVIDERS['@deepseek-ai/dsh-tool-terminal'],
        ['terminal_close', 'terminal_list', 'terminal_open', 'terminal_read', 'terminal_send', 'terminal_signal'])
      assert.deepEqual(face.TOOL_PROVIDERS['@deepseek-ai/dsh-terminal-panel'],
        ['user_terminal_list', 'user_terminal_read'])
      assert.deepEqual([...face.DEFAULT_ON_LIVE_TOOLS], EXPECTED_TERMINAL_BUNDLE_TOOLS,
        'the client default-ON set matches the empty expected set')
      const groupedServed = buildLiveCatalog({ readAll: () => [
        { name: 'terminal_open', description: 'Terminal.', klass: 'whitelist', def: false, live: true },
        { name: 'terminal_list', description: 'Terminal.', klass: 'whitelist', def: false, live: true },
        { name: 'user_terminal_list', description: 'Terminal panel.', klass: 'whitelist', def: false, live: true },
        { name: 'brand_new_tool', description: 'Future bundle tool.', klass: 'whitelist', def: false, live: true },
      ] })
      const groupedRows = face.mergeLiveRows(groupedServed).rows
      const groups = face.groupRows(groupedRows)
      assert.deepEqual(groups.flatMap(group => group.rows.map(row => row.name)).sort(),
        groupedRows.map(row => row.name).sort(), 'grouping must preserve every row exactly once')
      const terminalGroup = groups.find(group => group.provider === '@deepseek-ai/dsh-experimental-terminal-bundle')
      assert.notEqual(terminalGroup, undefined, 'terminal_* rows must group under their shipped package')
      assert.deepEqual(terminalGroup.rows.map(row => row.name), ['terminal_list', 'terminal_open', 'user_terminal_list'],
        'both terminal tool packages fold into the bundle group, in incoming order')
      for (const name of ['terminal_list', 'terminal_open', 'user_terminal_list']) {
        assert.equal(groupedRows.find(row => row.name === name).def, false, `${name} must remain default OFF through grouping`)
      }
      assert.equal(groupedRows.find(row => row.name === 'brand_new_tool').def, false,
        'another unknown live row stays OFF through grouping')
      const fallback = groups.at(-1)
      assert.equal(fallback.provider, null, 'the fallback group must be appended last')
      assert.ok(fallback.rows.some(row => row.name === 'brand_new_tool'), 'an unknown live row lands in the fallback group')
      assert.ok(fallback.rows.some(row => row.name === 'bash') && fallback.rows.some(row => row.name === 'pwsh'),
        'a name with two shipped providers falls back rather than guessing one')
      // The static baseline groups identically, preserving every catalog row.
      const staticGroups = face.groupRows(face.staticRows())
      assert.deepEqual(staticGroups.flatMap(group => group.rows.map(row => row.name)).sort(),
        LEAD_TOOL_CATALOG.map(entry => entry.name).sort(), 'grouping must preserve the static catalog exactly once')
      assert.equal(staticGroups.at(-1).provider, null, 'the static fallback group is appended last')
      results.push({ label: CLIENT_LIVE_LABEL, ok: true })
    } catch (error) {
      results.push({ label: CLIENT_LIVE_LABEL, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  } catch (error) {
    results.push({
      label: CATALOG_PARITY_LABEL,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

// --- report -----------------------------------------------------------------

let failed = 0
for (const result of results) {
  if (result.ok) {
    process.stdout.write(`  ok    ${result.label}${result.skipped === true ? ' (skipped)' : ''}\n`)
  } else {
    failed += 1
    process.stdout.write(`  FAIL  ${result.label}\n        ${result.error}\n`)
  }
}
process.stdout.write(`\n${results.length - failed}/${results.length} checks passed\n`)
process.exit(failed === 0 ? 0 : 1)
