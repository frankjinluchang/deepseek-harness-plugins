#!/usr/bin/env node
/**
 * Hermetic self-check for `dsh-subagent-on-right-sidebar`.
 *
 * Runs offline: no Host, no model, no network, no profile write, and no DSH
 * instance. It asserts the manifest, the bundle patch (deep-parsed with the
 * checkout's own js-yaml), the host/client identity pair, the locale
 * dictionaries and detail documents, and the panel's behaviour by mounting the
 * real `client.js` in a VM with a fake `window.__ModuleLoader__`, a React stub,
 * fake Session/status snapshots, and a recording tab-info face.
 *
 * Run (from this directory or the repository root):
 *   DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node verify.mjs
 *
 * Exit code 0 means every check passed. What it does NOT cover: a live Host,
 * profile installation, and browser rendering; those are the installer's
 * end-to-end smoke, not this file.
 */

import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import * as host from './index.js'

const here = dirname(fileURLToPath(import.meta.url))
/** Read one file of this bundle as UTF-8 text. */
const read = file => readFileSync(join(here, file), 'utf8')
/** Read one file of this bundle as parsed JSON. */
const readJson = file => JSON.parse(read(file))
/** Compare values across VM realms as plain JSON data. */
const plain = value => JSON.parse(JSON.stringify(value))

let checks = 0
/** Checks that threw, in order. */
const failures = []
/** Checks deliberately not run; must stay empty for a hermetic contract. */
const skips = []

/**
 * Run one named check and report its outcome without aborting the rest.
 * @param {string} label - what is being checked.
 * @param {() => unknown} body - assertions to run.
 * @returns {Promise<void>} completion.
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

/**
 * Record one check that could not run, without weakening any other check.
 * @param {string} label - what would have been checked.
 * @param {string} reason - why it cannot run in this environment.
 * @returns {void}
 */
function skip(label, reason) {
  checks += 1
  skips.push(label)
  process.stdout.write(`ok ${checks} - ${label} # SKIP ${reason}\n`)
}

/**
 * Resolve js-yaml from a reachable DSH checkout, the way the sibling bundles do.
 * @returns {{ yaml?: object, gap?: string }} the library, or why it is unavailable.
 */
function loadYaml() {
  const anchors = [
    process.env.DSH_HARNESS_CHECKOUT,
    join(here, '..', '..', 'deepseek-harness'),
  ].filter(anchor => typeof anchor === 'string' && anchor.length > 0)
  const gaps = []
  for (const anchor of anchors) {
    try {
      return { yaml: createRequire(join(anchor, 'package.json'))('js-yaml') }
    } catch (error) {
      gaps.push(`${anchor}: ${error instanceof Error ? error.code ?? error.message : String(error)}`)
    }
  }
  return { gap: gaps.length === 0 ? 'no checkout anchor to resolve from' : gaps.join('; ') }
}

/* ══ doubles ══════════════════════════════════════════════════════════════ */

/**
 * Minimal React double: `createElement` produces render trees; `useState`,
 * `useEffect`, `useRef`, `useCallback`, and `useSyncExternalStore` drive
 * re-renders, live config subscription, and cleanup so the timer, the settings
 * switch, and the config-driven panel updates are observable.
 * @returns the stub React object plus its mount helper.
 */
function createReactStub() {
  let current = null
  const createElement = (type, props, ...children) => ({
    type,
    props: props ?? {},
    children: children.flat().filter(child => child !== null && child !== undefined && child !== false && child !== true),
  })
  const slotOf = () => {
    const inst = current
    const slot = inst.hookIndex
    inst.hookIndex += 1
    return [inst, slot]
  }
  const sameDeps = (left, right) => left.length === right.length
    && left.every((value, index) => Object.is(value, right[index]))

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

  const useEffect = (effect, deps) => {
    const [inst, slot] = slotOf()
    inst.effects.set(slot, { effect, deps })
  }

  const useSyncExternalStore = (subscribe, getSnapshot) => {
    const [inst, slot] = slotOf()
    inst.storeSlots.set(slot, { subscribe, getSnapshot })
    return getSnapshot()
  }

  const useCallback = (callback, deps) => {
    const [inst, slot] = slotOf()
    const previous = inst.hooks[slot]
    if (previous === undefined || !sameDeps(previous.deps, deps ?? [])) {
      inst.hooks[slot] = { callback, deps: deps ?? [] }
    }
    return inst.hooks[slot].callback
  }

  const useRef = initial => {
    const [inst, slot] = slotOf()
    if (inst.refs[slot] === undefined) inst.refs[slot] = { current: initial }
    return inst.refs[slot]
  }

  const commitStores = inst => {
    for (const [slot, active] of [...inst.stores]) {
      if (!inst.storeSlots.has(slot)) {
        active.unsubscribe()
        inst.stores.delete(slot)
      }
    }
    for (const [slot, wanted] of [...inst.storeSlots]) {
      const active = inst.stores.get(slot)
      if (active !== undefined && active.subscribe === wanted.subscribe) {
        active.getSnapshot = wanted.getSnapshot
        continue
      }
      if (active !== undefined) active.unsubscribe()
      const unsubscribe = wanted.subscribe(() => { render(inst) })
      inst.stores.set(slot, {
        subscribe: wanted.subscribe,
        getSnapshot: wanted.getSnapshot,
        unsubscribe: typeof unsubscribe === 'function' ? unsubscribe : () => {},
      })
    }
  }

  const commitEffects = inst => {
    for (const [slot, entry] of [...inst.effects]) {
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
    inst.storeSlots = new Map()
    current = inst
    try {
      inst.tree = inst.component(inst.props)
    } finally {
      current = null
    }
    commitStores(inst)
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
      refs: [],
      effects: new Map(),
      effectState: new Map(),
      storeSlots: new Map(),
      stores: new Map(),
    }
    inst.unmount = () => {
      for (const previous of inst.effectState.values()) {
        if (typeof previous.cleanup === 'function') previous.cleanup()
      }
      inst.effectState = new Map()
      for (const active of inst.stores.values()) active.unsubscribe()
      inst.stores = new Map()
    }
    render(inst)
    return inst
  }

  return { React: { createElement, useCallback, useEffect, useRef, useState, useSyncExternalStore }, mount }
}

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

/* ── controlled clock and interval doubles ───────────────────────────────── */

const clock = { now: 1_700_000_000_000 }
/** VM-realm Date whose `now()` follows the test clock. */
class TestDate extends Date {
  static now() { return clock.now }
}
/** Scheduled interval handles, in creation order. */
const intervals = []
/** Record one interval creation. */
function fakeSetInterval(fn, ms) {
  const handle = { id: intervals.length + 1, fn, ms, cleared: false }
  intervals.push(handle)
  return handle
}
/** Mark one interval cleared. */
function fakeClearInterval(handle) {
  if (handle !== undefined && handle !== null) handle.cleared = true
}

/** Let every queued microtask and the async option/save passes finish. */
async function settle() {
  for (let round = 0; round < 8; round += 1) await new Promise(resolve => setImmediate(resolve))
}

/**
 * A live `SyncedConfigRef`-shaped reference: `get()`, `getSnapshot()`,
 * `subscribe()`, and a test-only `set()` that notifies every listener after
 * replacing the value.
 * @param {unknown} initial - initial value.
 * @returns {object} the reference double.
 */
function fakeSyncedRef(initial) {
  let value = initial
  const listeners = new Set()
  return {
    get: () => value,
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next) {
      value = next
      for (const listener of [...listeners]) listener()
    },
    listenerCount: () => listeners.size,
  }
}

/**
 * Build the `apply(ctx, config)` second argument: the shared Config object with
 * one live `allowSubagentChat` reference. No config, or an undefined value,
 * exercises the default-off path.
 * @param {object} [options] - `chatRef`, `chatValue`, `config`, `noConfig`.
 * @returns {object | undefined} the config object or value.
 */
function fakeConfigObject(options = {}) {
  if (options.noConfig === true) return undefined
  if (options.config !== undefined) return options.config
  const ref = options.chatRef ?? fakeSyncedRef(options.chatValue)
  return { allowSubagentChat: ref }
}

/**
 * The shared config-form double the settings cell reads and writes through.
 * A default `set()` accepts the write, updates the accepted value, and notifies
 * subscribers; tests override `state.respond` to hold, refuse, or reject.
 * @returns {object} the form double plus its recording state.
 */
function fakeConfigForm() {
  const state = {
    snapshot: {
      status: 'ready',
      value: { allowSubagentChat: false },
      writable: true,
      revision: 3,
    },
    calls: [],
    respond: undefined,
  }
  const listeners = new Set()
  const emit = () => { for (const listener of [...listeners]) listener() }
  const form = {
    state,
    getSnapshot: () => state.snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    setSnapshot(next) {
      state.snapshot = { ...state.snapshot, ...next }
      emit()
    },
    set(field, value) {
      state.calls.push({ field, value, revision: state.snapshot.revision })
      if (typeof state.respond === 'function') return state.respond(field, value, state, emit)
      const accepted = state.accept !== false
      if (accepted) {
        state.snapshot = {
          ...state.snapshot,
          value: { ...(state.snapshot.value ?? {}), [field]: value },
          revision: (state.snapshot.revision ?? 0) + 1,
        }
        emit()
      }
      return Promise.resolve(accepted)
    },
    unset(field) {
      state.calls.push({ field, unset: true })
      return Promise.resolve(true)
    },
    mutate(ops) {
      state.calls.push({ ops })
      return Promise.resolve(true)
    },
  }
  return form
}

/**
 * Fake Host context for the Host half's guarded settings policy.
 * @param {{ failConfigure?: boolean }} [options] - make `settings.configure` throw.
 * @returns {object} the context plus its recording state.
 */
function fakeHostContext(options = {}) {
  const state = { injected: [], settingsPolicies: [], settingsEffects: [], warnings: [] }
  const fiber = { id: 'subagent-on-right-sidebar-fiber' }
  const ctx = {
    fiber,
    get(name) {
      if (name === 'logger') {
        return { warn: (message) => { state.warnings.push(message) } }
      }
      return undefined
    },
    inject(services, callback) {
      state.injected.push([...services])
      const child = {
        effect(effect) {
          const dispose = effect()
          state.settingsEffects.push(dispose)
          return () => { if (typeof dispose === 'function') dispose() }
        },
        settings: {
          configure(policy, target) {
            if (options.failConfigure === true) throw new Error('already configured')
            state.settingsPolicies.push({ policy, fiber: target })
            return () => {}
          },
        },
      }
      callback(child)
    },
  }
  return { ctx, state }
}

/**
 * Fake client root context with the seams the client half declares. Every
 * registration and disposal is recorded; `claim` behaves like the shipped
 * registry (throws for a missing kind or a refused address).
 * @param {{ language?: string, hasSubagentChat?: boolean }} [options] - language and chat-type availability.
 * @returns {object} the context double plus its recording state.
 */
function fakeClientContext(options = {}) {
  const state = {
    language: options.language ?? 'en',
    hasSubagentChat: options.hasSubagentChat !== false,
    dictionaries: [],
    effects: [],
    injections: [],
    registered: [],
    tabTypes: [],
    disposers: [],
    claimCalls: [],
    openResources: [],
    formNamespaces: [],
    form: fakeConfigForm(),
    injectionEntries: [],
  }
  const ctx = {
    state,
    effect(callback, label) {
      state.effects.push(label)
      const disposer = callback()
      const off = () => { if (typeof disposer === 'function') disposer() }
      state.disposers.push(off)
      return off
    },
    locale: {
      register(ns, dictionaries) {
        state.dictionaries.push({ ns, dictionary: dictionaries })
        return () => {}
      },
      bind(ns) {
        return (key, params) => {
          const entry = state.dictionaries.find(candidate => candidate.ns === ns)
          const table = entry?.dictionary?.[state.language] ?? {}
          let text = typeof table[key] === 'string' ? table[key] : `«missing:${ns}.${key}»`
          if (params !== undefined && params !== null) {
            for (const [name, value] of Object.entries(params)) text = text.split(`{${name}}`).join(String(value))
          }
          return text
        }
      },
    },
    slots: {
      inject(slot, callback) {
        state.injections.push(slot)
        const disposer = callback()
        const entry = { slot, disposed: false }
        state.injectionEntries.push(entry)
        const off = () => {
          if (entry.disposed) return
          entry.disposed = true
          if (typeof disposer === 'function') disposer()
        }
        state.disposers.push(off)
        return off
      },
      register(registerOptions, component) {
        const entry = { options: registerOptions, component, disposed: false }
        state.registered.push(entry)
        return () => { entry.disposed = true }
      },
    },
    sidebarRightTabs: {
      register(definition) {
        const entry = { definition, disposed: false }
        state.tabTypes.push(entry)
        return () => { entry.disposed = true }
      },
      claim(address, kind) {
        state.claimCalls.push({ address, kind })
        if (kind !== 'subagentchat' || state.hasSubagentChat !== true) {
          throw new Error(`sidebarRight: no tab type is registered as "${kind}"`)
        }
        return { kind, contentId: address, title: 'subagentchat' }
      },
    },
    sidebarRight: {
      openResource(address, options) {
        state.openResources.push({ address, options })
      },
    },
    configForms: {
      get(namespace) {
        state.formNamespaces.push(namespace)
        return state.form
      },
    },
  }
  return ctx
}

/* ══ fixtures ══════════════════════════════════════════════════════════════ */

const NOW = clock.now
const ROOT = 's-root'
const T_START = NOW - 5 * 60 * 1000

/** One `SubagentCatalogEntry`-shaped row. */
function entry(id, fields = {}) {
  return { id, createdAt: T_START, mode: 'continuable', label: id, ...fields }
}

/** One `SessionSummary`-shaped row with optional projection values. */
function summary(id, fields = {}) {
  const { title, ...rest } = fields
  return {
    id,
    displayTitle: title ?? id,
    ...(title === undefined ? {} : { title }),
    running: false,
    retainedBy: {},
    ...rest,
  }
}

/** A `SessionListState` snapshot from catalogs and summaries. */
function sessionsSnapshot(catalogs = {}, summaries = {}, phase = 'ready') {
  const projectionsBySession = {}
  for (const [id, value] of Object.entries(catalogs)) {
    projectionsBySession[id] = Array.isArray(value)
      ? { state: 'ready', values: { subagentCatalog: value } }
      : value
  }
  return { ids: Object.keys(summaries), byId: summaries, phase, projectionsBySession }
}

/**
 * Base tree: two active descendants (s-a via status, s-c via the Session-row
 * fallback), one completed descendant (s-b), one idle descendant (s-d), one
 * external leaf with a hidden child (s-ext -> s-x), and duplicate/cycle facts.
 */
function baseCatalogs() {
  return {
    [ROOT]: [
      entry('s-a', { label: 'Build the widget' }),
      entry('s-d', { mode: 'one-shot', label: 'Quiet child' }),
      entry('s-ext', { mode: 'external', label: 'Remote agent' }),
      entry('s-c', { mode: 'unknown', label: 'Fallback runner' }),
    ],
    's-a': [
      entry('s-b', { label: 'Nested follow-up' }),
      entry('s-a', { label: 'Cycle back' }),
    ],
    's-b': [],
    's-c': [entry('s-c', { label: 'Self cycle' })],
    's-d': [],
    's-ext': [entry('s-x', { label: 'Hidden child' })],
    's-x': [],
  }
}

/** Summaries paired with {@link baseCatalogs}: statuses, timing, and token buckets. */
function baseSummaries() {
  return {
    [ROOT]: summary(ROOT, { title: 'Root conversation' }),
    's-a': summary('s-a', {
      title: 'Build the widget',
      running: false,
      projectionValues: {
        subagentTiming: { settledMs: 3000, active: { since: NOW - 62000, through: NOW - 1000 } },
        tokenUsage: { uncachedInputTokens: 100, outputTokens: 50, cacheReadTokens: 25, cacheWriteTokens: 0 },
      },
    }),
    's-b': summary('s-b', {
      title: 'Nested follow-up',
      running: true,
      projectionValues: {
        subagentTiming: { settledMs: 42000, lastTurnCompleted: true },
        tokenUsage: { uncachedInputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
    }),
    's-c': summary('s-c', {
      title: 'Fallback runner',
      running: true,
      projectionValues: {
        subagentTiming: { settledMs: 0, active: { since: NOW - 10000, through: NOW - 4000 } },
      },
    }),
    's-d': summary('s-d', {
      title: 'Quiet child',
      running: false,
      projectionValues: {
        subagentTiming: { settledMs: 5000, active: { since: NOW - 8000, through: NOW - 3000 } },
      },
    }),
    's-ext': summary('s-ext', { title: 'Remote agent' }),
    's-x': summary('s-x', { title: 'Hidden child' }),
  }
}

/** Status table paired with the base fixture: s-a running, s-b explicitly not. */
function baseStatuses() {
  return new Map([
    ['s-a', { running: true }],
    ['s-b', { running: false }],
  ])
}

/** Apply the real client plugin once from a fresh fake context. */
function freshClientContext(options = {}) {
  const ctx = fakeClientContext(options)
  const config = fakeConfigObject(options)
  ctx.state.config = config
  ctx.state.chatRef = config !== null && typeof config === 'object' ? config.allowSubagentChat : undefined
  clientPlugin.apply(ctx, config)
  return ctx
}

/** The active injection for one slot, if any. */
function activeInjection(ctx, slot) {
  return ctx.state.injectionEntries.find(entry => entry.slot === slot && !entry.disposed)
}

/** The active registrations under one slot name. */
function activeRegistrations(ctx, name) {
  return ctx.state.registered.filter(entry => entry.options.name === name && !entry.disposed)
}

/**
 * Mount the real body component against fixtures and a recording tab-info face.
 * @param {object} [options] - fixture, language, chat-type, and config overrides.
 * @returns {object} the mounted double plus its drivers.
 */
function mount(options = {}) {
  const ctx = fakeClientContext({
    language: options.language ?? 'en',
    hasSubagentChat: options.hasSubagentChat ?? true,
  })
  const config = fakeConfigObject(options)
  ctx.state.config = config
  ctx.state.chatRef = config !== null && typeof config === 'object' ? config.allowSubagentChat : undefined
  clientPlugin.apply(ctx, config)
  const body = ctx.state.registered.find(item => item.options.name === 'sidebar.right.pane.tab')
  const face = body.options.inject()
  const t = ctx.locale.bind(body.options.locale)
  const sessions = options.sessions ?? sessionsSnapshot(baseCatalogs(), baseSummaries())
  const statuses = options.statuses ?? baseStatuses()
  const instance = react.mount(body.component, {
    ...face,
    sessionId: options.sessionId ?? ROOT,
    useSessions: selector => selector(sessions),
    useSessionStatus: selector => selector(statuses),
    t,
  })
  const rows = () => findAll(instance.tree, node => node.props?.['data-dsors-row'] !== undefined)
  const row = id => findAll(instance.tree, node => node.props?.['data-dsors-id'] === id)[0]
  return {
    ctx,
    body,
    face,
    t,
    sessions,
    statuses,
    opened: ctx.state.openResources,
    config,
    chatRef: ctx.state.chatRef,
    instance,
    tree: () => instance.tree,
    rows,
    row,
    buttons: () => findAll(instance.tree, node => node.type === 'button' && node.props?.['data-dsors-row'] !== undefined),
    text: () => renderedText(instance.tree),
    rowText: id => {
      const node = row(id)
      return node === undefined ? '' : renderedText(node)
    },
  }
}

/**
 * Apply the client plugin and mount the keyed `plugins.bundle.config` cell.
 * @param {object} [options] - language, view, and form-snapshot overrides.
 * @returns {object} the mounted cell plus its form and drivers.
 */
function mountSettings(options = {}) {
  const ctx = freshClientContext({ language: options.language ?? 'en' })
  const form = ctx.state.form
  form.setSnapshot({
    status: options.status ?? 'ready',
    value: 'value' in options ? options.value : { allowSubagentChat: false },
    writable: options.writable ?? true,
    revision: options.revision ?? 3,
  })
  const cell = ctx.state.registered.find(item => item.options.name === 'plugins.bundle.config')
  const t = ctx.locale.bind(cell.options.locale)
  const instance = react.mount(cell.component, { view: options.view ?? 'page', t, ...cell.options.inject() })
  return {
    ctx,
    cell,
    t,
    form,
    instance,
    tree: () => instance.tree,
    text: () => renderedText(instance.tree),
    switchNode: () => findAll(instance.tree, node => node.type === 'button' && node.props?.['data-dsors-allow-chat-switch'] !== undefined)[0],
  }
}

/** Mount the real title-slot component. */
function mountTitle(options = {}) {
  const ctx = fakeClientContext({ language: options.language ?? 'en' })
  clientPlugin.apply(ctx, fakeConfigObject(options))
  const entryItem = ctx.state.registered.find(item => item.options.name === 'sidebar.right.pane.tab.title')
  const t = ctx.locale.bind(entryItem.options.locale)
  const instance = react.mount(entryItem.component, { t })
  return { ctx, entry: entryItem, instance, tree: () => instance.tree, text: () => renderedText(instance.tree) }
}

/* ══ 1. manifest ══════════════════════════════════════════════════════════ */

const manifest = readJson('package.json')
const SHIPPED_FILES = [
  'index.js',
  'client.js',
  'cordis.patch.yml',
  'verify.mjs',
  'locale/*.json',
  'icon.svg',
  'README.md',
  'README.zh.md',
  'CONTRACT.md',
  'LICENSE',
  'docs',
]

await check('the manifest declares the frozen package identity', () => {
  assert.equal(manifest.name, 'dsh-subagent-on-right-sidebar')
  assert.equal(manifest.version, '0.3.0-rc.4')
  assert.equal(manifest.private, false, 'the package must be publicly publishable')
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.license, 'GPL-3.0-or-later')
  assert.equal(manifest.engines?.dsh, '^0.3.0-rc.4')
  assert.equal(manifest.author?.name, 'Luchang Jin')
  assert.equal(manifest.author?.email, 'ljin.luchang@gmail.com')
  assert.equal(manifest.repository?.directory, 'dsh-subagent-on-right-sidebar')
  assert.ok(manifest.repository?.url.startsWith('git+https://github.com/'), 'repository.url drifted')
  assert.ok(manifest.homepage?.endsWith('/dsh-subagent-on-right-sidebar'), 'homepage drifted')
  assert.equal(manifest.icon, './icon.svg')
})

await check('the manifest exports, scripts, files, and DSH client declaration are exact', () => {
  assert.deepEqual(manifest.exports, {
    '.': './index.js',
    './client': './client.js',
    './package.json': './package.json',
    './locale/*.json': './locale/*.json',
    './icon': './icon.svg',
  })
  assert.deepEqual(manifest.files, SHIPPED_FILES)
  assert.deepEqual(manifest.scripts, { verify: 'node verify.mjs' })
  assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh?.client?.platform, 'web')
  assert.equal(manifest.dsh?.client?.immediately, true)
  assert.deepEqual([...manifest.dsh.client.inject].sort(), [
    '@deepseek-ai/dsh-api-session-controller',
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-conversation',
    '@deepseek-ai/dsh-client-ui-session',
    '@deepseek-ai/dsh-client-ui-session-status',
    '@deepseek-ai/dsh-client-ui-settings',
    '@deepseek-ai/dsh-client-ui-sidebar-right',
  ].sort())
  assert.equal(manifest.dependencies, undefined, 'a client-only bundle needs no npm dependencies')
})

await check('"files" lists the shipped contract exactly and every entry exists', () => {
  for (const entryItem of manifest.files) {
    if (entryItem.includes('*')) continue
    assert.ok(existsSync(join(here, entryItem)), `${entryItem} is listed but missing`)
  }
  assert.deepEqual(readdirSync(join(here, 'locale')).sort(), ['en.json', 'zh.json'])
  assert.deepEqual(readdirSync(join(here, 'docs')).sort(), ['DETAIL.md', 'DETAIL.zh.md', 'preview.svg'])
})

await check('the package directory holds exactly the shipped files plus package.json', () => {
  const expected = [...manifest.files.map(entryItem => entryItem.replace(/\/[^/]*\*[^/]*$/u, '')), 'package.json'].sort()
  assert.deepEqual(readdirSync(here).sort(), expected, 'an unlisted stray file would fail')
})

await check('the icon is an original self-contained 36px SVG', () => {
  const icon = read('icon.svg')
  assert.match(icon, /^<svg[^>]*width="36"[^>]*height="36"[^>]*viewBox="0 0 36 36"/)
  for (const forbidden of ['<script', '<style', '<image', '<foreignObject', '<text', 'onload=', 'onclick=']) {
    assert.equal(icon.includes(forbidden), false, `icon.svg must not contain ${forbidden}`)
  }
  assert.ok(Buffer.byteLength(icon) <= 256 * 1024, 'the icon exceeds the 256 KiB limit')
})

/* ══ 2. bundle patch ══════════════════════════════════════════════════════ */

const patchText = read('cordis.patch.yml')
const { yaml, gap } = loadYaml()

if (yaml === undefined) {
  skip('the bundle patch deep-parses to exactly one insert row', `js-yaml unavailable (${gap})`)
} else {
  await check('the bundle patch deep-parses to exactly one insert row', () => {
    const doc = yaml.load(patchText, { schema: yaml.DEFAULT_SCHEMA })
    assert.ok(Array.isArray(doc), 'the document must be a YAML sequence')
    assert.equal(doc.length, 1, 'exactly one top-level entry')
    const [top] = doc
    assert.deepEqual(Object.keys(top), ['insert'], 'the top-level entry only inserts')
    assert.ok(Array.isArray(top.insert), 'insert must hold a sequence of rows')
    assert.equal(top.insert.length, 1, 'exactly one inserted row')
    const [row] = top.insert
    assert.deepEqual(Object.keys(row).sort(), ['id', 'name'], 'the row carries exactly id and name')
    assert.equal(row.id, 'subagent-on-right-sidebar')
    assert.equal(row.name, 'dsh-subagent-on-right-sidebar')
  })
}

await check('the bundle patch passes the strict text fallback and seeds nothing', () => {
  assert.match(patchText, /^- insert:$/m)
  assert.match(patchText, /^ {4}- id: subagent-on-right-sidebar$/m, 'the row id is indented exactly under insert')
  assert.match(patchText, /^ {6}name: 'dsh-subagent-on-right-sidebar'$/m, 'the row name is a property of that row')
  assert.equal((patchText.match(/- insert:/g) ?? []).length, 1, 'the patch must insert exactly one row')
  assert.equal((patchText.match(/- id:/g) ?? []).length, 1, 'the patch must declare exactly one row id')
  assert.doesNotMatch(patchText, /^\s+config:\s*$/m, 'the bundle owns no config and must seed none')
})

/* ══ 3. locale dictionaries ═══════════════════════════════════════════════ */

const localeEn = readJson('locale/en.json')
const localeZh = readJson('locale/zh.json')

await check('both locale files carry non-empty display metadata', () => {
  for (const [language, locale] of [['en', localeEn], ['zh', localeZh]]) {
    assert.equal(typeof locale.meta?.title, 'string', `${language} has no meta.title`)
    assert.ok(locale.meta.title.length > 0, `${language} meta.title is empty`)
    assert.equal(typeof locale.meta?.description, 'string', `${language} has no meta.description`)
    assert.ok(locale.meta.description.length > 0, `${language} meta.description is empty`)
  }
  assert.equal(localeEn.meta.title, 'Sub-agent progress and chat')
  assert.equal(localeZh.meta.title, '子代理进度与聊天')
})

await check('both locale files declare a detail document with one preview image', () => {
  for (const [language, locale, expected] of [
    ['en', localeEn, 'docs/DETAIL.md'],
    ['zh', localeZh, 'docs/DETAIL.zh.md'],
  ]) {
    assert.equal(locale.meta?.detail, expected)
    assert.ok(existsSync(join(here, locale.meta.detail)), `${language} names ${locale.meta.detail}, which does not exist`)
    const lines = read(locale.meta.detail).trim().split('\n')
    assert.equal(lines.length, 1, `${locale.meta.detail} must be exactly one image line`)
    assert.match(lines[0], /^!\[[^\]]+\]\(preview\.svg\)$/)
  }
  const preview = read('docs/preview.svg')
  assert.match(preview, /width="640" height="360"/)
  for (const forbidden of ['<script', '<style', '<text', '<image', '<foreignObject']) {
    assert.equal(preview.includes(forbidden), false, `preview.svg must not contain ${forbidden}`)
  }
})

await check('the English and Chinese dictionaries are key-for-key identical', () => {
  const stripMeta = locale => Object.keys(locale).filter(key => key !== 'meta')
  const enKeys = stripMeta(localeEn)
  const zhKeys = stripMeta(localeZh)
  assert.deepEqual([...enKeys].sort(), [...zhKeys].sort(), 'an en/zh key drifted')
  for (const key of enKeys) {
    assert.equal(typeof localeEn[key], 'string', `en ${key} is not a string`)
    assert.ok(localeEn[key].length > 0, `en ${key} is empty`)
    assert.equal(typeof localeZh[key], 'string', `zh ${key} is not a string`)
    assert.ok(localeZh[key].length > 0, `zh ${key} is empty`)
  }
})

/* ══ 4. host half and client module load ══════════════════════════════════ */

await check('the host half keeps its stable name and declares the Config resolver seam', () => {
  assert.equal(host.name, 'subagent-on-right-sidebar')
  assert.equal('default' in host, false, 'index.js must not have a default export')
  assert.equal(typeof host.apply, 'function')
  assert.equal('schemaLibrary' in host, true, 'the resolver result must be exported for the offline suite')
  assert.equal('Config' in host, true, 'the Host half must declare a schemastery Config export')
  const source = read('index.js')
  assert.match(source, /export const name = 'subagent-on-right-sidebar'/)
  assert.match(source, /allowSubagentChat: z\.boolean\(\)\.default\(false\)\.volatile\(\)/,
    'allowSubagentChat must be a volatile boolean defaulting to false')
  assert.match(source, /settings\.configure\(\{ auto: false \}, ctx\.fiber\)/u,
    'the guarded automatic-settings policy must stay on this row fiber')
  assert.match(source, /resolveSchemaLibrary/, 'the Host must resolve schemastery from the Host graph')
  assert.doesNotMatch(source, /ctx\.(tool|command|route|webServer|systemPrompt)/,
    'the Host half must own no tool, command, route, or prompt')
})

if (host.Config === undefined || host.schemaLibrary === undefined) {
  skip('the real schemastery Config declares one volatile allowSubagentChat defaulting to false',
    'the schema library did not resolve (set DSH_HARNESS_CHECKOUT to a DSH checkout)')
} else {
  await check('the real schemastery Config declares one volatile allowSubagentChat defaulting to false', () => {
    assert.equal(typeof host.schemaLibrary.object, 'function', 'the resolved library is not schemastery')
    assert.deepEqual(Object.keys(host.Config.dict), ['allowSubagentChat'], 'Config must declare exactly one field')
    const field = host.Config.dict.allowSubagentChat
    assert.equal(field.meta.volatile, true, 'allowSubagentChat must be volatile: the setting applies live without a remount')
    assert.equal(field.meta.default, false, 'allowSubagentChat must default to false (chat off)')
    const defaults = host.Config({})
    assert.equal(typeof defaults.allowSubagentChat?.get, 'function', 'the field must resolve to a volatile wrapper')
    assert.equal(defaults.allowSubagentChat.get(), false, 'the default allow value must be false')
    assert.equal(host.Config({ allowSubagentChat: true }).allowSubagentChat.get(), true)
    assert.throws(() => host.Config({ allowSubagentChat: 'yes' }), 'allowSubagentChat accepted a non-boolean')
  })
}

await check('the Host apply suppresses the automatic settings page on its own row fiber', () => {
  const { ctx, state } = fakeHostContext()
  assert.equal(host.apply(ctx), undefined)
  assert.deepEqual(state.injected, [['settings']], 'the settings child injection drifted')
  assert.equal(state.settingsEffects.length, 1, 'settings.configure must be registered once')
  assert.deepEqual(state.settingsPolicies, [{ policy: { auto: false }, fiber: ctx.fiber }],
    'the row must suppress its generic auto-generated settings form')
  const failing = fakeHostContext({ failConfigure: true })
  assert.doesNotThrow(() => host.apply(failing.ctx), 'a settings policy conflict must not fail boot')
  assert.equal(failing.state.settingsPolicies.length, 0)
  assert.equal(failing.state.warnings.length, 1)
  assert.match(failing.state.warnings[0], /automatic settings page could not be suppressed/)
})

const clientSource = read('client.js')
const react = createReactStub()
const requested = []
const clientWindow = { __reloads: 0 }
let captured
clientWindow.__ModuleLoader__ = { load: options => { captured = options } }
const clientVm = createContext({
  window: clientWindow,
  console,
  Date: TestDate,
  URLSearchParams,
  encodeURIComponent,
  encodeURI,
  setInterval: fakeSetInterval,
  clearInterval: fakeClearInterval,
})
runInContext(clientSource, clientVm, { filename: 'client.js' })
const clientPlugin = captured.factory(specifier => {
  requested.push(specifier)
  if (specifier === 'react') return react.React
  throw new Error(`client.js requested "${specifier}", which is not in the baseline module table`)
})

await check('the client module id is the exact package name', () => {
  const textual = /__ModuleLoader__\.load\(\{\s*id:\s*'([^']+)'/.exec(clientSource)
  assert.ok(textual !== null, 'client.js does not call window.__ModuleLoader__.load({ id: ... })')
  assert.equal(textual[1], manifest.name, 'the client module id drifted from the package name')
  assert.equal(captured?.id, manifest.name, 'the evaluated loader id drifted from the package name')
})

await check('the client artifact requests only react and imports no Harness package', () => {
  const requires = [...clientSource.matchAll(/require\(\s*'([^']+)'\s*\)/g)].map(match => match[1])
  assert.deepEqual([...new Set(requires)], ['react'], `client.js require() calls drifted: ${JSON.stringify(requires)}`)
  assert.equal(/@deepseek-ai\//.test(clientSource), false, 'client.js references a package the module table would refuse')
  assert.deepEqual(requested, ['react'], `the factory requested ${JSON.stringify(requested)}`)
})

await check('the client plugin declares its runtime services and the custom settings cell', () => {
  assert.equal(clientPlugin.name, manifest.name)
  assert.deepEqual([...clientPlugin.inject].sort(), [
    'configForms',
    'locale',
    'sessions',
    'sidebarRight',
    'sidebarRightTabs',
    'slots',
    'uiSession',
    'uiSession.sessionStatus',
  ].sort())
  assert.equal(clientSource.includes('settings.section'), false, 'this bundle registers no Settings section')
  assert.match(clientSource, /plugins\.bundle\.config/, 'the client must contribute its keyed settings cell')
  const ctx = freshClientContext()
  assert.equal(ctx.state.registered.some(item => item.options.name === 'settings.section'), false)
})

await check('the client dictionaries mirror the locale files exactly', () => {
  const ctx = freshClientContext()
  assert.equal(ctx.state.dictionaries.length, 1, 'apply() must register exactly one namespace')
  assert.equal(ctx.state.dictionaries[0].ns, 'subagent-on-right-sidebar')
  const stripMeta = locale => Object.fromEntries(Object.entries(locale).filter(([key]) => key !== 'meta'))
  assert.deepEqual(plain(ctx.state.dictionaries[0].dictionary.en), stripMeta(localeEn))
  assert.deepEqual(plain(ctx.state.dictionaries[0].dictionary.zh), stripMeta(localeZh))
})

/* ══ 5. registration and disposal ═════════════════════════════════════════ */

await check('apply registers one unique tab type with its guide entry and never auto-opens', () => {
  const ctx = freshClientContext()
  assert.equal(ctx.state.tabTypes.length, 1, 'apply() must register exactly one tab type')
  const [type] = ctx.state.tabTypes
  const definition = type.definition
  assert.equal(definition.id, manifest.name, 'the type id is the package name')
  assert.equal(definition.kind, 'dsh-subagent-on-right-sidebar')
  assert.equal(definition.patterns, undefined, 'a page type names no resource pattern')
  assert.equal(typeof definition.title, 'function')
  assert.equal(definition.title(), 'Sub-agent progress')
  assert.ok(Array.isArray(definition.guide) && definition.guide.length === 1)
  const [guide] = definition.guide
  assert.equal(guide.id, 'progress')
  assert.equal(guide.order, 70, 'guide order must not tie with Timeline at 50')
  assert.equal(guide.title(), 'Sub-agent progress')
  assert.equal(typeof guide.description(), 'string')
  assert.ok(guide.description().length > 0)
  assert.equal(typeof guide.icon, 'function')
  const iconNode = guide.icon({ size: 16 })
  assert.equal(iconNode.type, 'svg')
  assert.equal(iconNode.props.width, 16)
  assert.equal(iconNode.props.height, 16)
  assert.equal(clientSource.includes('.openTab('), false, 'the bundle must never open a tab on its own')
  assert.equal(clientSource.includes('sidebarRight.mounted'), false, 'the bundle must not follow Session switches')
  assert.equal((clientSource.match(/sidebarRightTabs\.register/g) ?? []).length, 1, 'exactly one tab type is registered')
})

await check('apply registers the keyed body, title, and settings slots plus the composer lock while chat is off', () => {
  const ctx = freshClientContext()
  assert.deepEqual(ctx.state.injections, [
    'sidebar.right.pane.tab',
    'sidebar.right.pane.tab.title',
    'plugins.bundle.config',
    'conversation.composer',
  ])
  assert.equal(ctx.state.registered.length, 4)
  const body = ctx.state.registered.find(item => item.options.name === 'sidebar.right.pane.tab')
  const title = ctx.state.registered.find(item => item.options.name === 'sidebar.right.pane.tab.title')
  const settings = ctx.state.registered.find(item => item.options.name === 'plugins.bundle.config')
  const composer = activeRegistrations(ctx, 'conversation.composer')[0]
  assert.equal(body.options.key, manifest.name)
  assert.equal(title.options.key, manifest.name)
  assert.equal(settings.options.key, manifest.name, 'the settings cell is keyed by the package name')
  assert.equal(body.options.locale, 'subagent-on-right-sidebar')
  assert.equal(title.options.locale, 'subagent-on-right-sidebar')
  assert.equal(settings.options.locale, 'subagent-on-right-sidebar')
  assert.deepEqual(ctx.state.formNamespaces, ['subagent-on-right-sidebar'],
    'the settings form namespace is the row id, not the package name')
  assert.equal(typeof body.component, 'function')
  assert.equal(typeof title.component, 'function')
  assert.equal(typeof settings.component, 'function')
  assert.equal(typeof body.options.inject, 'function')
  const face = body.options.inject()
  assert.equal(typeof face.chatPolicy, 'object')
  assert.equal('isEnabled' in face.chatPolicy, false, 'row opening is independent of the chat setting')
  assert.equal('enabled' in face.chatPolicy, false, 'the row-open policy has no config gate')
  assert.equal(typeof face.chatPolicy.canOpen, 'function')
  assert.equal(typeof face.chatPolicy.open, 'function')
  assert.equal(typeof face.chatSource.getSnapshot, 'function')
  assert.equal(typeof face.chatSource.subscribe, 'function')
  assert.equal(face.chatSource.getSnapshot(), false)
  const settingsFace = settings.options.inject()
  assert.equal(settingsFace.form, ctx.state.form)
  assert.equal(title.options.inject, undefined)
  assert.equal(composer.options.name, 'conversation.composer')
  assert.equal(composer.options.priority, 10)
  assert.equal(composer.options.locale, 'subagent-on-right-sidebar')
  assert.equal(typeof composer.options.select, 'function')
  assert.equal(typeof composer.component, 'function')
  assert.equal(composer.options.inject, undefined)
})

await check('the plugin touches only conversation.composer, never history, content, or message slots', () => {
  for (const options of [{}, { chatValue: true }]) {
    const ctx = freshClientContext(options)
    const names = new Set([
      ...ctx.state.injections,
      ...ctx.state.registered.map(entry => entry.options.name),
    ])
    const conversationSlots = [...names].filter(name => name.startsWith('conversation.'))
    if (options.chatValue === true) {
      assert.deepEqual(conversationSlots, [], 'enabled chat must register no conversation slot')
    } else {
      assert.deepEqual(conversationSlots, ['conversation.composer'],
        'the composer must be the only conversation slot touched')
    }
  }
  for (const forbidden of [
    "'conversation.history'", "'conversation.content'", "'conversation.message'",
    "'conversation.messages'", "'conversation.transcript'", "'conversation.composer.bar'",
  ]) {
    assert.equal(clientSource.includes(forbidden), false, `client.js must not reference ${forbidden}`)
  }
  assert.match(clientSource, /ctx\.slots\.inject\('conversation\.composer'/)
})

await check('row opening works while the config is absent or its value is undefined', () => {
  const address = 'dsh-resource://subagentchat/session/child?parent=root&mode=continuable'
  for (const options of [{}, { chatValue: undefined }, { noConfig: true }]) {
    const ctx = freshClientContext(options)
    const body = ctx.state.registered.find(item => item.options.name === 'sidebar.right.pane.tab')
    const face = body.options.inject()
    assert.equal(face.chatSource.getSnapshot(), false)
    assert.equal(face.chatPolicy.canOpen(address), true, 'chat-off config must not gate opening history')
    assert.equal(face.chatPolicy.open(address), true)
    assert.deepEqual(plain(ctx.state.openResources), [
      { address, options: { kind: 'subagentchat', preferNewPane: false } },
    ], 'chat-off opening must use the existing-pane tab option')
    assert.equal(activeRegistrations(ctx, 'conversation.composer').length, 1,
      'the composer lock must be installed by default')
  }
})

await check('the row-open policy checks the shipped subagentchat type independently of chat state', () => {
  const available = freshClientContext()
  const availableBody = available.state.registered.find(item => item.options.name === 'sidebar.right.pane.tab')
  const availableFace = availableBody.options.inject()
  const availablePolicy = availableFace.chatPolicy
  assert.equal(availableFace.chatSource.getSnapshot(), false, 'opening must be tested with chat off')
  const address = 'dsh-resource://subagentchat/session/child?parent=root&mode=one-shot'
  assert.equal(availablePolicy.canOpen(''), false)
  assert.equal(availablePolicy.canOpen(address), true)
  assert.ok(available.state.claimCalls.some(call => call.kind === 'subagentchat' && call.address === address))
  const openedResult = availablePolicy.open(address)
  assert.equal(openedResult, true)
  assert.deepEqual(plain(available.state.openResources), [
    { address, options: { kind: 'subagentchat', preferNewPane: false } },
  ])

  const unavailable = freshClientContext({ hasSubagentChat: false })
  const unavailableBody = unavailable.state.registered.find(item => item.options.name === 'sidebar.right.pane.tab')
  const unavailablePolicy = unavailableBody.options.inject().chatPolicy
  assert.equal(unavailablePolicy.canOpen(address), false)
  assert.equal(unavailablePolicy.open(address), false)
  assert.equal(unavailable.state.openResources.length, 0, 'an unavailable kind must not reach openResource')
})

await check('apply disposal removes the tab type, slots, composer lock, and config subscription', () => {
  const ctx = freshClientContext({ chatValue: false })
  assert.equal(ctx.state.tabTypes[0].disposed, false)
  for (const entryItem of ctx.state.registered) assert.equal(entryItem.disposed, false)
  for (const dispose of ctx.state.disposers) dispose()
  assert.equal(ctx.state.tabTypes[0].disposed, true, 'the tab type survived teardown')
  for (const entryItem of ctx.state.registered) {
    assert.equal(entryItem.disposed, true, `${entryItem.options.name} survived teardown`)
  }
  assert.equal(ctx.state.injectionEntries.every(entry => entry.disposed), true, 'a slot injection survived teardown')
  assert.equal(ctx.state.chatRef.listenerCount(), 0, 'the config subscription survived teardown')
})

/* ══ 6. rendered data ═════════════════════════════════════════════════════ */

await check('with the default-off config the panel keeps rows openable to read history', () => {
  const ui = mount()
  assert.equal(ui.buttons().length, 4, 'local rows must stay openable while chat is off')
  assert.equal(ui.rows().length, 5)
  assert.ok(ui.rowText('s-a').includes('Running'))
  assert.ok(ui.rowText('s-a').includes('1:05'))
  assert.ok(ui.rowText('s-a').includes('175 tokens'))
  assert.equal(ui.row('s-a').type, 'button')
  const notice = findAll(ui.tree(), node => node.props?.['data-dsors-chat-off'] !== undefined)[0]
  assert.ok(notice !== undefined, 'the chat-off notice is missing')
  assert.ok(renderedText(notice).includes('Sub-agent chat is off in this Web UI'))
  assert.ok(renderedText(notice).includes('When the sub-agent chat view is available'))
  assert.ok(renderedText(notice).includes('open a local row to read the child conversation'))
  assert.equal(renderedText(notice).includes('still open'), false)
  assert.equal(ui.ctx.state.openResources.length, 0)
  ui.row('s-a').props.onClick()
  assert.deepEqual(plain(ui.opened), [{
    address: 'dsh-resource://subagentchat/session/s-a?parent=s-root&mode=continuable',
    options: { kind: 'subagentchat', preferNewPane: false },
  }])
})

await check('chat off with the subagentchat view unavailable keeps rows non-openable without promising an open', () => {
  const ui = mount({ hasSubagentChat: false })
  assert.equal(ui.buttons().length, 0)
  assert.equal(ui.rows().length, 5)
  assert.equal(ui.row('s-a').type, 'div')
  assert.equal(ui.row('s-a').props.onClick, undefined)
  assert.equal(ui.ctx.state.openResources.length, 0)
  assert.ok(ui.ctx.state.claimCalls.some(call => call.kind === 'subagentchat'),
    'the unavailable chat type must be checked before leaving rows non-openable')
  assert.ok(ui.rowText('s-a').includes('Running'), 'progress data must remain visible')
  const notice = findAll(ui.tree(), node => node.props?.['data-dsors-chat-off'] !== undefined)[0]
  assert.ok(notice !== undefined, 'the chat-off notice should still explain the setting')
  const noticeText = renderedText(notice)
  assert.ok(noticeText.includes('When the sub-agent chat view is available'))
  assert.equal(noticeText.includes('still open'), false)
  assert.equal(noticeText.includes('Message history stays readable'), false)
})

await check('the panel walks catalogs recursively and groups active, finished, then inactive rows', () => {
  const ui = mount()
  assert.deepEqual(ui.rows().map(row => row.props['data-dsors-id']), ['s-a', 's-c', 's-b', 's-d', 's-ext'])
  assert.deepEqual(Object.fromEntries(ui.rows().map(row => [row.props['data-dsors-id'], row.props['data-dsors-state']])), {
    's-a': 'running',
    's-c': 'running',
    's-b': 'done',
    's-d': 'idle',
    's-ext': 'external',
  })
  assert.deepEqual(Object.fromEntries(ui.rows().map(row => [row.props['data-dsors-id'], row.props['data-dsors-depth']])), {
    's-a': '0',
    's-c': '0',
    's-b': '1',
    's-d': '0',
    's-ext': '0',
  })
  assert.equal(ui.row('s-b').props.style?.paddingLeft, '22px')
  assert.equal(ui.row('s-b').props.style?.marginLeft, undefined)
  assert.deepEqual(findAll(ui.tree(), node => node.type === 'h3').map(node => renderedText(node)), ['Active', 'Finished', 'Inactive'])
  assert.ok(ui.text().includes('2 active · 5 total'))
  assert.equal(ui.rows().some(row => row.props['data-dsors-id'] === 's-x'), false, 'external leaf was descended into')
  assert.equal(ui.rows().filter(row => row.props['data-dsors-id'] === 's-a').length, 1, 'cycle duplicate rendered')
})

await check('depth-2 rows indent with padding and keep meta, accessible details, and the open glyph', () => {
  const sessions = sessionsSnapshot({
    [ROOT]: [entry('s-parent', { label: 'Parent branch' })],
    's-parent': [entry('s-child', { label: 'Child branch' })],
    's-child': [entry('s-grand', { label: 'Grandchild' })],
  }, {
    [ROOT]: summary(ROOT),
    's-parent': summary('s-parent', { title: 'Parent branch' }),
    's-child': summary('s-child', { title: 'Child branch' }),
    's-grand': summary('s-grand', {
      title: 'Grandchild',
      projectionValues: {
        subagentTiming: { settledMs: 61000, lastTurnCompleted: true },
        tokenUsage: { uncachedInputTokens: 200, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
    }),
  })
  const ui = mount({ sessions, statuses: new Map(), chatValue: true })
  assert.deepEqual(ui.rows().map(row => row.props['data-dsors-id']), ['s-grand', 's-parent', 's-child'])
  const grand = ui.row('s-grand')
  assert.equal(grand.type, 'button')
  assert.equal(grand.props['data-dsors-depth'], '2')
  assert.equal(grand.props.style?.paddingLeft, '36px')
  assert.equal(grand.props.style?.marginLeft, undefined)
  const meta = findAll(grand, node => node.props?.className === 'dsors-meta')[0]
  const open = findAll(grand, node => node.props?.className === 'dsors-open')[0]
  assert.ok(meta !== undefined, 'the meta text is missing at depth 2')
  assert.ok(open !== undefined, 'the trailing open glyph is missing at depth 2')
  assert.equal(renderedText(meta), 'Continuable · 1:01 · 250 tokens')
  assert.equal(renderedText(open), '›')
  assert.equal(grand.props['aria-label'], 'Open Grandchild in the right sidebar: Done, 1:01, 250 tokens')
  assert.equal(clientSource.includes('marginLeft'), false, 'indentation must use padding, not inline margin')
  assert.match(clientSource, /\.dsors-row \{[^}]*box-sizing: border-box;[^}]*width: 100%;/s,
    'the row must stay within the panel width under border-box sizing')
  assert.match(clientSource, /\.dsors-meta \{[^}]*flex: 0 1 auto;[^}]*min-width: 0;[^}]*max-width: 45%;/s,
    'the meta text must be able to shrink before the trailing open glyph')
  assert.match(clientSource, /\.dsors-open \{ flex: none;/, 'the trailing open glyph must not shrink')
})

await check('rows show state, elapsed time, and token totals from the snapshot', () => {
  const ui = mount()
  const textA = ui.rowText('s-a')
  assert.ok(textA.includes('Build the widget'))
  assert.ok(textA.includes('Running'))
  assert.ok(textA.includes('Continuable'))
  assert.ok(textA.includes('1:05'), `s-a elapsed drifted: ${textA}`)
  assert.ok(textA.includes('175 tokens'))
  const textB = ui.rowText('s-b')
  assert.ok(textB.includes('Done'))
  assert.ok(textB.includes('0:42'))
  assert.ok(textB.includes('30 tokens'))
  const textC = ui.rowText('s-c')
  assert.ok(textC.includes('Running'))
  assert.ok(textC.includes('Unknown'))
  assert.ok(textC.includes('0:10'))
  const textD = ui.rowText('s-d')
  assert.ok(textD.includes('Idle'))
  assert.ok(textD.includes('One-shot'))
  assert.ok(textD.includes('0:10'))
  const textExt = ui.rowText('s-ext')
  assert.ok(textExt.includes('External'))
  assert.ok(textExt.includes('Remote agent'))
  assert.equal(textExt.includes('tokens'), false)
})

await check('local rows open the child chat as a tab in the existing pane with the exact address and options', () => {
  const ui = mount({ chatValue: true })
  assert.deepEqual(ui.buttons().map(button => button.props['data-dsors-id']), ['s-a', 's-c', 's-b', 's-d'])
  assert.equal(ui.row('s-ext').type, 'div')
  assert.equal(findAll(ui.tree(), node => node.props?.['data-dsors-chat-off'] !== undefined).length, 0,
    'the notice must disappear when chat is allowed')
  assert.equal(ui.row('s-a').props['aria-label'], 'Open Build the widget in the right sidebar: Running, 1:05, 175 tokens')
  ui.row('s-a').props.onClick()
  ui.row('s-b').props.onClick()
  assert.deepEqual(plain(ui.opened), [
    {
      address: 'dsh-resource://subagentchat/session/s-a?parent=s-root&mode=continuable',
      options: { kind: 'subagentchat', preferNewPane: false },
    },
    {
      address: 'dsh-resource://subagentchat/session/s-b?parent=s-a&mode=continuable',
      options: { kind: 'subagentchat', preferNewPane: false },
    },
  ])
  assert.equal(/preferNewPane:\s*true/.test(clientSource), false, 'the bundle must never request a new pane')
  assert.match(clientSource, /openResource\(address, \{ kind: CHAT_KIND, preferNewPane: false \}\)/)
  assert.equal(clientSource.includes('replaceTab'), false, 'opening must not close or replace a tab')
  assert.equal(clientSource.includes('revealIfOpened'), false, 'existing child tabs must remain revealable')
  assert.equal(clientSource.includes('destination:'), false, 'opening must not choose a different host')
})

await check('toggling the live config ref updates the notice without remounting or disabling rows', () => {
  const ui = mount({ chatValue: false })
  assert.equal(ui.buttons().length, 4)
  assert.equal(findAll(ui.tree(), node => node.props?.['data-dsors-chat-off'] !== undefined).length, 1)
  const instance = ui.instance
  ui.chatRef.set(true)
  assert.equal(ui.instance, instance, 'the panel must not remount on a config change')
  assert.equal(ui.buttons().length, 4)
  assert.equal(ui.buttons()[0].props['data-dsors-id'], 's-a')
  assert.equal(findAll(ui.tree(), node => node.props?.['data-dsors-chat-off'] !== undefined).length, 0)
  ui.chatRef.set(false)
  assert.equal(ui.buttons().length, 4)
  assert.equal(findAll(ui.tree(), node => node.props?.['data-dsors-chat-off'] !== undefined).length, 1)
  assert.ok(ui.text().includes('Sub-agent chat is off in this Web UI'))
  assert.ok(ui.text().includes('When the sub-agent chat view is available'))
})

await check('the child chat address encodes the Session id and carries parent and mode', () => {
  const sessions = sessionsSnapshot({
    [ROOT]: [entry('child/one two', { mode: 'one-shot', label: 'Encoded child' })],
  }, { [ROOT]: summary(ROOT) })
  const ui = mount({ sessions, statuses: new Map(), chatValue: true })
  ui.buttons()[0].props.onClick()
  assert.deepEqual(plain(ui.opened), [{
    address: 'dsh-resource://subagentchat/session/child%2Fone%20two?parent=s-root&mode=one-shot',
    options: { kind: 'subagentchat', preferNewPane: false },
  }])
})

await check('without the subagentchat type local rows stay useful and read-only', () => {
  const ui = mount({ hasSubagentChat: false, chatValue: true })
  assert.equal(ui.buttons().length, 0, 'no row may be a button without the chat type')
  assert.equal(ui.rows().length, 5)
  assert.equal(findAll(ui.tree(), node => node.props?.['data-dsors-chat-off'] !== undefined).length, 0,
    'the chat-off notice describes the config, not a missing tab type')
  assert.ok(ui.rowText('s-a').includes('Running'))
  assert.ok(ui.rowText('s-a').includes('1:05'))
  assert.equal(ui.opened.length, 0)
  assert.ok(ui.ctx.state.claimCalls.some(call => call.kind === 'subagentchat' && call.address.includes('/s-a?')),
    'availability was not checked through the registry')
  assert.equal(ui.row('s-ext').type, 'div')
})

await check('external and error branches stop recursion without timing or open actions', () => {
  const ui = mount()
  const ext = ui.row('s-ext')
  assert.equal(ext.type, 'div')
  assert.equal(ext.props['data-dsors-external'], 'true')
  assert.equal(ext.props.onClick, undefined)
  assert.equal(ui.rows().some(row => row.props['data-dsors-id'] === 's-x'), false)
  const errorSessions = sessionsSnapshot({
    [ROOT]: [entry('s-err', { label: 'Error branch' })],
    's-err': { state: 'error', values: { subagentCatalog: [entry('s-deep', { label: 'Hidden under error' })] } },
  }, { [ROOT]: summary(ROOT) })
  const errorUi = mount({ sessions: errorSessions, statuses: new Map() })
  assert.deepEqual(errorUi.rows().map(row => row.props['data-dsors-id']), ['s-err'])
})

await check('migration-required summaries and child projections stop recursion', () => {
  const summarySessions = sessionsSnapshot({
    [ROOT]: [entry('s-mig-summary', { label: 'Summary migration branch' })],
    's-mig-summary': [entry('s-hidden-under-summary', { label: 'Hidden under summary migration' })],
  }, {
    [ROOT]: summary(ROOT),
    's-mig-summary': summary('s-mig-summary', {
      title: 'Summary migration branch',
      formatStatus: 'migration-required',
    }),
  })
  const summaryUi = mount({ sessions: summarySessions, statuses: new Map() })
  assert.deepEqual(summaryUi.rows().map(row => row.props['data-dsors-id']), ['s-mig-summary'])

  const projectionSessions = sessionsSnapshot({
    [ROOT]: [entry('s-mig-projection', { label: 'Projection migration branch' })],
    's-mig-projection': {
      state: 'migration-required',
      values: { subagentCatalog: [entry('s-hidden-under-projection', { label: 'Hidden under projection migration' })] },
    },
  }, {
    [ROOT]: summary(ROOT),
    's-mig-projection': summary('s-mig-projection', { title: 'Projection migration branch' }),
  })
  const projectionUi = mount({ sessions: projectionSessions, statuses: new Map() })
  assert.deepEqual(projectionUi.rows().map(row => row.props['data-dsors-id']), ['s-mig-projection'])
})

await check('untrusted row labels render as text, never as HTML', () => {
  const dangerous = '<img src=x onerror=alert(1)>'
  const sessions = sessionsSnapshot({
    [ROOT]: [entry('s-a', { label: dangerous })],
  }, { [ROOT]: summary(ROOT), 's-a': summary('s-a', { title: 'safe' }) })
  const ui = mount({ sessions, statuses: new Map() })
  const labelNode = findAll(ui.row('s-a'), node => node.props?.className === 'dsors-label')[0]
  assert.equal(labelNode.children[0], dangerous)
  assert.equal(findAll(ui.tree(), node => node.type === 'img').length, 0)
  assert.equal(/dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML/.test(clientSource), false)
})

await check('rendering and clicking do not mutate Session data', () => {
  const sessions = sessionsSnapshot(baseCatalogs(), baseSummaries())
  const statuses = baseStatuses()
  const beforeSessions = JSON.stringify(sessions)
  const beforeStatuses = JSON.stringify([...statuses.entries()])
  const ui = mount({ sessions, statuses, chatValue: true })
  ui.row('s-a').props.onClick()
  assert.equal(JSON.stringify(sessions), beforeSessions)
  assert.equal(JSON.stringify([...statuses.entries()]), beforeStatuses)
})

await check('a running row ticks elapsed time once per second and clears the interval on unmount', () => {
  const saved = clock.now
  try {
    const start = intervals.length
    clock.now = NOW
    const ui = mount()
    const scheduled = intervals.slice(start)
    assert.equal(scheduled.length, 1, 'one running panel must schedule one interval')
    assert.equal(scheduled[0].ms, 1000)
    assert.equal(scheduled[0].cleared, false)
    clock.now = NOW + 65000
    scheduled[0].fn()
    assert.ok(ui.rowText('s-a').includes('2:10'), `s-a elapsed did not advance: ${ui.rowText('s-a')}`)
    assert.ok(ui.rowText('s-c').includes('1:15'))
    ui.instance.unmount()
    assert.equal(scheduled[0].cleared, true, 'unmount did not clear the interval')

    const idleStart = intervals.length
    const idleSessions = sessionsSnapshot({
      [ROOT]: [entry('s-idle', { label: 'Settled child' })],
    }, {
      [ROOT]: summary(ROOT),
      's-idle': summary('s-idle', { projectionValues: { subagentTiming: { settledMs: 1000, lastTurnCompleted: true } } }),
    })
    const idleUi = mount({ sessions: idleSessions, statuses: new Map() })
    assert.equal(intervals.slice(idleStart).length, 0, 'a panel without running rows must not schedule a timer')
    idleUi.instance.unmount()
  } finally {
    clock.now = saved
  }
})

await check('an empty Session shows the localized empty state and a pending catalog shows loading', () => {
  const emptySessions = sessionsSnapshot({ [ROOT]: [] }, { [ROOT]: summary(ROOT) })
  const empty = mount({ sessions: emptySessions, statuses: new Map() })
  assert.equal(empty.rows().length, 0)
  assert.ok(empty.text().includes('No sub-agents in this Session.'))
  assert.ok(empty.text().includes('0 active · 0 total'))
  assert.equal(findAll(empty.tree(), node => node.type === 'h3').length, 0)
  assert.equal(findAll(empty.tree(), node => node.props?.['data-dsors-chat-off'] !== undefined).length, 0)
  const pending = mount({
    sessions: sessionsSnapshot({}, { [ROOT]: summary(ROOT) }, 'pending'),
    statuses: new Map(),
  })
  assert.ok(pending.text().includes('Loading sub-agents…'))
  assert.equal(pending.text().includes('No sub-agents in this Session.'), false)
})

await check('the Chinese locale renders Chinese guide, panel, and empty copy', () => {
  const zhCtx = freshClientContext({ language: 'zh' })
  const [type] = zhCtx.state.tabTypes
  assert.equal(type.definition.title(), '子代理进度')
  assert.equal(type.definition.guide[0].title(), '子代理进度')
  assert.ok(type.definition.guide[0].description().includes('右侧栏'))
  const ui = mount({ language: 'zh' })
  assert.ok(ui.text().includes('2 个运行中 · 共 5 个'))
  assert.ok(ui.rowText('s-a').includes('运行中'))
  assert.ok(ui.rowText('s-a').includes('可继续'))
  assert.ok(ui.rowText('s-b').includes('已完成'))
  assert.ok(ui.rowText('s-ext').includes('外部'))
  assert.ok(ui.text().includes('本 Web 界面已关闭子代理聊天'))
  assert.ok(ui.text().includes('当子代理聊天视图可用时'))
  assert.ok(ui.text().includes('可打开本地行以在右侧栏阅读子会话'))
  const empty = mount({
    language: 'zh',
    sessions: sessionsSnapshot({ [ROOT]: [] }, { [ROOT]: summary(ROOT) }),
    statuses: new Map(),
  })
  assert.ok(empty.text().includes('当前会话没有子代理。'))
})

await check('the title slot renders the localized tab title', () => {
  assert.ok(mountTitle().text().includes('Sub-agent progress'))
  assert.ok(mountTitle({ language: 'zh' }).text().includes('子代理进度'))
})

/* ══ 6b. settings cell ════════════════════════════════════════════════════ */

await check('the settings cell renders only on the page pass and shows the default-off switch', () => {
  const summary = mountSettings({ view: 'summary' })
  assert.equal(summary.instance.tree, null, 'the summary pass must render no cell')
  const ui = mountSettings()
  const sw = ui.switchNode()
  assert.ok(sw !== undefined, 'the page pass must render the switch')
  assert.equal(sw.props.role, 'switch')
  assert.equal(sw.props['aria-checked'], 'false', 'the default value must be off')
  assert.equal(sw.props.disabled, false)
  assert.ok(ui.text().includes('Sub-agent chat'))
  assert.ok(ui.text().includes('Allow sub-agent chat'))
  assert.ok(ui.text().includes('Default: off'))
  assert.ok(ui.text().includes('UI-level lock only'))
  const on = mountSettings({ value: { allowSubagentChat: true } })
  assert.equal(on.switchNode().props['aria-checked'], 'true')
  on.form.setSnapshot({ value: { allowSubagentChat: false } })
  assert.equal(on.switchNode().props['aria-checked'], 'false', 'the cell must follow the accepted form snapshot live')
})

await check('the switch writes allowSubagentChat through form.set and shows the save outcome', async () => {
  const ui = mountSettings()
  ui.switchNode().props.onClick()
  assert.ok(ui.text().includes('Saving…'), 'the saving note should show while the write is pending')
  await settle()
  assert.deepEqual(plain(ui.form.state.calls), [{ field: 'allowSubagentChat', value: true, revision: 3 }])
  assert.equal(ui.switchNode().props['aria-checked'], 'true')
  assert.ok(ui.text().includes('Saved. The change applies live.'))
  assert.equal(ui.text().includes('Could not save the setting.'), false)
  ui.switchNode().props.onClick()
  await settle()
  assert.equal(plain(ui.form.state.calls)[1].value, false)
  assert.equal(ui.switchNode().props['aria-checked'], 'false')
})

await check('a refused or failed save shows an alert and leaves the switch at the accepted value', async () => {
  const refused = mountSettings()
  refused.form.state.accept = false
  refused.switchNode().props.onClick()
  await settle()
  assert.equal(refused.switchNode().props['aria-checked'], 'false')
  assert.ok(refused.text().includes('Could not save the setting. Sub-agent chat was not changed.'))
  assert.equal(findAll(refused.tree(), node => node.props?.role === 'alert').length, 1)
  const failed = mountSettings()
  failed.form.state.respond = () => Promise.reject(new Error('transport failed'))
  failed.switchNode().props.onClick()
  await settle()
  assert.equal(failed.switchNode().props['aria-checked'], 'false')
  assert.ok(failed.text().includes('Could not save the setting. Sub-agent chat was not changed.'))
  assert.equal(failed.form.state.calls.length, 1)
})

await check('the settings cell hides the switch when loading or unavailable and disables it when read-only', () => {
  const loading = mountSettings({ status: 'loading', value: undefined })
  assert.equal(loading.switchNode(), undefined)
  assert.ok(loading.text().includes('Loading settings…'))
  const unavailable = mountSettings({ status: 'unavailable', value: undefined, writable: false })
  assert.equal(unavailable.switchNode(), undefined)
  assert.ok(unavailable.text().includes("does not serve this bundle's settings"))
  const readOnly = mountSettings({ writable: false })
  assert.ok(readOnly.switchNode() !== undefined)
  assert.equal(readOnly.switchNode().props.disabled, true)
  assert.ok(readOnly.text().includes("This profile's settings are read-only."))
  readOnly.switchNode().props.onClick()
  assert.equal(readOnly.form.state.calls.length, 0, 'a read-only switch must not write')
})

await check('the settings cell and composer lock localize in Chinese', () => {
  const settings = mountSettings({ language: 'zh' })
  assert.ok(settings.text().includes('子代理聊天'))
  assert.ok(settings.text().includes('允许子代理聊天'))
  assert.ok(settings.text().includes('默认：关闭'))
  const ctx = freshClientContext({ language: 'zh' })
  const entry = activeRegistrations(ctx, 'conversation.composer')[0]
  const t = ctx.locale.bind(entry.options.locale)
  const instance = react.mount(entry.component, { t, matched: { locked: true } })
  const text = renderedText(instance.tree)
  assert.ok(text.includes('子代理聊天已关闭'))
  assert.ok(text.includes('会话历史仍可阅读'))
  assert.ok(text.includes('按两次 Esc'))
  instance.unmount()
})

/* ══ 6c. composer lock ════════════════════════════════════════════════════ */

await check('the composer lock chain entry exists only while chat is off', () => {
  const off = freshClientContext()
  assert.ok(activeInjection(off, 'conversation.composer') !== undefined)
  assert.equal(activeRegistrations(off, 'conversation.composer').length, 1)
  const entry = activeRegistrations(off, 'conversation.composer')[0]
  assert.equal(entry.options.priority, 10)
  assert.equal(entry.options.locale, 'subagent-on-right-sidebar')
  const on = freshClientContext({ chatValue: true })
  assert.equal(activeInjection(on, 'conversation.composer'), undefined)
  assert.equal(activeRegistrations(on, 'conversation.composer').length, 0)
  assert.equal(on.state.injections.includes('conversation.composer'), false)
})

await check('the composer selector covers all sub-agent Session surfaces and declines approvals/questions', () => {
  const ctx = freshClientContext()
  const select = activeRegistrations(ctx, 'conversation.composer')[0].options.select
  const child = {
    sessionId: 'child',
    subagent: { address: { parentSessionId: 'main', childSessionId: 'child', mode: 'continuable' } },
  }
  const owner = overrides => ({ sessionId: 'child', session: child, pendingInteraction: undefined, ...overrides })
  assert.deepEqual(plain(select(owner({}))), { locked: true })
  assert.deepEqual(plain(select(owner({
    session: { ...child, subagent: { address: { ...child.subagent.address, mode: 'one-shot' } } },
  }))), { locked: true }, 'a one-shot child still belongs to a sub-agent Session')
  assert.deepEqual(plain(select({
    sessionId: 'team-member',
    session: {
      sessionId: 'team-member',
      subagent: { address: { parentSessionId: 'main', childSessionId: 'team-member', mode: 'continuable' } },
    },
    pendingInteraction: undefined,
  })), { locked: true }, 'agent-team teammate Sessions are sub-agent Sessions')
  assert.equal(select(owner({ session: { sessionId: 'main', subagent: null } })), null, 'main-agent Sessions must decline')
  assert.equal(select(owner({ sessionId: 'side', session: { sessionId: 'side', subagent: null } })), null,
    'side chats must decline')
  assert.equal(select(owner({ pendingInteraction: { kind: 'approval' } })), null,
    'approval entries must still win')
  assert.equal(select(owner({ pendingInteraction: {} })), null, 'question entries must still win')
  assert.equal(select(owner({ pendingInteraction: null })), null,
    'any defined pendingInteraction must let the interaction composers win')
  assert.equal(select(owner({ pendingInteraction: false })), null,
    'the selector must decline on any value other than undefined')
  assert.equal(select(owner({ sessionId: undefined })), null, 'an unaddressed Session must decline')
  assert.equal(select(owner({ sessionId: '' })), null, 'an empty Session id must decline')
  assert.equal(select(owner({ session: undefined })), null, 'a missing Session must decline')
  assert.equal(select(owner({ sessionId: 'other' })), null, 'a mismatched Session identity must decline')
  assert.equal(select(undefined), null)
  const priority = activeRegistrations(ctx, 'conversation.composer')[0].options.priority
  assert.equal(priority, 10,
    'priority 10 must stay after the shipped read-only entry (-10) and approval/question entries (1/0)')
  const chain = [
    {
      name: 'readonly',
      priority: -10,
      select: candidate => ['one-shot', 'unknown'].includes(candidate.session?.subagent?.address?.mode) ? { kind: 'readonly' } : null,
    },
    { name: 'question', priority: 0, select: candidate => candidate.pendingInteraction?.kind === 'question' ? candidate.pendingInteraction : null },
    { name: 'approval', priority: 1, select: candidate => candidate.pendingInteraction?.kind === 'approval' ? candidate.pendingInteraction : null },
    { name: 'lock', priority, select },
  ].sort((left, right) => left.priority - right.priority)
  const winner = candidate => chain.find(entry => entry.select(candidate) !== null)?.name
  assert.equal(winner(owner({})), 'lock')
  assert.equal(winner(owner({ pendingInteraction: { kind: 'approval' } })), 'approval',
    'the approval composer must win before the lock entry')
  assert.equal(winner(owner({ pendingInteraction: { kind: 'question' } })), 'question',
    'the question composer must win before the lock entry')
  assert.equal(winner(owner({
    session: { ...child, subagent: { address: { ...child.subagent.address, mode: 'one-shot' } } },
  })), 'readonly', 'the shipped one-shot composer must win before the lock entry')
})

await check('the composer replacement is a localized read-only notice with no composer controls', () => {
  const ctx = freshClientContext()
  const entry = activeRegistrations(ctx, 'conversation.composer')[0]
  const t = ctx.locale.bind(entry.options.locale)
  const instance = react.mount(entry.component, { t, matched: { locked: true } })
  const text = renderedText(instance.tree)
  assert.ok(text.includes('Sub-agent chat is off'))
  assert.ok(text.includes('conversation history stays readable'))
  assert.ok(text.includes('Approvals and questions still work'))
  assert.ok(text.includes('Press Esc twice'))
  assert.equal(findAll(instance.tree, node => ['button', 'input', 'textarea', 'select', 'form'].includes(node.type)).length, 0,
    'the replacement must not leave composer controls')
  assert.equal(findAll(instance.tree, node => node.props?.['data-dsors-composer-lock'] !== undefined).length, 1)
  instance.unmount()
})

await check('live config toggles dispose and re-register the composer lock and unload stops it', () => {
  const ctx = freshClientContext({ chatValue: true })
  const ref = ctx.state.chatRef
  assert.equal(activeRegistrations(ctx, 'conversation.composer').length, 0)
  ref.set(false)
  assert.equal(activeRegistrations(ctx, 'conversation.composer').length, 1)
  assert.ok(activeInjection(ctx, 'conversation.composer') !== undefined)
  const first = activeRegistrations(ctx, 'conversation.composer')[0]
  ref.set(true)
  assert.equal(first.disposed, true, 'enabling chat must dispose the composer lock')
  assert.equal(activeRegistrations(ctx, 'conversation.composer').length, 0)
  assert.equal(activeInjection(ctx, 'conversation.composer'), undefined)
  ref.set(false)
  const second = activeRegistrations(ctx, 'conversation.composer')[0]
  assert.ok(second !== undefined)
  assert.notEqual(second, first)
  assert.equal(activeRegistrations(ctx, 'conversation.composer').length, 1, 'at most one lock entry may exist')
  assert.equal(ref.listenerCount(), 1, 'the lock effect holds one config subscription')
  for (const dispose of ctx.state.disposers) dispose()
  assert.equal(second.disposed, true, 'unload must dispose the composer lock')
  assert.equal(ref.listenerCount(), 0, 'unload must drop the config subscription')
  ref.set(true)
  ref.set(false)
  assert.equal(activeRegistrations(ctx, 'conversation.composer').length, 0, 'a disposed plugin must not re-register')
})

/* ══ 7. source hygiene and documentation ══════════════════════════════════ */

await check('the client bundle has no DOM hacks, polling, or click interception', () => {
  for (const needle of [
    'document.', 'addEventListener', 'querySelector', 'innerHTML', 'outerHTML',
    'dangerouslySetInnerHTML', 'fetch(', 'XMLHttpRequest', 'openSession', '.openTab(',
    'sidebarRight.mounted', 'setTimeout(',
  ]) {
    assert.equal(clientSource.includes(needle), false, `client.js must not contain ${needle}`)
  }
  assert.equal((clientSource.match(/setInterval\(/g) ?? []).length, 1, 'exactly one interval is created')
  assert.equal((clientSource.match(/clearInterval\(/g) ?? []).length, 1, 'exactly one cleanup clears it')
  assert.match(clientSource, /clearInterval\(timer\)/)
})

await check('README files and metadata describe the progress tab, readable history, and Web-UI-wide composer lock', () => {
  const readme = read('README.md')
  const readmeZh = read('README.zh.md')
  for (const needle of [
    'Sub-agent progress', 'subagentCatalog', 'subagentTiming', 'useSessionStatus', 'createChatPolicy',
    'read-only', 'default-off', 'Allow sub-agent chat', 'UI-level lock only', 'Esc-Esc',
    'conversation.composer', 'plugins.bundle.config', 'Approvals', 'side chats',
    'formatStatus', 'aria-label',
    'every sub-agent chat window', 'message history', 'read history', 'agent-team Sessions',
    'preferNewPane: false', 'no new pane', 'active docked right-Sidebar pane',
    'replaceTab', 'revealIfOpened: false', 'conversation.*', 'no history',
    'not Host/API enforcement', 'when the sub-agent chat view is available',
  ]) {
    assert.ok(readme.includes(needle), `README.md is missing "${needle}"`)
  }
  for (const needle of [
    '子代理进度', 'subagentCatalog', 'subagentTiming', 'useSessionStatus', 'createChatPolicy',
    '只读', '默认关闭', '允许子代理聊天', '界面层级的锁定', 'Esc-Esc',
    'conversation.composer', 'plugins.bundle.config', '审批', '旁聊天', 'formatStatus', 'aria-label',
    '每个子代理聊天窗口', '消息历史', 'preferNewPane: false', '不会新建窗格', '活动停靠窗格',
    'replaceTab', 'revealIfOpened: false', 'conversation.*', 'agent-team 会话',
    '并非宿主或 API 的强制执行', '子代理聊天视图可用时',
  ]) {
    assert.ok(readmeZh.includes(needle), `README.zh.md is missing "${needle}"`)
  }
  for (const needle of [
    'Sub-agent progress', 'right Sidebar', 'sub-agent chat', 'plugin detail page',
    'Allow sub-agent chat', 'defaults off', 'UI-level lock only', 'Esc-Esc',
    'approvals and questions', 'does not block the Host',
    'every sub-agent chat window', 'existing right-sidebar pane', 'no new pane',
    'message history is not hidden', 'Only the composer is locked',
    'agent-team Sessions', 'not Host/API enforcement', 'progress rows stay openable',
    'when the sub-agent chat view is available',
  ]) {
    assert.ok(localeEn.meta.description.includes(needle), `en meta.description is missing "${needle}"`)
  }
  for (const needle of [
    '子代理进度', '右侧栏', '插件详情页', '允许子代理聊天', '默认关闭',
    '界面层级的锁定', 'Esc-Esc', '审批与提问', '不会阻止宿主',
    '每个子代理聊天窗口', '右侧栏现有窗格', '不会新建窗格',
    '不会隐藏消息历史', '只有输入框被锁定', 'agent-team 会话',
    '并非宿主或 API 的强制执行', '进度行仍可打开', '子代理聊天视图可用时',
  ]) {
    assert.ok(localeZh.meta.description.includes(needle), `zh meta.description is missing "${needle}"`)
  }
})

await check('CONTRACT.md freezes the identities, config, settings cell, and composer lock', () => {
  const contract = read('CONTRACT.md')
  for (const needle of [
    'dsh-subagent-on-right-sidebar', 'subagent-on-right-sidebar',
    'sidebar.right.pane.tab', 'sidebar.right.pane.tab.title',
    'plugins.bundle.config', 'allowSubagentChat', 'configForms',
    'settings.configure({ auto: false }, ctx.fiber)',
    'conversation.composer', 'priority: 10', 'pendingInteraction',
    'owner.session', 'Esc-Esc', 'UI-level lock only', 'form.set',
    'formatStatus', 'aria-label', 'padding-left',
    'subagentCatalog', 'subagentTiming', 'tokenUsage',
    'useSessions', 'useSessionStatus',
    'subagentchat', 'preferNewPane', 'sidebarRightTabs.claim',
    'createChatPolicy', 'enabled', 'migration-required', 'external',
    'dsh-resource://subagentchat/session/',
    'preferNewPane: false', 'no new pane', 'every sub-agent chat window',
    'only conversation slot', 'no history, content, or message slot', 'panel-only',
    'Host/API', 'when the shipped sub-agent chat view is available',
  ]) {
    assert.ok(contract.includes(needle), `CONTRACT.md is missing "${needle}"`)
  }
})

/* ══ summary ══════════════════════════════════════════════════════════════ */

const passed = checks - failures.length - skips
if (failures.length > 0) {
  process.stdout.write(`\n${passed} of ${checks} checks passed${skips.length > 0 ? `, ${skips.length} skipped` : ''}; failed checks:\n`)
  for (const failure of failures) process.stdout.write(`  - ${failure.label}: ${failure.message}\n`)
  process.exitCode = 1
} else {
  process.stdout.write(`\n# ${passed} checks passed${skips.length > 0 ? `, ${skips.length} skipped` : ''}\n`)
}
