/**
 * Self-check for the out-of-tree bundle `dsh-compaction-tuner`.
 *
 * It is hermetic: no network, no server, no filesystem writes. Every check
 * runs against the plugin's own files plus the REAL `@deepseek-ai/schemastery`
 * resolved through `$DSH_HARNESS_CHECKOUT`, so a schema regression cannot hide
 * behind a stand-in. One regression check also imports the checkout's built
 * vendor Cordis/Loader libraries to exercise a real Loader (pre-activation
 * cleanup and FAILED-entry repair). If the schema library or those built
 * vendor files are unresolvable this file FAILS loudly instead of skipping: a
 * silent skip would green-light a broken settings surface or loader path.
 *
 * Run:
 *   DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node dsh-compaction-tuner/verify.mjs
 *
 * What it does NOT cover: the live mechanism against a booted Host (profile
 * patch writes, remount cleanliness, HMR) is the isolated end-to-end smoke, not
 * this file. Section 5 pins the `apply()` wiring that a live Settings save
 * depends on — the three trigger seams, the `ctx.fiber.config` read, disposal,
 * and the no-fiber fallback — because a regression there shipped once and only
 * the live run caught it.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import * as host from './index.js'

const here = dirname(fileURLToPath(import.meta.url))
/** Read one repo file of this bundle as UTF-8 text. */
const read = file => readFileSync(join(here, file), 'utf8')
/** Read one repo JSON file of this bundle. */
const readJson = file => JSON.parse(read(file))

let checks = 0
/** Check labels that threw, in order. */
const failures = []
/** Checks deliberately not run; must stay empty for this bundle. */
const skips = []

/**
 * Run one named check and report its outcome without aborting the rest.
 * @param {string} label - what is being checked.
 * @param {() => unknown} body - assertions to run.
 */
async function check(label, body) {
  const number = checks + 1
  checks = number
  try {
    await body()
    process.stdout.write(`ok ${number} - ${label}\n`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    failures.push({ label, message })
    process.stdout.write(`not ok ${number} - ${label}\n  ${message}\n`)
  }
}

/* ══ doubles ═══════════════════════════════════════════════════════════════ */

/**
 * Minimal React double: enough of `createElement`, `useId`, `useRef`,
 * `useState`, `useCallback`, and `useSyncExternalStore` to drive the settings
 * section as a tree of host elements. It deliberately does not paper over the
 * `this`-binding the real controller needs.
 * @returns the stub React object plus its mount and instrumentation helpers.
 */
function createReactStub() {
  let current = null
  let idSeed = 0
  const useSyncExternalStoreCalls = []

  const createElement = (type, props, ...children) => ({
    type,
    props: props ?? {},
    children: children.filter(child => child !== null && child !== undefined && child !== false && child !== true),
  })
  const slotOf = () => {
    const inst = current
    const slot = inst.hookIndex
    inst.hookIndex += 1
    return [inst, slot]
  }
  const sameDeps = (left, right) => left.length === right.length && left.every((value, index) => Object.is(value, right[index]))

  const useCallback = (fn, deps) => {
    const [inst, slot] = slotOf()
    const previous = inst.hooks[slot]
    if (previous !== undefined && Array.isArray(deps) && sameDeps(previous.deps, deps)) return previous.fn
    inst.hooks[slot] = { fn, deps }
    return fn
  }
  const useId = () => {
    const [inst, slot] = slotOf()
    if (inst.hooks[slot] === undefined) inst.hooks[slot] = `:r${++idSeed}:`
    return inst.hooks[slot]
  }
  const useRef = initial => {
    const [inst, slot] = slotOf()
    if (inst.hooks[slot] === undefined) inst.hooks[slot] = { current: initial }
    return inst.hooks[slot]
  }
  const useState = initial => {
    const [inst, slot] = slotOf()
    if (inst.hooks[slot] === undefined) inst.hooks[slot] = typeof initial === 'function' ? initial() : initial
    const setState = next => {
      const value = typeof next === 'function' ? next(inst.hooks[slot]) : next
      if (Object.is(value, inst.hooks[slot])) return
      inst.hooks[slot] = value
      render(inst)
    }
    return [inst.hooks[slot], setState]
  }
  const useSyncExternalStore = (subscribe, getSnapshot) => {
    const [inst, slot] = slotOf()
    inst.store = { subscribe, getSnapshot }
    useSyncExternalStoreCalls.push({ subscribe, getSnapshot })
    return getSnapshot()
  }
  const useEffect = (effect, deps) => {
    const [inst, slot] = slotOf()
    inst.effects.set(slot, { effect, deps })
  }

  const commit = inst => {
    const wanted = inst.store
    if (wanted === undefined) return
    if (inst.active !== undefined && inst.active.subscribe === wanted.subscribe) {
      inst.active.getSnapshot = wanted.getSnapshot
      return
    }
    if (inst.active !== undefined) inst.active.unsubscribe()
    const active = { subscribe: wanted.subscribe, getSnapshot: wanted.getSnapshot, unsubscribe: () => {} }
    const unsubscribe = wanted.subscribe(() => { render(inst) })
    active.unsubscribe = typeof unsubscribe === 'function' ? unsubscribe : () => {}
    inst.active = active
  }

  /**
   * Run each effect whose dependencies changed, cleaning up the previous run
   * first — real React's run-and-cleanup ordering, which the restart effect
   * relies on for its abort-on-unmount contract.
   */
  const commitEffects = inst => {
    for (const [slot, entry] of inst.effects) {
      const previous = inst.effectState.get(slot)
      const unchanged = previous !== undefined
        && Array.isArray(entry.deps) && Array.isArray(previous.deps)
        && sameDeps(previous.deps, entry.deps)
      if (unchanged) continue
      if (previous !== undefined && typeof previous.cleanup === 'function') previous.cleanup()
      const cleanup = entry.effect()
      inst.effectState.set(slot, { deps: entry.deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined })
    }
  }

  const render = inst => {
    inst.hookIndex = 0
    inst.effects = new Map()
    current = inst
    try {
      inst.tree = inst.component(inst.props)
    } finally {
      current = null
    }
    commit(inst)
    commitEffects(inst)
    return inst.tree
  }

  const mount = (component, props) => {
    const inst = {
      component,
      props,
      hooks: [],
      hookIndex: 0,
      tree: null,
      store: undefined,
      active: undefined,
      effects: new Map(),
      effectState: new Map(),
    }
    render(inst)
    inst.unmount = () => {
      for (const previous of inst.effectState.values()) {
        if (typeof previous.cleanup === 'function') previous.cleanup()
      }
      inst.effectState = new Map()
      if (inst.active !== undefined) {
        inst.active.unsubscribe()
        inst.active = undefined
      }
    }
    return inst
  }

  return {
    React: { createElement, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore },
    mount,
    useSyncExternalStoreCalls,
  }
}

/**
 * Config-form double whose methods are PROTOTYPE methods, exactly like the real
 * controller: a bare (unbound) reference throws, which is how the check below
 * proves the client wraps them.
 */
class BoundForm {
  constructor() {
    this.snapshot = undefined
    this.listeners = new Set()
    this.writes = []
    this.nextResult = true
  }

  /** Seed the snapshot and the result the next `mutate` resolves. */
  set(snapshot, nextResult = true) {
    this.snapshot = snapshot
    this.nextResult = nextResult
  }

  /** The controller's reference-stable snapshot reader. */
  getSnapshot() { return this.snapshot }

  /** The controller's subscriber; returns its own disposer. */
  subscribe(listener) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** The controller's atomic writer; records the call and resolves the seeded result. */
  mutate(ops, revision) {
    this.writes.push({ ops, revision })
    return Promise.resolve(this.nextResult)
  }

  /** Publish a new snapshot to the mounted component (the recovery read). */
  push(snapshot) {
    this.snapshot = snapshot
    for (const listener of [...this.listeners]) listener()
  }
}

/**
 * The `ctx.get('remote')` double. The real Remote service is a tracked proxy:
 * reading a nested namespace off it (`remote.models`) resolves the associated
 * service `'remote:models'` through the context, which throws unless the
 * plugin injected that exact key. Exposing a plain nested object here is what
 * let the missing `'remote:models'` inject pass the suite and ship the dead
 * model picker.
 * @returns the Remote namespace double, whose `.models` access throws.
 */
function remoteNamespaceDouble() {
  return {
    get models() {
      throw new Error('cannot get property "remote.models" without inject')
    },
  }
}

/**
 * Build a fake client root context with the services the client half injects.
 * @returns the context double plus its recording state.
 */
function fakeClientContext() {
  const state = {
    language: 'en',
    dictionaries: [],
    registered: [],
    effects: [],
    injections: [],
    formRequests: [],
    connection: undefined,
    remote: undefined,
    /** The associated `'remote:models'` service, seeded by `mountSection`. */
    remoteModels: undefined,
    /** Every service key `ctx.get()` was asked for, in call order. */
    serviceReads: [],
    catalogCalls: 0,
  }
  const form = new BoundForm()
  /** The context event bus, so a `connection/reset` seat can be driven. */
  const events = new Map()
  const ctx = {
    state,
    form,
    /** Service resolution, faithful to cordis: only exact keys resolve. */
    get(name) {
      state.serviceReads.push(name)
      if (name === 'connection') return state.connection
      if (name === 'remote') return state.remote
      if (name === 'remote:models') return state.remoteModels
      return undefined
    },
    on(event, listener) {
      const listeners = events.get(event) ?? new Set()
      listeners.add(listener)
      events.set(event, listeners)
      return () => { listeners.delete(listener) }
    },
    /** Emit one context event, exactly as the Connection service does on connect. */
    emit(event) {
      for (const listener of [...(events.get(event) ?? [])]) listener()
    },
    effect(callback, label) {
      state.effects.push(label)
      const disposer = callback()
      return () => { if (typeof disposer === 'function') disposer() }
    },
    locale: {
      register(ns, dictionary) {
        state.dictionaries.push({ ns, dictionary })
        return () => {}
      },
      bind(ns) {
        return key => {
          const entry = state.dictionaries.find(candidate => candidate.ns === ns)
          const table = entry?.dictionary?.[state.language] ?? {}
          return typeof table[key] === 'string' ? table[key] : `«missing:${ns}.${key}»`
        }
      },
    },
    slots: {
      inject(slot, callback) {
        state.injections.push(slot)
        callback()
      },
      register(options, component) {
        state.registered.push({ options, component })
        return () => {}
      },
    },
    configForms: {
      get(ns) {
        state.formRequests.push(ns)
        return form
      },
    },
  }
  return ctx
}

/* ── rendered-tree helpers ───────────────────────────────────────────────── */

/** Depth-first walk over a rendered element tree. */
function walk(node, visit) {
  if (node === null || node === undefined) return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (typeof node !== 'object') return
  visit(node)
  walk(node.children, visit)
}

/** Every node matching a predicate. */
function findAll(tree, predicate) {
  const found = []
  walk(tree, node => { if (predicate(node)) found.push(node) })
  return found
}

/** The direct string children of a node, joined. */
function directText(node) {
  return (node.children ?? []).filter(child => typeof child === 'string').join('')
}

/** Every string rendered anywhere in a tree. */
function renderedText(tree) {
  let text = ''
  walk(tree, node => { text += directText(node) })
  return text
}

/**
 * The nineteen owned keys in the order both halves render and write them. The
 * client `FIELDS` table cannot be imported (separate closure), so this is the
 * order the parity checks below assert the page renders.
 */
const TUNE_ORDER = [
  'thresholdRatio', 'headroomTokens', 'retainTail', 'retainRatio', 'retainTokens',
  'quoteRatio', 'quoteTokens', 'quoteBeforeSummary', 'includeFailedToolCalls',
  'summarizationProvider', 'summarizationModel', 'maxTokens', 'minSummaryTokens',
  'maxSummaryOmissions', 'summaryToolResultLimits', 'maxPressureFailures',
  'maxOverflowRetries', 'modelPolicies', 'auto',
]

/** Known obsolete upstream keys the schema keeps hidden for row cleanup. */
const OBSOLETE_TUNE_ORDER = ['retainAs', 'quotePosition', 'compactionRetries']

/**
 * The upstream `compaction-basic` code defaults, spelled out here so a change to
 * the host table cannot silently drift from `config.ts`.
 */
const UPSTREAM_DEFAULTS = {
  thresholdRatio: 0.9,
  headroomTokens: 32_768,
  retainTail: false,
  retainRatio: 0.16,
  retainTokens: undefined,
  quoteRatio: 0.16,
  quoteTokens: 32_768,
  quoteBeforeSummary: false,
  includeFailedToolCalls: false,
  summarizationProvider: '',
  summarizationModel: '',
  maxTokens: undefined,
  minSummaryTokens: undefined,
  maxSummaryOmissions: 3,
  summaryToolResultLimits: { thresholdChars: 2048, headChars: 1536, tailChars: 448 },
  maxPressureFailures: 3,
  maxOverflowRetries: 1,
  modelPolicies: [],
  auto: true,
}

/**
 * The upstream `maxTokens` fallback when NO `headroomTokens` is configured
 * (`config.ts:110`): a configured headroom wins over this value.
 */
const DEFAULT_SUMMARY_TOKENS = 65_536

/**
 * The historical install seed `cordis.patch.yml` used to commit. The mount patch
 * now seeds nothing, so this is a REGRESSION FIXTURE: profiles installed before
 * the seed was removed still store `0.5 / 0.15 / 2`, and those stored values must
 * keep being projected exactly as before.
 */
const LEGACY_SEED = { thresholdRatio: 0.5, retainRatio: 0.15 }

/**
 * One realistic RAW stored user layer: the legacy install seed the old mount
 * patch committed, and nothing else. A blank field in this layer means the
 * tuner has no override, so the client must not seed it from `value`.
 */
function storedValue(overrides = {}) {
  return {
    thresholdRatio: LEGACY_SEED.thresholdRatio,
    retainRatio: LEGACY_SEED.retainRatio,
    ...overrides,
  }
}

/** The schema-resolved `value` view (defaults plus the stored user layer). */
function resolvedSnapshotValue(user = {}) {
  return { ...UPSTREAM_DEFAULTS, ...user }
}

/** A ready snapshot with the given revision and RAW stored user layer. */
function readySnapshot(revision, user = storedValue()) {
  return { status: 'ready', value: resolvedSnapshotValue(user), base: {}, user, revision, writable: true }
}

/** Await the microtask queue plus the next macrotask, so a `mutate()` settles. */
const flush = () => new Promise(resolve => { setImmediate(resolve) })

/** The rendered top-level field label for one owned key. */
function fieldLabelOf(ui, key) {
  return findAll(ui.tree(), node => node.type === 'label'
    && node.props?.className === 'dct-field-label'
    && directText(node) === enCopy(`field.${key}.label`))[0]
}

/** The rendered control for one owned key (undefined for the composite field). */
function controlOf(ui, key) {
  const label = fieldLabelOf(ui, key)
  if (label === undefined) return undefined
  return findAll(ui.tree(), node => (node.type === 'input' || node.type === 'textarea')
    && node.props.id === label.props.htmlFor)[0]
}

/** One id inside the per-model editor, derived from the field label's `for`. */
function perModelId(ui, suffix) {
  const label = fieldLabelOf(ui, 'modelPolicies')
  if (label === undefined) throw new Error('the modelPolicies field label is not rendered')
  return `${label.props.htmlFor}-${suffix}`
}

/** The composite per-model editor node. */
function perModelEditor(ui) {
  return findAll(ui.tree(), node => node.props?.className === 'dct-permodel')[0]
}

/** One rendered override card, in draft order. */
function perModelEntries(ui) {
  return findAll(ui.tree(), node => node.props?.className === 'dct-permodel-entry')
}

/** The provider or model `<select>` inside the per-model picker. */
function perModelSelect(ui, which) {
  const id = perModelId(ui, which)
  return findAll(ui.tree(), node => node.type === 'select' && node.props.id === id)[0]
}

/** The labelled policy box of one override card. */
function perModelBox(ui, index, key) {
  const id = `${perModelId(ui, String(index))}-${key}`
  return findAll(ui.tree(), node => node.type === 'input' && node.props.id === id)[0]
}

/** One of the three summary-tool-result sub-boxes of one override card. */
function perModelLimitBox(ui, index, key) {
  const id = `${perModelId(ui, String(index))}-summaryToolResultLimits-${key}`
  return findAll(ui.tree(), node => node.type === 'input' && node.props.id === id)[0]
}

/** One of the three top-level summary-tool-result sub-boxes. */
function summaryLimitBox(ui, key) {
  const label = fieldLabelOf(ui, 'summaryToolResultLimits')
  if (label === undefined) throw new Error('the summaryToolResultLimits field label is not rendered')
  const id = `${label.props.htmlFor}-${key}`
  return findAll(ui.tree(), node => node.type === 'input' && node.props.id === id)[0]
}

/** Type text into one top-level summary-tool-result sub-box. */
function setSummaryLimit(ui, key, text) {
  const box = summaryLimitBox(ui, key)
  if (box === undefined) throw new Error(`no rendered summary limit box for "${key}"`)
  box.props.onChange({ target: { value: text } })
}

/** The Add-override button. */
function perModelAdd(ui) {
  return findAll(ui.tree(), node => node.type === 'button' && directText(node) === enCopy('perModel.add'))[0]
}

/** The Reset-to-system-defaults action. */
function resetButton(ui) {
  return findAll(ui.tree(), node => node.type === 'button' && directText(node) === enCopy('action.resetDefaults'))[0]
}

/** The remove action of one override card, in draft order. */
function perModelRemove(ui, index) {
  return findAll(ui.tree(), node => node.type === 'button' && directText(node) === enCopy('perModel.remove'))[index]
}

/** The top-level boolean clear action for one field. */
function clearButtonOf(ui, key) {
  return findAll(ui.tree(), node => node.type === 'button'
    && typeof node.props?.className === 'string'
    && node.props.className.includes('dct-clear')
    && node.props['data-field'] === key)[0]
}

/** One per-model boolean clear action of an override card. */
function perModelClear(ui, index, key) {
  const card = perModelEntries(ui)[index]
  if (card === undefined) return undefined
  return findAll(card, node => node.type === 'button'
    && typeof node.props?.className === 'string'
    && node.props.className.includes('dct-clear')
    && node.props['data-policy-key'] === key)[0]
}

/** Type text into one policy box of one override card. */
function setPolicyBox(ui, index, key, text) {
  const box = perModelBox(ui, index, key)
  if (box === undefined) throw new Error(`no rendered per-model box for entry ${String(index)} key "${key}"`)
  if (box.props.type === 'checkbox') box.props.onChange({ target: { checked: text === 'true' } })
  else box.props.onChange({ target: { value: text } })
}

/** Type text into one per-model summary-tool-result sub-box. */
function setPolicyLimitBox(ui, index, key, text) {
  const box = perModelLimitBox(ui, index, key)
  if (box === undefined) throw new Error(`no rendered per-model limit box for entry ${String(index)} key "${key}"`)
  box.props.onChange({ target: { value: text } })
}

/** Type text into one field by key; a checkbox takes `'true'`/`'false'`. */
function setField(ui, key, text) {
  const control = controlOf(ui, key)
  if (control === undefined) throw new Error(`no rendered control for "${key}"`)
  if (control.props.type === 'checkbox') control.props.onChange({ target: { checked: text === 'true' } })
  else control.props.onChange({ target: { value: text } })
}

/** Click the Save action and let its promise settle. */
async function clickSave(ui) {
  ui.saveButton().props.onClick()
  await flush()
}

/* ══ fixture load ══════════════════════════════════════════════════════════ */

const manifest = readJson('package.json')
const patch = read('cordis.patch.yml')
const clientSource = read('client.js')

const react = createReactStub()
let captured
const requested = []
/**
 * The page's `window` double. Everything the client reads at call time stays
 * mutable per mount, and the timer seats forward to `globalThis` so the fake
 * clock the retry checks install also governs the page's own polls.
 */
const clientWindow = {
  __ModuleLoader__: { load: options => { captured = options } },
  AbortController,
  URL: globalThis.URL,
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: id => globalThis.clearTimeout(id),
  fetch: () => Promise.resolve({ ok: true }),
  location: { href: 'http://127.0.0.1:3080/', reload: () => { clientWindow.__reloads += 1 } },
  __reloads: 0,
}
// `Date` is handed in as the HOST's Date, so the virtual clock the recovery
// checks install also governs the budget arithmetic inside the vm realm.
const clientVm = createContext({ window: clientWindow, console, Date: globalThis.Date })
runInContext(clientSource, clientVm, { filename: 'client.js' })
const clientContext = fakeClientContext()
const clientPlugin = captured.factory(specifier => {
  requested.push(specifier)
  if (specifier === 'react') return react.React
  throw new Error(`client.js requested "${specifier}", which is not in the baseline module table`)
})
clientPlugin.apply(clientContext)

/** One entry of the registered English copy table. */
const enCopy = key => clientContext.state.dictionaries[0].dictionary.en[key]

/** Locate a button by its visible copy, so the restart action cannot shadow Save. */
const buttonWithText = (tree, keys) => findAll(
  tree,
  node => node.type === 'button' && keys.some(key => directText(node) === enCopy(key)),
)[0]

/**
 * The provider-grouped catalog the injected Remote double answers with. The
 * picker must render only these ids: no provider or model may be hardcoded.
 */
const CATALOG_GROUPS = [
  { id: 'openai', name: 'OpenAI', models: [{ id: 'gpt-5', name: 'GPT-5' }, { id: 'gpt-5-mini', name: 'GPT-5 mini' }] },
  { id: 'anthropic', name: 'Anthropic', models: [{ id: 'claude-sonnet-4', name: 'Claude Sonnet 4' }] },
]

/** The default `catalog()` reply: a ready catalog with two providers. */
const CATALOG_OK = () => Promise.resolve({ ok: true, value: { groups: CATALOG_GROUPS } })

/**
 * Mount a fresh copy of the section against a fresh form double.
 * @param snapshot - the config-form snapshot to serve.
 * @param options - `nextResult` seeds what `mutate` resolves; `call` is the raw
 *   `/backend-restart` RPC implementation; `fetch` is the document-root probe;
 *   `catalog` is the injected `models.catalog()` implementation;
 *   `remoteUnavailable` omits the Remote service and its dotted namespace.
 * @returns the mounted double plus its recorders and drivers.
 */
function mountSection(snapshot, { nextResult = true, call, fetch: fetchImpl, catalog, remoteUnavailable = false } = {}) {
  const calls = []
  const impl = call ?? ((channel, endpoint) => Promise.resolve(
    endpoint === 'status' ? { ok: true, value: { restartable: true } } : { ok: true },
  ))
  let fetchCalls = 0
  clientWindow.__reloads = 0
  clientWindow.fetch = (...args) => {
    fetchCalls += 1
    return (fetchImpl ?? (() => Promise.resolve({ ok: true })))(...args)
  }
  const ctx = fakeClientContext()
  ctx.form.set(snapshot, nextResult)
  ctx.state.connection = {
    rpc: {
      call: (channel, endpoint, payload, signal) => {
        calls.push({ channel, endpoint, payload, signal })
        return impl(channel, endpoint, payload, signal)
      },
    },
  }
  // Real cordis semantics: `remote:models` is an associated service resolved
  // through the context, so only `ctx.get('remote:models')` reaches it; the
  // injected `remote` object's own `.models` access throws. The namespace is
  // seeded under the associated key, never as a nested property of the double.
  if (!remoteUnavailable) {
    ctx.state.remote = remoteNamespaceDouble()
    ctx.state.remoteModels = {
      catalog: () => {
        ctx.state.catalogCalls += 1
        return (catalog ?? CATALOG_OK)()
      },
    }
  }
  clientPlugin.apply(ctx)
  const registration = ctx.state.registered[0]
  const face = registration.options.inject()
  const start = react.useSyncExternalStoreCalls.length
  // The bundle config cell receives `{ view: 'page' }` and the injected face;
  // it is keyed by the package name, so no subject gate applies.
  const inst = react.mount(registration.component, { close: () => {}, view: 'page', ...face })
  return {
    ctx,
    form: ctx.form,
    registration,
    inst,
    tree: () => inst.tree,
    settle: drain,
    unmount: () => inst.unmount(),
    calls: () => calls,
    fetchCalls: () => fetchCalls,
    reloads: () => clientWindow.__reloads,
    /** Every service key the plugin asked the context for, in call order. */
    serviceReads: () => ctx.state.serviceReads,
    saveButton: () => buttonWithText(inst.tree, ['action.save', 'action.saving']),
    restartButton: () => buttonWithText(inst.tree, ['restart.action', 'restart.restarting']),
    cancelButton: () => buttonWithText(inst.tree, ['restart.cancel']),
    confirmButton: () => buttonWithText(inst.tree, ['restart.confirmAction']),
    reloadButton: () => buttonWithText(inst.tree, ['restart.reload']),
    controls: () => findAll(inst.tree, node => node.type === 'input' || node.type === 'textarea'),
    alerts: () => findAll(inst.tree, node => node.props?.role === 'alert'),
    subscribeCalls: () => react.useSyncExternalStoreCalls.slice(start),
  }
}

/* ══ 1. manifest ═══════════════════════════════════════════════════════════ */

await check('the manifest declares the frozen identity, bundle patch, engines, and web client', () => {
  assert.equal(manifest.name, 'dsh-compaction-tuner', `package name drifted to ${String(manifest.name)}`)
  assert.equal(manifest.version, '0.4.1-alpha.1', `version drifted to ${String(manifest.version)}`)
  assert.equal(manifest.engines?.dsh, '^0.4.1-alpha.1', `engines.dsh drifted to ${String(manifest.engines?.dsh)}`)
  assert.equal(manifest.private, false, 'the package must be publicly publishable')
  assert.equal(manifest.type, 'module', `type drifted to ${String(manifest.type)}`)
  assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml', `dsh.bundle.patch drifted to ${String(manifest.dsh?.bundle?.patch)}`)
  assert.equal(manifest.dsh?.client?.platform, 'web', `dsh.client.platform drifted to ${String(manifest.dsh?.client?.platform)}`)
  for (const dependency of ['@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-ui-settings', '@deepseek-ai/dsh-client-connection']) {
    assert.ok(manifest.dsh.client.inject.includes(dependency), `dsh.client.inject is missing ${dependency}`)
  }
  assert.equal(manifest.scripts?.verify, 'node verify.mjs', `scripts.verify drifted to ${String(manifest.scripts?.verify)}`)
  assert.equal(manifest.dependencies, undefined, 'the plugin must ship no dependencies: an install step could reach the network')
})

await check('every export subpath the packaging contract needs is present', () => {
  for (const subpath of ['.', './client', './locale/*.json']) {
    assert.ok(manifest.exports?.[subpath] !== undefined, `exports is missing "${subpath}"`)
  }
})

await check('every non-glob entry of "files" exists on disk', () => {
  const missing = manifest.files.filter(entry => !entry.includes('*') && !existsSync(join(here, entry)))
  assert.deepEqual(missing, [], `these "files" entries do not exist: ${missing.join(', ')}`)
})

await check('both locale files carry the display metadata of a shipped dictionary', () => {
  for (const file of ['locale/en.json', 'locale/zh.json']) {
    const locale = readJson(file)
    assert.equal(typeof locale.meta?.title, 'string', `${file} has no meta.title`)
    assert.ok((locale.meta?.title ?? '').length > 0, `${file} meta.title is empty`)
    assert.equal(typeof locale.meta?.description, 'string', `${file} has no meta.description`)
    assert.ok((locale.meta?.description ?? '').length > 0, `${file} meta.description is empty`)
  }
})

await check('both locale files declare a detail document that exists', () => {
  for (const file of ['locale/en.json', 'locale/zh.json']) {
    const detail = readJson(file).meta?.detail
    assert.equal(typeof detail, 'string', `${file} has no meta.detail`)
    assert.ok(existsSync(join(here, detail)), `${file} names ${detail}, which does not exist`)
  }
})

/* ══ 2. drift guard across the halves ══════════════════════════════════════ */

const patchRow = /- insert:\s*\n\s*-\s*id:\s*([^\s]+)\s*\n\s*name:\s*'([^']+)'/.exec(patch)

await check('the bundle patch mounts exactly one row with the frozen entry id and bare package name', () => {
  assert.ok(patchRow !== null, 'cordis.patch.yml does not match the frozen insert-row shape')
  assert.equal(patchRow[1], 'compaction-tuner', `the loader entry id drifted to ${patchRow[1]}`)
  assert.equal(patchRow[2], manifest.name, `the loader row name ${patchRow[2]} is not the bare package name ${manifest.name}`)
  assert.equal((patch.match(/- insert:/g) ?? []).length, 1, 'the patch must insert exactly one row')
  assert.equal((patch.match(/- id:/g) ?? []).length, 1, 'the patch must declare exactly one row id')
})

await check('the mount patch seeds NO option, so a fresh install applies no override', () => {
  // The patch inserts a bare row and no `config`: every tuner field starts
  // blank, so the first pass removes any of the nineteen managed keys a preset
  // child declares and upstream compaction-basic resolves its own defaults.
  // Nothing is materialized into a child until the user edits a value.
  for (const key of TUNE_ORDER) {
    assert.doesNotMatch(
      patch,
      new RegExp(`^\\s+${key}:`, 'm'),
      `the mount patch seeds ${key}, which would make an install choice reach every preset`,
    )
  }
  assert.doesNotMatch(patch, /^\s+config:\s*$/m, 'the mounted row must not carry a config block')
  assert.ok(!/commits\s+thresholdRatio|standard\.patch\.yml currently commits/i.test(patch), 'the false provenance comment is still in the mount patch')
})

await check('the client module id is the exact package name', () => {
  const textual = /__ModuleLoader__\.load\(\{\s*id:\s*'([^']+)'/.exec(clientSource)
  assert.ok(textual !== null, 'client.js does not call window.__ModuleLoader__.load({ id: ... })')
  assert.equal(textual[1], manifest.name, `the client module id ${textual[1]} drifted from the package name`)
  assert.equal(captured?.id, manifest.name, 'the evaluated __ModuleLoader__.load id drifted from the package name')
})

await check('the client artifact requests only react from the baseline module table', () => {
  const requires = [...clientSource.matchAll(/require\(\s*'([^']+)'\s*\)/g)].map(match => match[1])
  assert.deepEqual([...new Set(requires)], ['react'], `client.js require() calls drifted: ${JSON.stringify(requires)}`)
  assert.ok(!/@deepseek-ai\//.test(clientSource), 'client.js references a baseline external (@deepseek-ai/...) that the module table would refuse')
  assert.deepEqual(requested, ['react'], `the evaluated factory requested ${JSON.stringify(requested)}`)
})

await check('the host half has no default export and exposes the frozen named surface', () => {
  assert.equal('default' in host, false, 'index.js must not have a default export')
  for (const name of [
    'name', 'inject', 'Config', 'schemaLibrary', 'DEFAULT_TUNE', 'TUNE_KEYS', 'TUNE_OPTIONS', 'APPLY_BACKOFF',
    'COMPACTION_PLUGIN', 'volatileValue', 'rawTune', 'liveTune', 'projectedTune', 'tuneProblem',
    'tunedChildConfig', 'applyToEntry', 'apply', 'OBSOLETE_TUNE_KEYS', 'staleRowOps',
  ]) {
    assert.ok(name in host, `index.js is missing the export "${name}"`)
  }
  assert.equal(host.name, 'compaction-tuner', `index.js exported name drifted to ${String(host.name)}`)
  assert.deepEqual([...host.inject], ['loader'], `index.js inject drifted to ${JSON.stringify(host.inject)}`)
  assert.equal(host.COMPACTION_PLUGIN, '@deepseek-ai/dsh-compaction-basic', 'COMPACTION_PLUGIN drifted')
})

await check('DEFAULT_TUNE is exactly the nineteen upstream code defaults', () => {
  assert.deepEqual([...host.TUNE_KEYS], TUNE_ORDER, `TUNE_KEYS drifted: ${JSON.stringify([...host.TUNE_KEYS])}`)
  assert.equal(Object.isFrozen(host.DEFAULT_TUNE), true, 'DEFAULT_TUNE must stay frozen')
  assert.deepEqual(
    Object.keys(host.DEFAULT_TUNE).sort(),
    [...TUNE_ORDER].sort(),
    `DEFAULT_TUNE does not carry exactly the owned keys: ${JSON.stringify(Object.keys(host.DEFAULT_TUNE))}`,
  )
  for (const key of TUNE_ORDER) {
    assert.deepEqual(
      host.DEFAULT_TUNE[key],
      UPSTREAM_DEFAULTS[key],
      `DEFAULT_TUNE.${key} drifted: ${JSON.stringify(host.DEFAULT_TUNE[key])} vs upstream ${JSON.stringify(UPSTREAM_DEFAULTS[key])}`,
    )
  }
})

await check('TUNE_OPTIONS states a default text and an allowed range for every key', () => {
  assert.deepEqual(host.TUNE_OPTIONS.map(option => option.key), TUNE_ORDER, 'TUNE_OPTIONS is not one entry per owned key, in order')
  for (const option of host.TUNE_OPTIONS) {
    assert.ok(['ratio', 'nonNegativeInteger', 'positiveInteger', 'string', 'boolean', 'modelPolicies', 'toolResultLimits'].includes(option.kind), `${option.key} has the unknown kind ${String(option.kind)}`)
    assert.ok(typeof option.defaultText === 'string' && option.defaultText.length > 0, `${option.key} has no defaultText`)
    assert.ok(typeof option.range === 'string' && option.range.length > 0, `${option.key} has no range text`)
    assert.ok(option.range.includes('>=') || option.range.includes('(0, 1]') || option.range.includes('true or false') || option.range.includes('string') || option.range.includes('array') || option.range.includes('object'), `${option.key} range text advertises nothing: ${option.range}`)
    assert.deepEqual(option.default, UPSTREAM_DEFAULTS[option.key], `${option.key} default drifted from upstream`)
  }
})

await check('the config cell key, settings namespace, locale NS, and both halves agree', () => {
  const options = clientContext.state.registered[0]?.options
  assert.equal(host.name, patchRow[1], `index.js name ${host.name} and the loader entry id ${patchRow[1]} disagree`)
  assert.equal(options?.name, 'plugins.bundle.config', `the client slot name drifted to ${String(options?.name)}`)
  assert.equal(options?.key, manifest.name, `the config cell key drifted to ${String(options?.key)}`)
  assert.equal(options?.locale, 'compaction-tuner', `the client locale NS drifted to ${String(options?.locale)}`)
  assert.equal(clientContext.state.dictionaries[0]?.ns, 'compaction-tuner', `the client dictionary NS drifted to ${String(clientContext.state.dictionaries[0]?.ns)}`)
  assert.equal(options?.locale, patchRow[1], 'the locale NS and the loader entry id disagree')
})

/* ══ 2b. docs, and the volatile-array seam the page depends on ════════════ */

await check('README and CONTRACT document all nineteen options and the code defaults', () => {
  const readme = read('README.md')
  const contract = read('CONTRACT.md')
  for (const option of host.TUNE_OPTIONS) {
    assert.ok(readme.includes(`\`${option.key}\``), `README does not name the option ${option.key}`)
    assert.ok(contract.includes(`\`${option.key}\``), `CONTRACT does not name the option ${option.key}`)
  }
  for (const [file, text] of [['README.md', readme], ['CONTRACT.md', contract]]) {
    assert.ok(/code default/i.test(text), `${file} does not distinguish the upstream code default`)
    // The seedless behaviour must be stated, and no doc may claim the install
    // seeds 0.5 / 0.15 / 2 again (the legacy value may only appear as a stored
    // value kept for existing profiles).
    assert.ok(/seeds?\s+\*{0,2}nothing/i.test(text), `${file} does not state that the install seeds nothing`)
    assert.doesNotMatch(text, /seeds\s+`?0\.5/i, `${file} claims the install seeds 0.5 / 0.15 / 2`)
    assert.doesNotMatch(text, /install'?s seed/i, `${file} still describes an install-time seed`)
    // The disproved provenance claim must be gone: no shipped preset patch
    // commits any compaction option (only snapshot fixtures set them).
    assert.ok(!/standard\.patch\.yml[^\n]{0,80}commits/i.test(text), `${file} still claims a preset patch commits the seed`)
  }
})

await check('the volatile modelPolicies array survives volatileForm (the settings-page projection)', () => {
  // Faithful copy of `volatileForm()`/`plainSchema()`
  // (packages/settings/settings/src/schema.ts:18-47), the seam that decides
  // whether a Config field reaches a settings page at all. The check exists
  // because "an array of objects cannot be tuned through a volatile form" was a
  // live objection: a volatile ARRAY field short-circuits before any type check.
  const z = host.schemaLibrary
  const plainSchema = schema => {
    const result = new z(schema.toJSON())
    const walk = node => {
      delete node.meta.volatile
      for (const child of Object.values(node.dict ?? {})) walk(child)
      if (node.inner) walk(node.inner)
      for (const child of node.list ?? []) walk(child)
    }
    walk(result)
    return result
  }
  const volatileForm = schema => {
    if (schema.meta.volatile) return plainSchema(schema)
    if (schema.type === 'object') {
      const dict = Object.fromEntries(Object.entries(schema.dict ?? {}).flatMap(([key, child]) => {
        const field = volatileForm(child)
        return field === undefined ? [] : [[key, field]]
      }))
      return Object.keys(dict).length === 0 ? undefined : z.object(dict)
    }
    return undefined
  }
  const form = volatileForm(host.Config)
  assert.ok(form !== undefined, 'volatileForm(Config) is undefined: the settings form would disappear')
  assert.deepEqual(
    Object.keys(form.dict).sort(),
    [...TUNE_ORDER, ...OBSOLETE_TUNE_ORDER].sort(),
    `the settings form options drifted: ${JSON.stringify(Object.keys(form.dict))}`,
  )
  assert.equal(form.dict.modelPolicies.type, 'array', 'modelPolicies must project into the form as an array field')
  assert.equal(host.Config.dict.modelPolicies.meta.volatile, true, 'the modelPolicies array must be volatile: equalExceptVolatile short-circuits on that flag before any type check (vendor/loader/src/config/diff.ts:18)')
  // `settings.write()` refuses any op path that is not volatile
  // (packages/settings/settings/src/index.ts:387-389), so the same seam decides
  // whether a one-op modelPolicies write is accepted. Faithful copy of
  // isVolatilePath() from that package's schema.ts.
  const isVolatilePath = (schema, path) => {
    if (schema.meta.volatile) return true
    const [key, ...rest] = path
    const child = key === undefined ? undefined : schema.dict?.[key]
    return child !== undefined && isVolatilePath(child, rest)
  }
  for (const key of TUNE_ORDER) {
    assert.equal(isVolatilePath(host.Config, [key]), true, `a settings write to ${key} would be refused as non-volatile`)
  }
  for (const key of OBSOLETE_TUNE_ORDER) {
    assert.equal(isVolatilePath(host.Config, [key]), true, `a settings write to obsolete ${key} would be refused as non-volatile, blocking row cleanup`)
    assert.equal(form.dict[key].meta.hidden, true, `the settings form must keep obsolete ${key} hidden`)
  }
  assert.equal(isVolatilePath(host.Config, ['modelPolicies', '0', 'provider']), true, 'a nested array path must also resolve through the volatile array node')
})

/* ══ 2b. docs: citations, tables, and the install-change section ══════════ */

/**
 * Markdown table rows whose header line contains `headerNeedle`, keyed by the
 * header cell text.
 * @param markdown - the document.
 * @param headerNeedle - a substring of the target table's header row.
 * @returns the header cells plus one object per body row.
 */
function markdownTable(markdown, headerNeedle) {
  const lines = markdown.split('\n')
  // The prose above a table also names its columns, so the header is the first
  // PIPE-LEADING line that carries the needle.
  const start = lines.findIndex(line => line.trim().startsWith('|') && line.includes(headerNeedle))
  assert.ok(start >= 0, `no markdown table whose header contains "${headerNeedle}"`)
  const header = lines[start].split('|').map(cell => cell.trim()).filter(cell => cell.length > 0)
  const rows = []
  for (let index = start + 2; index < lines.length && lines[index].trim().startsWith('|'); index += 1) {
    const cells = lines[index].split('|').map(cell => cell.trim()).slice(1, -1)
    const row = {}
    header.forEach((name, position) => { row[name] = cells[position] ?? '' })
    rows.push(row)
  }
  return { header, rows }
}

/** Strip markdown emphasis so a cell can be compared against plain metadata text. */
function plainCell(text) {
  return text.replace(/[*`]/g, '').replace(/\s+/g, ' ').trim()
}

/**
 * Boundary-aware containment: `0.8` must not match inside `0.85`, and a symbol
 * must not match inside a longer identifier. Non-word edges (brackets, quotes,
 * spaces) fall back to a plain substring test.
 * @param text - the haystack.
 * @param needle - the literal to find.
 * @returns whether `needle` occurs as a whole token.
 */
function containsToken(text, needle) {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // A leading/trailing dot is deliberately NOT a boundary: `config.maxTokens`
  // legitimately contains the member name `maxTokens`, and `window.__load`
  // contains `__load`. Digit/word adjacency is what must not be crossed, so
  // `0.8` still cannot match inside `0.85` or `10.8`.
  const left = /^[A-Za-z0-9_]/.test(needle) ? '(?<![A-Za-z0-9_])' : ''
  const right = /[A-Za-z0-9_]$/.test(needle) ? '(?![A-Za-z0-9_])' : ''
  return new RegExp(left + escaped + right).test(text)
}

/**
 * Every `file:line` citation target the docs may use, resolved explicitly. A
 * bare basename is a doc shorthand and is pinned here, so a new target fails
 * loudly instead of silently resolving to the wrong file. Paths with a `/` are
 * checkout-relative, except the sibling bundle under this workspace.
 */
function citationTarget(target) {
  const checkout = process.env.DSH_HARNESS_CHECKOUT ?? ''
  const local = {
    'index.js': join(here, 'index.js'),
    'client.js': join(here, 'client.js'),
    'verify.mjs': join(here, 'verify.mjs'),
    'cordis.patch.yml': join(here, 'cordis.patch.yml'),
    'README.md': join(here, 'README.md'),
    'CONTRACT.md': join(here, 'CONTRACT.md'),
    'package.json': join(here, 'package.json'),
    'dsh-backend-restart/CONTRACT.md': join(here, '..', 'dsh-backend-restart', 'CONTRACT.md'),
    // Doc shorthands: a bare basename always means the compaction-basic source.
    'config.ts': join(checkout, 'packages/compaction/compaction-basic/src/config.ts'),
    'index.ts': join(checkout, 'packages/compaction/compaction-basic/src/index.ts'),
    'standard.patch.yml': join(checkout, 'packages/bundle/web-app/presets/standard.patch.yml'),
  }
  if (local[target] !== undefined) return local[target]
  if (target.includes('/')) return join(checkout, target)
  return undefined
}

/** A source line that is only a comment cannot vouch for a symbol. */
function isCommentLine(line) {
  const trimmed = line.trim()
  return trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*')
    || trimmed.startsWith('#') || trimmed.startsWith('<!--') || trimmed.startsWith('-->')
}

await check('every code citation in the docs points at the symbol it names', () => {
  const checkout = process.env.DSH_HARNESS_CHECKOUT
  assert.ok(checkout, 'DSH_HARNESS_CHECKOUT is unset: the checkout citations cannot be resolved')
  let citations = 0
  for (const doc of ['README.md', 'CONTRACT.md']) {
    const text = read(doc)
    // `file:12`, `file:12-14` and `file:12,14,105` are all citations; the anchor
    // is the backticked span that ends immediately before the citation.
    for (const match of text.matchAll(/`([^`\n]+?):(\d+(?:,\d+)*)(?:-(\d+))?`/g)) {
      citations += 1
      const [, target, firstText, lastText] = match
      const lines = firstText.split(',').map(Number)
      const first = lines[0]
      const last = lastText === undefined ? lines[lines.length - 1] : Number(lastText)
      const before = text.slice(Math.max(0, match.index - 400), match.index)
      const close = before.lastIndexOf('`')
      const open = close === -1 ? -1 : before.lastIndexOf('`', close - 1)
      assert.ok(open !== -1 && close > open, `${doc}:${match[0]} has no backticked symbol anchor before it`)
      const anchor = before.slice(open + 1, close)
      assert.ok(!/:[0-9]/.test(anchor) || !anchor.includes('/'), `${doc}:${match[0]} is anchored to another citation, not a symbol (${anchor})`)
      const needle = anchor.replace(/\(\)$/, '').trim()
      assert.ok(
        needle.length >= 2 && needle.length <= 90 && !needle.includes('\n'),
        `${doc}:${match[0]} is anchored to "${anchor}", which is not a single symbol`,
      )
      const path = citationTarget(target)
      assert.ok(path !== undefined, `${doc}:${match[0]} uses the unregistered citation target "${target}"; register it in citationTarget()`)
      assert.ok(existsSync(path), `${doc}:${match[0]} resolves to ${path}, which does not exist`)
      const fileLines = readFileSync(path, 'utf8').split('\n')
      assert.ok(first >= 1 && last <= fileLines.length, `${doc}:${match[0]} is outside ${target} (${fileLines.length} lines)`)
      const body = fileLines.slice(first - 1, last).filter(line => line.trim() !== '' && !isCommentLine(line)).join('\n')
      assert.ok(
        containsToken(body, needle),
        `${doc}:${match[0]} does not contain the anchor symbol "${needle}" on a non-comment line (checked ${target} lines ${first}-${last})`,
      )
    }
  }
  assert.ok(citations >= 100, `expected the full citation set across both docs, found ${citations}`)
})

await check('the README and CONTRACT option tables carry the host defaults and ranges', () => {
  const tables = [
    ['README.md', markdownTable(read('README.md'), 'Code default'), 'Code default', 'Accepts'],
    ['CONTRACT.md', markdownTable(read('CONTRACT.md'), 'Code default'), 'Code default', 'Range (enforced by)'],
  ]
  for (const [file, table, defaultColumn, rangeColumn] of tables) {
    assert.ok(table.rows.length >= host.TUNE_OPTIONS.length, `${file}: only ${table.rows.length} option rows`)
    for (const option of host.TUNE_OPTIONS) {
      const keyColumn = Object.keys(table.header)[0]
      const row = table.rows.find(candidate => plainCell(candidate[table.header[0]] ?? '') === option.key)
      assert.ok(row !== undefined, `${file} has no option-table row for ${option.key} (looked for a row whose first cell is the key; columns ${String(keyColumn)})`)
      const defaultCell = plainCell(row[defaultColumn] ?? '')
      assert.ok(
        containsToken(defaultCell, option.defaultText),
        `${file} default cell for ${option.key} does not carry the host defaultText "${option.defaultText}" as a whole value: ${defaultCell}`,
      )
      const rangeCell = plainCell(row[rangeColumn] ?? '')
      if (option.kind === 'modelPolicies') {
        assert.ok(/array/i.test(rangeCell), `${file} range cell for ${option.key} is not an array range: ${rangeCell}`)
      } else if (option.kind === 'toolResultLimits') {
        assert.ok(/object/i.test(rangeCell), `${file} range cell for ${option.key} is not an object range: ${rangeCell}`)
      } else {
        const coreRange = plainCell(option.range.split(';')[0].replace(/\s*\(.*\)$/, ''))
        assert.ok(
          containsToken(rangeCell, coreRange),
          `${file} range cell for ${option.key} does not carry "${coreRange}": ${rangeCell}`,
        )
      }
      // A row that names a number the host does not use is the failure mode this
      // check exists for: the row must not contradict the metadata.
      for (const number of option.range.match(/\d+(?:\.\d+)?/g) ?? []) {
        assert.ok(
          containsToken(rangeCell, number) || containsToken(defaultCell, number),
          `${file} row for ${option.key} never mentions the host range number ${number} as a whole value: ${rangeCell}`,
        )
      }
    }
  }
})

await check('the install behaviour change section names every always-projected key', () => {
  const readme = read('README.md')
  const contract = read('CONTRACT.md')
  assert.ok(readme.includes('Install behaviour change'), 'README has no "Install behaviour change" section')
  assert.ok(contract.includes('Install behaviour change'), 'CONTRACT has no "Install behaviour change" section')
  const readmeStart = readme.indexOf('## Install behaviour change')
  const readmeEnd = readme.indexOf('\n## ', readmeStart + 1)
  const contractStart = contract.indexOf('### Install behaviour change')
  const contractEnd = contract.indexOf('\n### ', contractStart + 1)
  for (const [file, section] of [
    ['README.md', readme.slice(readmeStart, readmeEnd === -1 ? undefined : readmeEnd)],
    ['CONTRACT.md', contract.slice(contractStart, contractEnd === -1 ? undefined : contractEnd)],
  ]) {
    assert.ok(section.length > 0, `${file}: no install-behaviour section`)
    for (const key of host.TUNE_KEYS) {
      if (key === 'modelPolicies') continue
      assert.ok(section.includes(key), `${file}: the install-behaviour section does not name the projected key ${key}`)
    }
    assert.ok(section.includes('modelPolicies'), `${file}: the install-behaviour section does not state the modelPolicies exception`)
  }
})

await check('no shipped doc or comment cites the removed TODO.md', () => {
  // The needle is built at runtime so this suite's own diagnostic text cannot
  // satisfy it; verify.mjs is excluded because it is the check, not a citation.
  const needle = 'TODO' + '.md'
  for (const file of ['README.md', 'CONTRACT.md', 'client.js', 'index.js', 'locale/en.json', 'locale/zh.json', 'cordis.patch.yml']) {
    assert.ok(!read(file).includes(needle), `${file} still cites ${needle}, which does not exist in this repository`)
  }
})

/* ══ 3. host half against the REAL schemastery ═════════════════════════════ */

await check('the real schemastery resolves through $DSH_HARNESS_CHECKOUT (never skipped silently)', () => {
  assert.ok(process.env.DSH_HARNESS_CHECKOUT, 'DSH_HARNESS_CHECKOUT is unset; run: DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node dsh-compaction-tuner/verify.mjs')
  assert.ok(host.schemaLibrary !== undefined, `the host half could not resolve @deepseek-ai/schemastery from ${process.env.DSH_HARNESS_CHECKOUT}`)
  assert.ok(host.Config !== undefined, 'Config is undefined, so the Host would render no settings namespace at all')
})

await check('Config is a real schemastery object root, not a transform, refine, or union', () => {
  assert.equal(typeof host.Config, 'function', `Config is ${typeof host.Config}, not a schema`)
  assert.equal(host.Config.type, 'object', `Config.type is ${String(host.Config.type)}: volatileForm only descends an object root`)
  assert.equal(host.Config['~standard']?.vendor, 'schemastery', `the schema vendor is ${String(host.Config['~standard']?.vendor)}`)
  assert.deepEqual(
    Object.keys(host.Config.dict ?? {}).sort(),
    [...TUNE_ORDER, ...OBSOLETE_TUNE_ORDER].sort(),
    `Config.dict is not the nineteen owned options plus the hidden legacy fields: ${JSON.stringify(Object.keys(host.Config.dict ?? {}))}`,
  )
  assert.deepEqual([...host.OBSOLETE_TUNE_KEYS], OBSOLETE_TUNE_ORDER, 'OBSOLETE_TUNE_KEYS drifted from the documented obsolete set')
})

await check('Config declares all nineteen options as volatile fields with NO schema defaults', () => {
  const expected = {
    thresholdRatio: { step: 0.01, min: 0.01, max: 1 },
    headroomTokens: { step: 1, min: 0 },
    retainTail: { type: 'boolean' },
    retainRatio: { step: 0.01, min: 0.01, max: 1 },
    retainTokens: { step: 1, min: 0 },
    quoteRatio: { step: 0.01, min: 0.01, max: 1 },
    quoteTokens: { step: 1, min: 0 },
    quoteBeforeSummary: { type: 'boolean' },
    includeFailedToolCalls: { type: 'boolean' },
    summarizationProvider: { type: 'string' },
    summarizationModel: { type: 'string' },
    maxTokens: { step: 1, min: 1 },
    minSummaryTokens: { step: 1, min: 1 },
    maxSummaryOmissions: { step: 1, min: 0 },
    summaryToolResultLimits: { type: 'object' },
    maxPressureFailures: { step: 1, min: 1 },
    maxOverflowRetries: { step: 1, min: 0 },
    modelPolicies: { type: 'array' },
    auto: { type: 'boolean' },
  }
  for (const field of TUNE_ORDER) {
    const node = host.Config.dict[field]
    const shape = expected[field]
    assert.ok(node !== undefined, `Config has no "${field}" field`)
    assert.ok(shape !== undefined, `the suite has no expected shape for "${field}"`)
    assert.equal(node.meta?.volatile, true, `${field} is not .volatile(), so a settings edit would remount the row`)
    for (const [key, value] of Object.entries(shape)) {
      if (key === 'type') {
        assert.equal(node.type, value, `${field} is a ${String(node.type)} field, expected ${String(value)}`)
        continue
      }
      assert.equal(node.meta?.[key], value, `${field}.${key} drifted: expected ${String(value)}, got ${String(node.meta?.[key])}`)
    }
    assert.equal(node.meta?.default, undefined, `${field} must not carry a schema default: an absent field means "unset upstream"`)
  }
  for (const field of OBSOLETE_TUNE_ORDER) {
    const node = host.Config.dict[field]
    assert.ok(node !== undefined, `Config has no hidden legacy field "${field}"`)
    assert.equal(node.type, 'any', `${field} must be an any field so any old value parses`)
    assert.equal(node.meta?.volatile, true, `${field} must be volatile so settings.mutate can unset it`)
    assert.equal(node.meta?.hidden, true, `${field} must be hidden from generated forms`)
    assert.equal(node.meta?.default, undefined, `${field} must not carry a schema default`)
  }
  assert.deepEqual(
    Object.keys(host.Config.dict.summaryToolResultLimits.dict ?? {}).sort(),
    ['headChars', 'tailChars', 'thresholdChars'],
    'summaryToolResultLimits must be an object of thresholdChars/headChars/tailChars',
  )
})

await check('Config preserves absence: parsing a sparse row materializes NO default value', () => {
  const parsed = host.Config({ thresholdRatio: 0.5, compactionRetries: 2 })
  assert.equal(host.volatileValue(parsed.thresholdRatio), 0.5, 'thresholdRatio was not parsed to 0.5')
  for (const field of TUNE_ORDER) {
    if (field === 'thresholdRatio') continue
    assert.equal(host.volatileValue(parsed[field]), undefined, `${field} was materialized by Config parsing`)
  }
  const entry = host.volatileValue(host.Config({ modelPolicies: [{ provider: 'o', model: 'm' }] }).modelPolicies)[0]
  assert.deepEqual(Object.keys(entry).sort(), ['model', 'provider'], 'a per-model entry must not materialize an empty summaryToolResultLimits container')
  assert.equal(host.volatileValue(parsed.compactionRetries), 2, 'the hidden legacy field did not preserve its stored value')
  assert.equal(host.volatileValue(parsed.retainAs), undefined, 'an absent hidden legacy field must stay unset')
  assert.equal(host.rawTune(parsed).thresholdRatio, 0.5, 'rawTune lost the explicit thresholdRatio')
  assert.deepEqual(host.liveTune(parsed), { ...host.DEFAULT_TUNE, thresholdRatio: 0.5 }, 'liveTune did not resolve the unset keys to the code defaults')
})

await check('the schema refuses every out-of-shape per-field value before the profile patch can change', () => {
  const cases = [
    ['thresholdRatio: 0', { thresholdRatio: 0 }],
    ['thresholdRatio: 1.2', { thresholdRatio: 1.2 }],
    ['retainRatio: 0.005', { thresholdRatio: 0.9, retainRatio: 0.005 }],
    ['headroomTokens: -1', { headroomTokens: -1 }],
    ['headroomTokens: 1.5', { headroomTokens: 1.5 }],
    ['retainTokens: 1.5', { retainTokens: 1.5 }],
    ['maxTokens: 0', { maxTokens: 0 }],
    ['retainTail: "yes"', { retainTail: 'yes' }],
    ['quoteRatio: 0', { quoteRatio: 0 }],
    ['quoteRatio: 1.2', { quoteRatio: 1.2 }],
    ['quoteTokens: -1', { quoteTokens: -1 }],
    ['quoteTokens: 1.5', { quoteTokens: 1.5 }],
    ['quoteBeforeSummary: "yes"', { quoteBeforeSummary: 'yes' }],
    ['includeFailedToolCalls: "yes"', { includeFailedToolCalls: 'yes' }],
    ['minSummaryTokens: 0', { minSummaryTokens: 0 }],
    ['minSummaryTokens: 1.5', { minSummaryTokens: 1.5 }],
    ['maxSummaryOmissions: -1', { maxSummaryOmissions: -1 }],
    ['maxSummaryOmissions: 1.5', { maxSummaryOmissions: 1.5 }],
    ['summaryToolResultLimits: []', { summaryToolResultLimits: [] }],
    ['summaryToolResultLimits thresholdChars: 0', { summaryToolResultLimits: { thresholdChars: 0 } }],
    ['summaryToolResultLimits headChars: -1', { summaryToolResultLimits: { headChars: -1 } }],
    ['maxPressureFailures: 0', { maxPressureFailures: 0 }],
    ['maxPressureFailures: 1.5', { maxPressureFailures: 1.5 }],
    ['maxOverflowRetries: -1', { maxOverflowRetries: -1 }],
    ['auto: "yes"', { auto: 'yes' }],
    ['modelPolicies: {}', { modelPolicies: {} }],
    ['modelPolicies entry without a provider', { modelPolicies: [{ model: 'gpt-5' }] }],
  ]
  for (const [label, input] of cases) {
    assert.throws(() => host.Config(input), `Config({${label}}) must throw but was accepted`)
  }
})

await check('the schema cannot express retainRatio < thresholdRatio, and tuneProblem is what refuses it', () => {
  // The cross-field pair is IN-STEP and per-field in range, so schemastery
  // accepts it: that is exactly why the root has to stay a plain object and why
  // tuneProblem() is the guard. A "throws" expectation here would contradict the
  // frozen host contract.
  const pair = { retainTail: true, thresholdRatio: 0.01, retainRatio: 0.02 }
  const parsed = host.Config(pair)
  assert.equal(host.volatileValue(parsed.retainTail), true, 'the schema did not accept retainTail')
  assert.equal(host.volatileValue(parsed.thresholdRatio), 0.01, 'the schema did not accept the in-range thresholdRatio')
  assert.equal(host.volatileValue(parsed.retainRatio), 0.02, 'the schema did not accept the in-range retainRatio')
  assert.match(String(host.tuneProblem(pair)), /smaller than thresholdRatio/, 'tuneProblem must refuse the cross-field pair the schema cannot')
  assert.equal(host.tuneProblem({ thresholdRatio: 0.01, retainRatio: 0.02 }), undefined, 'without retainTail the retained ratio is ignored and must load')
})

await check('tuneProblem refuses every cross-field rule the schema cannot express', () => {
  assert.equal(host.tuneProblem({}), undefined, 'the code defaults must be a usable tune')
  assert.equal(host.tuneProblem({ thresholdRatio: 0.6, retainTail: true, retainRatio: 0.2 }), undefined, 'a usable tail tune must not be refused')
  assert.equal(host.tuneProblem({ thresholdRatio: 0.6, retainTail: true, retainTokens: 1024 }), undefined, 'the token retention form must be usable')
  assert.equal(host.tuneProblem({ thresholdRatio: 0.6, quoteRatio: 0.3, quoteTokens: 0 }), undefined, 'quoteRatio and quoteTokens=0 must be usable')
  assert.equal(host.tuneProblem({ thresholdRatio: 0.1, retainRatio: 0.5 }), undefined, 'without retainTail a ratio above the threshold must be accepted')
  assert.equal(host.tuneProblem({ thresholdRatio: 0.6, maxTokens: 2048, headroomTokens: 0 }), undefined, 'an explicit maxTokens must make a zero headroom usable')
  assert.equal(host.tuneProblem({ maxTokens: 100, minSummaryTokens: 50 }), undefined, 'an explicit minSummaryTokens within the cap must be usable')
  assert.equal(host.tuneProblem({ summaryToolResultLimits: { thresholdChars: 3000, headChars: 1000, tailChars: 500 } }), undefined, 'fitted summaryToolResultLimits must be usable')
  for (const [label, input, pattern] of [
    ['retainRatio above thresholdRatio under retainTail', { retainTail: true, thresholdRatio: 0.2, retainRatio: 0.3 }, /smaller than thresholdRatio/],
    ['retainRatio equal to thresholdRatio under retainTail', { retainTail: true, thresholdRatio: 0.2, retainRatio: 0.2 }, /smaller than thresholdRatio/],
    ['default retainRatio above a low threshold under retainTail', { retainTail: true, thresholdRatio: 0.1 }, /smaller than thresholdRatio/],
    ['thresholdRatio out of range', { thresholdRatio: 0 }, /thresholdRatio must be/],
    ['retainRatio out of range', { retainRatio: 1.5 }, /retainRatio must be a finite number in \(0, 1\]/],
    ['retainTail not a boolean', { retainTail: 'yes' }, /retainTail must be a boolean/],
    ['quoteRatio out of range', { quoteRatio: 1.5 }, /quoteRatio must be a finite number in \(0, 1\]/],
    ['quoteTokens negative', { quoteTokens: -1 }, /quoteTokens must be a non-negative integer/],
    ['quoteTokens fractional', { quoteTokens: 1.5 }, /quoteTokens must be a non-negative integer/],
    ['quoteBeforeSummary not a boolean', { quoteBeforeSummary: 'yes' }, /quoteBeforeSummary must be a boolean/],
    ['includeFailedToolCalls not a boolean', { includeFailedToolCalls: 'yes' }, /includeFailedToolCalls must be a boolean/],
    ['retainRatio and retainTokens together', { thresholdRatio: 0.6, retainRatio: 0.2, retainTokens: 1024 }, /mutually exclusive/],
    ['headroomTokens negative', { headroomTokens: -1 }, /headroomTokens must be a non-negative integer/],
    ['retainTokens fractional', { retainTokens: 1.5 }, /retainTokens must be a non-negative integer/],
    ['headroomTokens 0 with no maxTokens', { headroomTokens: 0 }, /maxTokens must resolve to a positive integer/],
    ['maxSummaryOmissions fractional', { maxSummaryOmissions: 1.5 }, /maxSummaryOmissions must be a non-negative integer/],
    ['maxPressureFailures zero', { maxPressureFailures: 0 }, /maxPressureFailures must be a positive integer/],
    ['maxOverflowRetries fractional', { maxOverflowRetries: 0.5 }, /maxOverflowRetries must be a non-negative integer/],
    ['minSummaryTokens zero', { minSummaryTokens: 0 }, /minSummaryTokens must be a positive integer/],
    ['minSummaryTokens above maxTokens', { maxTokens: 100, minSummaryTokens: 200 }, /minSummaryTokens \(200\) must not exceed maxTokens \(100\)/],
    ['summaryToolResultLimits not an object', { summaryToolResultLimits: [] }, /summaryToolResultLimits must be an object/],
    ['summaryToolResultLimits unknown key', { summaryToolResultLimits: { bogus: 1 } }, /summaryToolResultLimits: unknown key "bogus"/],
    ['summaryToolResultLimits thresholdChars zero', { summaryToolResultLimits: { thresholdChars: 0 } }, /thresholdChars must be a positive integer/],
    ['summaryToolResultLimits does not fit', { summaryToolResultLimits: { thresholdChars: 100 } }, /headChars \+ marker \+ tailChars/],
    ['summarizationProvider without its model', { summarizationProvider: 'openai' }, /must be set together/],
    ['summarizationModel without its provider', { summarizationModel: 'gpt-5' }, /must be set together/],
    ['auto not a boolean', { auto: 'yes' }, /auto must be a boolean/],
    ['modelPolicies not an array', { modelPolicies: {} }, /modelPolicies must be an array/],
    ['modelPolicies entry without a provider', { modelPolicies: [{ model: 'gpt-5' }] }, /provider must be a non-empty string/],
    ['modelPolicies entry without a model', { modelPolicies: [{ provider: 'openai' }] }, /model must be a non-empty string/],
    ['duplicate modelPolicies target', { modelPolicies: [{ provider: 'openai', model: 'gpt-5' }, { provider: 'openai', model: 'gpt-5' }] }, /duplicate model policy/],
    ['unknown modelPolicies key', { modelPolicies: [{ provider: 'openai', model: 'gpt-5', bogus: 1 }] }, /unknown key "bogus"/],
    ['modelPolicies entry retainRatio above its threshold under retainTail', { retainTail: true, modelPolicies: [{ provider: 'openai', model: 'gpt-5', thresholdRatio: 0.2, retainRatio: 0.4 }] }, /smaller than the resolved thresholdRatio/],
    ['modelPolicies entry inherits top-level retainTail', { retainTail: true, modelPolicies: [{ provider: 'openai', model: 'gpt-5', thresholdRatio: 0.2, retainRatio: 0.4 }] }, /smaller than the resolved thresholdRatio/],
    ['modelPolicies entry with both retention forms', { modelPolicies: [{ provider: 'openai', model: 'gpt-5', retainRatio: 0.2, retainTokens: 100 }] }, /mutually exclusive/],
    ['modelPolicies entry maxTokens 0', { modelPolicies: [{ provider: 'openai', model: 'gpt-5', maxTokens: 0 }] }, /maxTokens must be a positive integer/],
    ['modelPolicies entry quoteRatio out of range', { modelPolicies: [{ provider: 'openai', model: 'gpt-5', quoteRatio: 1.5 }] }, /quoteRatio must be a finite number/],
    ['modelPolicies entry maxSummaryOmissions negative', { modelPolicies: [{ provider: 'openai', model: 'gpt-5', maxSummaryOmissions: -1 }] }, /maxSummaryOmissions must be a non-negative integer/],
    ['modelPolicies entry maxPressureFailures zero', { modelPolicies: [{ provider: 'openai', model: 'gpt-5', maxPressureFailures: 0 }] }, /maxPressureFailures must be a positive integer/],
    ['modelPolicies entry minSummaryTokens above its cap', { modelPolicies: [{ provider: 'openai', model: 'gpt-5', maxTokens: 100, minSummaryTokens: 200 }] }, /modelPolicies\[0\]\.minSummaryTokens \(200\) must not exceed maxTokens \(100\)/],
    ['modelPolicies entry inherits top-level minSummaryTokens', { minSummaryTokens: 200, modelPolicies: [{ provider: 'openai', model: 'gpt-5', maxTokens: 100 }] }, /modelPolicies\[0\]\.minSummaryTokens \(200\) must not exceed maxTokens \(100\)/],
    ['modelPolicies entry summaryToolResultLimits does not fit', { modelPolicies: [{ provider: 'openai', model: 'gpt-5', summaryToolResultLimits: { thresholdChars: 100 } }] }, /summaryToolResultLimits: headChars \+ marker \+ tailChars/],
    ['modelPolicies entry summaryToolResultLimits unknown key', { modelPolicies: [{ provider: 'openai', model: 'gpt-5', summaryToolResultLimits: { bogus: 1 } }] }, /unknown key "bogus"/],
  ]) {
    assert.match(String(host.tuneProblem(input)), pattern, `tuneProblem missed: ${label}`)
  }
  assert.equal(host.tuneProblem({ modelPolicies: [{ provider: 'openai', model: 'gpt-5', thresholdRatio: 0.2, retainRatio: 0.4 }] }), undefined, 'without retainTail a modelPolicies ratio above its threshold must load')
  assert.equal(host.tuneProblem({ minSummaryTokens: 50, modelPolicies: [{ provider: 'openai', model: 'gpt-5', maxTokens: 100 }] }), undefined, 'an inherited minSummaryTokens within the entry cap must load')
  assert.equal(host.tuneProblem({ modelPolicies: [{ provider: 'openai', model: 'gpt-5', minSummaryTokens: 50 }] }), undefined, 'an entry minSummaryTokens within its cap must load')
  for (const key of OBSOLETE_TUNE_ORDER) {
    assert.equal(host.tuneProblem({ [key]: 1 }), undefined, `tuneProblem must ignore top-level obsolete ${key} so cleanup can run`)
    assert.equal(
      host.tuneProblem({ modelPolicies: [{ provider: 'openai', model: 'gpt-5', [key]: 1 }] }),
      undefined,
      `tuneProblem must ignore obsolete modelPolicies key ${key} so cleanup can run`,
    )
  }
  assert.equal(
    host.tuneProblem({ modelPolicies: [{ provider: 'openai', model: 'gpt-5' }] }),
    undefined,
    'a provider/model-only modelPolicies entry must remain valid',
  )
})

await check('tuneProblem refuses integers outside the safe range at every layer, and normalizes -0', () => {
  // Silent rounding is worse than a refusal: 9007199254740993 is already
  // 9007199254740992 as a JS number, and 1e21 loses precision entirely.
  for (const [label, input] of [
    ['headroomTokens 1e21', { headroomTokens: 1e21 }],
    ['headroomTokens 9007199254740993', { headroomTokens: 9_007_199_254_740_993 }],
    ['retainTokens 1e21', { retainTokens: 1e21 }],
    ['quoteTokens 1e21 with a valid headroom', { headroomTokens: 100, quoteTokens: 1e21 }],
    ['maxSummaryOmissions 1e21 with a valid headroom', { headroomTokens: 100, maxSummaryOmissions: 1e21 }],
    ['maxPressureFailures 1e21 with a valid headroom', { headroomTokens: 100, maxPressureFailures: 1e21 }],
    ['maxOverflowRetries 1e21 with a valid headroom', { headroomTokens: 100, maxOverflowRetries: 1e21 }],
    ['summaryToolResultLimits headChars 1e21', { summaryToolResultLimits: { headChars: 1e21, thresholdChars: 1e21 } }],
    ['minSummaryTokens 1e21', { headroomTokens: 100, minSummaryTokens: 1e21 }],
    ['modelPolicies entry headroomTokens 1e21', { headroomTokens: 100, modelPolicies: [{ provider: 'o', model: 'm', headroomTokens: 1e21 }] }],
    ['derived maxTokens 1e21 (headroom only)', { headroomTokens: 1e21 }],
  ]) {
    assert.equal(typeof host.tuneProblem(input), 'string', `tuneProblem accepted an unsafe integer: ${label}`)
  }
  assert.equal(host.tuneProblem({ headroomTokens: 9_007_199_254_740_991 }), undefined, 'the largest safe integer must be accepted')
  // -0 is the same number as 0 but serializes oddly; the projection must emit +0.
  const negativeZero = host.projectedTune({ headroomTokens: -0, maxTokens: 5 })
  assert.equal(Object.is(negativeZero.headroomTokens, -0), false, 'projectedTune emitted -0 for headroomTokens')
  assert.equal(negativeZero.headroomTokens, 0, 'projectedTune did not normalize -0 to 0')
  // An ABSENT optional field must never be materialized by that normalization.
  assert.equal(Object.hasOwn(host.projectedTune({}), 'retainTokens'), false, '-0 normalization materialized an absent retainTokens')
  assert.equal(Object.hasOwn(host.projectedTune({}), 'retainRatio'), false, 'an absent retainRatio must stay unprojected')
  assert.equal(host.projectedTune({ retainRatio: 0.2 }).retainRatio, 0.2, 'an explicit retainRatio must still be projected')
  assert.equal(Object.hasOwn(host.projectedTune({}), 'compactionRetries'), false, 'the removed compactionRetries must never be projected')
  assert.match(String(host.tuneProblem({ headroomTokens: -0 })), /maxTokens must resolve to a positive integer.*got -0/, 'a -0 headroom with no cap must be refused and rendered as -0, matching upstream')
})

await check('tuneProblem validates each modelPolicies entry RESOLVED cap (config.ts:115-123)', () => {
  // Upstream mutates an entry's cap to its own headroomTokens when the TOP LEVEL
  // leaves maxTokens unset, so an entry with headroomTokens 0 throws at load.
  // The tuner must refuse it rather than rely on projectedTune happening to emit
  // a top-level maxTokens.
  const entry = { provider: 'openai', model: 'gpt-5', headroomTokens: 0 }
  assert.match(
    String(host.tuneProblem({ modelPolicies: [entry] })),
    /modelPolicies\[0\]\.maxTokens must resolve to a positive integer/,
    'an entry with a zero headroom and no cap must be refused',
  )
  assert.equal(
    host.tuneProblem({ maxTokens: 4096, modelPolicies: [entry] }),
    undefined,
    'an explicit top-level maxTokens makes the same entry usable, exactly like upstream',
  )
  assert.equal(
    host.tuneProblem({ modelPolicies: [{ ...entry, maxTokens: 1 }] }),
    undefined,
    'an explicit entry cap makes the entry usable',
  )
  assert.equal(
    host.tuneProblem({ modelPolicies: [{ provider: 'openai', model: 'gpt-5', headroomTokens: 100 }] }),
    undefined,
    'a positive entry headroom is the entry cap when the top level leaves maxTokens unset',
  )
  assert.equal(
    host.tuneProblem({ modelPolicies: [{ provider: 'openai', model: 'gpt-5', maxTokens: 100 }] }),
    undefined,
    'an entry maxTokens of 100 with no explicit minSummaryTokens derives a fitting min(16384, 100)',
  )
  const topLimit = host.tuneProblem({ minSummaryTokens: 200, modelPolicies: [{ provider: 'openai', model: 'gpt-5', maxTokens: 100 }] })
  assert.match(String(topLimit), /modelPolicies\[0\]\.minSummaryTokens \(200\) must not exceed maxTokens \(100\)/, 'a top-level explicit minSummaryTokens inherited by a smaller entry must be refused')
})

await check('projectedTune emits ONLY explicitly set keys (empty tune -> {})', () => {
  assert.deepEqual(host.projectedTune({}), {}, 'an empty tune must project no key at all')
  const explicit = host.projectedTune({
    thresholdRatio: 0.3,
    headroomTokens: 65_536,
    retainRatio: 0.2,
    quoteTokens: 0,
    maxSummaryOmissions: 0,
    auto: false,
  })
  assert.deepEqual(explicit, {
    thresholdRatio: 0.3,
    headroomTokens: 65_536,
    retainRatio: 0.2,
    quoteTokens: 0,
    maxSummaryOmissions: 0,
    auto: false,
  }, `explicit projection drifted: ${JSON.stringify(explicit)}`)
  for (const key of ['maxTokens', 'minSummaryTokens', 'retainTokens', 'quoteRatio', 'retainTail', 'modelPolicies', 'summaryToolResultLimits']) {
    assert.equal(Object.hasOwn(explicit, key), false, `an unset ${key} must not be projected`)
  }
  assert.equal(host.projectedTune({ minSummaryTokens: 1024 }).minSummaryTokens, 1024, 'an explicit minSummaryTokens must be projected')
  assert.equal(host.projectedTune({ maxTokens: 4096, headroomTokens: 32_768 }).maxTokens, 4096, 'an explicit maxTokens must be projected')
  assert.deepEqual(host.projectedTune({ summaryToolResultLimits: { headChars: 100 } }).summaryToolResultLimits, { headChars: 100 }, 'a partial summaryToolResultLimits must be projected WITHOUT merged defaults')
  assert.deepEqual(host.projectedTune({ summaryToolResultLimits: {} }).summaryToolResultLimits, undefined, 'an empty limits object must not be projected')
  assert.equal(host.managesModelPolicies({}), false, 'an empty table must read as unmanaged')
  assert.equal(host.managesModelPolicies({ modelPolicies: [{ provider: 'o', model: 'm' }] }), true, 'a non-empty table must read as managed')
  assert.deepEqual(host.projectedTune({ modelPolicies: [{ provider: 'o', model: 'm' }] }).modelPolicies, [{ provider: 'o', model: 'm' }], 'a provider/model-only table must be projected')
  assert.equal(Object.hasOwn(host.projectedTune({ modelPolicies: [] }), 'modelPolicies'), false, 'an empty modelPolicies table must NOT be projected (it is unmanaged)')
  const tokenForm = host.projectedTune({ retainTokens: 1024 })
  assert.equal(tokenForm.retainTokens, 1024, 'the token retention form was not projected')
  assert.equal(Object.hasOwn(tokenForm, 'retainRatio'), false, 'both retention keys were projected, which upstream rejects')
  assert.equal(Object.hasOwn(host.projectedTune({ retainRatio: 0.2 }), 'retainTokens'), false, 'the ratio retention form must not carry retainTokens')
  for (const key of OBSOLETE_TUNE_ORDER) {
    assert.equal(Object.hasOwn(host.projectedTune({ [key]: 1 }), key), false, `obsolete ${key} must never be projected`)
  }
  assert.deepEqual(
    host.projectedTune({ modelPolicies: [{ provider: 'o', model: 'm', compactionRetries: 1, retainAs: 'tail', thresholdRatio: 0.4 }] }).modelPolicies,
    [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }],
    'obsolete keys nested in modelPolicies must be stripped from the projection',
  )
})

await check('tunedChildConfig removes every unset managed key and known obsolete key, then merges only explicit values', () => {
  const cleaned = host.tunedChildConfig({
    thresholdRatio: 0.9,
    headroomTokens: 32_768,
    retainTokens: 10,
    minSummaryTokens: 2048,
    auto: true,
    compactionRetries: 2,
    retainAs: 'tail',
    quotePosition: 'afterSummary',
    modelPolicies: [{ provider: 'o', model: 'm', compactionRetries: 1, thresholdRatio: 0.4 }],
    other: 7,
  }, {})
  assert.deepEqual(cleaned, {
    modelPolicies: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }],
    other: 7,
  }, `an empty tune left managed/obsolete keys behind: ${JSON.stringify(cleaned)}`)
  for (const key of [...TUNE_ORDER, ...OBSOLETE_TUNE_ORDER]) {
    if (key === 'modelPolicies') continue
    assert.equal(Object.hasOwn(cleaned, key), false, `the empty tune left ${key} in the child`)
  }
  const explicit = host.tunedChildConfig(
    { thresholdRatio: 0.9, headroomTokens: 32_768, other: 7 },
    { thresholdRatio: 0.3, headroomTokens: 65_536 },
  )
  assert.deepEqual(explicit, { other: 7, thresholdRatio: 0.3, headroomTokens: 65_536 }, 'explicit values were not merged over a cleaned child')
  assert.equal(Object.hasOwn(explicit, 'maxTokens'), false, 'maxTokens must not be derived into the child')
  assert.equal(host.tunedChildConfig({}, { minSummaryTokens: 1024 }).minSummaryTokens, 1024, 'an explicit tune minSummaryTokens must be installed')
  assert.deepEqual(
    host.tunedChildConfig({ modelPolicies: [{ provider: 'o', model: 'm', retainAs: 'tail' }] }, { modelPolicies: [{ provider: 'o', model: 'm' }] }).modelPolicies,
    [{ provider: 'o', model: 'm' }],
    'a managed table must replace the child table and strip obsolete keys',
  )
})

/* ══ 4. the in-memory host mechanism ══════════════════════════════════════ */

let entryUid = 0

/**
 * Build a loader-entry double shaped like the subset `applyToEntry()` uses.
 * @param options - `id`, raw `config`, fiber `state` (undefined = no fiber),
 *   and an optional `validate` called by the fiber's `resolveConfig`.
 * @returns the entry, its fiber double, and its recorded updates.
 */
function makeEntry({ id = 'compaction-basic', config = {}, state = 2, validate } = {}) {
  entryUid += 1
  const options = { id, name: host.COMPACTION_PLUGIN, config }
  const entry = {
    options,
    parent: { data: [options] },
    disabled: false,
    updates: [],
    fiber: state === undefined ? undefined : {
      uid: entryUid,
      state,
      config,
      effectiveConfig: config,
      resolveConfig(candidate) {
        if (validate !== undefined) validate(candidate)
        return candidate
      },
    },
    async update(patch) {
      entry.fiber.resolveConfig(patch.config)
      entry.options.config = patch.config
      entry.fiber.config = patch.config
      entry.fiber.effectiveConfig = patch.config
      entry.fiber.state = 2
      entry.updates.push(patch)
    },
  }
  return entry
}

/** A tune with one non-default value per family, plus an unmanaged default table. */
const NEW_TUNE = { thresholdRatio: 0.6, retainTail: true, retainRatio: 0.2, quoteTokens: 16_384 }

/** Start a host double with a mutable live row config and recorded triggers. */
function mountHost({ entries = [], config = {}, fiber, settings, deferSettings = false } = {}) {
  const handlers = new Map()
  const warnings = []
  const effects = []
  let deferredInject
  const childWith = svc => ({
    effect: (inner, label) => {
      const disposer = inner()
      effects.push({ label, disposer })
      return () => {}
    },
    settings: svc,
  })
  const ctx = {
    fiber: fiber === undefined ? { config: { ...config } } : fiber,
    loader: { entries: () => entries[Symbol.iterator]() },
    logger: { warn: message => warnings.push(message) },
    on(event, handler) {
      const list = handlers.get(event)
      if (list === undefined) handlers.set(event, [handler])
      else list.push(handler)
    },
    effect(callback, label) {
      const disposer = callback()
      effects.push({ label, disposer })
      return () => {}
    },
    inject(_services, callback) {
      if (deferSettings) {
        deferredInject = callback
        return
      }
      callback(childWith(settings ?? { configure: () => () => {} }))
    },
  }
  host.apply(ctx, config)
  return {
    ctx,
    warnings,
    events: () => [...handlers.keys()].sort(),
    emit: (event, ...payload) => { for (const handler of handlers.get(event) ?? []) handler(...payload) },
    dispose: label => {
      const record = effects.find(candidate => candidate.label === label)
      if (record !== undefined && typeof record.disposer === 'function') record.disposer()
    },
    provideSettings: svc => {
      if (deferredInject === undefined) return
      const callback = deferredInject
      deferredInject = undefined
      callback(childWith(svc))
    },
  }
}

/** Let the debounced pass and any 50 ms pending retry run. */
const settleHost = (ms = 180) => new Promise(resolve => setTimeout(resolve, ms))

await check('apply subscribes to entry-init, the volatile save, the recompose fallback, and patch-context sanitization', () => {
  const ui = mountHost()
  assert.deepEqual(ui.events(), ['app-boot/config-reload', 'loader/entry-init', 'loader/patch-context', 'loader/volatile-update'], `apply subscribed to ${JSON.stringify(ui.events())}`)
})

await check('an initial entry is applied in memory and an already-tuned entry is skipped', async () => {
  const entry = makeEntry()
  const ui = mountHost({ entries: [entry], config: NEW_TUNE })
  await settleHost()
  assert.equal(entry.updates.length, 1, `the initial pass performed ${entry.updates.length} update(s), expected 1`)
  assert.equal(entry.options.config.thresholdRatio, 0.6, 'the initial pass did not install the tune')
  assert.equal(entry.options.config.retainRatio, 0.2, 'the retention ratio was not installed')
  assert.equal(entry.options.config.retainTail, true, 'the retainTail switch was not installed')
  assert.equal(entry.options.config.quoteTokens, 16_384, 'the quoted dialogue token cap was not installed')
  assert.equal(Object.hasOwn(entry.options.config, 'retainTokens'), false, 'the projection left retainTokens behind')
  // A second trigger at the same values must not remount the engine.
  ui.emit('loader/volatile-update')
  await settleHost()
  assert.equal(entry.updates.length, 1, `the second pass rewrote an already-tuned entry (${entry.updates.length} updates)`)
})

await check('a live save re-applies from the fiber config without any editor', async () => {
  const entry = makeEntry()
  const ui = mountHost({ entries: [entry], config: { thresholdRatio: 0.5, retainRatio: 0.15, quoteTokens: 4096 } })
  await settleHost()
  const before = entry.updates.length
  ui.ctx.fiber.config = { thresholdRatio: 0.62, retainTail: true, retainRatio: 0.21, quoteTokens: 8192 }
  ui.emit('loader/volatile-update')
  await settleHost()
  assert.equal(entry.updates.length, before + 1, 'the live save did not update the mounted entry')
  assert.equal(entry.options.config.thresholdRatio, 0.62, `the live save installed ${String(entry.options.config.thresholdRatio)}`)
  assert.equal(entry.options.config.retainRatio, 0.21, 'the live save did not install the new retention ratio')
  assert.equal(entry.options.config.retainTail, true, 'the live save did not install retainTail')
  assert.equal(entry.options.config.quoteTokens, 8192, 'the live save did not install the new quoted dialogue token cap')
})

await check('a new preset generation is discovered through loader/entry-init', async () => {
  const ui = mountHost({ config: NEW_TUNE })
  const generation = makeEntry({ config: { thresholdRatio: 0.9, retainRatio: 0.4, quoteTokens: 1024 } })
  ui.emit('loader/entry-init', generation)
  await settleHost()
  assert.equal(generation.updates.length, 1, 'a later generation was not tuned')
  assert.equal(generation.options.config.thresholdRatio, 0.6, 'the later generation kept its old thresholdRatio')
})

await check('a removed generation is dropped and never updated again', async () => {
  const removed = makeEntry({ config: { thresholdRatio: 0.9, retainRatio: 0.4, quoteTokens: 1024 } })
  const ui = mountHost({ entries: [removed], config: { thresholdRatio: 0.5, retainRatio: 0.15, quoteTokens: 4096 } })
  removed.parent.data.length = 0
  ui.emit('loader/volatile-update')
  ui.ctx.fiber.config = NEW_TUNE
  ui.emit('loader/volatile-update')
  await settleHost()
  assert.equal(removed.updates.length, 0, `a removed generation was updated ${removed.updates.length} time(s)`)
})

await check('a tune the schema refuses changes no entry', async () => {
  const entry = makeEntry()
  const ui = mountHost({ entries: [entry], config: { thresholdRatio: 0.2, retainTail: true, retainRatio: 0.3 } })
  await settleHost()
  assert.equal(entry.updates.length, 0, 'an invalid tune reached an entry')
  assert.ok(ui.warnings.some(message => message.includes('smaller than thresholdRatio')), `the refusal was not warned: ${JSON.stringify(ui.warnings)}`)
})

await check('a target-schema refusal leaves the entry untouched and warns', async () => {
  const entry = makeEntry({ validate: candidate => { if (candidate.thresholdRatio > 0.75) throw new Error('thresholdRatio out of range') } })
  const entryWarnings = []
  const outcome = await host.applyToEntry(entry, { thresholdRatio: 0.9, retainRatio: 0.2 }, message => entryWarnings.push(message))
  assert.equal(outcome, 'failed', `applyToEntry returned ${outcome}`)
  assert.equal(entry.updates.length, 0, 'the refused config was installed')
  assert.ok(entryWarnings.some(message => message.includes('refused the tune')), `the target refusal was not warned: ${JSON.stringify(entryWarnings)}`)
})

await check('a pending entry is reported pending and retried after the fiber settles', async () => {
  const entry = makeEntry({ state: 1 })
  const ui = mountHost({ entries: [entry], config: NEW_TUNE })
  await settleHost(30)
  assert.equal(entry.updates.length, 0, 'a LOADING entry was updated')
  entry.fiber.state = 2
  await settleHost(120)
  assert.equal(entry.updates.length, 1, 'the backoff did not retry the settled entry')
  assert.equal(entry.options.config.thresholdRatio, 0.6, 'the retry did not install the tune')
})

await check('disabled and removed entries are dropped without an update', async () => {
  const disabled = makeEntry()
  disabled.disabled = true
  const removed = makeEntry()
  removed.parent.data.length = 0
  assert.equal(await host.applyToEntry(disabled, NEW_TUNE), 'dropped')
  assert.equal(await host.applyToEntry(removed, NEW_TUNE), 'dropped')
  assert.equal(disabled.updates.length + removed.updates.length, 0, 'a dropped entry was updated')
})

await check('an unmanaged empty modelPolicies table preserves the entry table', async () => {
  const table = [{ provider: 'openai', model: 'gpt-5', thresholdRatio: 0.4 }]
  const entry = makeEntry({ config: { thresholdRatio: 0.8, retainRatio: 0.16, modelPolicies: table } })
  const outcome = await host.applyToEntry(entry, { thresholdRatio: 0.8, retainRatio: 0.16, modelPolicies: [] })
  assert.equal(outcome, 'skipped', 'an empty live table was not treated as unmanaged')
  assert.deepEqual(entry.options.config.modelPolicies, table, 'the entry table was replaced')
  assert.equal(entry.updates.length, 0, 'the unmanaged table caused an update')
})

await check('a non-empty modelPolicies table replaces the entry table in memory', async () => {
  const table = [{ provider: 'anthropic', model: 'claude-sonnet-4' }]
  const entry = makeEntry({ config: { thresholdRatio: 0.8, retainRatio: 0.16, modelPolicies: [] } })
  const outcome = await host.applyToEntry(entry, { thresholdRatio: 0.6, retainRatio: 0.2, modelPolicies: table })
  assert.equal(outcome, 'changed')
  assert.deepEqual(entry.options.config.modelPolicies, table, 'the managed table was not installed')
})

await check('a partial tune clears every unset managed key and every obsolete key from the child', async () => {
  const entry = makeEntry({ config: {
    thresholdRatio: 0.9,
    headroomTokens: 32_768,
    retainTail: false,
    retainTokens: 100,
    minSummaryTokens: 2048,
    auto: true,
    compactionRetries: 2,
    retainAs: 'tail',
    modelPolicies: [{ provider: 'o', model: 'm', compactionRetries: 1, thresholdRatio: 0.4 }],
    other: 7,
  } })
  const outcome = await host.applyToEntry(entry, { thresholdRatio: 0.3, headroomTokens: 65_536 })
  assert.equal(outcome, 'changed')
  assert.deepEqual(entry.options.config, {
    thresholdRatio: 0.3,
    headroomTokens: 65_536,
    modelPolicies: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }],
    other: 7,
  }, `the partial tune left stale keys behind: ${JSON.stringify(entry.options.config)}`)
})

await check('a stale-only child is updated once, then skipped; an unmanaged table is preserved', async () => {
  const stale = makeEntry({ config: { compactionRetries: 1, retainAs: 'tail' } })
  assert.equal(await host.applyToEntry(stale, {}), 'changed', 'a child carrying only obsolete keys was not cleaned')
  assert.deepEqual(stale.options.config, {}, 'the stale-only child kept obsolete keys')
  assert.equal(await host.applyToEntry(stale, {}), 'skipped', 'a cleaned child must be skipped')
  const keep = makeEntry({ config: { modelPolicies: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }] } })
  assert.equal(await host.applyToEntry(keep, {}), 'skipped', 'an unmanaged table with no obsolete keys must not be rewritten')
  assert.deepEqual(keep.options.config.modelPolicies, [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }], 'the unmanaged table changed')
  const nestedStale = makeEntry({ config: { modelPolicies: [{ provider: 'o', model: 'm', quotePosition: 'beforeSummary', thresholdRatio: 0.4 }] } })
  assert.equal(await host.applyToEntry(nestedStale, {}), 'changed', 'an unmanaged table with a nested obsolete key was not cleaned')
  assert.deepEqual(nestedStale.options.config.modelPolicies, [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }], 'the nested obsolete key was not removed')
  const emptyLimits = makeEntry({ config: { summaryToolResultLimits: {} } })
  assert.equal(await host.applyToEntry(emptyLimits, {}), 'changed', 'an empty summaryToolResultLimits object was not treated as a stale managed key')
  assert.equal(Object.hasOwn(emptyLimits.options.config, 'summaryToolResultLimits'), false, 'the empty summaryToolResultLimits object was not removed')
  const unknownLimits = makeEntry({ config: { summaryToolResultLimits: { bogus: 1 } } })
  assert.equal(await host.applyToEntry(unknownLimits, {}), 'changed', 'an unknown-only summaryToolResultLimits object was not treated as a stale managed key')
  assert.equal(Object.hasOwn(unknownLimits.options.config, 'summaryToolResultLimits'), false, 'the unknown-only summaryToolResultLimits object was not removed')
  const extraLimit = makeEntry({ config: { summaryToolResultLimits: { headChars: 100, bogus: 1 } } })
  assert.equal(await host.applyToEntry(extraLimit, { summaryToolResultLimits: { headChars: 100 } }), 'changed', 'an unknown summaryToolResultLimits member was not cleaned')
  assert.deepEqual(extraLimit.options.config.summaryToolResultLimits, { headChars: 100 }, 'the unknown summaryToolResultLimits member survived')
})

await check('a FAILED child with obsolete keys is repaired through Entry.update; other failures are left alone', async () => {
  const failed = makeEntry({ state: 3, config: {
    compactionRetries: 2,
    retainAs: 'tail',
    thresholdRatio: 0.5,
    modelPolicies: [{ provider: 'o', model: 'm', quotePosition: 'beforeSummary', thresholdRatio: 0.4 }],
    other: 7,
  } })
  assert.equal(await host.applyToEntry(failed, {}), 'changed', 'a FAILED stale child was not repaired')
  assert.deepEqual(failed.options.config, {
    modelPolicies: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }],
    other: 7,
  }, `the FAILED repair left stale or managed keys behind: ${JSON.stringify(failed.options.config)}`)
  assert.equal(failed.fiber.state, 2, 'the repaired fiber did not become ACTIVE')
  assert.equal(failed.updates.length, 1, `the FAILED repair performed ${failed.updates.length} update(s), expected 1`)
  assert.deepEqual(Object.keys(failed.updates[0]), ['config'], 'the FAILED repair updated something other than its config')
  assert.equal(await host.applyToEntry(failed, {}), 'skipped', 'a repaired child must be skipped on the next pass')

  const failedOther = makeEntry({ state: 3, config: { thresholdRatio: 0.5 } })
  const otherWarnings = []
  assert.equal(await host.applyToEntry(failedOther, {}, message => otherWarnings.push(message)), 'failed', 'a FAILED child with no obsolete key was repaired')
  assert.equal(failedOther.updates.length, 0, 'a FAILED child with no obsolete key was updated')
  assert.ok(otherWarnings.some(message => message.includes('is not active (state 3)')), `a non-stale FAILED child did not warn: ${JSON.stringify(otherWarnings)}`)

  const refused = makeEntry({ state: 3, config: { compactionRetries: 1 }, validate: () => { throw new Error('still invalid') } })
  const refusedWarnings = []
  assert.equal(await host.applyToEntry(refused, {}, message => refusedWarnings.push(message)), 'failed', 'a repair that the target schema refuses was attempted')
  assert.equal(refused.updates.length, 0, 'a refused repair called Entry.update()')
  assert.ok(refusedWarnings.some(message => message.includes('refused the stale-key repair')), `a refused repair did not warn: ${JSON.stringify(refusedWarnings)}`)

  const rejecting = makeEntry({ state: 3, config: { compactionRetries: 1 } })
  rejecting.update = async () => { throw new Error('update boom') }
  const rejectWarnings = []
  assert.equal(await host.applyToEntry(rejecting, {}, message => rejectWarnings.push(message)), 'failed', 'a rejecting repair was reported as changed')
  assert.ok(rejectWarnings.some(message => message.includes('was not repaired')), `a rejecting repair did not warn: ${JSON.stringify(rejectWarnings)}`)

  const stuck = makeEntry({ state: 3, config: { compactionRetries: 1 } })
  stuck.update = async (patch) => {
    stuck.options.config = patch.config
    stuck.fiber.config = patch.config
    stuck.updates.push(patch)
  }
  const stuckWarnings = []
  assert.equal(await host.applyToEntry(stuck, {}, message => stuckWarnings.push(message)), 'failed', 'a repair that left the fiber FAILED was reported as changed')
  assert.ok(stuckWarnings.some(message => message.includes('did not become active after stale-key repair')), `an inactive repair did not warn: ${JSON.stringify(stuckWarnings)}`)
})

await check('a PENDING or LOADING child has obsolete keys stripped from its raw config without forcing init', async () => {
  for (const state of [0, 1]) {
    const pending = makeEntry({ state, config: {
      retainAs: 'tail',
      compactionRetries: 2,
      thresholdRatio: 0.5,
      modelPolicies: [{ provider: 'o', model: 'm', quotePosition: 'beforeSummary', thresholdRatio: 0.4 }],
    } })
    assert.equal(await host.applyToEntry(pending, {}), 'pending', `state ${state} was not reported pending`)
    assert.deepEqual(pending.options.config, {
      thresholdRatio: 0.5,
      modelPolicies: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }],
    }, `state ${state} kept obsolete keys: ${JSON.stringify(pending.options.config)}`)
    assert.deepEqual(pending.fiber.config, pending.options.config, `state ${state} left the fiber's raw config stale`)
    assert.equal(pending.updates.length, 0, `state ${state} forced an update while pending`)
  }

  // A LOADING activation may already have read the stale config before the
  // cleanup lands. If that attempt then fails, the next pass must still repair
  // the entry even though its options are already clean.
  const loading = makeEntry({ state: 1, config: { compactionRetries: 2, thresholdRatio: 0.5 } })
  assert.equal(await host.applyToEntry(loading, {}), 'pending')
  loading.fiber.state = 3
  const loadingWarnings = []
  assert.equal(await host.applyToEntry(loading, {}, message => loadingWarnings.push(message)), 'changed', 'a LOADING failure after raw-config cleanup was not repaired')
  assert.deepEqual(loading.options.config, {}, `the LOADING repair left managed keys behind: ${JSON.stringify(loading.options.config)}`)
  assert.equal(loading.fiber.state, 2, 'the LOADING repair did not become ACTIVE')
  assert.equal(loading.updates.length, 1, `the LOADING repair performed ${loading.updates.length} update(s), expected 1`)
  assert.deepEqual(loadingWarnings, [], `the LOADING repair warned: ${JSON.stringify(loadingWarnings)}`)
})

await check('loader/entry-init strips obsolete keys before activation while preserving managed and unmanaged keys', async () => {
  const ui = mountHost()
  const pre = { options: {}, parent: { data: [] }, disabled: false, updates: [], fiber: undefined }
  ui.emit('loader/entry-init', pre)
  // Simulate EntryGroup.create() assigning options synchronously after the
  // constructor event, before the deferred track microtask runs.
  const options = {
    id: 'compaction-basic',
    name: host.COMPACTION_PLUGIN,
    config: {
      retainAs: 'tail',
      compactionRetries: 2,
      thresholdRatio: 0.5,
      modelPolicies: [{ provider: 'o', model: 'm', quotePosition: 'beforeSummary', thresholdRatio: 0.4 }],
      other: 7,
    },
  }
  pre.options = options
  pre.parent.data.push(options)
  await flush()
  assert.deepEqual(pre.options.config, {
    thresholdRatio: 0.5,
    modelPolicies: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }],
    other: 7,
  }, `entry-init left obsolete keys before activation: ${JSON.stringify(pre.options.config)}`)
  assert.equal(pre.fiber, undefined, 'the pre-activation sanitizer created or forced a fiber')
  assert.equal(pre.updates.length, 0, 'the pre-activation sanitizer called Entry.update()')
  ui.dispose('compaction-tuner: apply pass')
})

await check('apply removes known obsolete keys from the saved tuner row, preserving explicit values', async () => {
  const calls = []
  const row = {
    ns: 'compaction-tuner',
    revision: 3,
    user: {
      thresholdRatio: 0.3,
      headroomTokens: 65_536,
      retainAs: 'tail',
      compactionRetries: 1,
      modelPolicies: [{ provider: 'o', model: 'm', quotePosition: 'beforeSummary', thresholdRatio: 0.4 }],
    },
  }
  const settings = {
    configure: () => () => {},
    describe: () => [row],
    mutate: async (ns, ops, revision) => { calls.push({ ns, ops, revision }) },
  }
  const fiber = { config: row.user, entry: { options: { id: 'compaction-tuner' } } }
  const ui = mountHost({ fiber, settings })
  await settleHost()
  assert.equal(calls.length, 1, `expected one stale-row cleanup write, got ${calls.length}`)
  assert.equal(calls[0].ns, 'compaction-tuner', 'the cleanup wrote the wrong namespace')
  assert.equal(calls[0].revision, 3, 'the cleanup did not fence the revision it read')
  assert.deepEqual(calls[0].ops, [
    { op: 'unset', path: ['retainAs'] },
    { op: 'unset', path: ['compactionRetries'] },
    { op: 'set', path: ['modelPolicies'], value: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }] },
  ], `the stale-row cleanup ops drifted: ${JSON.stringify(calls[0].ops)}`)
  assert.equal(row.user.thresholdRatio, 0.3, 'the cleanup removed an explicit valid thresholdRatio')
  assert.equal(row.user.headroomTokens, 65_536, 'the cleanup removed an explicit valid headroomTokens')
  assert.equal(ui.warnings.length, 0, `a successful cleanup warned: ${JSON.stringify(ui.warnings)}`)
})

await check('apply does not write the saved row when no obsolete key is present', async () => {
  let writes = 0
  const settings = {
    configure: () => () => {},
    describe: () => [{
      ns: 'compaction-tuner',
      revision: 4,
      user: { thresholdRatio: 0.3, headroomTokens: 65_536, modelPolicies: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }] },
    }],
    mutate: async () => { writes += 1 },
  }
  const fiber = { config: {}, entry: { options: { id: 'compaction-tuner' } } }
  mountHost({ fiber, settings })
  await settleHost()
  assert.equal(writes, 0, 'a clean saved row was written')
})

await check('stale-row cleanup retries a missing row on a bounded timer, then succeeds', async () => {
  const clock = installClock()
  try {
    let calls = 0
    const writes = []
    const settings = {
      configure: () => () => {},
      describe: () => {
        calls += 1
        return calls < 3 ? [] : [{
          ns: 'compaction-tuner',
          revision: 7,
          user: { retainAs: 'tail', thresholdRatio: 0.3 },
        }]
      },
      mutate: async (ns, ops, revision) => { writes.push({ ns, ops, revision }) },
    }
    const fiber = { config: {}, entry: { options: { id: 'compaction-tuner' } } }
    const ui = mountHost({ fiber, settings })
    await clock.runOldest()
    assert.equal(calls, 1, `the initial cleanup made ${calls} describe() call(s), expected 1`)
    assert.deepEqual(clock.pendingDelays(), [50], `the first retry delay drifted: ${JSON.stringify(clock.pendingDelays())}`)
    await clock.runOldest()
    assert.equal(calls, 2, `the first retry made ${calls} describe() call(s), expected 2`)
    assert.deepEqual(clock.pendingDelays(), [100], `the second retry delay drifted: ${JSON.stringify(clock.pendingDelays())}`)
    await clock.runOldest()
    assert.equal(calls, 3, `the second retry made ${calls} describe() call(s), expected 3`)
    assert.equal(writes.length, 1, `expected one cleanup write after the row appeared, got ${writes.length}`)
    assert.equal(writes[0].revision, 7, 'the cleanup did not fence the revision it read')
    assert.deepEqual(clock.pendingDelays(), [], 'a successful cleanup left a retry timer armed')
    assert.equal(ui.warnings.length, 0, `a successful cleanup warned: ${JSON.stringify(ui.warnings)}`)
  } finally {
    clock.restore()
  }
})

await check('stale-row cleanup warns and stops after its bounded missing-row attempts; a later pass rearms one cycle', async () => {
  const clock = installClock()
  try {
    let calls = 0
    const settings = {
      configure: () => () => {},
      describe: () => { calls += 1; return [] },
      mutate: async () => {},
    }
    const fiber = { config: {}, entry: { options: { id: 'compaction-tuner' } } }
    const ui = mountHost({ fiber, settings })
    await clock.runUntilIdle()
    assert.equal(calls, 3, `the missing-row cycle made ${calls} attempt(s), expected 3`)
    assert.deepEqual(clock.pendingDelays(), [], 'the exhausted missing-row cycle left a timer armed')
    assert.equal(ui.warnings.filter(message => message.includes('was not found after 3 cleanup attempts')).length, 1, `the missing-row exhaustion warning drifted: ${JSON.stringify(ui.warnings)}`)
    ui.emit('loader/volatile-update')
    await clock.runUntilIdle()
    assert.equal(calls, 6, `a later pass did not rearm one bounded cycle: ${calls} attempts`)
    assert.equal(ui.warnings.filter(message => message.includes('was not found after 3 cleanup attempts')).length, 2, 'the rearmed cycle did not warn once')
  } finally {
    clock.restore()
  }
})

await check('stale-row cleanup retries a revision conflict with the fresh revision and nested table', async () => {
  const clock = installClock()
  try {
    let attempt = 0
    const calls = []
    const settings = {
      configure: () => () => {},
      describe: () => [{
        ns: 'compaction-tuner',
        revision: 4 + attempt,
        user: {
          thresholdRatio: 0.3,
          retainAs: 'tail',
          modelPolicies: [{ provider: 'o', model: 'm', quotePosition: 'beforeSummary', thresholdRatio: 0.4 }],
        },
      }],
      mutate: async (ns, ops, revision) => {
        calls.push({ ns, ops, revision })
        if (attempt === 0) {
          attempt += 1
          throw new Error('revision conflict')
        }
        attempt += 1
      },
    }
    const fiber = { config: {}, entry: { options: { id: 'compaction-tuner' } } }
    const ui = mountHost({ fiber, settings })
    await clock.runUntilIdle()
    assert.equal(calls.length, 2, `a revision conflict was not retried exactly once: ${calls.length} writes`)
    assert.equal(calls[0].revision, 4, 'the first write did not fence the first revision')
    assert.equal(calls[1].revision, 5, 'the retry did not use the fresh revision from describe()')
    assert.deepEqual(calls[1].ops, [
      { op: 'unset', path: ['retainAs'] },
      { op: 'set', path: ['modelPolicies'], value: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }] },
    ], `the retried nested cleanup ops drifted: ${JSON.stringify(calls[1].ops)}`)
    assert.ok(ui.warnings.some(message => message.includes('revision conflict')), `the revision conflict did not warn: ${JSON.stringify(ui.warnings)}`)
  } finally {
    clock.restore()
  }
})

await check('stale-row cleanup stops after repeated mutate failures and a later pass rearms one bounded cycle', async () => {
  const clock = installClock()
  try {
    let writes = 0
    const settings = {
      configure: () => () => {},
      describe: () => [{ ns: 'compaction-tuner', revision: 1, user: { retainAs: 'tail' } }],
      mutate: async () => { writes += 1; throw new Error('write failed') },
    }
    const fiber = { config: {}, entry: { options: { id: 'compaction-tuner' } } }
    const ui = mountHost({ fiber, settings })
    await clock.runUntilIdle()
    assert.equal(writes, 3, `the failure cycle made ${writes} write(s), expected 3`)
    assert.deepEqual(clock.pendingDelays(), [], 'the exhausted failure cycle left a timer armed')
    assert.equal(ui.warnings.filter(message => message.includes('write failed')).length, 3, `the failure warnings drifted: ${JSON.stringify(ui.warnings)}`)
    ui.emit('loader/volatile-update')
    await clock.runUntilIdle()
    assert.equal(writes, 6, `a later pass did not rearm one bounded failure cycle: ${writes} writes`)
  } finally {
    clock.restore()
  }
})

await check('stale-row cleanup waits for the settings service and runs when it appears', async () => {
  const clock = installClock()
  try {
    const calls = []
    const fiber = { config: {}, entry: { options: { id: 'compaction-tuner' } } }
    const ui = mountHost({ fiber, deferSettings: true })
    await clock.runUntilIdle()
    assert.equal(calls.length, 0, 'a cleanup write happened without a settings service')
    assert.equal(ui.warnings.length, 0, `an unavailable settings service warned: ${JSON.stringify(ui.warnings)}`)
    ui.provideSettings({
      configure: () => () => {},
      describe: () => [{
        ns: 'compaction-tuner',
        revision: 2,
        user: { retainAs: 'tail', thresholdRatio: 0.3 },
      }],
      mutate: async (ns, ops, revision) => { calls.push({ ns, ops, revision }) },
    })
    await clock.runUntilIdle()
    assert.equal(calls.length, 1, `the late settings service did not trigger cleanup: ${calls.length} writes`)
    assert.equal(calls[0].revision, 2, 'the late cleanup did not fence the revision it read')
    assert.equal(ui.warnings.length, 0, `the late cleanup warned: ${JSON.stringify(ui.warnings)}`)
  } finally {
    clock.restore()
  }
})

await check('a successful stale-row cleanup that triggers a pass does not write again', async () => {
  const clock = installClock()
  try {
    let writes = 0
    let ui
    const settings = {
      configure: () => () => {},
      describe: () => [{ ns: 'compaction-tuner', revision: 1, user: { retainAs: 'tail' } }],
      mutate: async () => {
        writes += 1
        ui.emit('loader/volatile-update')
      },
    }
    const fiber = { config: {}, entry: { options: { id: 'compaction-tuner' } } }
    ui = mountHost({ fiber, settings })
    await clock.runUntilIdle()
    assert.equal(writes, 1, `a self-triggered pass caused ${writes} cleanup writes, expected 1`)
    assert.deepEqual(clock.pendingDelays(), [], 'a completed cleanup left a timer armed')
    assert.equal(ui.warnings.length, 0, `a completed cleanup warned: ${JSON.stringify(ui.warnings)}`)
  } finally {
    clock.restore()
  }
})

await check('a real Loader sanitizes stale children before activation, repairs a FAILED one, and handles PENDING and reconcile updates', async () => {
  const checkout = process.env.DSH_HARNESS_CHECKOUT
  assert.ok(checkout, 'DSH_HARNESS_CHECKOUT is unset; the real-loader check needs the built vendor libraries')
  const cordisPath = join(checkout, 'vendor/cordis/lib/index.js')
  const loaderPath = join(checkout, 'vendor/loader/lib/index.js')
  assert.ok(existsSync(cordisPath) && existsSync(loaderPath), `the checkout has no built vendor libraries at ${cordisPath} and ${loaderPath}`)
  const { Context } = await import(pathToFileURL(cordisPath).href)
  const { Loader } = await import(pathToFileURL(loaderPath).href)
  const waitFor = async (predicate, message, timeout = 2000) => {
    const started = Date.now()
    while (!predicate()) {
      if (Date.now() - started > timeout) throw new Error(message)
      await new Promise(resolve => setTimeout(resolve, 10))
    }
  }
  const fakeCompaction = () => {
    const seen = []
    return {
      name: 'fake-compaction',
      seen,
      apply(_ctx, config) {
        seen.push(config)
        for (const key of OBSOLETE_TUNE_ORDER) {
          if (Object.hasOwn(config ?? {}, key)) throw new Error(`obsolete key ${key} reached activation`)
        }
        for (const entry of Array.isArray(config?.modelPolicies) ? config.modelPolicies : []) {
          for (const key of OBSOLETE_TUNE_ORDER) {
            if (Object.hasOwn(entry ?? {}, key)) throw new Error(`nested obsolete key ${key} reached activation`)
          }
        }
      },
    }
  }
  const mountLoader = async (fake, imports = {}) => {
    const ctx = new Context()
    const loader = new Loader(ctx)
    const originalImport = loader.import.bind(loader)
    loader.import = async (name, ...rest) => {
      if (name === 'dsh-compaction-tuner') return host
      if (name === host.COMPACTION_PLUGIN) return fake
      if (Object.hasOwn(imports, name)) return imports[name]
      return originalImport(name, ...rest)
    }
    return { ctx, loader }
  }

  // Case 1: the tuner is active before the stale child is created; the child is
  // sanitized before activation, then the empty tune removes the managed keys.
  {
    const fake = fakeCompaction()
    const { ctx, loader } = await mountLoader(fake)
    try {
      const tunerOptions = { id: 'compaction-tuner', name: 'dsh-compaction-tuner' }
      loader.root.data.push(tunerOptions)
      await loader.root.create(tunerOptions)
      await loader.await()
      const compactionOptions = {
        id: 'compaction-basic',
        name: host.COMPACTION_PLUGIN,
        config: {
          retainAs: 'tail',
          compactionRetries: 2,
          thresholdRatio: 0.5,
          modelPolicies: [{ provider: 'o', model: 'm', quotePosition: 'beforeSummary', thresholdRatio: 0.4 }],
          other: 7,
        },
      }
      loader.root.data.push(compactionOptions)
      await loader.root.create(compactionOptions)
      await loader.await()
      await waitFor(() => fake.seen.length >= 2, 'the real Loader did not activate and retune the stale child')
      assert.deepEqual(fake.seen[0], {
        thresholdRatio: 0.5,
        modelPolicies: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }],
        other: 7,
      }, `the pre-activation sanitizer did not clean the child: ${JSON.stringify(fake.seen[0])}`)
      assert.deepEqual(compactionOptions.config, {
        modelPolicies: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }],
        other: 7,
      }, `the tuner pass did not remove the managed keys: ${JSON.stringify(compactionOptions.config)}`)
      assert.equal(loader.store['compaction-basic'].fiber?.state, 2, 'the sanitized real child did not become ACTIVE')
    } finally {
      await ctx.fiber.dispose()
    }
  }

  // Case 2: the child fails before the tuner is mounted; the initial scan must
  // repair it through Entry.update() and restart the failed fiber.
  {
    const fake = fakeCompaction()
    const { ctx, loader } = await mountLoader(fake)
    try {
      const compactionOptions = {
        id: 'compaction-basic',
        name: host.COMPACTION_PLUGIN,
        config: { retainAs: 'tail', compactionRetries: 2, thresholdRatio: 0.5, other: 7 },
      }
      loader.root.data.push(compactionOptions)
      await loader.root.create(compactionOptions)
      await loader.await().catch(() => {})
      const entry = loader.store['compaction-basic']
      await waitFor(() => entry.fiber?.state === 3, 'the stale child did not fail before the tuner was mounted')
      assert.equal(fake.seen.length, 1, 'the stale child did not fail once before the tuner was mounted')
      const tunerOptions = { id: 'compaction-tuner', name: 'dsh-compaction-tuner' }
      loader.root.data.push(tunerOptions)
      await loader.root.create(tunerOptions)
      await loader.await()
      await waitFor(() => entry.fiber?.state === 2 && fake.seen.length >= 2, 'the real Loader did not repair the FAILED stale child')
      assert.deepEqual(fake.seen[1], { other: 7 }, `the FAILED repair installed the wrong config: ${JSON.stringify(fake.seen[1])}`)
      assert.deepEqual(compactionOptions.config, { other: 7 }, `the FAILED repair left stale keys behind: ${JSON.stringify(compactionOptions.config)}`)
    } finally {
      await ctx.fiber.dispose()
    }
  }

  // Case 3: a child already has a real Loader wrapper fiber and is PENDING on
  // a service when the tuner mounts. The PENDING cleanup must update the real
  // Fiber's rawConfig through the wrapper; writing the wrapper's own `config`
  // would leave activation reading the stale value and strand the child FAILED.
  {
    const seen = []
    const fake = {
      name: 'fake-compaction',
      inject: ['gate'],
      apply(_ctx, config) {
        seen.push(config)
        for (const key of OBSOLETE_TUNE_ORDER) {
          if (Object.hasOwn(config ?? {}, key)) throw new Error(`obsolete key ${key} reached activation`)
        }
        for (const entry of Array.isArray(config?.modelPolicies) ? config.modelPolicies : []) {
          for (const key of OBSOLETE_TUNE_ORDER) {
            if (Object.hasOwn(entry ?? {}, key)) throw new Error(`nested obsolete key ${key} reached activation`)
          }
        }
      },
    }
    const provider = {
      name: 'gate-provider',
      apply(providerCtx) { providerCtx.provide('gate', { ready: true }) },
    }
    const { ctx, loader } = await mountLoader(fake, { 'gate-provider': provider })
    try {
      const compactionOptions = {
        id: 'compaction-basic',
        name: host.COMPACTION_PLUGIN,
        config: { retainAs: 'tail', compactionRetries: 2, thresholdRatio: 0.5, other: 7 },
      }
      loader.root.data.push(compactionOptions)
      await loader.root.create(compactionOptions)
      const entry = loader.store['compaction-basic']
      await waitFor(() => entry.fiber?.state === 0, 'the real Loader child did not stay PENDING before its service')
      const wrapper = entry.fiber
      const realFiber = wrapper.ctx.fiber
      assert.notEqual(wrapper, realFiber, 'the Loader returned the real Fiber instead of its wrapper')
      const tunerOptions = { id: 'compaction-tuner', name: 'dsh-compaction-tuner' }
      loader.root.data.push(tunerOptions)
      await loader.root.create(tunerOptions)
      await loader.await()
      await waitFor(() => !Object.hasOwn(entry.options.config ?? {}, 'compactionRetries'), 'the PENDING raw config was not sanitized')
      assert.equal(realFiber.state, 0, 'the PENDING child activated before its service appeared')
      assert.deepEqual(realFiber.config, { thresholdRatio: 0.5, other: 7 }, `the real Fiber raw config stayed stale: ${JSON.stringify(realFiber.config)}`)
      assert.equal(seen.length, 0, 'the PENDING child reached activation before its service appeared')
      const providerOptions = { id: 'gate-provider', name: 'gate-provider' }
      loader.root.data.push(providerOptions)
      await loader.root.create(providerOptions)
      await loader.await()
      await waitFor(() => entry.fiber?.state === 2 && seen.length >= 2, 'the PENDING child did not activate and retune after its service appeared')
      assert.deepEqual(seen[0], { thresholdRatio: 0.5, other: 7 }, `the PENDING activation saw stale config: ${JSON.stringify(seen[0])}`)
      assert.deepEqual(seen[seen.length - 1], { other: 7 }, `the PENDING child was not retuned after activation: ${JSON.stringify(seen.at(-1))}`)
    } finally {
      await ctx.fiber.dispose()
    }
  }

  // Case 4: a profile reconcile updates an active compaction row directly,
  // bypassing loader/entry-init. The patch-context sanitizer must clean the
  // raw config before activation so a stale root/profile-layer row cannot
  // reject the reconcile carrying the tuner's own saved-row cleanup write.
  {
    const fake = fakeCompaction()
    const { ctx, loader } = await mountLoader(fake)
    try {
      const tunerOptions = { id: 'compaction-tuner', name: 'dsh-compaction-tuner' }
      loader.root.data.push(tunerOptions)
      await loader.root.create(tunerOptions)
      await loader.await()
      const compactionOptions = {
        id: 'compaction-basic',
        name: host.COMPACTION_PLUGIN,
        config: { thresholdRatio: 0.5, other: 7 },
      }
      loader.root.data.push(compactionOptions)
      await loader.root.create(compactionOptions)
      await loader.await()
      await waitFor(() => fake.seen.length >= 2, 'the clean child did not activate and retune')
      const cleanSeen = fake.seen.length
      await loader.store['compaction-basic'].update({
        config: { retainAs: 'tail', compactionRetries: 2, quotePosition: 'beforeSummary', thresholdRatio: 0.5, other: 7 },
      }, false)
      await waitFor(() => fake.seen.length >= cleanSeen + 1, 'the reconcile-style stale update did not activate')
      assert.deepEqual(fake.seen[cleanSeen], { thresholdRatio: 0.5, other: 7 }, `the stale update activated with obsolete keys: ${JSON.stringify(fake.seen[cleanSeen])}`)
      assert.equal(loader.store['compaction-basic'].fiber?.state, 2, 'the reconcile-style stale update left the child inactive')
      assert.deepEqual(compactionOptions.config, { thresholdRatio: 0.5, other: 7 }, `the stale update left obsolete keys behind: ${JSON.stringify(compactionOptions.config)}`)
    } finally {
      await ctx.fiber.dispose()
    }
  }
})

await check('the apply pass never resolves a configuration editor or looks up a service', async () => {
  const entry = makeEntry()
  const ui = mountHost({ entries: [entry], config: NEW_TUNE })
  await settleHost()
  assert.equal('configEditor' in ui.ctx, false, 'apply read a configuration editor')
  assert.equal(typeof ui.ctx.get, 'undefined', 'apply performed a service lookup')
  assert.equal(entry.updates.length, 1)
  assert.deepEqual(Object.keys(entry.updates[0]), ['config'], 'a target was updated through something other than its config')
})

await check('disposal clears the pending pass', async () => {
  const entry = makeEntry()
  const ui = mountHost({ entries: [entry], config: NEW_TUNE })
  ui.dispose('compaction-tuner: apply pass')
  await settleHost(80)
  assert.equal(entry.updates.length, 0, 'a disposed plugin still ran a pass')
})

await check('APPLY_BACKOFF is the frozen pending-entry schedule', () => {
  assert.ok('APPLY_BACKOFF' in host, 'index.js does not export APPLY_BACKOFF')
  assert.deepEqual([...host.APPLY_BACKOFF], [50, 100, 250, 500, 1000], `APPLY_BACKOFF drifted: ${JSON.stringify([...host.APPLY_BACKOFF])}`)
  assert.equal(Object.isFrozen(host.APPLY_BACKOFF), true, 'APPLY_BACKOFF must be frozen')
})

/* ══ 6. client half ════════════════════════════════════════════════════════ */

await check('apply registers one plugins.bundle.config entry keyed by the package name, with no id/order/label, and the locale NS', () => {
  const options = clientContext.state.registered[0]?.options
  assert.equal(clientContext.state.injections[0], 'plugins.bundle.config', `slots.inject was called with ${String(clientContext.state.injections[0])}`)
  assert.equal(options?.name, 'plugins.bundle.config', `the slot name drifted to ${String(options?.name)}`)
  assert.equal(options?.key, 'dsh-compaction-tuner', `the config cell key drifted to ${String(options?.key)}`)
  assert.equal(options?.id, undefined, 'a keyed config cell carries no list id')
  assert.equal(options?.order, undefined, 'a keyed config cell carries no order: the page dispatches by key')
  assert.equal(options?.label, undefined, 'a keyed config cell carries no label: the page owns its heading')
  assert.equal(options?.locale, 'compaction-tuner', `the locale NS drifted to ${String(options?.locale)}`)
  assert.equal(clientContext.state.effects.length, 1, `apply registered ${clientContext.state.effects.length} effects, expected 1`)
  assert.equal(clientContext.state.effects[0], 'dsh-compaction-tuner: dictionaries', `the effect label drifted to ${String(clientContext.state.effects[0])}`)
})

await check('apply registers one dictionary under the entry id carrying both en and zh', () => {
  const record = clientContext.state.dictionaries[0]
  assert.equal(clientContext.state.dictionaries.length, 1, `apply registered ${clientContext.state.dictionaries.length} dictionaries`)
  assert.equal(record?.ns, 'compaction-tuner', `the dictionary NS drifted to ${String(record?.ns)}`)
  const en = record?.dictionary?.en
  const zh = record?.dictionary?.zh
  assert.equal(typeof en, 'object', 'the dictionary is missing its en table')
  assert.equal(typeof zh, 'object', 'the dictionary is missing its zh table')
  for (const key of Object.keys(en)) {
    assert.ok(typeof zh[key] === 'string' && zh[key].length > 0, `zh is missing the key "${key}"`)
  }
  for (const key of [
    'title', 'intro', 'note.defaults',
    'action.resetDefaults', 'note.resetDefaults',
    'perModel.heading', 'perModel.description', 'perModel.provider', 'perModel.model',
    'perModel.add', 'perModel.remove', 'perModel.none', 'perModel.loading',
    'perModel.unavailable', 'perModel.error', 'perModel.empty', 'perModel.outOfCatalog',
    'action.save', 'action.saving', 'status.loading', 'status.unavailable', 'status.readOnly', 'status.saved',
    'error.refused', 'error.retainOrder', 'error.thresholdRange', 'error.retainRange',
    'error.modelPoliciesCap',
    'error.headroomTokens', 'error.retainTokens', 'error.retentionExclusive', 'error.maxTokens',
    'error.maxTokensResolved', 'error.overflowRetries', 'error.summarizationPair', 'error.modelPoliciesJson',
    'error.modelPolicies', 'error.quoteRange', 'error.quoteTokens', 'error.boolean',
    'error.summaryOmissions', 'error.pressureFailures', 'error.minSummaryTokens',
    'error.minSummaryTokensCap', 'error.summaryToolResultLimits', 'error.summaryToolResultLimitsFit',
    'limits.thresholdChars', 'limits.headChars', 'limits.tailChars',
  ]) {
    assert.ok(typeof en[key] === 'string' && en[key].length > 0, `en is missing the key "${key}"`)
  }
})

await check('the en and zh dictionaries agree, and no English copy carries CJK text', () => {
  const record = clientContext.state.dictionaries[0]
  const en = record.dictionary.en
  const zh = record.dictionary.zh
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), 'the en and zh dictionaries do not carry identical key sets')
  // The exact bug this check exists for: a translated sentence pasted into the
  // English table renders on the English plugin page.
  const cjk = /[\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/
  for (const [key, value] of Object.entries(en)) {
    assert.ok(!cjk.test(value), `the English dictionary value for "${key}" contains CJK text: ${value}`)
  }
  assert.ok(
    en['field.modelPolicies.description'].includes('Leave the table empty'),
    'the en modelPolicies copy lost the empty-table rule',
  )
  assert.ok(
    cjk.test(zh['field.modelPolicies.description']) && zh['field.modelPolicies.description'].includes('\u7559\u7a7a'),
    `the zh modelPolicies copy does not carry the empty-table translation: ${zh['field.modelPolicies.description']}`,
  )
})

await check('the section injects the shared config form and its translator', () => {
  const face = clientContext.state.registered[0].options.inject()
  assert.equal(face?.form, clientContext.form, 'the injected face must expose the configForms.get() form')
  assert.equal(typeof face?.t, 'function', 'the injected face must expose a translator')
  assert.deepEqual(clientContext.state.formRequests, ['compaction-tuner'], `configForms.get() was called as ${JSON.stringify(clientContext.state.formRequests)}`)
})

await check('the dictionary carries the code default and the allowed range for every owned key', () => {
  const en = clientContext.state.dictionaries[0].dictionary.en
  const zh = clientContext.state.dictionaries[0].dictionary.zh
  for (const option of host.TUNE_OPTIONS) {
    for (const suffix of ['label', 'description', 'unit', 'default']) {
      const key = `field.${option.key}.${suffix}`
      assert.ok(typeof en[key] === 'string' && en[key].length > 0, `en is missing "${key}"`)
      assert.ok(typeof zh[key] === 'string' && zh[key].length > 0, `zh is missing "${key}"`)
    }
    assert.ok(
      en[`field.${option.key}.default`].includes(option.defaultText),
      `the en default copy for ${option.key} does not name the host defaultText "${option.defaultText}": ${en[`field.${option.key}.default`]}`,
    )
    // zh is translated, so only the literals of the default text have to survive
    // it; the numbers/booleans/array are what could drift.
    for (const literal of option.defaultText.match(/\d+(?:\.\d+)?|true|false|\[\]|''/g) ?? []) {
      assert.ok(
        zh[`field.${option.key}.default`].includes(literal),
        `the zh default copy for ${option.key} is missing the literal ${literal}: ${zh[`field.${option.key}.default`]}`,
      )
    }
    // The unit copy carries the core allowed range; the trailing parenthetical of
    // the metadata is a UI detail, so only the leading range clause is compared.
    // The modelPolicies entry schema is long, so its unit is a one-line summary.
    if (option.kind === 'modelPolicies') {
      assert.ok(/array/i.test(en[`field.${option.key}.unit`]), `the en unit for ${option.key} must say it is an array: ${en[`field.${option.key}.unit`]}`)
    } else if (option.kind === 'toolResultLimits') {
      assert.ok(/object/i.test(en[`field.${option.key}.unit`]), `the en unit for ${option.key} must say it is an object: ${en[`field.${option.key}.unit`]}`)
    } else {
      const coreRange = option.range.split(';')[0].replace(/\s*\(.*\)$/, '')
      assert.ok(
        en[`field.${option.key}.unit`].includes(coreRange),
        `the en range copy for ${option.key} does not match the host range "${option.range}": ${en[`field.${option.key}.unit`]}`,
      )
    }
  }
  // There is no install-seed note any more: the bundle seeds nothing. The page
  // states that the code defaults are what a fresh install runs.
  assert.ok(en['note.defaults'].includes('code default'), 'the page must state that each field shows the upstream code default')
  assert.ok(en['note.seed'] === undefined && zh['note.seed'] === undefined, 'the removed install-seed note is still in the dictionary')
})

await check('a ready snapshot renders one labelled control per owned option, in TUNE_KEYS order', async () => {
  const ui = mountSection(readySnapshot(7))
  await ui.settle()
  const en = clientContext.state.dictionaries[0].dictionary.en
  const labels = findAll(ui.tree(), node => node.type === 'label' && node.props?.className === 'dct-field-label')
  assert.equal(labels.length, TUNE_ORDER.length, `expected ${TUNE_ORDER.length} top-level field labels, rendered ${labels.length}`)
  labels.forEach((label, index) => {
    const key = TUNE_ORDER[index]
    assert.equal(directText(label), en[`field.${key}.label`], `field ${index} is not the ${key} field`)
    assert.ok(typeof label.props.htmlFor === 'string' && label.props.htmlFor.length > 0, `the ${key} label has no htmlFor`)
    if (key === 'modelPolicies') {
      // The composite editor is one labelled group, not a single control.
      const group = findAll(ui.tree(), node => node.props?.id === label.props.htmlFor)[0]
      assert.equal(group?.props?.className, 'dct-permodel', 'the modelPolicies label does not point at the per-model editor')
      return
    }
    if (key === 'summaryToolResultLimits') {
      // The three number boxes are one labelled group, not a single control.
      const group = findAll(ui.tree(), node => node.props?.id === label.props.htmlFor)[0]
      assert.equal(group?.props?.className, 'dct-limits', 'the summaryToolResultLimits label does not point at the limits editor')
      return
    }
    const control = findAll(ui.tree(), node => node.type === 'input' && node.props.id === label.props.htmlFor)[0]
    assert.ok(control !== undefined, `no <input> carries the id the ${key} label points at`)
    assert.equal(control.props.disabled, false, `a writable ready snapshot must not disable the ${key} control`)
  })
  // Seeding: ONLY the raw stored user layer is shown. The fixture stores the
  // legacy thresholdRatio/retainRatio pair; every other field is blank, even
  // though `snapshot.value` carries the resolved defaults.
  assert.equal(controlOf(ui, 'thresholdRatio').props.value, '0.5', 'thresholdRatio did not seed from the snapshot')
  assert.equal(controlOf(ui, 'headroomTokens').props.value, '', 'an absent headroomTokens must render blank, not the resolved default')
  assert.equal(controlOf(ui, 'headroomTokens').props.placeholder, '32768', 'a blank headroomTokens must display its upstream default as a placeholder')
  assert.equal(controlOf(ui, 'retainTail').props.checked, false, 'a blank retainTail must render unchecked')
  assert.equal(controlOf(ui, 'retainTail').props.type, 'checkbox', 'retainTail must render as a checkbox')
  assert.equal(controlOf(ui, 'retainRatio').props.value, '0.15', 'retainRatio did not seed from the snapshot')
  assert.equal(controlOf(ui, 'retainTokens').props.value, '', 'an unset retainTokens must render blank')
  assert.equal(controlOf(ui, 'quoteRatio').props.value, '', 'an absent quoteRatio must render blank')
  assert.equal(controlOf(ui, 'quoteRatio').props.placeholder, '0.16', 'a blank quoteRatio must display its upstream default as a placeholder')
  assert.equal(controlOf(ui, 'quoteTokens').props.value, '', 'an absent quoteTokens must render blank')
  assert.equal(controlOf(ui, 'quoteBeforeSummary').props.checked, false, 'a blank quoteBeforeSummary must render unchecked')
  assert.equal(controlOf(ui, 'quoteBeforeSummary').props.type, 'checkbox', 'quoteBeforeSummary must render as a checkbox')
  assert.equal(controlOf(ui, 'includeFailedToolCalls').props.checked, false, 'a blank includeFailedToolCalls must render unchecked')
  assert.equal(controlOf(ui, 'includeFailedToolCalls').props.type, 'checkbox', 'includeFailedToolCalls must render as a checkbox')
  assert.equal(controlOf(ui, 'summarizationProvider').props.value, '', 'summarizationProvider did not seed from the snapshot')
  assert.equal(controlOf(ui, 'summarizationModel').props.value, '', 'summarizationModel did not seed from the snapshot')
  assert.equal(controlOf(ui, 'maxTokens').props.value, '', 'an unset maxTokens must render blank')
  assert.equal(controlOf(ui, 'minSummaryTokens').props.value, '', 'an unset minSummaryTokens must render blank')
  assert.equal(controlOf(ui, 'maxSummaryOmissions').props.value, '', 'an absent maxSummaryOmissions must render blank')
  assert.equal(summaryLimitBox(ui, 'thresholdChars').props.value, '', 'an absent summary tool-result threshold must render blank')
  assert.equal(summaryLimitBox(ui, 'headChars').props.value, '', 'an absent summary tool-result head budget must render blank')
  assert.equal(summaryLimitBox(ui, 'tailChars').props.value, '', 'an absent summary tool-result tail budget must render blank')
  assert.equal(controlOf(ui, 'maxPressureFailures').props.value, '', 'an absent maxPressureFailures must render blank')
  assert.equal(controlOf(ui, 'maxOverflowRetries').props.value, '', 'an absent maxOverflowRetries must render blank')
  assert.equal(controlOf(ui, 'auto').props.checked, false, 'a blank auto must render unchecked')
  assert.equal(controlOf(ui, 'auto').props.type, 'checkbox', 'auto must render as a checkbox')
  // The stored table is empty, so the editor renders the empty-table note and
  // the picker, with no override card.
  assert.equal(perModelEntries(ui).length, 0, 'an empty stored table must render no override card')
  assert.equal(perModelEditor(ui) !== undefined, true, 'the modelPolicies field is not the per-model editor')
  assert.equal(perModelSelect(ui, 'provider') !== undefined, true, 'the catalog picker did not render a provider select')
  assert.equal(ui.saveButton().props.disabled, true, 'Save must be disabled while the draft equals the snapshot')
  assert.equal(renderedText(ui.tree()).includes('«missing:'), false, `the page rendered a missing dictionary key: ${renderedText(ui.tree())}`)
})

await check('a fresh install (empty stored user layer) renders EVERY field blank, ignoring snapshot.value defaults', async () => {
  // The snapshot's `value` carries the schema-resolved defaults, but its raw
  // `user` layer is empty: the page must seed from `user` alone. Blank fields
  // display the effective upstream default as a placeholder and submit `unset`.
  const snapshot = readySnapshot(1, {})
  assert.equal(snapshot.value.thresholdRatio, 0.9, 'the fixture value must still carry the resolved default')
  const ui = mountSection(snapshot)
  for (const key of TUNE_ORDER) {
    if (key === 'summaryToolResultLimits') {
      for (const subKey of ['thresholdChars', 'headChars', 'tailChars']) {
        assert.equal(summaryLimitBox(ui, subKey).props.value, '', `an absent summaryToolResultLimits.${subKey} must render blank`)
      }
      continue
    }
    if (key === 'modelPolicies') {
      assert.equal(perModelEntries(ui).length, 0, 'an absent modelPolicies table must render no override card')
      continue
    }
    const control = controlOf(ui, key)
    if (control.props.type === 'checkbox') {
      assert.equal(control.props.checked, false, `an absent ${key} must render unchecked`)
    } else {
      assert.equal(control.props.value, '', `an absent ${key} must render blank`)
    }
  }
  assert.equal(controlOf(ui, 'headroomTokens').props.placeholder, '32768', 'the blank headroomTokens must display its upstream default')
  assert.equal(controlOf(ui, 'retainRatio').props.placeholder, '0.16', 'the blank retainRatio must display its upstream default')
  assert.equal(controlOf(ui, 'maxTokens').props.placeholder, '65536', 'the blank maxTokens must display the effective 65536 when no headroom is set')
  assert.equal(controlOf(ui, 'minSummaryTokens').props.placeholder, '16384', 'the blank minSummaryTokens must display the derived min(16384, 65536)')
  assert.equal(ui.saveButton().props.disabled, true, 'a fresh install has nothing dirty to save')
  setField(ui, 'thresholdRatio', '0.7')
  await clickSave(ui)
  assert.equal(ui.form.writes.length, 1, 'the fresh-install draft was not writable')
  const ops = Object.fromEntries(JSON.parse(JSON.stringify(ui.form.writes[0].ops)).map(op => [op.path[0], op]))
  for (const key of TUNE_ORDER) {
    if (key === 'thresholdRatio') {
      assert.deepEqual(ops[key], { op: 'set', path: ['thresholdRatio'], value: 0.7 }, 'the edited thresholdRatio must be set')
    } else {
      assert.deepEqual(ops[key], { op: 'unset', path: [key] }, `an untouched blank ${key} must stay unset`)
    }
  }
})

await check('an explicit top-level boolean can be cleared back to unset from its Default action', async () => {
  const en = clientContext.state.dictionaries[0].dictionary.en
  const ui = mountSection(readySnapshot(7, storedValue({
    retainTail: true,
    auto: false,
    quoteBeforeSummary: true,
    includeFailedToolCalls: false,
  })))
  await ui.settle()
  assert.equal(controlOf(ui, 'retainTail').props.checked, true, 'a stored true boolean must render checked')
  assert.equal(controlOf(ui, 'auto').props.checked, false, 'a stored false boolean must render unchecked')
  const clearRetain = clearButtonOf(ui, 'retainTail')
  const clearAuto = clearButtonOf(ui, 'auto')
  assert.ok(clearRetain !== undefined, 'a stored true boolean rendered no Default action')
  assert.ok(clearAuto !== undefined, 'a stored false boolean rendered no Default action')
  assert.equal(clearRetain.props.type, 'button', 'the boolean Default action is not a plain button')
  assert.equal(clearRetain.props.disabled, false, 'a stored true boolean disabled its Default action')
  assert.ok(String(clearRetain.props['aria-label']).includes(en['field.retainTail.label']), `the Default action has no accessible name naming its field: ${String(clearRetain.props['aria-label'])}`)
  assert.equal(directText(clearRetain), en['boolean.clear'], 'the boolean Default action copy drifted')
  clearRetain.props.onClick()
  assert.equal(controlOf(ui, 'retainTail').props.checked, false, 'clearing retainTail left the checkbox checked')
  assert.equal(clearButtonOf(ui, 'retainTail').props.disabled, true, 'a cleared boolean still offered a Default action')
  clearAuto.props.onClick()
  assert.equal(clearButtonOf(ui, 'auto').props.disabled, true, 'a cleared false boolean still offered a Default action')
  await clickSave(ui)
  assert.equal(ui.form.writes.length, 1, `expected one atomic write, got ${ui.form.writes.length}`)
  const ops = Object.fromEntries(JSON.parse(JSON.stringify(ui.form.writes[0].ops)).map(op => [op.path[0], op]))
  assert.deepEqual(ops.retainTail, { op: 'unset', path: ['retainTail'] }, 'clearing retainTail did not submit unset')
  assert.deepEqual(ops.auto, { op: 'unset', path: ['auto'] }, 'clearing auto did not submit unset')
  assert.deepEqual(ops.quoteBeforeSummary, { op: 'set', path: ['quoteBeforeSummary'], value: true }, 'an untouched explicit true boolean was not preserved')
  assert.deepEqual(ops.includeFailedToolCalls, { op: 'set', path: ['includeFailedToolCalls'], value: false }, 'an untouched explicit false boolean was not preserved')
})

await check('staging a boolean and then clearing it returns to unset and restores the clean state', async () => {
  const ui = mountSection(readySnapshot(7))
  await ui.settle()
  assert.equal(clearButtonOf(ui, 'auto').props.disabled, true, 'a blank boolean offered a Default action')
  setField(ui, 'auto', 'true')
  assert.equal(controlOf(ui, 'auto').props.checked, true, 'staging true did not check the boolean')
  assert.equal(clearButtonOf(ui, 'auto').props.disabled, false, 'a staged true boolean disabled its Default action')
  clearButtonOf(ui, 'auto').props.onClick()
  assert.equal(controlOf(ui, 'auto').props.checked, false, 'clearing a staged true boolean left it checked')
  assert.equal(clearButtonOf(ui, 'auto').props.disabled, true, 'a staged-then-cleared boolean still offered a Default action')
  assert.equal(ui.saveButton().props.disabled, true, 'clearing a staged boolean back to the snapshot left Save enabled')
})

await check('an explicit per-model boolean can be cleared without removing the provider/model entry', async () => {
  const en = clientContext.state.dictionaries[0].dictionary.en
  const ui = mountSection(readySnapshot(7, storedValue({
    modelPolicies: [{ provider: 'o', model: 'm', retainTail: true, quoteBeforeSummary: false, thresholdRatio: 0.4 }],
  })))
  await ui.settle()
  assert.equal(perModelEntries(ui).length, 1, 'the stored override did not render')
  const clearTail = perModelClear(ui, 0, 'retainTail')
  const clearQuote = perModelClear(ui, 0, 'quoteBeforeSummary')
  assert.ok(clearTail !== undefined, 'a stored per-model true boolean rendered no Default action')
  assert.ok(clearQuote !== undefined, 'a stored per-model false boolean rendered no Default action')
  assert.equal(clearTail.props.disabled, false, 'a stored per-model true boolean disabled its Default action')
  assert.equal(perModelClear(ui, 0, 'includeFailedToolCalls').props.disabled, true, 'an absent per-model boolean offered a Default action')
  assert.ok(String(clearTail.props['aria-label']).includes(en['field.retainTail.label']), `the per-model Default action has no accessible name naming its field: ${String(clearTail.props['aria-label'])}`)
  assert.equal(directText(clearTail), en['perModel.clear'], 'the per-model Default action copy drifted')
  clearTail.props.onClick()
  // Re-read the second card button after the first clear re-rendered the draft.
  perModelClear(ui, 0, 'quoteBeforeSummary').props.onClick()
  assert.equal(perModelBox(ui, 0, 'retainTail').props.checked, false, 'clearing a per-model true boolean left it checked')
  assert.equal(perModelClear(ui, 0, 'retainTail').props.disabled, true, 'a cleared per-model boolean still offered a Default action')
  assert.equal(perModelClear(ui, 0, 'quoteBeforeSummary').props.disabled, true, 'a cleared per-model false boolean still offered a Default action')
  await clickSave(ui)
  const policiesOp = JSON.parse(JSON.stringify(ui.form.writes[0].ops)).find(op => op.path[0] === 'modelPolicies')
  assert.deepEqual(
    policiesOp,
    { op: 'set', path: ['modelPolicies'], value: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }] },
    `clearing per-model booleans emitted the wrong table: ${JSON.stringify(policiesOp)}`,
  )
  assert.equal(perModelEntries(ui).length, 1, 'clearing per-model booleans removed the provider/model entry')
})

await check('useSyncExternalStore gets one stable useCallback-wrapped bound pair, not bare methods', () => {
  const ui = mountSection(readySnapshot(7))
  const bare = ui.form.subscribe
  assert.throws(() => bare(() => {}), TypeError, 'the form double must prove the controller methods need their receiver')
  setField(ui, 'retainRatio', '0.1')
  const calls = ui.subscribeCalls()
  assert.ok(calls.length >= 2, `expected a re-render to add a uSES call, saw ${calls.length}`)
  assert.notEqual(calls[0].subscribe, BoundForm.prototype.subscribe, 'uSES was handed the bare prototype method')
  assert.notEqual(calls[0].getSnapshot, BoundForm.prototype.getSnapshot, 'uSES was handed the bare prototype method')
  assert.ok(calls.every(call => call.subscribe === calls[0].subscribe), 'the subscribe identity changed between renders, forcing a resubscribe')
  assert.ok(calls.every(call => call.getSnapshot === calls[0].getSnapshot), 'the getSnapshot identity changed between renders')
})

await check('a valid draft issues exactly ONE mutate with one op per option and the snapshot revision', async () => {
  const ui = mountSection(readySnapshot(7))
  setField(ui, 'retainRatio', '0.1')
  assert.equal(ui.saveButton().props.disabled, false, 'Save must enable once the draft differs from the snapshot')
  await clickSave(ui)
  assert.equal(ui.form.writes.length, 1, `expected exactly one mutate call, got ${ui.form.writes.length}`)
  const write = ui.form.writes[0]
  // The ops come from the vm realm, so compare normalized JSON rather than
  // across two Object prototypes.
  assert.deepEqual(JSON.parse(JSON.stringify(write.ops)), [
    { op: 'set', path: ['thresholdRatio'], value: 0.5 },
    { op: 'unset', path: ['headroomTokens'] },
    { op: 'unset', path: ['retainTail'] },
    { op: 'set', path: ['retainRatio'], value: 0.1 },
    { op: 'unset', path: ['retainTokens'] },
    { op: 'unset', path: ['quoteRatio'] },
    { op: 'unset', path: ['quoteTokens'] },
    { op: 'unset', path: ['quoteBeforeSummary'] },
    { op: 'unset', path: ['includeFailedToolCalls'] },
    { op: 'unset', path: ['summarizationProvider'] },
    { op: 'unset', path: ['summarizationModel'] },
    { op: 'unset', path: ['maxTokens'] },
    { op: 'unset', path: ['minSummaryTokens'] },
    { op: 'unset', path: ['maxSummaryOmissions'] },
    { op: 'unset', path: ['summaryToolResultLimits'] },
    { op: 'unset', path: ['maxPressureFailures'] },
    { op: 'unset', path: ['maxOverflowRetries'] },
    { op: 'unset', path: ['modelPolicies'] },
    { op: 'unset', path: ['auto'] },
  ], `the atomic write ops drifted: ${JSON.stringify(write.ops)}`)
  assert.equal(write.revision, 7, `the mutate revision is ${String(write.revision)}, expected the snapshot revision 7`)
  // Option (ii): the separate post-save confirmation is gone, so the standing
  // restart-required notice below the Save button is the post-save message.
  assert.ok(renderedText(ui.tree()).includes(clientContext.state.dictionaries[0].dictionary.en['restart.note']), `the post-save restart notice is not rendered: ${renderedText(ui.tree())}`)
  assert.equal(findAll(ui.tree(), node => node.props?.className === 'dct-saved').length, 0, 'the removed post-save confirmation line is rendered again')
  assert.equal(ui.alerts().length, 0, `a clean save rendered ${ui.alerts().length} error alert(s)`)
})

await check('the token retention form clears the ratio, and a blank optional field is an unset op', async () => {
  const ui = mountSection(readySnapshot(7))
  setField(ui, 'retainRatio', '')
  setField(ui, 'retainTokens', '4096')
  setField(ui, 'maxTokens', '2048')
  await clickSave(ui)
  assert.equal(ui.form.writes.length, 1, 'the token-form draft was not writable')
  const ops = JSON.parse(JSON.stringify(ui.form.writes[0].ops))
  const byPath = Object.fromEntries(ops.map(op => [op.path[0], op]))
  assert.deepEqual(byPath.retainRatio, { op: 'unset', path: ['retainRatio'] }, 'the ratio side of the retention pair must be unset')
  assert.deepEqual(byPath.retainTokens, { op: 'set', path: ['retainTokens'], value: 4096 }, 'the token side of the retention pair must be set')
  assert.deepEqual(byPath.maxTokens, { op: 'set', path: ['maxTokens'], value: 2048 }, 'an explicit maxTokens must be set, not derived')
})

await check('a valid per-model override is submitted as one modelPolicies array op', async () => {
  const ui = mountSection(readySnapshot(7))
  await ui.settle()
  // Add the catalog's first provider/model and fill one policy box: the box
  // holds raw text, so the op proves the save path normalized it to a number.
  perModelAdd(ui).props.onClick()
  assert.equal(perModelEntries(ui).length, 1, 'the Add action did not create an override card')
  setPolicyBox(ui, 0, 'thresholdRatio', '0.4')
  assert.equal(ui.saveButton().props.disabled, false, 'a filled override must make the draft dirty')
  await clickSave(ui)
  assert.equal(ui.form.writes.length, 1, 'a valid modelPolicies table was refused locally')
  const op = JSON.parse(JSON.stringify(ui.form.writes[0].ops)).find(candidate => candidate.path[0] === 'modelPolicies')
  assert.deepEqual(
    op,
    { op: 'set', path: ['modelPolicies'], value: [{ provider: 'openai', model: 'gpt-5', thresholdRatio: 0.4 }] },
    `the modelPolicies op drifted: ${JSON.stringify(op)}`,
  )
  // An `auto: false` toggle must ride the same atomic write as a boolean.
  const ui2 = mountSection(readySnapshot(7))
  setField(ui2, 'auto', 'false')
  await clickSave(ui2)
  const autoOp = JSON.parse(JSON.stringify(ui2.form.writes[0].ops)).find(candidate => candidate.path[0] === 'auto')
  assert.deepEqual(autoOp, { op: 'set', path: ['auto'], value: false }, `the auto toggle op drifted: ${JSON.stringify(autoOp)}`)
})

await check('every client-side cross-field refusal mirrors the Host rule, and NO mutate is sent', async () => {
  const en = clientContext.state.dictionaries[0].dictionary.en
  const cases = [
    ['retainRatio at or above the threshold under retainTail', { retainTail: 'true', retainRatio: '0.9' }, 'error.retainOrder'],
    ['retainRatio outside (0, 1]', { retainRatio: '1.5' }, 'error.retainRange'],
    ['both retention forms', { retainRatio: '0.15', retainTokens: '1000' }, 'error.retentionExclusive'],
    ['retainTokens fractional', { retainTokens: '1.5' }, 'error.retainTokens'],
    ['headroomTokens fractional', { headroomTokens: '1.5' }, 'error.headroomTokens'],
    ['headroomTokens 0 with no maxTokens', { headroomTokens: '0' }, 'error.maxTokensResolved'],
    ['maxTokens 0', { maxTokens: '0' }, 'error.maxTokens'],
    ['quoteRatio outside (0, 1]', { quoteRatio: '1.2' }, 'error.quoteRange'],
    ['quoteTokens negative', { quoteTokens: '-1' }, 'error.quoteTokens'],
    ['quoteTokens fractional', { quoteTokens: '1.5' }, 'error.quoteTokens'],
    ['maxSummaryOmissions fractional', { maxSummaryOmissions: '1.5' }, 'error.summaryOmissions'],
    ['maxPressureFailures zero', { maxPressureFailures: '0' }, 'error.pressureFailures'],
    ['maxPressureFailures fractional', { maxPressureFailures: '1.5' }, 'error.pressureFailures'],
    ['minSummaryTokens zero', { minSummaryTokens: '0' }, 'error.minSummaryTokens'],
    ['minSummaryTokens above the resolved cap', { minSummaryTokens: '70000' }, 'error.minSummaryTokensCap'],
    ['maxOverflowRetries negative', { maxOverflowRetries: '-1' }, 'error.overflowRetries'],
    ['summary provider without its model', { summarizationProvider: 'openai' }, 'error.summarizationPair'],
    ['thresholdRatio 1.2', { thresholdRatio: '1.2' }, 'error.thresholdRange'],
    ['headroomTokens unsafe integer', { headroomTokens: '9007199254740993' }, 'error.headroomTokens'],
    ['headroomTokens exponent overflow', { headroomTokens: '1e21' }, 'error.headroomTokens'],
    ['headroomTokens hexadecimal', { headroomTokens: '0x10' }, 'error.headroomTokens'],
    ['maxSummaryOmissions hexadecimal', { maxSummaryOmissions: '0x2' }, 'error.summaryOmissions'],
    ['retainTokens unsafe integer', { retainTokens: '1e21' }, 'error.retainTokens'],
    ['maxTokens unsafe integer', { maxTokens: '9007199254740993' }, 'error.maxTokens'],
  ]
  for (const [label, fields, errorKey] of cases) {
    const ui = mountSection(readySnapshot(7))
    for (const [key, text] of Object.entries(fields)) setField(ui, key, text)
    await clickSave(ui)
    assert.equal(ui.form.writes.length, 0, `${label}: a locally invalid draft reached the Host: ${JSON.stringify(ui.form.writes)}`)
    const alerts = ui.alerts()
    assert.equal(alerts.length, 1, `${label}: expected one role="alert" node, got ${alerts.length}`)
    assert.equal(directText(alerts[0]), en[errorKey], `${label}: the refusal copy drifted: ${directText(alerts[0])}`)
  }
  for (const [label, limits, errorKey] of [
    ['summaryToolResultLimits does not fit', [['thresholdChars', '100']], 'error.summaryToolResultLimitsFit'],
    ['summaryToolResultLimits thresholdChars 0', [['thresholdChars', '0']], 'error.summaryToolResultLimits'],
    ['summaryToolResultLimits headChars negative', [['headChars', '-1']], 'error.summaryToolResultLimits'],
    ['summaryToolResultLimits tailChars fractional', [['tailChars', '1.5']], 'error.summaryToolResultLimits'],
  ]) {
    const ui = mountSection(readySnapshot(7))
    for (const [key, text] of limits) setSummaryLimit(ui, key, text)
    await clickSave(ui)
    assert.equal(ui.form.writes.length, 0, `${label}: a locally invalid draft reached the Host: ${JSON.stringify(ui.form.writes)}`)
    const alerts = ui.alerts()
    assert.equal(alerts.length, 1, `${label}: expected one role="alert" node, got ${alerts.length}`)
    assert.equal(directText(alerts[0]), en[errorKey], `${label}: the refusal copy drifted: ${directText(alerts[0])}`)
  }
  // Without retainTail the retained ratio is ignored upstream, so a ratio above
  // the threshold must pass the page's local check too.
  const allowed = mountSection(readySnapshot(7))
  setField(allowed, 'retainRatio', '0.9')
  await clickSave(allowed)
  assert.equal(allowed.form.writes.length, 1, 'a retained ratio above the threshold without retainTail must be writable')
  const allowedRatio = JSON.parse(JSON.stringify(allowed.form.writes[0].ops)).find(op => op.path[0] === 'retainRatio')
  assert.equal(allowedRatio.value, 0.9, 'the retained ratio without retainTail was not submitted')
  // The per-model rules are reachable through the picker's own boxes and through
  // a stored table a direct `settings.mutate` could have written (the docs name
  // that bypass as possible). Each case fills a box or seeds a stored table,
  // makes the draft dirty through another field, and asserts the same refusal.
  const perModelCases = [
    ['per-model retainRatio at or above the threshold under retainTail', { boxes: [['retainTail', 'true'], ['retainRatio', '0.9']] }, 'error.modelPolicies'],
    ['per-model retainRatio outside (0, 1]', { boxes: [['retainRatio', '1.5']] }, 'error.modelPolicies'],
    ['per-model both retention forms', { boxes: [['retainRatio', '0.1'], ['retainTokens', '100']] }, 'error.modelPolicies'],
    ['per-model retainTokens fractional', { boxes: [['retainTokens', '1.5']] }, 'error.modelPolicies'],
    ['per-model headroomTokens hexadecimal', { boxes: [['headroomTokens', '0x10']] }, 'error.modelPolicies'],
    ['per-model maxTokens 0', { boxes: [['maxTokens', '0']] }, 'error.modelPolicies'],
    ['per-model quoteRatio out of range', { boxes: [['quoteRatio', '1.5']] }, 'error.modelPolicies'],
    ['per-model maxSummaryOmissions negative', { boxes: [['maxSummaryOmissions', '-1']] }, 'error.modelPolicies'],
    ['per-model maxPressureFailures zero', { boxes: [['maxPressureFailures', '0']] }, 'error.modelPolicies'],
    ['per-model minSummaryTokens above its cap', { boxes: [['maxTokens', '100'], ['minSummaryTokens', '200']] }, 'error.modelPolicies'],
    ['per-model summaryToolResultLimits does not fit', { limits: [['thresholdChars', '100']] }, 'error.modelPolicies'],
    ['per-model summary provider without its model', { boxes: [['summarizationProvider', 'openai']] }, 'error.modelPolicies'],
    ['a stored table that is not an array', { snapshot: { modelPolicies: { provider: 'openai' } } }, 'error.modelPolicies'],
    ['a stored duplicate target', { snapshot: { modelPolicies: [{ provider: 'o', model: 'm', thresholdRatio: 0.2 }, { provider: 'o', model: 'm', thresholdRatio: 0.3 }] } }, 'error.modelPolicies'],
    ['a stored entry with a bogus key', { snapshot: { modelPolicies: [{ provider: 'o', model: 'm', thresholdRatio: 0.2, bogus: 1 }] } }, 'error.modelPolicies'],
    ['a stored entry with an invalid summaryToolResultLimits', { snapshot: { modelPolicies: [{ provider: 'o', model: 'm', summaryToolResultLimits: { bogus: 1 } }] } }, 'error.modelPolicies'],
    ['a stored entry with a zero resolved cap', { snapshot: { modelPolicies: [{ provider: 'o', model: 'm', headroomTokens: 0 }] } }, 'error.modelPoliciesCap'],
  ]
  for (const [label, spec, errorKey] of perModelCases) {
    const ui = mountSection(readySnapshot(7, storedValue(spec.snapshot ?? { modelPolicies: [{ provider: 'o', model: 'm' }] })))
    if (spec.boxes !== undefined) {
      await ui.settle()
      for (const [key, text] of spec.boxes) setPolicyBox(ui, 0, key, text)
    }
    if (spec.limits !== undefined) {
      await ui.settle()
      for (const [key, text] of spec.limits) setPolicyLimitBox(ui, 0, key, text)
    }
    // Make the draft dirty so Save is enabled; the invalid table is what must refuse.
    setField(ui, 'retainRatio', '0.1')
    await clickSave(ui)
    assert.equal(ui.form.writes.length, 0, `${label}: a locally invalid draft reached the Host: ${JSON.stringify(ui.form.writes)}`)
    const alerts = ui.alerts()
    assert.equal(alerts.length, 1, `${label}: expected one role="alert" node, got ${alerts.length}`)
    assert.equal(directText(alerts[0]), en[errorKey], `${label}: the refusal copy drifted: ${directText(alerts[0])}`)
  }
  // `error.modelPoliciesJson` is now UNREACHABLE from this page: the composite
  // editor always emits JSON.stringify output, so malformed JSON cannot be
  // typed. The key and the parse guard are kept as defence in depth (a future
  // raw path or a Host-side caller), and both dictionaries must still carry it.
  assert.ok(en['error.modelPoliciesJson'].length > 0, 'the retained defensive parse-failure copy is missing')
})

await check('the client mirrors the entry-cap rule and the unmanaged-table note', async () => {
  const en = clientContext.state.dictionaries[0].dictionary.en
  // The same entry is accepted once an explicit top-level cap exists, exactly
  // like upstream's per-entry resolution.
  const accepted = mountSection(readySnapshot(7, storedValue({ modelPolicies: [{ provider: 'o', model: 'm', headroomTokens: 0 }] })))
  setField(accepted, 'maxTokens', '4096')
  await clickSave(accepted)
  assert.equal(accepted.form.writes.length, 1, 'an explicit top-level cap must make the zero-headroom entry writable')
  const acceptedOp = JSON.parse(JSON.stringify(accepted.form.writes[0].ops)).find(candidate => candidate.path[0] === 'modelPolicies')
  assert.deepEqual(acceptedOp, { op: 'set', path: ['modelPolicies'], value: [{ provider: 'o', model: 'm', headroomTokens: 0 }] }, `the accepted per-model op drifted: ${JSON.stringify(acceptedOp)}`)
  // An empty table renders the "your presets keep their own table" note and is
  // submitted as `unset`, so the row never carries an explicit empty table.
  const empty = mountSection(readySnapshot(7))
  assert.ok(renderedText(empty.tree()).includes(en['note.modelPolicies']), 'the unmanaged-table note is not rendered while the table is empty')
  setField(empty, 'retainRatio', '0.1')
  await clickSave(empty)
  const policiesOp = JSON.parse(JSON.stringify(empty.form.writes[0].ops)).find(op => op.path[0] === 'modelPolicies')
  assert.deepEqual(policiesOp, { op: 'unset', path: ['modelPolicies'] }, `an empty table must be submitted as unset: ${JSON.stringify(policiesOp)}`)
  // A non-empty table must NOT show the note.
  const managed = mountSection(readySnapshot(7, storedValue({ modelPolicies: [{ provider: 'o', model: 'm' }] })))
  assert.equal(renderedText(managed.tree()).includes(en['note.modelPolicies']), false, 'the unmanaged-table note must not render for a non-empty table')
})

await check('the per-model picker prevents duplicates, keeps provider/model-only entries, and preserves an out-of-catalog override', async () => {
  const en = clientContext.state.dictionaries[0].dictionary.en
  // Duplicate prevention: once the selected pair has an override, Add disables.
  const ui = mountSection(readySnapshot(7))
  await ui.settle()
  assert.equal(perModelAdd(ui).props.disabled, false, 'Add must be enabled for a pair with no override')
  perModelAdd(ui).props.onClick()
  assert.equal(perModelEntries(ui).length, 1, 'the Add action did not create the override')
  assert.equal(perModelAdd(ui).props.disabled, true, 'Add must disable for a pair that already has an override')
  assert.equal(perModelBox(ui, 0, 'thresholdRatio') !== undefined, true, 'the new override rendered none of its seventeen boxes')
  // Removing the only override returns the table to `unset` on the next save.
  perModelRemove(ui, 0).props.onClick()
  assert.equal(perModelEntries(ui).length, 0, 'the remove action did not delete the override')
  setField(ui, 'retainRatio', '0.1')
  await clickSave(ui)
  const removedOp = JSON.parse(JSON.stringify(ui.form.writes[0].ops)).find(candidate => candidate.path[0] === 'modelPolicies')
  assert.deepEqual(removedOp, { op: 'unset', path: ['modelPolicies'] }, `removing the last override must submit unset: ${JSON.stringify(removedOp)}`)
  // An override whose seventeen boxes are all empty is KEPT as a
  // provider/model-only entry, and the page copy states that rule.
  const emptyDraft = mountSection(readySnapshot(7))
  await emptyDraft.settle()
  perModelAdd(emptyDraft).props.onClick()
  assert.ok(renderedText(emptyDraft.tree()).includes(en['perModel.description']), 'the page does not state the provider/model-only rule')
  setField(emptyDraft, 'retainRatio', '0.1')
  await clickSave(emptyDraft)
  const emptyOp = JSON.parse(JSON.stringify(emptyDraft.form.writes[0].ops)).find(candidate => candidate.path[0] === 'modelPolicies')
  assert.deepEqual(
    emptyOp,
    { op: 'set', path: ['modelPolicies'], value: [{ provider: 'openai', model: 'gpt-5' }] },
    `a provider/model-only entry must be kept: ${JSON.stringify(emptyOp)}`,
  )
  // An out-of-catalog saved override stays listed (marked), removable, and
  // survives a save driven by another field.
  const ghost = mountSection(readySnapshot(7, storedValue({ modelPolicies: [{ provider: 'ghost', model: 'phantom', thresholdRatio: 0.4 }] })))
  await ghost.settle()
  assert.equal(perModelEntries(ghost).length, 1, 'an out-of-catalog override was not listed')
  assert.ok(renderedText(ghost.tree()).includes(en['perModel.outOfCatalog']), 'an out-of-catalog override is not marked as such')
  setField(ghost, 'retainRatio', '0.1')
  await clickSave(ghost)
  const ghostOp = JSON.parse(JSON.stringify(ghost.form.writes[0].ops)).find(candidate => candidate.path[0] === 'modelPolicies')
  assert.deepEqual(
    ghostOp,
    { op: 'set', path: ['modelPolicies'], value: [{ provider: 'ghost', model: 'phantom', thresholdRatio: 0.4 }] },
    `an out-of-catalog override was dropped or rewritten: ${JSON.stringify(ghostOp)}`,
  )
})

await check('a stored row with obsolete keys enables Save and Save unsets them while preserving explicit values', async () => {
  const ui = mountSection(readySnapshot(7, {
    thresholdRatio: 0.3,
    headroomTokens: 65_536,
    retainAs: 'tail',
    compactionRetries: 1,
  }))
  await ui.settle()
  assert.equal(ui.saveButton().props.disabled, false, 'a row carrying obsolete keys must be saveable so the fallback can clean it')
  await clickSave(ui)
  assert.equal(ui.form.writes.length, 1, 'the stale-row save was not attempted')
  const ops = JSON.parse(JSON.stringify(ui.form.writes[0].ops))
  const byPath = Object.fromEntries(ops.map(op => [op.path[0], op]))
  assert.deepEqual(byPath.retainAs, { op: 'unset', path: ['retainAs'] }, 'the stored retainAs was not unset')
  assert.deepEqual(byPath.compactionRetries, { op: 'unset', path: ['compactionRetries'] }, 'the stored compactionRetries was not unset')
  assert.deepEqual(byPath.thresholdRatio, { op: 'set', path: ['thresholdRatio'], value: 0.3 }, 'the explicit thresholdRatio was not preserved')
  assert.deepEqual(byPath.headroomTokens, { op: 'set', path: ['headroomTokens'], value: 65_536 }, 'the explicit headroomTokens was not preserved')
})

await check('a stored modelPolicies entry with obsolete keys is stripped and kept, including provider/model-only entries', async () => {
  const withPolicy = mountSection(readySnapshot(7, {
    modelPolicies: [{ provider: 'o', model: 'm', compactionRetries: 1, retainAs: 'tail', thresholdRatio: 0.4 }],
  }))
  await withPolicy.settle()
  assert.equal(withPolicy.saveButton().props.disabled, false, 'a nested obsolete key must make Save available')
  await clickSave(withPolicy)
  const policyOp = JSON.parse(JSON.stringify(withPolicy.form.writes[0].ops)).find(op => op.path[0] === 'modelPolicies')
  assert.deepEqual(
    policyOp,
    { op: 'set', path: ['modelPolicies'], value: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }] },
    `the obsolete keys were not stripped: ${JSON.stringify(policyOp)}`,
  )
  const onlyTarget = mountSection(readySnapshot(7, {
    modelPolicies: [{ provider: 'o', model: 'm', quotePosition: 'beforeSummary' }],
  }))
  await onlyTarget.settle()
  await clickSave(onlyTarget)
  const onlyOp = JSON.parse(JSON.stringify(onlyTarget.form.writes[0].ops)).find(op => op.path[0] === 'modelPolicies')
  assert.deepEqual(
    onlyOp,
    { op: 'set', path: ['modelPolicies'], value: [{ provider: 'o', model: 'm' }] },
    `a provider/model-only entry must be kept after stripping: ${JSON.stringify(onlyOp)}`,
  )
})

await check('the Reset action blanks every managed key and one Save unsets all nineteen', async () => {
  const en = clientContext.state.dictionaries[0].dictionary.en
  // The fallbacks the cross-field checks use in reset mode must equal the host
  // code defaults, or a reset draft could be refused by a stale constant.
  const thresholdLiteral = /const DEFAULT_THRESHOLD_RATIO = ([0-9.]+);/.exec(clientSource)
  const headroomLiteral = /const DEFAULT_HEADROOM_TOKENS = ([\d_]+);/.exec(clientSource)
  assert.ok(thresholdLiteral !== null && headroomLiteral !== null, 'the client reset fallbacks are not declared')
  assert.equal(Number(thresholdLiteral[1]), host.DEFAULT_TUNE.thresholdRatio, 'the client threshold fallback drifted from the host default')
  assert.equal(Number(headroomLiteral[1].replace(/_/g, '')), host.DEFAULT_TUNE.headroomTokens, 'the client headroom fallback drifted from the host default')

  const ui = mountSection(readySnapshot(7, storedValue({
    thresholdRatio: 0.5,
    retainRatio: 0.15,
    quoteTokens: 4096,
    modelPolicies: [{ provider: 'o', model: 'm', thresholdRatio: 0.4 }],
  })))
  await ui.settle()
  const reset = resetButton(ui)
  assert.ok(reset !== undefined, 'the Reset action is not rendered')
  assert.equal(reset.props.disabled, false, 'Reset must be enabled on a writable page')
  assert.equal(ui.saveButton().props.disabled, true, 'the pristine page must have Save disabled')
  assert.ok(renderedText(ui.tree()).includes(en['note.resetDefaults']), 'the reset explanation is not rendered')
  assert.ok(en['note.resetDefaults'].includes('per-model table is left in place'), 'the reset explanation does not state that preset per-model tables survive')
  assert.equal(/every stored choice/i.test(en['note.resetDefaults']), false, 'the reset explanation overstates what Reset removes')
  assert.ok(clientContext.state.dictionaries[0].dictionary.zh['note.resetDefaults'].includes('按模型表会保留'), 'the Chinese reset explanation does not state that preset per-model tables survive')
  reset.props.onClick()
  // It writes nothing, and it blanks the whole draft including the cards.
  assert.equal(ui.form.writes.length, 0, `Reset performed a write: ${JSON.stringify(ui.form.writes)}`)
  for (const key of TUNE_ORDER) {
    if (key === 'modelPolicies') continue
    if (key === 'summaryToolResultLimits') {
      for (const subKey of ['thresholdChars', 'headChars', 'tailChars']) {
        assert.equal(summaryLimitBox(ui, subKey).props.value, '', `Reset left summaryToolResultLimits.${subKey} non-blank`)
      }
      continue
    }
    const control = controlOf(ui, key)
    if (control.props.type === 'checkbox') {
      assert.equal(control.props.checked, false, `Reset left the ${key} box checked`)
    } else {
      assert.equal(control.props.value, '', `Reset left ${key} non-blank`)
    }
  }
  assert.equal(perModelEntries(ui).length, 0, 'Reset left per-model cards behind')
  assert.ok(renderedText(ui.tree()).includes(en['note.modelPolicies']), 'the cleared table does not render the unmanaged note')
  assert.equal(ui.saveButton().props.disabled, false, 'Reset must make the draft dirty')
  await clickSave(ui)
  assert.equal(ui.form.writes.length, 1, 'the reset draft must be one atomic write')
  assert.deepEqual(
    JSON.parse(JSON.stringify(ui.form.writes[0].ops)),
    TUNE_ORDER.map(key => ({ op: 'unset', path: [key] })),
    `the reset op list drifted: ${JSON.stringify(ui.form.writes[0].ops)}`,
  )
  assert.equal(ui.form.writes[0].revision, 7, 'the reset write must carry the snapshot revision')
  // The mode is spent once the write lands: the pristine draft disables Save.
  assert.equal(ui.saveButton().props.disabled, true, 'a completed reset must leave Save disabled again')
})

await check('Reset also clears stored obsolete keys in the same all-unset Save', async () => {
  const ui = mountSection(readySnapshot(7, {
    thresholdRatio: 0.3,
    retainAs: 'tail',
    compactionRetries: 1,
  }))
  await ui.settle()
  resetButton(ui).props.onClick()
  await clickSave(ui)
  assert.equal(ui.form.writes.length, 1, 'the reset save was not attempted')
  const ops = JSON.parse(JSON.stringify(ui.form.writes[0].ops))
  for (const key of TUNE_ORDER) {
    assert.deepEqual(ops.find(op => op.path[0] === key), { op: 'unset', path: [key] }, `Reset did not unset ${key}`)
  }
  for (const key of ['retainAs', 'compactionRetries']) {
    assert.deepEqual(ops.find(op => op.path[0] === key), { op: 'unset', path: [key] }, `Reset did not unset stored obsolete ${key}`)
  }
})

await check('a snapshot change drops a staged Reset draft, so a later Save writes the new snapshot values', async () => {
  // A staged edit (including Reset) is scoped to the seedKey it was staged on.
  // A recovery read must re-seed the fields from the new snapshot rather than
  // leave the old Reset draft in force.
  const ui = mountSection(readySnapshot(7, storedValue({ thresholdRatio: 0.5, retainRatio: 0.15, quoteTokens: 4096 })))
  await ui.settle()
  resetButton(ui).props.onClick()
  assert.equal(controlOf(ui, 'thresholdRatio').props.value, '', 'Reset did not blank the draft')
  // The controller's recovery read lands a different snapshot: different
  // revision and value, so a different seedKey.
  ui.form.push(readySnapshot(8, storedValue({ thresholdRatio: 0.9, retainRatio: 0.3, quoteTokens: 8192 })))
  assert.equal(controlOf(ui, 'thresholdRatio').props.value, '0.9', 'the reset draft survived a snapshot change: the mode is not scoped to its snapshot')
  assert.equal(controlOf(ui, 'retainRatio').props.value, '0.3', 'the retained tail did not re-seed from the recovery snapshot')
  assert.equal(controlOf(ui, 'quoteTokens').props.value, '8192', 'the quoted dialogue token cap did not re-seed from the recovery snapshot')
  // Make the draft dirty again, then Save: this must be a NORMAL write.
  setField(ui, 'headroomTokens', '65536')
  await clickSave(ui)
  assert.equal(ui.form.writes.length, 1, 'the post-recovery draft was not writable')
  const ops = Object.fromEntries(JSON.parse(JSON.stringify(ui.form.writes[0].ops)).map(op => [op.path[0], op]))
  assert.deepEqual(ops.thresholdRatio, { op: 'set', path: ['thresholdRatio'], value: 0.9 }, 'the recovery value was not submitted as a set')
  assert.deepEqual(ops.headroomTokens, { op: 'set', path: ['headroomTokens'], value: 65_536 }, 'the edited headroom was not submitted as a set')
  // Blank fields are unset in the new semantics; the stored values above are
  // the discriminator that the recovery snapshot was the write's baseline.
  assert.deepEqual(ops.summarizationProvider, { op: 'unset', path: ['summarizationProvider'] }, 'a blank summary provider must be unset')
  assert.deepEqual(ops.summarizationModel, { op: 'unset', path: ['summarizationModel'] }, 'a blank summary model must be unset')
  assert.notDeepEqual(
    Object.values(ops).filter(op => op.op === 'unset').map(op => op.path[0]),
    TUNE_ORDER,
    'the stale reset emitted the all-unset op list after the snapshot changed',
  )
})

await check('a cleared tuner row removes every managed key from the child so upstream defaults apply', async () => {
  // Reset unsets the tuner row; the mounted entry still carries the old legacy
  // seed plus a removed key. The next pass must remove them all without writing
  // any default into the child.
  const entry = makeEntry({ config: {
    thresholdRatio: 0.5,
    retainTail: true,
    retainRatio: 0.15,
    quoteTokens: 4096,
    compactionRetries: 2,
    minSummaryTokens: 2048,
    other: 7,
  } })
  const outcome = await host.applyToEntry(entry, {}, () => {})
  assert.equal(outcome, 'changed', `a cleared tuner row returned ${outcome}`)
  const child = entry.options.config
  for (const key of TUNE_ORDER) {
    if (key === 'modelPolicies') continue
    assert.equal(Object.hasOwn(child, key), false, `the cleared row left managed ${key} in the child`)
  }
  for (const key of OBSOLETE_TUNE_ORDER) {
    assert.equal(Object.hasOwn(child, key), false, `the cleared row left obsolete ${key} in the child`)
  }
  assert.equal(Object.hasOwn(child, 'minSummaryTokens'), false, 'the cleared row left an explicit minSummaryTokens in the child')
  assert.equal(child.other, 7, 'an unmanaged key must survive the cleanup')
})

await check('a Host refusal (mutate false) surfaces error.refused, then the recovery snapshot re-seeds the inputs', async () => {
  const ui = mountSection(readySnapshot(7), { nextResult: false })
  setField(ui, 'retainRatio', '0.1')
  await clickSave(ui)
  assert.equal(ui.form.writes.length, 1, 'the refused write was never attempted')
  const alerts = ui.alerts()
  assert.equal(alerts.length, 1, `expected one role="alert" node after a refusal, got ${alerts.length}`)
  assert.equal(directText(alerts[0]), clientContext.state.dictionaries[0].dictionary.en['error.refused'], `the refusal copy drifted: ${directText(alerts[0])}`)
  ui.form.push(readySnapshot(8, storedValue({ thresholdRatio: 0.9, retainRatio: 0.3, quoteTokens: 8192 })))
  assert.equal(controlOf(ui, 'thresholdRatio').props.value, '0.9', 'the threshold did not re-seed from the recovery snapshot')
  assert.equal(controlOf(ui, 'retainRatio').props.value, '0.3', 'the retained tail did not re-seed from the recovery snapshot')
  assert.equal(controlOf(ui, 'quoteTokens').props.value, '8192', 'the quoted dialogue token cap did not re-seed from the recovery snapshot')
  assert.equal(controlOf(ui, 'headroomTokens').props.value, '', 'an absent headroomTokens must stay blank after the recovery snapshot')
  assert.equal(controlOf(ui, 'headroomTokens').props.placeholder, '32768', 'the blank headroomTokens lost its upstream placeholder after the recovery snapshot')
})

await check('a locally-valid but sub-step ratio passes the page and surfaces the Host refusal', async () => {
  const ui = mountSection(readySnapshot(7), { nextResult: false })
  setField(ui, 'retainRatio', '0.005')
  await clickSave(ui)
  assert.equal(ui.form.writes.length, 1, 'the page refused 0.005 locally; the host schema step(0.01) is the intended guard')
  const ratioOp = ui.form.writes[0].ops.find(op => op.path[0] === 'retainRatio')
  assert.equal(ratioOp.value, 0.005, `the submitted retainRatio drifted to ${String(ratioOp.value)}`)
  assert.equal(directText(ui.alerts()[0]), clientContext.state.dictionaries[0].dictionary.en['error.refused'], 'the Host refusal was not surfaced for a sub-step ratio')
})

await check('a non-writable snapshot disables every control and Save and writes nothing', async () => {
  const snapshot = readySnapshot(7)
  snapshot.writable = false
  const ui = mountSection(snapshot)
  await ui.settle()
  const editable = findAll(ui.tree(), node => node.type === 'input' || node.type === 'select' || node.type === 'textarea')
  assert.ok(editable.length >= TUNE_ORDER.length - 1 + 2, `a read-only page rendered only ${editable.length} controls`)
  for (const control of editable) assert.equal(control.props.disabled, true, 'a read-only snapshot must disable its controls')
  assert.equal(ui.saveButton().props.disabled, true, 'a read-only snapshot must disable Save')
  assert.equal(resetButton(ui)?.props.disabled, true, 'a read-only snapshot must disable Reset')
  setField(ui, 'retainRatio', '0.1')
  await clickSave(ui)
  assert.equal(ui.form.writes.length, 0, 'a read-only snapshot performed a write')
  assert.ok(renderedText(ui.tree()).includes(clientContext.state.dictionaries[0].dictionary.en['status.readOnly']), 'the read-only note is not rendered')
})

await check('an unavailable namespace renders its note, disables the controls, and never writes', async () => {
  const ui = mountSection({ status: 'unavailable', value: undefined, revision: 0, writable: false })
  await ui.settle()
  assert.ok(renderedText(ui.tree()).includes(clientContext.state.dictionaries[0].dictionary.en['status.unavailable']), 'the unavailable note is not rendered')
  const inputs = findAll(ui.tree(), node => node.type === 'input')
  // 17 scalar inputs + the three summaryToolResultLimits boxes; modelPolicies
  // has no input (its picker uses selects and is gated by the catalog).
  const expectedInputs = TUNE_ORDER.length - 1 + 2
  assert.equal(inputs.length, expectedInputs, `the unavailable page should still render its ${expectedInputs} disabled inputs`)
  for (const control of findAll(ui.tree(), node => node.type === 'input' || node.type === 'select')) {
    assert.equal(control.props.disabled, true, 'an unavailable namespace must disable its controls')
  }
  setField(ui, 'retainRatio', '0.1')
  await clickSave(ui)
  assert.equal(ui.form.writes.length, 0, 'an unavailable namespace performed a write')
  assert.equal(resetButton(ui)?.props.disabled, true, 'an unavailable namespace must disable Reset')
})

await check('no rendered copy is missing from the dictionary in any state', async () => {
  const loading = mountSection({ status: 'loading', revision: 0 })
  const unavailable = mountSection({ status: 'unavailable', revision: 0 })
  const ready = mountSection(readySnapshot(7))
  const invalid = mountSection(readySnapshot(7))
  const refused = mountSection(readySnapshot(7), { nextResult: false })
  setField(invalid, 'headroomTokens', '1.5')
  await clickSave(invalid)
  setField(refused, 'retainRatio', '0.1')
  await clickSave(refused)
  for (const [label, ui] of [['loading', loading], ['unavailable', unavailable], ['ready', ready], ['invalid', invalid], ['refused', refused]]) {
    const text = renderedText(ui.tree())
    assert.equal(text.includes('«missing:'), false, `${label}: rendered a missing dictionary key in ${text}`)
  }
})

/* ══ 7. shared fake-clock helpers for the client half ══════════════════════ */

/**
 * Install a fake clock so the backoff is asserted rather than slept through,
 * and so the exact scheduled delays can be read back.
 * @returns the clock plus its pending-timer and cleared-id recorders.
 */
function installClock() {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const realNow = Date.now
  const timers = new Map()
  const cleared = new Set()
  const delays = []
  let nextId = 1
  let now = realNow()
  globalThis.setTimeout = (callback, delay = 0) => {
    const id = nextId
    nextId += 1
    timers.set(id, { id, delay, callback })
    delays.push(delay)
    return id
  }
  globalThis.clearTimeout = id => { cleared.add(id); timers.delete(id) }
  // The recovery budget is measured with `Date.now()`, so the clock has to move
  // with the timers or a bounded poll would spin against real time.
  Date.now = () => now
  const ordered = () => [...timers.values()].sort((left, right) => left.id - right.id)
  const fire = async next => {
    timers.delete(next.id)
    now += next.delay
    next.callback()
    await drain()
  }
  return {
    delays,
    cleared,
    pending: ordered,
    pendingDelays: () => ordered().map(timer => timer.delay),
    retryDelays: () => delays.filter(delay => delay !== 0),
    // Run the oldest pending timer, then let any async work it started settle.
    async runOldest() {
      const next = ordered()[0]
      if (next === undefined) return false
      await fire(next)
      return true
    },
    /** Fire pending timers until none are left, so a bounded poll can expire. */
    async runUntilIdle(maxSteps = 400) {
      for (let step = 0; step < maxSteps; step += 1) {
        const next = ordered()[0]
        if (next === undefined) return step
        await fire(next)
      }
      return maxSteps
    },
    restore() {
      globalThis.setTimeout = realSetTimeout
      globalThis.clearTimeout = realClearTimeout
      Date.now = realNow
    },
  }
}

/** Let every queued microtask and the async passes draining them finish. */
async function drain() {
  for (let round = 0; round < 8; round += 1) await new Promise(resolve => setImmediate(resolve))
}

/* ══ 9. the restart notice, action, confirm and recovery ═══════════════════ */

/** A `/backend-restart` implementation whose `status` answers `restartable`. */
const statusCall = (restartable, restartReply = { ok: true }) => (channel, endpoint) => Promise.resolve(
  endpoint === 'status' ? { ok: true, value: { restartable } } : restartReply,
)

await check('the client injects the connection and remote services at runtime and still requests only react', () => {
  assert.ok(Array.isArray(clientPlugin.inject), 'the client plugin exposes no inject array')
  assert.ok(clientPlugin.inject.includes('connection'), `the runtime inject list is missing connection: ${JSON.stringify(clientPlugin.inject)}`)
  assert.ok(clientPlugin.inject.includes('remote'), `the runtime inject list is missing remote: ${JSON.stringify(clientPlugin.inject)}`)
  assert.deepEqual([...clientPlugin.inject].sort(), ['configForms', 'connection', 'locale', 'remote', 'slots'], `the runtime inject list drifted: ${JSON.stringify(clientPlugin.inject)}`)
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-connection'), 'the manifest client inject is missing @deepseek-ai/dsh-client-connection')
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-api-remotes'), 'the manifest client inject is missing @deepseek-ai/dsh-api-remotes, which provides the remote namespaces')
  assert.deepEqual(requested, ['react'], `the factory requested ${JSON.stringify(requested)} from the module table`)
})

await check('the catalog is read at mount through the injected Remote service, retries a failure a bounded number of times, and its reply gates the picker', async () => {
  // A ready reply populates the provider/model selects from the catalog alone.
  const ready = mountSection(readySnapshot(7))
  await ready.settle()
  assert.ok(ready.ctx.state.catalogCalls >= 1, 'the mount effect never called models.catalog()')
  const provider = perModelSelect(ready, 'provider')
  const model = perModelSelect(ready, 'model')
  assert.ok(provider !== undefined && model !== undefined, 'the ready catalog did not render the provider/model selects')
  assert.deepEqual(
    findAll(provider, node => node.type === 'option').map(option => option.props.value),
    ['openai', 'anthropic'],
    'the provider select is not the catalog provider list',
  )
  assert.deepEqual(
    findAll(model, node => node.type === 'option').map(option => option.props.value),
    ['gpt-5', 'gpt-5-mini'],
    'the model select is not the first provider group\'s model list',
  )
  // A refused reply renders the error note and no picker, and the page still works.
  const refused = mountSection(readySnapshot(7), { catalog: () => Promise.resolve({ ok: false, error: { message: 'nope' } }) })
  await refused.settle()
  assert.ok(renderedText(refused.tree()).includes(enCopy('perModel.error')), 'a refused catalog reply did not render its note')
  assert.equal(perModelSelect(refused, 'provider'), undefined, 'a refused catalog reply still rendered the picker')
  assert.equal(refused.saveButton().props.disabled, true, 'a refused catalog reply broke the rest of the page')
  // A throwing catalog read (transport rejection) renders the same error note.
  const throwing = mountSection(readySnapshot(7), { catalog: () => Promise.reject(new Error('transport')) })
  await throwing.settle()
  assert.ok(renderedText(throwing.tree()).includes(enCopy('perModel.error')), 'a rejected catalog read did not render its note')
  // A missing Remote service renders the unavailable note instead.
  const missing = mountSection(readySnapshot(7), { remoteUnavailable: true })
  await missing.settle()
  assert.ok(renderedText(missing.tree()).includes(enCopy('perModel.unavailable')), 'a missing Remote service did not render its note')
  assert.equal(missing.ctx.state.catalogCalls, 0, 'a missing Remote service still counted a catalog call')
  // A ready catalog with no routable provider renders the empty note and no picker.
  const empty = mountSection(readySnapshot(7), { catalog: () => Promise.resolve({ ok: true, value: { groups: [] } }) })
  await empty.settle()
  assert.ok(renderedText(empty.tree()).includes(enCopy('perModel.empty')), 'an empty catalog did not render its note')
  assert.equal(perModelSelect(empty, 'provider'), undefined, 'an empty catalog still rendered the picker')
  // A genuine failure is retried twice with backoff (1 + 2 calls at most), and
  // a later `connection/reset` re-reads the catalog, so a mount-time failure
  // cannot stick the way the one-shot read did.
  const clock = installClock()
  try {
    let attempts = 0
    const flaky = mountSection(readySnapshot(7), {
      catalog: () => {
        attempts += 1
        return attempts <= 3
          ? Promise.resolve({ ok: false, error: { code: 'session/catalog-refused', message: 'catalog boom' } })
          : CATALOG_OK()
      },
    })
    await flaky.settle()
    assert.equal(flaky.ctx.state.catalogCalls, 1, `the first attempt made ${flaky.ctx.state.catalogCalls} calls, expected 1`)
    assert.ok(renderedText(flaky.tree()).includes(enCopy('perModel.error')), 'a transient refusal did not render its note')
    assert.deepEqual(clock.pendingDelays(), [300], `the first backoff was ${JSON.stringify(clock.pendingDelays())}`)
    await clock.runOldest()
    assert.equal(flaky.ctx.state.catalogCalls, 2, 'the first retry did not run')
    assert.deepEqual(clock.pendingDelays(), [1200], `the second backoff was ${JSON.stringify(clock.pendingDelays())}`)
    await clock.runOldest()
    assert.equal(flaky.ctx.state.catalogCalls, 3, 'the second retry did not run')
    assert.deepEqual(clock.pendingDelays(), [], 'the retry was not bounded to 1 + two calls')
    await clock.runOldest()
    assert.equal(flaky.ctx.state.catalogCalls, 3, 'a retry ran beyond the bound')
    assert.ok(renderedText(flaky.tree()).includes(enCopy('perModel.error')), 'an exhausted retry lost the load-error note')
    flaky.ctx.emit('connection/reset')
    await flaky.settle()
    assert.equal(flaky.ctx.state.catalogCalls, 4, 'a connection reset did not re-read the catalog')
    assert.equal(renderedText(flaky.tree()).includes(enCopy('perModel.error')), false, 'the recovered page still shows the load-error note')
    assert.ok(perModelSelect(flaky, 'provider') !== undefined, 'the recovered catalog did not render the picker')
  } finally { clock.restore() }
})

// Regression seat for the shipped "per-model picker cannot list models" bug:
// `readCatalog()` read `ctx.get('remote').models`, but the plugin never
// injected the associated child service, so cordis' proxy threw and the picker
// stayed on its load-error note. Cordis associated service keys now use `:`
// (`remote:models`) while property access stays dotted (`remote.models`). The
// fake throws on `.models` exactly like the real proxy and seeds only
// `remote:models`, so this check fails for any reader that does not ask the
// context for the associated service key.
await check('the catalog is read through the associated remote:models service key, never off the injected remote namespace object', async () => {
  const ready = mountSection(readySnapshot(7))
  assert.notEqual(ready.ctx.state.remoteModels, undefined, 'the fixture does not seed the associated remote:models service')
  assert.throws(
    () => ready.ctx.state.remote.models,
    /cannot get property "remote\.models" without inject/,
    'the remote double no longer throws on `.models` the way the cordis proxy does',
  )
  await ready.settle()
  assert.ok(
    ready.serviceReads().includes('remote:models'),
    `the catalog was not read via ctx.get('remote:models'); service keys requested: ${JSON.stringify(ready.serviceReads())}`,
  )
  assert.equal(ready.serviceReads().includes('remote.models'), false, 'the plugin still requested the old dotted remote.models service key')
  assert.ok(ready.ctx.state.catalogCalls >= 1, 'the mount effect never called models.catalog() through the associated key')
  const provider = perModelSelect(ready, 'provider')
  const model = perModelSelect(ready, 'model')
  assert.ok(provider !== undefined && model !== undefined, 'a healthy remote:models catalog did not render the provider/model selects')
  assert.deepEqual(
    findAll(provider, node => node.type === 'option').map(option => option.props.value),
    ['openai', 'anthropic'],
    'the provider select is not the catalog provider list',
  )
  assert.deepEqual(
    findAll(model, node => node.type === 'option').map(option => option.props.value),
    ['gpt-5', 'gpt-5-mini'],
    'the model select is not the first provider group\'s model list',
  )
  assert.equal(renderedText(ready.tree()).includes(enCopy('perModel.error')), false, 'the picker kept its load-error note although remote:models answered')
  assert.equal(renderedText(ready.tree()).includes(enCopy('perModel.unavailable')), false, 'the picker kept its unavailable note although remote:models is present')
})

await check('the restart-required notice is a real <strong> in the ready, unavailable and loading states', async () => {
  const states = [
    ['ready', mountSection(readySnapshot(7))],
    ['unavailable', mountSection({ status: 'unavailable', revision: 0, writable: false })],
    ['loading', mountSection({ status: 'loading', revision: 0 })],
  ]
  for (const [label, ui] of states) {
    await ui.settle()
    const strong = findAll(ui.tree(), node => node.type === 'strong')
    assert.equal(strong.length, 1, `${label}: expected exactly one <strong> note, rendered ${strong.length}`)
    assert.equal(directText(strong[0]), enCopy('restart.note'), `${label}: the bold note copy drifted: ${directText(strong[0])}`)
  }
})

await check('the restart action renders enabled when the probe reports restartable', async () => {
  const ui = mountSection(readySnapshot(7), { call: statusCall(true) })
  await ui.settle()
  const action = ui.restartButton()
  assert.ok(action !== undefined, 'the restart action is not rendered')
  assert.equal(action.props.disabled, false, 'the restart action is disabled although the backend is restartable')
  assert.equal(action.props.type, 'button', 'the restart action is not a plain button')
})

await check('the action degrades to the manual copy on restartable:false and after a rejecting probe retries', async () => {
  const clock = installClock()
  try {
    const manual = mountSection(readySnapshot(7), { call: statusCall(false) })
    await manual.settle()
    assert.equal(manual.restartButton().props.disabled, true, 'restartable:false must disable the action')
    assert.ok(renderedText(manual.tree()).includes(enCopy('restart.manual')), 'the manual copy is not rendered')

    let attempts = 0
    const rejecting = mountSection(readySnapshot(7), { call: () => { attempts += 1; return Promise.reject(new Error('no channel')) } })
    await rejecting.settle()
    await clock.runUntilIdle()
    await rejecting.settle()
    assert.equal(attempts, 3, `the probe attempted ${attempts} time(s), expected the three bounded attempts`)
    assert.equal(rejecting.restartButton().props.disabled, true, 'a rejected probe must leave the action disabled')
    assert.ok(renderedText(rejecting.tree()).includes(enCopy('restart.manual')), 'the manual copy is missing after a rejected probe')
    assert.equal(rejecting.reloads(), 0, 'a rejected probe reloaded the page')
  } finally { clock.restore() }
})

await check('the inline confirm is not a native dialog: Cancel calls nothing and Confirm calls /backend-restart once', async () => {
  const clock = installClock()
  try {
    const ui = mountSection(readySnapshot(7), { call: statusCall(true) })
    await ui.settle()
    const statusCalls = ui.calls().length
    assert.equal(statusCalls, 1, `expected one status probe, got ${statusCalls}`)
    ui.restartButton().props.onClick()
    assert.ok(renderedText(ui.tree()).includes(enCopy('restart.confirm')), 'activating the action did not show the confirm copy')
    assert.ok(ui.cancelButton() !== undefined, 'the Cancel action is not rendered')
    assert.ok(ui.confirmButton() !== undefined, 'the Confirm action is not rendered')
    ui.cancelButton().props.onClick()
    assert.equal(ui.calls().length, statusCalls, `Cancel issued ${ui.calls().length - statusCalls} channel call(s)`)
    assert.equal(ui.restartButton().props.disabled, false, 'Cancel did not return the action to the ready state')
    ui.restartButton().props.onClick()
    ui.confirmButton().props.onClick()
    await ui.settle()
    const restarts = ui.calls().filter(entry => entry.endpoint === 'restart')
    assert.equal(restarts.length, 1, `Confirm issued ${restarts.length} restart call(s)`)
    assert.equal(restarts[0].channel, '/backend-restart', `the restart went to ${String(restarts[0].channel)}`)
    assert.equal(ui.calls().filter(entry => entry.endpoint === 'status').length, 1, 'Confirm re-probed status')
  } finally { clock.restore() }
})

await check('an ok:true reply enters recovery and a reject-then-resolve poll reloads the page', async () => {
  const clock = installClock()
  try {
    let fetches = 0
    const ui = mountSection(readySnapshot(7), {
      call: statusCall(true),
      fetch: () => {
        fetches += 1
        return fetches === 1 ? Promise.reject(new Error('the old listener is gone')) : Promise.resolve({ ok: true })
      },
    })
    await ui.settle()
    ui.restartButton().props.onClick()
    ui.confirmButton().props.onClick()
    await ui.settle()
    assert.ok(renderedText(ui.tree()).includes(enCopy('restart.restarting')), 'the restarting copy is not rendered')
    assert.equal(ui.reloads(), 1, `location.reload was called ${ui.reloads()} time(s), expected once`)
    assert.equal(ui.fetchCalls() >= 2, true, `the recovery probed the root ${ui.fetchCalls()} time(s)`)
  } finally { clock.restore() }
})

await check('a transport rejection also enters recovery, because the process may exit before replying', async () => {
  const clock = installClock()
  try {
    let fetches = 0
    const ui = mountSection(readySnapshot(7), {
      call: (channel, endpoint) => (endpoint === 'status'
        ? Promise.resolve({ ok: true, value: { restartable: true } })
        : Promise.reject(new Error('the transport died with the process'))),
      fetch: () => {
        fetches += 1
        return fetches === 1 ? Promise.reject(new Error('gone')) : Promise.resolve({ ok: true })
      },
    })
    await ui.settle()
    ui.restartButton().props.onClick()
    ui.confirmButton().props.onClick()
    await ui.settle()
    assert.ok(renderedText(ui.tree()).includes(enCopy('restart.restarting')), 'a transport rejection did not enter the restarting state')
    assert.equal(ui.reloads(), 1, `location.reload was called ${ui.reloads()} time(s) after a transport rejection`)
  } finally { clock.restore() }
})

await check('a timed-out recovery shows the manual reload affordance instead of a dead page', async () => {
  const clock = installClock()
  try {
    const ui = mountSection(readySnapshot(7), {
      call: statusCall(true),
      fetch: () => Promise.resolve({ ok: true }),
    })
    await ui.settle()
    ui.restartButton().props.onClick()
    ui.confirmButton().props.onClick()
    await ui.settle()
    await clock.runUntilIdle(400)
    await ui.settle()
    assert.ok(renderedText(ui.tree()).includes(enCopy('restart.timeout')), `the timeout copy is not rendered; visible copy starts: ${renderedText(ui.tree()).slice(0, 160)}`)
    assert.ok(ui.reloadButton() !== undefined, 'the manual reload affordance is missing')
    assert.equal(ui.reloads(), 0, 'the page reloaded even though the successor never answered')
    const strong = findAll(ui.tree(), node => node.type === 'strong')
    assert.equal(directText(strong[0]), enCopy('restart.note'), 'the bold note vanished in the timeout state')
  } finally { clock.restore() }
})

await check('unmounting the section aborts the recovery poll', async () => {
  const clock = installClock()
  try {
    const ui = mountSection(readySnapshot(7), { call: statusCall(true), fetch: () => Promise.resolve({ ok: true }) })
    await ui.settle()
    ui.restartButton().props.onClick()
    ui.confirmButton().props.onClick()
    await ui.settle()
    const before = ui.fetchCalls()
    assert.ok(before >= 1, 'the recovery poll never started')
    ui.unmount()
    await clock.runUntilIdle(400)
    await ui.settle()
    assert.equal(ui.reloads(), 0, 'the aborted poll reloaded the page')
    assert.equal(ui.fetchCalls(), before, `the aborted poll kept probing (${ui.fetchCalls() - before} extra call(s))`)
  } finally { clock.restore() }
})

await check('a refusal maps to localized copy with no diagnostic text and no recovery poll', async () => {
  const ui = mountSection(readySnapshot(7), {
    call: statusCall(true, { ok: false, error: { code: 'backend-restart/busy', message: 'DIAGNOSTIC-ONLY-9f2' } }),
  })
  await ui.settle()
  ui.restartButton().props.onClick()
  ui.confirmButton().props.onClick()
  await ui.settle()
  const text = renderedText(ui.tree())
  assert.ok(text.includes(enCopy('restart.error.busy')), `the busy copy is not rendered: ${text}`)
  assert.equal(text.includes('DIAGNOSTIC-ONLY-9f2'), false, 'the diagnostic message leaked into the UI')
  assert.equal(ui.fetchCalls(), 0, `a refusal started a recovery poll (${ui.fetchCalls()} probe(s))`)
  assert.equal(ui.reloads(), 0, 'a refusal reloaded the page')
  assert.equal(ui.restartButton().props.disabled, false, 'the refusal did not re-enable the action')
})

await check('an unknown refusal code falls back to the generic localized copy', async () => {
  const ui = mountSection(readySnapshot(7), {
    call: statusCall(true, { ok: false, error: { code: 'backend-restart/never-heard-of-it', message: 'DIAGNOSTIC-ONLY-77' } }),
  })
  await ui.settle()
  ui.restartButton().props.onClick()
  ui.confirmButton().props.onClick()
  await ui.settle()
  const text = renderedText(ui.tree())
  assert.ok(text.includes(enCopy('restart.error.generic')), `the generic copy is not rendered: ${text}`)
  assert.equal(text.includes('DIAGNOSTIC-ONLY-77'), false, 'the unknown code leaked its diagnostic message')
})

/* ══ summary ═══════════════════════════════════════════════════════════════ */

const passed = checks - failures.length
process.stdout.write(`\n${passed} passed, ${failures.length} failed, ${skips.length} skipped (${checks} checks)\n`)
if (failures.length > 0) {
  process.stdout.write(`failed checks:\n${failures.map(failure => `  - ${failure.label}: ${failure.message}`).join('\n')}\n`)
  process.exitCode = 1
}
