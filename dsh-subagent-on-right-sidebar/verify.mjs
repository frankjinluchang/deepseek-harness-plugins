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
 * Minimal React double with enough component reconciliation to observe the
 * real panel's selector hooks, clock-isolated running rows, effect cleanup,
 * and nested row components. It intentionally renders function components
 * faithfully (no memo bailouts) so ticks that rerender only a clock row are
 * visible as a changed expanded tree while the parent panel stays untouched.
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
  const keySegment = (node, index) => {
    const key = node !== null && typeof node === 'object' && !Array.isArray(node) ? node.props?.key : undefined
    return key === undefined || key === null ? `i:${index}` : `k:${String(key)}`
  }

  const useState = initial => {
    const [inst, slot] = slotOf()
    if (inst.hooks[slot] === undefined) inst.hooks[slot] = typeof initial === 'function' ? initial() : initial
    const setState = next => {
      if (!inst.mounted) return
      const value = typeof next === 'function' ? next(inst.hooks[slot]) : next
      if (Object.is(value, inst.hooks[slot])) return
      inst.hooks[slot] = value
      renderInstance(inst)
    }
    return [inst.hooks[slot], setState]
  }

  const useEffect = (effect, deps) => {
    const [inst, slot] = slotOf()
    inst.effects.set(slot, { effect, deps })
  }

  const useMemo = (factory, deps) => {
    const [inst, slot] = slotOf()
    const previous = inst.hooks[slot]
    const stable = Array.isArray(deps) && Array.isArray(previous?.deps) && sameDeps(previous.deps, deps)
    if (previous !== undefined && stable) return previous.value
    const value = factory()
    inst.hooks[slot] = { value, deps: Array.isArray(deps) ? deps : undefined }
    return value
  }

  const useCallback = (callback, deps) => {
    const [inst, slot] = slotOf()
    const previous = inst.hooks[slot]
    const stable = previous !== undefined && Array.isArray(previous.deps) && sameDeps(previous.deps, deps ?? [])
    if (!stable) inst.hooks[slot] = { callback, deps: deps ?? [] }
    return inst.hooks[slot].callback
  }

  const useRef = initial => {
    const [inst, slot] = slotOf()
    if (inst.refs[slot] === undefined) inst.refs[slot] = { current: initial }
    return inst.refs[slot]
  }

  /**
   * Store hook core. A selector selection is cached across renders and only
   * changes when equality rejects the new snapshot, matching the native
   * `useSessions`/`useSessionStatus` selector behavior and keeping unrelated
   * emissions from rerendering a component.
   */
  const useStoreValue = (subscribe, getSnapshot, selector, equality) => {
    const [inst, slot] = slotOf()
    inst.storeSlots.set(slot, { subscribe, getSnapshot, selector, equality })
    const next = selector === undefined ? getSnapshot() : selector(getSnapshot())
    const same = typeof equality === 'function' ? equality : Object.is
    if (inst.storeSelections.has(slot) && same(inst.storeSelections.get(slot), next)) {
      return inst.storeSelections.get(slot)
    }
    inst.storeSelections.set(slot, next)
    return next
  }

  const useSyncExternalStore = (subscribe, getSnapshot) => useStoreValue(subscribe, getSnapshot, undefined, Object.is)
  const useSyncExternalStoreWithSelector = (subscribe, getSnapshot, getServerSnapshot, selector, isEqual) =>
    useStoreValue(subscribe, getSnapshot, selector, typeof isEqual === 'function' ? isEqual : Object.is)

  const makeStoreListener = (inst, slot) => () => {
    if (!inst.mounted) return
    const wanted = inst.storeSlots.get(slot)
    if (wanted === undefined) return
    const next = wanted.selector === undefined ? wanted.getSnapshot() : wanted.selector(wanted.getSnapshot())
    const same = typeof wanted.equality === 'function' ? wanted.equality : Object.is
    if (inst.storeSelections.has(slot) && same(inst.storeSelections.get(slot), next)) return
    renderInstance(inst)
  }

  const commitStores = inst => {
    for (const [slot, active] of [...inst.stores]) {
      if (!inst.storeSlots.has(slot)) {
        active.unsubscribe()
        inst.stores.delete(slot)
      }
    }
    for (const slot of [...inst.storeSelections.keys()]) {
      if (!inst.storeSlots.has(slot)) inst.storeSelections.delete(slot)
    }
    for (const [slot, wanted] of [...inst.storeSlots]) {
      const active = inst.stores.get(slot)
      if (active !== undefined && active.subscribe === wanted.subscribe) continue
      if (active !== undefined) active.unsubscribe()
      const unsubscribe = wanted.subscribe(makeStoreListener(inst, slot))
      inst.stores.set(slot, {
        subscribe: wanted.subscribe,
        unsubscribe: typeof unsubscribe === 'function' ? unsubscribe : () => {},
      })
    }
  }

  const commitEffects = inst => {
    for (const [slot, previous] of [...inst.effectState]) {
      if (inst.effects.has(slot)) continue
      if (typeof previous.cleanup === 'function') previous.cleanup()
      inst.effectState.delete(slot)
    }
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

  const collectComponents = (node, path, result) => {
    if (Array.isArray(node)) {
      for (let index = 0; index < node.length; index += 1) {
        collectComponents(node[index], `${path}/${keySegment(node[index], index)}`, result)
      }
      return
    }
    if (node === null || typeof node !== 'object') return
    if (typeof node.type === 'function') {
      result.push({ path, node })
      return
    }
    const children = node.children ?? []
    for (let index = 0; index < children.length; index += 1) {
      collectComponents(children[index], `${path}/${keySegment(children[index], index)}`, result)
    }
  }

  const expandNode = (node, childInstances, path) => {
    if (Array.isArray(node)) {
      return node.map((child, index) => expandNode(child, childInstances, `${path}/${keySegment(child, index)}`))
    }
    if (node === null || typeof node !== 'object') return node
    if (typeof node.type === 'function') {
      const child = childInstances.get(path)
      return child === undefined ? node : expandInstance(child)
    }
    const children = node.children ?? []
    return {
      ...node,
      children: children.map((child, index) => expandNode(child, childInstances, `${path}/${keySegment(child, index)}`)),
    }
  }

  const expandInstance = inst => expandNode(inst.rawTree, inst.childInstances, 'r')

  const reconcileChildren = inst => {
    const seen = []
    collectComponents(inst.rawTree, 'r', seen)
    const oldInstances = inst.childInstances
    const nextInstances = new Map()
    for (const { path, node } of seen) {
      if (nextInstances.has(path)) continue
      let child = oldInstances.get(path)
      if (child !== undefined && child.component !== node.type) {
        unmountInstance(child)
        oldInstances.delete(path)
        child = undefined
      }
      if (child === undefined) child = makeInstance(node.type, node.props)
      child.props = node.props
      nextInstances.set(path, child)
      renderInstance(child)
    }
    for (const [path, child] of oldInstances) {
      if (!nextInstances.has(path)) unmountInstance(child)
    }
    inst.childInstances = nextInstances
  }

  const renderInstance = inst => {
    if (!inst.mounted) return
    inst.hookIndex = 0
    inst.effects = new Map()
    inst.storeSlots = new Map()
    const previousCurrent = current
    current = inst
    let rawTree
    try {
      rawTree = inst.component(inst.props)
    } finally {
      current = previousCurrent
    }
    inst.rawTree = rawTree
    reconcileChildren(inst)
    commitStores(inst)
    commitEffects(inst)
    return rawTree
  }

  const makeInstance = (component, props) => {
    const inst = {
      component,
      props,
      hooks: [],
      hookIndex: 0,
      refs: [],
      effects: new Map(),
      effectState: new Map(),
      storeSlots: new Map(),
      storeSelections: new Map(),
      stores: new Map(),
      rawTree: null,
      childInstances: new Map(),
      mounted: true,
    }
    Object.defineProperty(inst, 'tree', {
      enumerable: true,
      get() { return expandInstance(inst) },
    })
    inst.unmount = () => unmountInstance(inst)
    return inst
  }

  const unmountInstance = inst => {
    if (!inst.mounted) return
    inst.mounted = false
    for (const previous of inst.effectState.values()) {
      if (typeof previous.cleanup === 'function') previous.cleanup()
    }
    inst.effectState = new Map()
    for (const active of inst.stores.values()) active.unsubscribe()
    inst.stores = new Map()
    inst.storeSlots = new Map()
    inst.storeSelections = new Map()
    for (const child of inst.childInstances.values()) unmountInstance(child)
    inst.childInstances = new Map()
  }

  const mount = (component, props) => {
    const inst = makeInstance(component, props)
    renderInstance(inst)
    return inst
  }

  return {
    React: {
      createElement,
      useCallback,
      useEffect,
      useMemo,
      useRef,
      useState,
      useSyncExternalStore,
      useSyncExternalStoreWithSelector,
    },
    mount,
  }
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
  if (typeof tree === 'string') return tree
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
 * One shared Session-list store double. `getSnapshot`, `subscribe`, and `set`
 * mirror the shipped list observation the composer-block controller follows.
 * @param {object} initial - initial `SessionListState` snapshot.
 * @returns {object} the list double plus its setter and listener count.
 */
function fakeSessionList(initial) {
  let snapshot = initial
  const listeners = new Set()
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next) {
      snapshot = next
      for (const listener of [...listeners]) listener()
    },
    listenerCount: () => listeners.size,
  }
}

/**
 * Fake live `SessionStatusSnapshot` store. Only a Map rebuild notifies; callers
 * can replace the whole map so selectors see a new snapshot reference.
 * @param {Map} initial - initial status snapshot.
 * @returns {object} the store plus subscription inspection.
 */
function fakeStatusList(initial) {
  let snapshot = initial
  const listeners = new Set()
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next) {
      snapshot = next
      for (const listener of [...listeners]) listener()
    },
    listenerCount: () => listeners.size,
  }
}

/**
 * Tiny boolean observable used by the fake tab-info hook.
 * @param {boolean} initial - initial visibility.
 * @returns {object} the store.
 */
function fakeBooleanStore(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next) {
      if (value === next) return
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

/**
 * Fake of the shipped per-Session composer-block registry: one reason-valued
 * block per Session, `set` no-ops on an equal reason, and `storeFor` returns
 * the same observable store for that Session. Calls and store subscriptions are
 * recorded so ownership and cleanup can be asserted.
 * @returns {object} the registry double plus test inspection helpers.
 */
function fakeComposerBlocks() {
  const stores = new Map()
  const calls = []
  let storeForCalls = 0
  const makeStore = () => {
    let snapshot
    const listeners = new Set()
    return {
      getSnapshot: () => snapshot,
      subscribe(listener) {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      set: block => {
        snapshot = block
        for (const listener of [...listeners]) listener()
      },
      listenerCount: () => listeners.size,
    }
  }
  const storeFor = id => {
    storeForCalls += 1
    let store = stores.get(id)
    if (store === undefined) {
      store = makeStore()
      stores.set(id, store)
    }
    return store
  }
  return {
    calls,
    storeForCalls: () => storeForCalls,
    set(id, block) {
      calls.push({ id, block })
      const store = storeFor(id)
      if (store.getSnapshot()?.reason === block?.reason) return
      store.set(block)
    },
    storeFor,
    forget(id) {
      calls.push({ id, forget: true })
      stores.delete(id)
    },
    getSnapshot: id => stores.get(id)?.getSnapshot(),
    subscriberCount: id => stores.get(id)?.listenerCount() ?? 0,
  }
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
 * @param {{ language?: string, hasSubagentChat?: boolean, sessions?: object, mountedSessionId?: string, refreshProjections?: (sessionId: string, ctx: object) => unknown }} [options] - language, chat-type availability, Session fixtures, the on-screen Session, and authoritative projections-read behavior.
 * @returns {object} the context double plus its recording state.
 */
function fakeClientContext(options = {}) {
  const sessionList = fakeSessionList(options.sessions ?? sessionsSnapshot(baseCatalogs(), baseSummaries()))
  const blocks = fakeComposerBlocks()
  const localeListeners = new Set()
  const tabTypeListeners = new Set()
  const refreshProjectionsHandler = typeof options.refreshProjections === 'function' ? options.refreshProjections : undefined
  let mountedSessionId = options.mountedSessionId
  const mountedListeners = new Set()
  let sidebarExpanded = options.sidebarExpanded === true
  let sidebarActiveKind = options.sidebarActiveKind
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
    openTabs: [],
    openTabFailure: null,
    sidebarMountedReadThrows: options.sidebarMountedReadThrows === true,
    formNamespaces: [],
    form: fakeConfigForm(),
    injectionEntries: [],
    sessionList,
    blocks,
    tabTypeListenerCount: () => tabTypeListeners.size,
    mountedListenerCount: () => mountedListeners.size,
    refreshCalls: [],
    sidebarState: () => ({ expanded: sidebarExpanded, activeKind: sidebarActiveKind }),
  }
  const mountedStore = {
    getSnapshot() {
      if (state.sidebarMountedReadThrows) throw new Error('sidebarRight.mounted unavailable')
      return mountedSessionId
    },
    subscribe(listener) {
      mountedListeners.add(listener)
      return () => { mountedListeners.delete(listener) }
    },
  }
  const ctx = {
    state,
    setLanguage(language) {
      state.language = language
      for (const listener of [...localeListeners]) listener()
    },
    setSessions(sessions) {
      sessionList.set(sessions)
    },
    setMounted(sessionId) {
      if (mountedSessionId === sessionId) return
      mountedSessionId = sessionId
      for (const listener of [...mountedListeners]) listener()
    },
    setSidebarState(next = {}) {
      if ('expanded' in next) sidebarExpanded = next.expanded === true
      if ('activeKind' in next) sidebarActiveKind = next.activeKind
    },
    setSubagentChatAvailability(available) {
      state.hasSubagentChat = available
      for (const listener of [...tabTypeListeners]) listener()
    },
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
      subscribe(listener) {
        localeListeners.add(listener)
        return () => { localeListeners.delete(listener) }
      },
    },
    conversation: { blocks },
    sessions: {
      list: sessionList,
      refreshProjections(sessionId) {
        state.refreshCalls.push(sessionId)
        if (refreshProjectionsHandler === undefined) return Promise.resolve()
        try {
          return Promise.resolve(refreshProjectionsHandler(sessionId, ctx))
        } catch (error) {
          return Promise.reject(error)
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
      subscribe(listener) {
        tabTypeListeners.add(listener)
        return () => { tabTypeListeners.delete(listener) }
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
      mounted: mountedStore,
      openResource(address, options) {
        state.openResources.push({ address, options })
      },
      openTab(kind, options) {
        state.openTabs.push({ kind, options })
        if (state.openTabFailure !== null) throw state.openTabFailure
        sidebarExpanded = true
        sidebarActiveKind = kind
      },
      isExpanded() {
        return sidebarExpanded
      },
      active() {
        return sidebarActiveKind === undefined ? undefined : { kind: sidebarActiveKind }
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
const CHAT_TAB_ID = '@deepseek-ai/dsh-client-ui-subagent'
const T_START = NOW - 5 * 60 * 1000
const BLOCK_REASON_EN = 'Sub-agent chat is off in this Web UI.'
const BLOCK_REASON_ZH = '本 Web 界面已关闭子代理聊天。'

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

/**
 * A `SessionListState` snapshot from catalogs and summaries.
 * @param {object} [catalogs] - Session id -> catalog array or raw projection snapshot.
 * @param {object} [summaries] - Session id -> summary.
 * @param {string} [phase] - list arrival phase.
 * @param {object} [projectionStates] - Session id -> explicit-read state for catalog-array entries (default `ready`).
 * @returns {object} the list snapshot.
 */
function sessionsSnapshot(catalogs = {}, summaries = {}, phase = 'ready', projectionStates = {}) {
  const projectionsBySession = {}
  for (const [id, value] of Object.entries(catalogs)) {
    projectionsBySession[id] = Array.isArray(value)
      ? { state: projectionStates[id] ?? 'ready', values: { subagentCatalog: value } }
      : value
  }
  return { ids: Object.keys(summaries), byId: summaries, phase, projectionsBySession }
}

/**
 * One Session list containing only the named summaries, for block-controller
 * fixtures that do not mount the panel.
 * @param {object} entries - id -> summary fields.
 * @returns {object} the list snapshot.
 */
function blockList(entries) {
  const byId = {}
  for (const [id, fields] of Object.entries(entries)) byId[id] = summary(id, fields)
  return sessionsSnapshot({}, byId)
}

/**
 * Session list for auto-show checks: ROOT with one direct catalog plus
 * optional extra Session catalogs and summaries.
 * @param {Array} entries - ROOT's direct catalog entries.
 * @param {{ catalogs?: object, summaries?: object, root?: object, projectionState?: string }} [options] - extra Sessions, ROOT overrides, and ROOT's explicit-read state (default `ready`).
 * @returns {object} the Session-list snapshot.
 */
function autoShowList(entries, options = {}) {
  const catalogs = { [ROOT]: entries, ...(options.catalogs ?? {}) }
  const summaries = {
    [ROOT]: summary(ROOT, { title: 'Root conversation', ...(options.root ?? {}) }),
    ...(options.summaries ?? {}),
  }
  const projectionStates = options.projectionState === undefined ? {} : { [ROOT]: options.projectionState }
  return sessionsSnapshot(catalogs, summaries, 'ready', projectionStates)
}

/**
 * One manually settled promise for deferred authoritative-read checks.
 * @returns {{ promise: Promise<void>, resolve: () => void, reject: (error: Error) => void }} the deferred.
 */
function deferred() {
  let resolve
  let reject
  const promise = new Promise((settle, fail) => {
    resolve = settle
    reject = fail
  })
  return { promise, resolve, reject }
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
      parentId: ROOT,
      origin: 'subagent',
      projectionValues: {
        subagent: { mode: 'continuable', label: 'Build the widget', seq: 1 },
        subagentTiming: { settledMs: 3000, active: { since: NOW - 62000, through: NOW - 1000 } },
        tokenUsage: { uncachedInputTokens: 100, outputTokens: 50, cacheReadTokens: 25, cacheWriteTokens: 0 },
      },
    }),
    's-b': summary('s-b', {
      title: 'Nested follow-up',
      running: true,
      parentId: 's-a',
      origin: 'subagent',
      projectionValues: {
        subagent: { mode: 'continuable', label: 'Nested follow-up', seq: 2 },
        subagentTiming: { settledMs: 42000, lastTurnCompleted: true },
        tokenUsage: { uncachedInputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
      },
    }),
    's-c': summary('s-c', {
      title: 'Fallback runner',
      running: true,
      parentId: ROOT,
      origin: 'subagent',
      projectionValues: {
        subagent: { mode: 'continuable', label: 'Fallback runner', seq: 3 },
        subagentTiming: { settledMs: 0, active: { since: NOW - 10000, through: NOW - 4000 } },
      },
    }),
    's-d': summary('s-d', {
      title: 'Quiet child',
      running: false,
      parentId: ROOT,
      origin: 'subagent',
      projectionValues: {
        subagent: { mode: 'one-shot', label: 'Quiet child', seq: 4 },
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

/**
 * Sessions fixture for name-display checks: named continuable/external rows,
 * deliberate name-ignoring one-shot/unknown rows, a dedupe case, a name-only
 * row, a title-described row, and unnamed rows.
 */
function namedRowSessions() {
  const catalogs = {
    [ROOT]: [
      entry('s-a', { label: 'Build the widget', name: 'researcher' }),
      entry('s-d', { mode: 'one-shot', label: 'Quiet child', name: 'ignored-one-shot' }),
      entry('s-ext', { mode: 'external', label: 'Remote agent', name: 'remote-worker' }),
      entry('s-c', { mode: 'unknown', label: 'Fallback runner', name: 'ignored-unknown' }),
      entry('s-eq', { label: 'reviewer', name: 'reviewer' }),
      entry('s-nolabel', { label: '', name: 'solo-agent' }),
      entry('s-title-name', { label: '', name: 'title-named' }),
      entry('s-display', { label: '', name: 'display-agent' }),
      entry('s-idonly', { label: '' }),
      entry('s-noname', { label: 'No name here' }),
    ],
    's-a': [entry('s-b', { label: 'Nested follow-up' })],
    's-b': [],
    's-c': [],
    's-d': [],
    's-ext': [],
    's-eq': [],
    's-nolabel': [],
    's-title-name': [],
    's-display': [],
    's-idonly': [],
    's-noname': [],
  }
  const summaries = {
    [ROOT]: summary(ROOT, { title: 'Root conversation' }),
    's-a': summary('s-a', { title: 'Build the widget', parentId: ROOT, origin: 'subagent' }),
    's-d': summary('s-d', { title: 'Quiet child', parentId: ROOT, origin: 'subagent' }),
    's-ext': summary('s-ext', { title: 'Remote agent' }),
    's-c': summary('s-c', { title: 'Fallback runner', parentId: ROOT, origin: 'subagent' }),
    's-eq': summary('s-eq', { title: 'reviewer', parentId: ROOT, origin: 'subagent' }),
    's-nolabel': { id: 's-nolabel', running: false, retainedBy: {}, parentId: ROOT, origin: 'subagent' },
    's-title-name': summary('s-title-name', { title: 'Title wins', parentId: ROOT, origin: 'subagent' }),
    's-display': summary('s-display', { displayTitle: 'Display only', parentId: ROOT, origin: 'subagent' }),
    's-idonly': { id: 's-idonly', running: false, retainedBy: {}, parentId: ROOT, origin: 'subagent' },
    's-noname': summary('s-noname', { title: 'No name here', parentId: ROOT, origin: 'subagent' }),
    's-b': summary('s-b', { title: 'Nested follow-up', parentId: 's-a', origin: 'subagent' }),
  }
  return sessionsSnapshot(catalogs, summaries)
}

/**
 * Sessions fixture for shipped chat-tab-title checks: one named child, one
 * one-shot child whose stray name must be ignored, and one blank-name child.
 * @param {{ name?: string }} [options] - optional name for the named child.
 * @returns {object} the Session-list snapshot.
 */
function chatTitleSessions(options = {}) {
  const named = entry('s-named', { label: 'Investigate cache' })
  if (options.name !== undefined) named.name = options.name
  const catalogs = {
    [ROOT]: [
      named,
      entry('s-oneshot', { mode: 'one-shot', label: 'One-shot child', name: 'ignored-one-shot' }),
      entry('s-unnamed', { label: 'Unnamed child', name: '   ' }),
    ],
    's-named': [],
    's-oneshot': [],
    's-unnamed': [],
  }
  const summaries = {
    [ROOT]: summary(ROOT, { title: 'Root conversation' }),
    's-named': summary('s-named', { title: 'Investigate cache', parentId: ROOT, origin: 'subagent' }),
    's-oneshot': summary('s-oneshot', { title: 'One-shot child', parentId: ROOT, origin: 'subagent' }),
    's-unnamed': summary('s-unnamed', { title: 'Unnamed child', parentId: ROOT, origin: 'subagent' }),
  }
  return sessionsSnapshot(catalogs, summaries)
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
    sessions: options.sessions,
  })
  const config = fakeConfigObject(options)
  ctx.state.config = config
  ctx.state.chatRef = config !== null && typeof config === 'object' ? config.allowSubagentChat : undefined
  clientPlugin.apply(ctx, config)
  const body = ctx.state.registered.find(item => item.options.name === 'sidebar.right.pane.tab')
  const face = body.options.inject()
  const t = ctx.locale.bind(body.options.locale)
  const sessionList = ctx.state.sessionList
  const sessions = sessionList.getSnapshot()
  const statuses = options.statuses ?? baseStatuses()
  const statusStore = fakeStatusList(statuses)
  const tabVisibility = fakeBooleanStore(options.tabVisible ?? true)
  const useTabInfo = () => {
    const visible = react.React.useSyncExternalStore(tabVisibility.subscribe, tabVisibility.getSnapshot)
    return { tab: { visible } }
  }
  let panelRenders = 0
  const Panel = props => {
    panelRenders += 1
    return body.component(props)
  }
  const instance = react.mount(Panel, {
    ...face,
    sessionId: options.sessionId ?? ROOT,
    useSessions: (selector, equality) => react.React.useSyncExternalStoreWithSelector(
      sessionList.subscribe,
      sessionList.getSnapshot,
      undefined,
      typeof selector === 'function' ? selector : state => state,
      equality,
    ),
    useSessionStatus: (selector, equality) => react.React.useSyncExternalStoreWithSelector(
      statusStore.subscribe,
      statusStore.getSnapshot,
      undefined,
      typeof selector === 'function' ? selector : state => state,
      equality,
    ),
    useTabInfo,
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
    statusStore,
    tabVisibility,
    opened: ctx.state.openResources,
    config,
    chatRef: ctx.state.chatRef,
    instance,
    panelRenders: () => panelRenders,
    tree: () => instance.tree,
    rows,
    row,
    buttons: () => findAll(instance.tree, node => node.type === 'button' && node.props?.['data-dsors-row'] !== undefined),
    text: () => renderedText(instance.tree),
    rowText: id => {
      const node = row(id)
      return node === undefined ? '' : renderedText(node)
    },
    setSessions: next => ctx.setSessions(next),
    setStatuses: next => statusStore.set(next),
    setTabVisible: next => tabVisibility.set(next),
    setSubagentChat: available => ctx.setSubagentChatAvailability(available),
    setDocumentVisibility: state => setDocumentVisibility(state),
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

/**
 * Mount one real title-slot component selected by its registration key.
 * @param {object} [options] - language, registration key, tab record, sessions, statuses, and config overrides.
 * @returns {object} the mounted title double plus its drivers.
 */
function mountTitle(options = {}) {
  const ctx = fakeClientContext({ language: options.language ?? 'en', sessions: options.sessions })
  clientPlugin.apply(ctx, fakeConfigObject(options))
  const key = options.key ?? manifest.name
  const entryItem = ctx.state.registered.find(item =>
    item.options.name === 'sidebar.right.pane.tab.title' && item.options.key === key)
  assert.ok(entryItem !== undefined, `no title registration is keyed by ${key}`)
  const t = entryItem.options.locale === undefined
    ? input => input
    : ctx.locale.bind(entryItem.options.locale)
  const sessionList = ctx.state.sessionList
  const statusStore = fakeStatusList(options.statuses ?? new Map())
  const tab = options.tab ?? { title: '' }
  const useTabInfo = () => ({ tab })
  const useSessions = (selector, equality) => react.React.useSyncExternalStoreWithSelector(
    sessionList.subscribe,
    sessionList.getSnapshot,
    undefined,
    typeof selector === 'function' ? selector : state => state,
    equality,
  )
  const useSessionStatus = (selector, equality) => react.React.useSyncExternalStoreWithSelector(
    statusStore.subscribe,
    statusStore.getSnapshot,
    undefined,
    typeof selector === 'function' ? selector : statuses => statuses,
    equality,
  )
  let titleRenders = 0
  const Title = props => {
    titleRenders += 1
    return entryItem.component(props)
  }
  const injected = typeof entryItem.options.inject === 'function' ? entryItem.options.inject() : {}
  const instance = react.mount(Title, { t, useTabInfo, useSessions, useSessionStatus, ...injected })
  return {
    ctx,
    entry: entryItem,
    instance,
    t,
    tree: () => instance.tree,
    text: () => renderedText(instance.tree),
    titleRenders: () => titleRenders,
    setSessions: next => ctx.setSessions(next),
    setStatuses: next => statusStore.set(next),
    statusNode: () => findAll(instance.tree, node => node.props?.['data-dsors-tab-status'] !== undefined)[0],
  }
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
  assert.equal(manifest.version, '0.4.0-alpha.1')
  assert.equal(manifest.private, false, 'the package must be publicly publishable')
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.license, 'GPL-3.0-or-later')
  assert.equal(manifest.engines?.dsh, '^0.4.0-alpha.1')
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
const documentListeners = new Set()
const fakeDocument = {
  visibilityState: 'visible',
  addEventListener(type, listener) {
    if (type === 'visibilitychange') documentListeners.add(listener)
  },
  removeEventListener(type, listener) {
    if (type === 'visibilitychange') documentListeners.delete(listener)
  },
}
/** Drive the browser visibility source used by the existing client VM. */
function setDocumentVisibility(state) {
  if (fakeDocument.visibilityState === state) return
  fakeDocument.visibilityState = state
  for (const listener of [...documentListeners]) listener()
}
let captured
clientWindow.__ModuleLoader__ = { load: options => { captured = options } }
const clientVm = createContext({
  window: clientWindow,
  document: fakeDocument,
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
  const packageRefs = [...clientSource.matchAll(/@deepseek-ai\/[A-Za-z0-9._/-]+/g)].map(match => match[0])
  assert.deepEqual([...new Set(packageRefs)], [CHAT_TAB_ID],
    'the only DSH package reference must be the documented shipped chat-title slot key')
  assert.equal(/(?:require\s*\(\s*['"]@deepseek-ai\/|from\s+['"]@deepseek-ai\/)/.test(clientSource), false,
    'client.js must import no Harness package')
  assert.deepEqual(requested, ['react'], `the factory requested ${JSON.stringify(requested)}`)
})

await check('the client plugin declares its runtime services and the custom settings cell', () => {
  assert.equal(clientPlugin.name, manifest.name)
  assert.deepEqual([...clientPlugin.inject].sort(), [
    'conversation',
    'configForms',
    'locale',
    'sessions',
    'sidebarRight',
    'sidebarRightTabs',
    'slots',
    'uiSession',
    'uiSession:sessionStatus',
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

await check('apply registers one unique tab type with its guide entry and its auto-show observer', () => {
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
  assert.match(clientSource, /sidebar\.openTab\(TAB_KIND\)/,
    'auto-show must open the page through the right-Sidebar page API with this tab kind')
  assert.ok(clientSource.includes('sidebarRight.mounted'),
    'auto-show must follow the on-screen Session through sidebarRight.mounted')
  assert.match(clientSource, /state === 'ready'/,
    'auto-show must require the explicit authoritative projections state')
  assert.ok(clientSource.includes('refreshProjections'),
    'auto-show must request the authoritative projections read')
  assert.equal((clientSource.match(/sidebarRightTabs\.register/g) ?? []).length, 1, 'exactly one tab type is registered')
})

await check('apply registers the keyed body, both title cells, and the settings slot and blocks the native composer while chat is off', () => {
  const ctx = freshClientContext()
  assert.deepEqual(ctx.state.injections, [
    'sidebar.right.pane.tab',
    'sidebar.right.pane.tab.title',
    'sidebar.right.pane.tab.title',
    'plugins.bundle.config',
  ])
  assert.equal(ctx.state.registered.length, 4)
  const body = ctx.state.registered.find(item => item.options.name === 'sidebar.right.pane.tab')
  const titles = ctx.state.registered.filter(item => item.options.name === 'sidebar.right.pane.tab.title')
  const title = titles.find(item => item.options.key === manifest.name)
  const chatTitle = titles.find(item => item.options.key === CHAT_TAB_ID)
  const settings = ctx.state.registered.find(item => item.options.name === 'plugins.bundle.config')
  assert.deepEqual(titles.map(item => item.options.key).sort(), [CHAT_TAB_ID, manifest.name].sort(),
    'only the progress title and the shipped chat-definition title cell may be registered')
  assert.ok(chatTitle !== undefined, 'the shipped chat-definition title cell is missing')
  assert.equal(body.options.key, manifest.name)
  assert.equal(title.options.key, manifest.name)
  assert.equal(chatTitle.options.key, CHAT_TAB_ID, 'the chat title cell must use the shipped definition id, not its kind')
  assert.notEqual(chatTitle.options.key, 'subagentchat')
  assert.equal(settings.options.key, manifest.name, 'the settings cell is keyed by the package name')
  assert.equal(body.options.locale, 'subagent-on-right-sidebar')
  assert.equal(title.options.locale, 'subagent-on-right-sidebar')
  assert.equal(chatTitle.options.locale, 'subagent-on-right-sidebar',
    'the shipped chat title cell shares the bundle dictionary for its Active/Inactive label')
  assert.equal(settings.options.locale, 'subagent-on-right-sidebar')
  assert.deepEqual(ctx.state.formNamespaces, ['subagent-on-right-sidebar'],
    'the settings form namespace is the row id, not the package name')
  assert.equal(typeof body.component, 'function')
  assert.equal(typeof title.component, 'function')
  assert.equal(typeof chatTitle.component, 'function')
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
  assert.equal(chatTitle.options.inject, undefined)
  assert.equal(activeInjection(ctx, 'conversation.composer'), undefined)
  assert.equal(activeRegistrations(ctx, 'conversation.composer').length, 0)
  assert.deepEqual(plain(ctx.state.blocks.getSnapshot('s-a')), { reason: BLOCK_REASON_EN })
})

await check('the plugin uses the native composer block registry and registers no conversation or footer slot', () => {
  for (const options of [{}, { chatValue: true }]) {
    const ctx = freshClientContext(options)
    const names = new Set([
      ...ctx.state.injections,
      ...ctx.state.registered.map(entry => entry.options.name),
    ])
    const conversationSlots = [...names].filter(name => name.startsWith('conversation.'))
    assert.deepEqual(conversationSlots, [], 'no conversation visual or footer slot may be registered')
  }
  for (const forbidden of [
    "'conversation.composer'", "'conversation.composer.bar'", "'conversation.composer.dock'",
    "'conversation.history'", "'conversation.content'", "'conversation.message'",
    "'conversation.messages'", "'conversation.transcript'", "'conversation.input.dock'",
    "'conversation.chat", "'conversation.user", 'dsors-composer-lock', 'ChatLockedComposer',
    'selectLockedSubagentComposer', 'pendingInteraction',
  ]) {
    assert.equal(clientSource.includes(forbidden), false, `client.js must not reference ${forbidden}`)
  }
  assert.match(clientSource, /ctx\.conversation\.blocks/)
  assert.match(clientSource, /blocks\.set\(/)
  assert.match(clientSource, /blocks\.storeFor\(/)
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
    assert.deepEqual(plain(ctx.state.blocks.getSnapshot('s-a')), { reason: BLOCK_REASON_EN },
      'the native composer block must be installed by default')
    assert.deepEqual(plain(ctx.state.blocks.getSnapshot('child')), { reason: BLOCK_REASON_EN },
      'opening a child must pre-block its native composer before the sidebar tab mounts')
  }
  const onCtx = freshClientContext({ chatValue: true })
  const onBody = onCtx.state.registered.find(item => item.options.name === 'sidebar.right.pane.tab')
  assert.equal(onBody.options.inject().chatPolicy.open(address), true)
  assert.equal(onCtx.state.blocks.getSnapshot('child'), undefined,
    'chat on must not pre-block a child composer')
  const foreignCtx = freshClientContext({ chatValue: false })
  foreignCtx.state.blocks.set('child', { reason: 'Foreign reason' })
  const foreignBody = foreignCtx.state.registered.find(item => item.options.name === 'sidebar.right.pane.tab')
  assert.equal(foreignBody.options.inject().chatPolicy.open(address), true)
  assert.equal(foreignCtx.state.blocks.getSnapshot('child').reason, 'Foreign reason',
    'the pre-open hook must not replace a foreign block')
  const bridged = freshClientContext({ chatValue: false })
  const bridgedBody = bridged.state.registered.find(item => item.options.name === 'sidebar.right.pane.tab')
  assert.equal(bridgedBody.options.inject().chatPolicy.open(address), true)
  bridged.setSessions(blockList({
    [ROOT]: { title: 'Root' },
    child: { title: 'Child', origin: 'subagent' },
  }))
  assert.deepEqual(plain(bridged.state.blocks.getSnapshot('child')), { reason: BLOCK_REASON_EN })
  assert.equal(bridged.state.blocks.subscriberCount('child'), 1,
    'a preblocked child that enters the list must become a followed target')
  bridged.state.chatRef.set(true)
  assert.equal(bridged.state.blocks.getSnapshot('child'), undefined,
    'chat on must clear a block installed by the pre-open bridge')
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

await check('apply disposal removes the tab type, slots, composer blocks, and config subscription', () => {
  const ctx = freshClientContext({ chatValue: false })
  assert.equal(ctx.state.tabTypes[0].disposed, false)
  for (const entryItem of ctx.state.registered) assert.equal(entryItem.disposed, false)
  assert.deepEqual(plain(ctx.state.blocks.getSnapshot('s-a')), { reason: BLOCK_REASON_EN })
  for (const dispose of ctx.state.disposers) dispose()
  assert.equal(ctx.state.tabTypes[0].disposed, true, 'the tab type survived teardown')
  for (const entryItem of ctx.state.registered) {
    assert.equal(entryItem.disposed, true, `${entryItem.options.name} survived teardown`)
  }
  assert.equal(ctx.state.injectionEntries.every(entry => entry.disposed), true, 'a slot injection survived teardown')
  assert.equal(ctx.state.chatRef.listenerCount(), 0, 'the config subscription survived teardown')
  assert.equal(ctx.state.sessionList.listenerCount(), 0, 'the Session-list subscription survived teardown')
  assert.equal(ctx.state.tabTypeListenerCount(), 0, 'the chat-tab availability subscription survived teardown')
  for (const id of ['s-a', 's-b', 's-c', 's-d']) {
    assert.equal(ctx.state.blocks.getSnapshot(id), undefined, `owned block ${id} survived teardown`)
    assert.equal(ctx.state.blocks.subscriberCount(id), 0, `block-store subscription ${id} survived teardown`)
  }
})

/* ══ 5b. automatic page opening ═══════════════════════════════════════════ */

await check('auto-show baselines the first authoritative catalog observation and opens once for a new direct main child', () => {
  const mounted = freshClientContext({ sessions: autoShowList([entry('s-old')]), mountedSessionId: ROOT })
  assert.equal(mounted.state.openTabs.length, 0, 'existing history at mount must not auto-open')
  mounted.setSessions(autoShowList([entry('s-old'), entry('s-new')]))
  assert.deepEqual(plain(mounted.state.openTabs), [{ kind: manifest.name }],
    'the first new direct child must open this page once')
  assert.deepEqual(plain(mounted.state.openResources), [], 'auto-show must not use openResource')
  assert.deepEqual(mounted.state.sidebarState(), { expanded: true, activeKind: manifest.name })

  const hydrated = freshClientContext({
    sessions: sessionsSnapshot({}, { [ROOT]: summary(ROOT, { title: 'Root conversation' }) }),
    mountedSessionId: ROOT,
  })
  hydrated.setSessions(autoShowList([entry('s-old')]))
  assert.equal(hydrated.state.openTabs.length, 0, 'the first authoritative catalog observation after hydration is baseline only')
  hydrated.setSessions(autoShowList([entry('s-old'), entry('s-new')]))
  assert.deepEqual(plain(hydrated.state.openTabs), [{ kind: manifest.name }],
    'a later new direct child still opens after the baseline')
})

await check('auto-show keeps cached catalogs provisional until an authoritative projections read is ready', async () => {
  const emptyRead = deferred()
  const cachedEmpty = freshClientContext({
    sessions: autoShowList([], { projectionState: 'idle' }),
    mountedSessionId: ROOT,
    refreshProjections: () => emptyRead.promise,
  })
  assert.deepEqual(plain(cachedEmpty.state.refreshCalls), [ROOT],
    'the watcher must request one authoritative read for a cached catalog')
  assert.equal(cachedEmpty.state.openTabs.length, 0, 'a cached empty catalog must not open')
  cachedEmpty.setSessions(autoShowList([entry('s-hist-a')], { projectionState: 'idle' }))
  assert.equal(cachedEmpty.state.openTabs.length, 0, 'a stale cached superset must not open')
  assert.equal(cachedEmpty.state.refreshCalls.length, 1,
    'one authoritative read is requested per on-screen main Session visit')
  cachedEmpty.setSessions(autoShowList([
    entry('s-hist-a'), entry('s-hist-b'),
  ], { projectionState: 'ready' }))
  assert.equal(cachedEmpty.state.openTabs.length, 0,
    'the first authoritative history catalog must be baseline only')
  emptyRead.resolve()
  await Promise.resolve()
  assert.equal(cachedEmpty.state.openTabs.length, 0,
    'settling the read must not turn historical ids into a launch')
  cachedEmpty.setSessions(autoShowList([
    entry('s-hist-a'), entry('s-hist-b'), entry('s-new'),
  ], { projectionState: 'ready' }))
  assert.deepEqual(plain(cachedEmpty.state.openTabs), [{ kind: manifest.name }],
    'a genuine launch after the authoritative baseline must open')

  const subsetRead = deferred()
  const cachedSubset = freshClientContext({
    sessions: autoShowList([entry('s-hist-a')], { projectionState: 'idle' }),
    mountedSessionId: ROOT,
    refreshProjections: () => subsetRead.promise,
  })
  assert.deepEqual(plain(cachedSubset.state.refreshCalls), [ROOT],
    'the cached subset must also request the authoritative read')
  assert.equal(cachedSubset.state.openTabs.length, 0, 'a cached subset must not open')
  cachedSubset.setSessions(autoShowList([
    entry('s-hist-a'), entry('s-hist-b'),
  ], { projectionState: 'idle' }))
  assert.equal(cachedSubset.state.openTabs.length, 0, 'a cached subset refresh must not open')
  cachedSubset.setSessions(autoShowList([
    entry('s-hist-a'), entry('s-hist-b'),
  ], { projectionState: 'ready' }))
  assert.equal(cachedSubset.state.openTabs.length, 0,
    'the authoritative historical superset must be baseline only')
  subsetRead.resolve()
  await Promise.resolve()
  cachedSubset.setSessions(autoShowList([
    entry('s-hist-a'), entry('s-hist-b'), entry('s-new'),
  ], { projectionState: 'ready' }))
  assert.deepEqual(plain(cachedSubset.state.openTabs), [{ kind: manifest.name }],
    'a genuine launch after the authoritative subset must open')

  const seedReadDone = deferred()
  const seedRead = freshClientContext({
    sessions: autoShowList([], { projectionState: 'idle' }),
    mountedSessionId: ROOT,
    refreshProjections: (_sessionId, inner) => {
      seedReadDone.promise.then(() => {
        inner.setSessions(autoShowList([entry('s-seeded')], { projectionState: 'ready' }))
      })
      return seedReadDone.promise
    },
  })
  seedReadDone.resolve()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(seedRead.state.openTabs.length, 0,
    'the authoritative read that seeds the historical catalog must not open')
  seedRead.setSessions(autoShowList([
    entry('s-seeded'), entry('s-new'),
  ], { projectionState: 'ready' }))
  assert.equal(seedRead.state.openTabs.length, 1,
    'a later launch on a Session seeded by the authoritative read must open')

  const refused = freshClientContext({
    sessions: autoShowList([], { projectionState: 'idle' }),
    mountedSessionId: ROOT,
    refreshProjections: () => Promise.reject(new Error('session projections unavailable')),
  })
  await Promise.resolve()
  assert.equal(refused.state.openTabs.length, 0, 'a failed authoritative read must not open')
  refused.setSessions(autoShowList([entry('s-cached-late')], { projectionState: 'idle' }))
  assert.equal(refused.state.openTabs.length, 0,
    'cached additions after a failed authoritative read must stay provisional')
})

await check('auto-show follows the on-screen Session, rebaselines on switches, and ignores background catalogs', () => {
  const other = 's-other'
  const withOther = (otherCatalog, rootCatalog = [entry('s-a-old')]) => autoShowList(rootCatalog, {
    catalogs: { [other]: otherCatalog },
    summaries: { [other]: summary(other, { title: 'Other conversation' }) },
  })
  const ctx = freshClientContext({ sessions: withOther([entry('s-other-old')]), mountedSessionId: ROOT })
  assert.equal(ctx.state.openTabs.length, 0)

  ctx.setSessions(withOther([entry('s-other-old'), entry('s-other-new')]))
  assert.equal(ctx.state.openTabs.length, 0, 'a background Session launch must not open the on-screen page')

  ctx.setMounted(other)
  assert.equal(ctx.state.openTabs.length, 0, 'switching Sessions must baseline the arriving catalog')

  ctx.setSessions(withOther(
    [entry('s-other-old'), entry('s-other-new')],
    [entry('s-a-old'), entry('s-a-new')],
  ))
  assert.equal(ctx.state.openTabs.length, 0, 'an off-screen main Session launch must not open')

  ctx.setSessions(withOther(
    [entry('s-other-old'), entry('s-other-new'), entry('s-other-next')],
    [entry('s-a-old'), entry('s-a-new')],
  ))
  assert.deepEqual(plain(ctx.state.openTabs), [{ kind: manifest.name }],
    'a launch in the Session now on screen must open')
})

await check('auto-show ignores nested child and teammate catalogs', () => {
  const teammate = 's-team'
  const listWith = nested => autoShowList([entry(teammate)], {
    catalogs: { [teammate]: nested },
    summaries: {
      [teammate]: summary(teammate, { title: 'Team lead', parentId: ROOT, origin: 'subagent' }),
    },
  })
  const ctx = freshClientContext({ sessions: listWith([]), mountedSessionId: ROOT })
  ctx.setSessions(listWith([entry('s-nested')]))
  assert.equal(ctx.state.openTabs.length, 0, 'a teammate or nested child launch must not open the main page')
})

await check('auto-show never opens on a sub-agent, side, or descriptor-identified Session on screen', () => {
  const cases = [
    ['s-child', summary('s-child', { title: 'Child', parentId: ROOT, origin: 'subagent' })],
    ['s-side', summary('s-side', { title: 'Side chat', parentId: ROOT, origin: 'side' })],
    ['s-ident', summary('s-ident', {
      title: 'Identified child',
      parentId: ROOT,
      projectionValues: { subagent: { mode: 'continuable', label: 'Identified child', seq: 1 } },
    })],
  ]
  for (const [id, row] of cases) {
    const listFor = entries => sessionsSnapshot(
      { [id]: entries },
      { [ROOT]: summary(ROOT, { title: 'Root conversation' }), [id]: row },
    )
    const ctx = freshClientContext({ sessions: listFor([]), mountedSessionId: id })
    ctx.setSessions(listFor([entry('s-new')]))
    assert.equal(ctx.state.openTabs.length, 0, `${id} must not auto-open on a new child`)
  }
})

await check('auto-show no-ops while this page is active and surfaces it when expanded or hidden', () => {
  const active = freshClientContext({
    sessions: autoShowList([entry('s-old')]),
    mountedSessionId: ROOT,
    sidebarExpanded: true,
    sidebarActiveKind: manifest.name,
  })
  active.setSessions(autoShowList([entry('s-old'), entry('s-new')]))
  assert.equal(active.state.openTabs.length, 0, 'an active expanded page must not be reopened or flashed')

  const collapsed = freshClientContext({
    sessions: autoShowList([entry('s-old')]),
    mountedSessionId: ROOT,
    sidebarExpanded: false,
    sidebarActiveKind: manifest.name,
  })
  collapsed.setSessions(autoShowList([entry('s-old'), entry('s-new')]))
  assert.equal(collapsed.state.openTabs.length, 1, 'a collapsed column with this page hidden must surface it')
  assert.deepEqual(collapsed.state.sidebarState(), { expanded: true, activeKind: manifest.name })
  collapsed.setSessions(autoShowList([entry('s-old'), entry('s-new'), entry('s-next')]))
  assert.equal(collapsed.state.openTabs.length, 1, 'the page now visible must not be opened again')

  const otherTab = freshClientContext({
    sessions: autoShowList([entry('s-old')]),
    mountedSessionId: ROOT,
    sidebarExpanded: true,
    sidebarActiveKind: 'files',
  })
  otherTab.setSessions(autoShowList([entry('s-old'), entry('s-new')]))
  assert.equal(otherTab.state.openTabs.length, 1, 'another active sidebar tab must not be mistaken for this page')
})

await check('one emission with several new direct children opens once; later launches while visible do not reopen', () => {
  const ctx = freshClientContext({ sessions: autoShowList([entry('s-held')]), mountedSessionId: ROOT })
  ctx.setSessions(autoShowList([
    entry('s-held'), entry('s-p1'), entry('s-p2'), entry('s-p3'),
  ]))
  assert.deepEqual(plain(ctx.state.openTabs), [{ kind: manifest.name }],
    'parallel launches in one emission must open this page once')
  ctx.setSessions(autoShowList([
    entry('s-held'), entry('s-p1'), entry('s-p2'), entry('s-p3'), entry('s-p4'),
  ]))
  assert.equal(ctx.state.openTabs.length, 1, 'a later launch while the page is visible must not reopen it')
})

await check('auto-show drops its subscriptions on disposal and contains watcher failures', () => {
  const ctx = freshClientContext({ sessions: autoShowList([entry('s-held')]), mountedSessionId: ROOT })
  assert.equal(ctx.state.mountedListenerCount(), 1, 'the watcher must follow the on-screen Session')
  for (const dispose of ctx.state.disposers) dispose()
  assert.equal(ctx.state.mountedListenerCount(), 0, 'the mounted subscription survived teardown')
  assert.equal(ctx.state.sessionList.listenerCount(), 0, 'the Session-list subscription survived teardown')
  ctx.setSessions(autoShowList([entry('s-held'), entry('s-late')]))
  assert.equal(ctx.state.openTabs.length, 0, 'a disposed watcher must not open the page')

  const failing = freshClientContext({ sessions: autoShowList([entry('s-held')]), mountedSessionId: ROOT })
  failing.state.openTabFailure = new Error('sidebarRight: no session surface is mounted')
  assert.doesNotThrow(() => {
    failing.setSessions(autoShowList([entry('s-held'), entry('s-fail')]))
  })
  assert.equal(failing.state.openTabs.length, 1, 'the failed open must not be retried')
  failing.state.openTabFailure = null
  assert.doesNotThrow(() => {
    failing.setSessions(autoShowList([entry('s-held'), entry('s-fail'), entry('s-retry')]))
  })
  assert.equal(failing.state.openTabs.length, 2, 'the watcher must recover for a later launch')

  let broken
  assert.doesNotThrow(() => {
    broken = freshClientContext({
      sessions: autoShowList([entry('s-held')]),
      mountedSessionId: ROOT,
      sidebarMountedReadThrows: true,
    })
  })
  assert.equal(broken.state.registered.length, 4, 'plugin registrations must survive a failing mounted source')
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

await check('list rows lead with state dots whose localized tooltip and accessible label match the tab-title style', () => {
  const ui = mount()
  const dotOf = (view, id) => findAll(view.row(id), node => node.props?.['data-dsors-dot'] !== undefined)[0]
  const stateTextOf = id => renderedText(findAll(ui.row(id), node => node.props?.className === 'dsors-state')[0])
  const expected = [
    ['s-a', 'running', 'Running'],
    ['s-c', 'running', 'Running'],
    ['s-b', 'done', 'Done'],
    ['s-d', 'idle', 'Idle'],
    ['s-ext', 'external', 'External'],
  ]
  for (const [id, state, label] of expected) {
    const dot = dotOf(ui, id)
    assert.ok(dot !== undefined, `${id} must have a leading status dot`)
    assert.equal(dot.type, 'span')
    assert.equal(dot.props.role, 'img', `${id} dot must carry an image role for its accessible label`)
    assert.equal(dot.props['aria-label'], label, `${id} dot accessible label must be its state`)
    assert.equal(dot.props.title, label, `${id} dot tooltip must be its state`)
    assert.equal(dot.props['data-dsors-state'], state)
    assert.equal(dot.props['aria-hidden'], undefined, `${id} dot must expose its label to assistive tech`)
    assert.ok(dot.props.className.includes('dsors-dot'), `${id} dot must reuse the panel dot class`)
    assert.ok(dot.props.className.includes(`dsors-dot-${state}`), `${id} dot must carry its state color class`)
    assert.equal(dot.children.length, 0, `${id} dot must have no text children`)
    assert.equal(stateTextOf(id), label, `${id} visible state label must stay`)
  }
  // Grouping, order, names, and the open accessible name stay as before.
  assert.deepEqual(ui.rows().map(row => row.props['data-dsors-id']), ['s-a', 's-c', 's-b', 's-d', 's-ext'])
  assert.deepEqual(findAll(ui.tree(), node => node.type === 'h3').map(node => renderedText(node)),
    ['Active', 'Finished', 'Inactive'])
  assert.equal(ui.row('s-a').props['aria-label'],
    'Open Build the widget in the right sidebar: Running, 1:05, 175 tokens')

  // Non-button rows carry the same labeled dot, and Chinese localizes all four states.
  const zh = mount({ language: 'zh' })
  for (const [id, label] of [['s-a', '运行中'], ['s-b', '已完成'], ['s-d', '空闲'], ['s-ext', '外部']]) {
    const dot = dotOf(zh, id)
    assert.equal(dot.props['aria-label'], label, `${id} zh accessible label drifted`)
    assert.equal(dot.props.title, label, `${id} zh tooltip drifted`)
  }
  assert.equal(zh.row('s-ext').type, 'div')
})

await check('rows show the agent name first, then the description on one line', () => {
  const ui = mount({ sessions: namedRowSessions(), statuses: new Map(), chatValue: true })
  const labelOfRow = id => {
    const labels = findAll(ui.row(id), node => node.props?.className === 'dsors-label')
    assert.equal(labels.length, 1, `${id} must have exactly one label line`)
    return renderedText(labels[0])
  }
  assert.equal(labelOfRow('s-a'), 'researcher · Build the widget')
  assert.ok(ui.rowText('s-a').includes('researcher · Build the widget'))
  assert.ok(ui.row('s-a').props['aria-label'].includes('researcher · Build the widget'),
    'the open accessible name must carry the same single-line name-first label')
  assert.equal(findAll(ui.row('s-a'), node => node.props?.className === 'dsors-meta').length, 1)
  assert.equal(findAll(ui.row('s-a'), node => node.props?.className === 'dsors-open').length, 1)
  assert.equal(findAll(ui.row('s-a'), node => ['dsors-main', 'dsors-name'].includes(node.props?.className)).length, 0,
    'the retired two-line row wrapper must not render')

  assert.equal(ui.row('s-ext').type, 'div')
  assert.equal(labelOfRow('s-ext'), 'remote-worker · Remote agent')

  assert.equal(labelOfRow('s-nolabel'), 'solo-agent',
    'a name with no description must be shown alone')
  assert.equal(labelOfRow('s-title-name'), 'title-named · Title wins',
    'the Session title supplies the description when the catalog label is blank')
  assert.equal(labelOfRow('s-display'), 'display-agent · Display only',
    'displayTitle supplies the description fallback')
  assert.equal(labelOfRow('s-idonly'), 's-idonly',
    'an unnamed row with no description must fall back to its id')

  assert.equal(labelOfRow('s-eq'), 'reviewer',
    'a name equal to the description must be deduplicated')
  assert.ok(ui.row('s-eq').props['aria-label'].startsWith('Open reviewer in the right sidebar:'))
  assert.equal(ui.row('s-eq').props['aria-label'].includes('reviewer · reviewer'), false,
    'the deduplicated name must not repeat in the accessible name')

  for (const [id, label] of [['s-d', 'Quiet child'], ['s-c', 'Fallback runner'], ['s-b', 'Nested follow-up'], ['s-noname', 'No name here']]) {
    assert.equal(labelOfRow(id), label)
  }
  assert.equal(ui.rowText('s-d').includes('ignored-one-shot'), false,
    'one-shot entries have no agent name')
  assert.equal(ui.rowText('s-c').includes('ignored-unknown'), false,
    'unknown-mode entries have no agent name')

  assert.equal(clientSource.includes('dsors-main'), false, 'the two-line wrapper must stay removed')
  assert.equal(clientSource.includes('dsors-name'), false, 'the secondary name line must stay removed')
  assert.match(clientSource, /\.dsors-label \{[^}]*flex: 1 1 auto;[^}]*min-width: 0;[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;[^}]*\}/s,
    'the single label line must keep its existing ellipsis behavior')
  assert.match(clientSource, /\.dsors-meta \{[^}]*flex: 0 1 auto;[^}]*min-width: 0;[^}]*max-width: 45%;/s,
    'the meta text must still shrink before the trailing open glyph')
  assert.match(clientSource, /\.dsors-open \{ flex: none;/, 'the trailing open glyph must not shrink')
})

await check('a name-only catalog change refreshes the row and its accessible name', () => {
  const ui = mount({ sessions: namedRowSessions(), statuses: new Map(), chatValue: true })
  const labelOfRow = id => renderedText(findAll(ui.row(id), node => node.props?.className === 'dsors-label')[0])
  try {
    assert.equal(labelOfRow('s-a'), 'researcher · Build the widget')
    const beforeRenders = ui.panelRenders()
    const beforeClaims = ui.ctx.state.claimCalls.length
    const next = namedRowSessions()
    const changed = next.projectionsBySession[ROOT].values.subagentCatalog.find(item => item.id === 's-a')
    changed.name = 'reviewer2'
    ui.setSessions(next)
    assert.equal(labelOfRow('s-a'), 'reviewer2 · Build the widget')
    assert.ok(ui.panelRenders() > beforeRenders, 'a name-only change must rerender the panel')
    assert.ok(ui.row('s-a').props['aria-label'].includes('reviewer2 · Build the widget'))
    assert.equal(ui.rowText('s-a').includes('researcher'), false)
    assert.equal(ui.ctx.state.claimCalls.length, beforeClaims,
      'a name-only rerender must reuse cached availability')
  } finally {
    ui.instance.unmount()
  }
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
    [ROOT]: [
      entry('s-a', { label: dangerous }),
      entry('s-name', { label: 'safe description', name: dangerous }),
    ],
  }, { [ROOT]: summary(ROOT), 's-a': summary('s-a', { title: 'safe' }) })
  const ui = mount({ sessions, statuses: new Map() })
  const labelNode = findAll(ui.row('s-a'), node => node.props?.className === 'dsors-label')[0]
  assert.equal(labelNode.children[0], dangerous)
  const namedLabel = findAll(ui.row('s-name'), node => node.props?.className === 'dsors-label')[0]
  assert.equal(namedLabel.children[0], `${dangerous} · safe description`,
    'agent names must also render as text children in the single-line label')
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

await check('panel selectors ignore unrelated list and status facts and update rows without re-claiming', () => {
  const ui = mount()
  try {
    const initialRenders = ui.panelRenders()
    const initialClaims = ui.ctx.state.claimCalls.length
    assert.ok(initialClaims >= 4, 'the initial render must claim each local address once')

    const unrelatedSummaries = baseSummaries()
    unrelatedSummaries[ROOT] = summary(ROOT, {
      title: 'Root conversation',
      projectionValues: {
        tokenUsage: { uncachedInputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 },
      },
    })
    ui.setSessions(sessionsSnapshot(baseCatalogs(), unrelatedSummaries))
    assert.equal(ui.panelRenders(), initialRenders, 'an unrelated list emission must not rerender the panel')
    assert.equal(ui.ctx.state.claimCalls.length, initialClaims, 'an unrelated list emission must not claim')

    const unrelatedStatuses = new Map()
    for (const [id, status] of ui.statuses) {
      unrelatedStatuses.set(id, { ...status, completionUnread: true, completionFailed: true })
    }
    ui.setStatuses(unrelatedStatuses)
    assert.equal(ui.panelRenders(), initialRenders, 'unrelated status facts must not rerender the panel')
    assert.equal(ui.ctx.state.claimCalls.length, initialClaims, 'unrelated status facts must not claim')

    const childSummaries = baseSummaries()
    const child = childSummaries['s-a']
    childSummaries['s-a'] = {
      ...child,
      projectionValues: {
        ...child.projectionValues,
        tokenUsage: { ...child.projectionValues.tokenUsage, outputTokens: 950 },
      },
    }
    ui.setSessions(sessionsSnapshot(baseCatalogs(), childSummaries))
    assert.ok(ui.panelRenders() > initialRenders, 'changed row content must rerender the panel')
    assert.ok(ui.rowText('s-a').includes('1075 tokens'), `changed token total missing: ${ui.rowText('s-a')}`)
    assert.equal(ui.ctx.state.claimCalls.length, initialClaims, 'a relevant rerender must reuse cached availability')

    const relevantRenders = ui.panelRenders()
    const stopped = new Map(ui.statusStore.getSnapshot())
    stopped.set('s-a', { ...(stopped.get('s-a') ?? {}), running: false })
    ui.setStatuses(stopped)
    assert.ok(ui.panelRenders() > relevantRenders, 'a changed running leaf must rerender the panel')
    assert.equal(ui.row('s-a').props['data-dsors-state'], 'idle')
    const stoppedDot = findAll(ui.row('s-a'), node => node.props?.['data-dsors-dot'] !== undefined)[0]
    assert.equal(stoppedDot.props['aria-label'], 'Idle', 'a status-only change must update the dot label')
    assert.equal(stoppedDot.props.title, 'Idle')
    assert.equal(ui.ctx.state.claimCalls.length, initialClaims, 'a status-only rerender must not claim')

    const beforeCatalog = ui.ctx.state.claimCalls.length
    const catalogs = baseCatalogs()
    catalogs[ROOT].push(entry('s-new', { label: '' }))
    const summaries = baseSummaries()
    summaries['s-new'] = summary('s-new', { title: 'Fresh title', origin: 'subagent' })
    const catalogRenders = ui.panelRenders()
    ui.setSessions(sessionsSnapshot(catalogs, summaries))
    assert.ok(ui.panelRenders() > catalogRenders, 'a new catalog row must rerender the panel')
    assert.ok(ui.rowText('s-new').includes('Fresh title'), `new row label missing: ${ui.rowText('s-new')}`)
    assert.equal(ui.ctx.state.claimCalls.length, beforeCatalog + 1,
      'only a new row address should be claimed once')

    const renamedSummaries = { ...summaries, 's-new': summary('s-new', { title: 'Renamed title', origin: 'subagent' }) }
    const renameRenders = ui.panelRenders()
    ui.setSessions(sessionsSnapshot(catalogs, renamedSummaries))
    assert.ok(ui.panelRenders() > renameRenders, 'a changed summary title must rerender the panel')
    assert.ok(ui.rowText('s-new').includes('Renamed title'), `renamed row label missing: ${ui.rowText('s-new')}`)
    assert.equal(ui.ctx.state.claimCalls.length, beforeCatalog + 1,
      'renaming an existing row must reuse its cached availability')
  } finally {
    ui.instance.unmount()
  }
})

await check('the interval pauses while the progress tab or page is hidden and ticks only update clock rows', () => {
  const saved = clock.now
  let ui = null
  try {
    clock.now = NOW
    const start = intervals.length
    ui = mount({ tabVisible: false })
    assert.equal(intervals.slice(start).length, 0, 'a hidden tab must not schedule an interval')
    const hiddenRenders = ui.panelRenders()

    ui.setTabVisible(true)
    let scheduled = intervals.slice(start)
    assert.equal(scheduled.length, 1, 'revealing the tab must start exactly one interval')
    assert.equal(scheduled[0].ms, 1000)
    const shownRenders = ui.panelRenders()
    assert.ok(shownRenders > hiddenRenders, 'tab visibility must rerender the panel')

    clock.now = NOW + 65000
    scheduled[0].fn()
    assert.ok(ui.rowText('s-a').includes('2:10'), `s-a elapsed did not update: ${ui.rowText('s-a')}`)
    assert.equal(ui.panelRenders(), shownRenders, 'a clock tick must not rerender the panel root')

    ui.setTabVisible(false)
    assert.equal(scheduled[0].cleared, true, 'hiding the tab must clear the interval')
    assert.equal(intervals.slice(start).length, 1, 'hiding the tab must not schedule another interval')

    clock.now = NOW + 125000
    ui.setTabVisible(true)
    scheduled = intervals.slice(start)
    assert.equal(scheduled.length, 2, 'revealing the tab again must start a new interval')
    assert.ok(ui.rowText('s-a').includes('3:10'), `revealing the tab did not refresh elapsed: ${ui.rowText('s-a')}`)

    ui.setDocumentVisibility('hidden')
    assert.equal(scheduled[1].cleared, true, 'hiding the page must clear the interval')
    const beforeShow = intervals.length
    ui.setDocumentVisibility('visible')
    const resumed = intervals.slice(beforeShow).filter(handle => handle.cleared === false)
    assert.ok(resumed.length > 0, 'showing the page must start a new interval')
    assert.ok(ui.rowText('s-a').includes('3:10'), 'showing the page must refresh elapsed immediately')

    clock.now = NOW + 200000
    const ours = resumed.find(handle => {
      handle.fn()
      return ui.rowText('s-a').includes('4:25')
    })
    assert.ok(ours !== undefined, 'this panel must resume its own interval after the page becomes visible')
  } finally {
    if (ui !== null) ui.instance.unmount()
    setDocumentVisibility('visible')
    clock.now = saved
  }
})

await check('openability caches claims per address and invalidates when the chat-tab registry changes', () => {
  const ui = mount()
  try {
    assert.ok(ui.buttons().length > 0, 'available chat rows must be openable')
    const initialClaims = ui.ctx.state.claimCalls.length
    const initialRenders = ui.panelRenders()
    const stopped = new Map(ui.statusStore.getSnapshot())
    stopped.set('s-a', { ...(stopped.get('s-a') ?? {}), running: false })
    ui.setStatuses(stopped)
    assert.ok(ui.panelRenders() > initialRenders)
    assert.equal(ui.ctx.state.claimCalls.length, initialClaims, 'a status rerender must reuse cached availability')

    ui.setSubagentChat(false)
    assert.equal(ui.buttons().length, 0, 'rows must become read-only when the chat tab type disappears')
    assert.ok(ui.rows().length > 0, 'rows must remain readable without the chat tab type')
    assert.ok(ui.ctx.state.claimCalls.length > initialClaims, 'the registry change must invalidate cached claims')
    const unavailableClaims = ui.ctx.state.claimCalls.length
    const unavailableRenders = ui.panelRenders()
    const started = new Map(ui.statusStore.getSnapshot())
    started.set('s-a', { ...(started.get('s-a') ?? {}), running: true })
    ui.setStatuses(started)
    assert.ok(ui.panelRenders() > unavailableRenders)
    assert.equal(ui.ctx.state.claimCalls.length, unavailableClaims, 'negative availability must be cached too')

    ui.setSubagentChat(true)
    assert.ok(ui.buttons().length > 0, 'rows must become openable when the chat tab type returns')
    assert.ok(ui.ctx.state.claimCalls.length > unavailableClaims, 'returning availability must recheck claims')
  } finally {
    ui.instance.unmount()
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

await check('the shipped chat tab title shows the agent name first and falls back to the captured title', () => {
  const address = (child, parent = ROOT) =>
    `dsh-resource://subagentchat/session/${encodeURIComponent(child)}?parent=${encodeURIComponent(parent)}&mode=continuable`
  const sessions = chatTitleSessions({ name: 'researcher' })
  const named = mountTitle({ key: CHAT_TAB_ID, sessions, tab: { title: 'Captured title', contentId: address('s-named') } })
  assert.equal(named.text(), 'researcher · Captured title', 'the agent name must come before the captured title')
  assert.ok(named.text().startsWith('researcher '), 'the title text must lead with the name so the tail can mask')

  const alternate = chatTitleSessions({ name: 'researcher' })
  alternate.projectionsBySession['s-alt'] = {
    state: 'ready',
    values: { subagentCatalog: [entry('s-named', { label: 'Alt', name: 'override-agent' })] },
  }
  alternate.byId['s-alt'] = summary('s-alt', { title: 'Alt parent' })
  const queried = mountTitle({
    key: CHAT_TAB_ID,
    sessions: alternate,
    tab: { title: 'Captured title', contentId: address('s-named', 's-alt') },
  })
  assert.equal(queried.text(), 'override-agent · Captured title',
    'the parent query, when present, must win over the child summary parentId')

  assert.equal(mountTitle({ key: CHAT_TAB_ID, sessions, tab: { title: 'One-shot child', contentId: address('s-oneshot') } }).text(),
    'One-shot child', 'one-shot entries have no name')
  assert.equal(mountTitle({ key: CHAT_TAB_ID, sessions, tab: { title: 'Unnamed child', contentId: address('s-unnamed') } }).text(),
    'Unnamed child', 'a blank name must fall back to the captured title')
  assert.equal(mountTitle({ key: CHAT_TAB_ID, sessions, tab: { title: 'Missing parent', contentId: address('s-named', 's-none') } }).text(),
    'Missing parent', 'a missing parent must fall back to the captured title')
  assert.equal(mountTitle({ key: CHAT_TAB_ID, sessions, tab: { title: 'Missing entry', contentId: address('s-absent') } }).text(),
    'Missing entry', 'a missing catalog entry must fall back to the captured title')
  assert.equal(mountTitle({ key: CHAT_TAB_ID, sessions, tab: { title: 'Malformed', contentId: 'not-a-chat-address' } }).text(),
    'Malformed', 'a malformed contentId must not throw or blank the title')
  assert.equal(mountTitle({
    key: CHAT_TAB_ID,
    sessions,
    tab: { title: 'Bad encoding', contentId: 'dsh-resource://subagentchat/session/%E0%A4%A?parent=s-root' },
  }).text(), 'Bad encoding', 'malformed percent encoding must fall back to the captured title')
  assert.equal(mountTitle({ key: CHAT_TAB_ID, sessions, tab: { title: 'Root tab', contentId: 'dsh-resource://subagentchat/session/s-root' } }).text(),
    'Root tab', 'a root address without a parent query must keep the captured title')
  assert.equal(mountTitle({ key: CHAT_TAB_ID, sessions, tab: { title: 'No query', contentId: 'dsh-resource://subagentchat/session/s-named' } }).text(),
    'researcher · No query', 'a child address without a query must fall back to the child summary parentId')
  assert.equal(mountTitle({ key: CHAT_TAB_ID, sessions, tab: { title: '', contentId: address('s-named') } }).text(),
    'researcher', 'a resolved name must be returned when there is no captured title')
  assert.equal(mountTitle({ key: CHAT_TAB_ID, sessions, tab: { title: 'researcher', contentId: address('s-named') } }).text(),
    'researcher', 'a name equal to the captured title must not be repeated')
  assert.equal(mountTitle({
    key: CHAT_TAB_ID,
    sessions,
    tab: { title: undefined, contentId: 'not-a-chat-address' },
  }).text(), '', 'the title must never be null')

  const dangerous = chatTitleSessions({ name: '<b>researcher</b>' })
  assert.equal(mountTitle({
    key: CHAT_TAB_ID,
    sessions: dangerous,
    tab: { title: 'Captured title', contentId: address('s-named') },
  }).text(), '<b>researcher</b> · Captured title', 'agent names must remain text, not HTML')
})

await check('the shipped chat tab title updates on a late-arriving name but ignores unrelated updates', () => {
  const contentId = 'dsh-resource://subagentchat/session/s-named?parent=s-root&mode=continuable'
  const ui = mountTitle({
    key: CHAT_TAB_ID,
    sessions: chatTitleSessions(),
    tab: { title: 'Captured title', contentId },
  })
  try {
    assert.equal(ui.text(), 'Captured title')
    const before = ui.titleRenders()
    const unrelated = chatTitleSessions()
    unrelated.byId['s-extra'] = summary('s-extra', { title: 'Unrelated' })
    ui.setSessions(unrelated)
    assert.equal(ui.titleRenders(), before, 'unrelated Session updates must not rerender the title')
    assert.equal(ui.text(), 'Captured title')

    ui.setSessions(chatTitleSessions({ name: 'researcher' }))
    assert.ok(ui.titleRenders() > before, 'a late-arriving name must rerender the title')
    assert.equal(ui.text(), 'researcher · Captured title')

    ui.setSessions(chatTitleSessions({ name: '   ' }))
    assert.equal(ui.text(), 'Captured title', 'the name disappearing must fall back to the captured title')
  } finally {
    ui.instance.unmount()
  }
})

await check('the shipped chat tab title leads with an Active/Inactive status dot whose tooltip and accessible label localize', () => {
  const contentId = child =>
    `dsh-resource://subagentchat/session/${encodeURIComponent(child)}?parent=${encodeURIComponent(ROOT)}&mode=continuable`
  const sessions = chatTitleSessions({ name: 'researcher' })
  const tab = { title: 'Captured title', contentId: contentId('s-named') }

  const active = mountTitle({
    key: CHAT_TAB_ID,
    sessions,
    tab,
    statuses: new Map([['s-named', { running: true }]]),
  })
  try {
    const dot = active.statusNode()
    assert.ok(dot !== undefined, 'a running child must show a status dot')
    assert.equal(dot.props.role, 'img', 'the status dot must carry an image role for its accessible label')
    assert.equal(dot.props['aria-label'], 'Active', 'the accessible label must read Active while running')
    assert.equal(dot.props.title, 'Active', 'the tooltip must read Active while running')
    assert.equal(dot.props['data-dsors-state'], 'running')
    assert.equal(dot.props['data-dsors-active'], 'true')
    assert.ok(dot.props.className.includes('dsors-dot-running'), 'the running dot must reuse the panel dot class')
    assert.equal(dot.props.style.backgroundColor, 'var(--dsw-alias-state-business-primary)',
      'the running dot must use the panel running token')
    assert.equal(active.text(), 'researcher · Captured title',
      'the text format must stay name · captured title with no status word mixed in')
    const tree = active.tree()
    assert.ok(Array.isArray(tree) && tree[0]?.props?.['data-dsors-tab-status'] === '',
      'the status dot must render before the title text')
  } finally {
    active.instance.unmount()
  }

  const inactive = mountTitle({
    key: CHAT_TAB_ID,
    sessions,
    tab,
    statuses: new Map([['s-named', { running: false }]]),
  })
  try {
    const dot = inactive.statusNode()
    assert.equal(dot.props['aria-label'], 'Inactive', 'the accessible label must read Inactive when not running')
    assert.equal(dot.props.title, 'Inactive', 'the tooltip must read Inactive when not running')
    assert.equal(dot.props['data-dsors-state'], 'idle')
    assert.equal(dot.props['data-dsors-active'], 'false')
    assert.ok(dot.props.className.includes('dsors-dot-idle'), 'the inactive dot must reuse the panel dot class')
    assert.equal(dot.props.style.backgroundColor, 'var(--dsw-alias-label-tertiary)',
      'the inactive dot must use the panel idle token')
    assert.equal(inactive.text(), 'researcher · Captured title')
  } finally {
    inactive.instance.unmount()
  }

  // Without a live status entry the Session-list running leaf is the fallback,
  // and an explicit live false overrides a true list leaf.
  const summaryRunning = chatTitleSessions({ name: 'researcher' })
  summaryRunning.byId['s-named'].running = true
  const fallback = mountTitle({ key: CHAT_TAB_ID, sessions: summaryRunning, tab })
  try {
    assert.equal(fallback.statusNode().props['aria-label'], 'Active',
      'the Session-list running leaf must be the fallback')
  } finally {
    fallback.instance.unmount()
  }
  const overridden = mountTitle({
    key: CHAT_TAB_ID,
    sessions: summaryRunning,
    tab,
    statuses: new Map([['s-named', { running: false }]]),
  })
  try {
    assert.equal(overridden.statusNode().props['aria-label'], 'Inactive',
      'a live not-running status must override a running Session-list leaf')
  } finally {
    overridden.instance.unmount()
  }

  // A child missing from both stores is inactive; a malformed address has no
  // child to mark and keeps its captured title with no dot.
  const missing = mountTitle({
    key: CHAT_TAB_ID,
    sessions,
    tab: { title: 'Missing entry', contentId: contentId('s-absent') },
  })
  try {
    assert.equal(missing.statusNode().props['aria-label'], 'Inactive',
      'a missing child summary must fall back to Inactive')
  } finally {
    missing.instance.unmount()
  }
  const malformed = mountTitle({
    key: CHAT_TAB_ID,
    sessions,
    tab: { title: 'Malformed', contentId: 'not-a-chat-address' },
  })
  try {
    assert.equal(malformed.statusNode(), undefined, 'a malformed address must not invent a status dot')
    assert.equal(malformed.text(), 'Malformed')
  } finally {
    malformed.instance.unmount()
  }

  // The dictionary's Active/Inactive labels localize in Chinese.
  const zhActive = mountTitle({
    key: CHAT_TAB_ID,
    language: 'zh',
    sessions,
    tab,
    statuses: new Map([['s-named', { running: true }]]),
  })
  try {
    assert.equal(zhActive.statusNode().props['aria-label'], '运行中')
    assert.equal(zhActive.statusNode().props.title, '运行中')
    assert.equal(zhActive.text(), 'researcher · Captured title')
  } finally {
    zhActive.instance.unmount()
  }
  const zhInactive = mountTitle({
    key: CHAT_TAB_ID,
    language: 'zh',
    sessions,
    tab,
    statuses: new Map([['s-named', { running: false }]]),
  })
  try {
    assert.equal(zhInactive.statusNode().props['aria-label'], '未运行')
    assert.equal(zhInactive.statusNode().props.title, '未运行')
  } finally {
    zhInactive.instance.unmount()
  }
})

await check('the shipped chat tab title updates its status dot live but ignores unrelated status updates', () => {
  const contentId = 'dsh-resource://subagentchat/session/s-named?parent=s-root&mode=continuable'
  const ui = mountTitle({
    key: CHAT_TAB_ID,
    sessions: chatTitleSessions({ name: 'researcher' }),
    tab: { title: 'Captured title', contentId },
    statuses: new Map([['s-named', { running: true }]]),
  })
  try {
    assert.equal(ui.statusNode().props['aria-label'], 'Active')
    const before = ui.titleRenders()
    ui.setStatuses(new Map([
      ['s-named', { running: true }],
      ['s-other', { running: true }],
    ]))
    assert.equal(ui.titleRenders(), before, 'unrelated status updates must not rerender the title')
    assert.equal(ui.statusNode().props['aria-label'], 'Active')

    ui.setStatuses(new Map([['s-named', { running: false }]]))
    assert.ok(ui.titleRenders() > before, 'a running-state change must rerender the title')
    assert.equal(ui.statusNode().props['aria-label'], 'Inactive')
    assert.equal(ui.text(), 'researcher · Captured title')
  } finally {
    ui.instance.unmount()
  }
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

await check('the settings cell and native composer block reason localize in Chinese', () => {
  const settings = mountSettings({ language: 'zh' })
  assert.ok(settings.text().includes('子代理聊天'))
  assert.ok(settings.text().includes('允许子代理聊天'))
  assert.ok(settings.text().includes('默认：关闭'))
  const ctx = freshClientContext({ language: 'zh' })
  assert.deepEqual(plain(ctx.state.blocks.getSnapshot('s-a')), { reason: BLOCK_REASON_ZH })
  const live = freshClientContext()
  assert.deepEqual(plain(live.state.blocks.getSnapshot('s-a')), { reason: BLOCK_REASON_EN })
  live.setLanguage('zh')
  assert.deepEqual(plain(live.state.blocks.getSnapshot('s-a')), { reason: BLOCK_REASON_ZH })
  live.setLanguage('en')
  assert.deepEqual(plain(live.state.blocks.getSnapshot('s-a')), { reason: BLOCK_REASON_EN })
})

/* ══ 6c. native composer blocks ═══════════════════════════════════════════ */

await check('chat off blocks only sub-agent Sessions, including team members and descriptor identities', () => {
  const sessions = blockList({
    main: { title: 'Main' },
    side: {
      title: 'Side', parentId: 'main', origin: 'side',
      projectionValues: { subagent: { mode: 'continuable', label: 'Side', seq: 9 } },
    },
    'team-member': {
      title: 'Team member', parentId: 'main', origin: 'subagent',
      projectionValues: { subagent: { mode: 'continuable', label: 'Team member', seq: 1 } },
    },
    'origin-only': { title: 'Origin only', parentId: 'main', origin: 'subagent' },
    'projection-only': {
      title: 'Projection only', parentId: 'main',
      projectionValues: { subagent: { mode: 'continuable', label: 'Projection only', seq: 2 } },
    },
    'one-shot': {
      title: 'One-shot', parentId: 'main', origin: 'subagent',
      projectionValues: { subagent: { mode: 'one-shot', label: 'One-shot', seq: 3 } },
    },
    plain: { title: 'Plain', parentId: 'main' },
    'null-identity': { title: 'Null identity', parentId: 'main', projectionValues: { subagent: null } },
  })
  // Catalog/retained sub-agent rows are in byId even when the Host list ids omit them.
  sessions.ids = sessions.ids.filter(id => id !== 'projection-only')
  const on = freshClientContext({ chatValue: true, sessions })
  assert.equal(on.state.blocks.calls.length, 0, 'chat on must create no composer block')
  for (const id of Object.keys(sessions.byId)) {
    assert.equal(on.state.blocks.getSnapshot(id), undefined, `chat on must not block ${id}`)
  }
  const off = freshClientContext({ sessions })
  for (const id of ['main', 'side', 'plain', 'null-identity']) {
    assert.equal(off.state.blocks.getSnapshot(id), undefined, `${id} must remain unblocked`)
  }
  for (const id of ['team-member', 'origin-only', 'projection-only', 'one-shot']) {
    assert.deepEqual(plain(off.state.blocks.getSnapshot(id)), { reason: BLOCK_REASON_EN }, `${id} must be blocked`)
  }
  assert.equal(off.state.blocks.calls.some(call => ['main', 'side', 'plain', 'null-identity'].includes(call.id)), false,
    'unblocked Sessions must never receive a block call')
})

await check('live config toggles clear owned composer blocks and preserve foreign reasons', () => {
  const ctx = freshClientContext()
  for (const id of ['s-a', 's-b', 's-c', 's-d']) {
    assert.deepEqual(plain(ctx.state.blocks.getSnapshot(id)), { reason: BLOCK_REASON_EN })
  }
  ctx.state.blocks.set('s-a', { reason: 'Foreign reason' })
  assert.equal(ctx.state.blocks.getSnapshot('s-a').reason, 'Foreign reason')
  ctx.state.chatRef.set(true)
  for (const id of ['s-b', 's-c', 's-d']) {
    assert.equal(ctx.state.blocks.getSnapshot(id), undefined, 'chat on must clear an owned block')
  }
  assert.equal(ctx.state.blocks.getSnapshot('s-a').reason, 'Foreign reason',
    'chat on must not clear a foreign block')
  assert.equal(ctx.state.blocks.getSnapshot(ROOT), undefined, 'main Sessions must stay unblocked')
  ctx.state.chatRef.set(false)
  for (const id of ['s-b', 's-c', 's-d']) {
    assert.deepEqual(plain(ctx.state.blocks.getSnapshot(id)), { reason: BLOCK_REASON_EN })
  }
  assert.equal(ctx.state.blocks.getSnapshot('s-a').reason, 'Foreign reason',
    'chat off must not overwrite a foreign block')
  ctx.state.blocks.set('s-a', undefined)
  assert.deepEqual(plain(ctx.state.blocks.getSnapshot('s-a')), { reason: BLOCK_REASON_EN },
    'the owned block must return when the foreign block clears while chat is off')
})

await check('Session-list additions, removals, and identity changes follow the native composer blocks', () => {
  const main = { title: 'Main' }
  const a = { title: 'A', origin: 'subagent' }
  const b = { title: 'B', origin: 'subagent' }
  const c = { title: 'C', origin: 'subagent' }
  const ctx = freshClientContext({ sessions: blockList({ main, a, b }) })
  assert.deepEqual(plain(ctx.state.blocks.getSnapshot('a')), { reason: BLOCK_REASON_EN })
  assert.deepEqual(plain(ctx.state.blocks.getSnapshot('b')), { reason: BLOCK_REASON_EN })
  assert.equal(ctx.state.blocks.getSnapshot('main'), undefined)

  ctx.setSessions(blockList({ main, a, b, c }))
  assert.deepEqual(plain(ctx.state.blocks.getSnapshot('c')), { reason: BLOCK_REASON_EN },
    'a newly listed sub-agent Session must be blocked')

  ctx.state.blocks.set('a', { reason: 'Foreign reason' })
  ctx.setSessions(blockList({ main, c }))
  assert.equal(ctx.state.blocks.getSnapshot('a').reason, 'Foreign reason',
    'removing a Session must not clear a foreign block')
  assert.equal(ctx.state.blocks.getSnapshot('b'), undefined, 'removing a Session must clear its owned block')
  assert.deepEqual(plain(ctx.state.blocks.getSnapshot('c')), { reason: BLOCK_REASON_EN })
  assert.equal(ctx.state.blocks.subscriberCount('a'), 0, 'a removed Session must drop its block-store subscription')
  assert.equal(ctx.state.blocks.subscriberCount('b'), 0, 'a removed owned Session must drop its block-store subscription')

  ctx.setSessions(blockList({ main, c: { title: 'C' } }))
  assert.equal(ctx.state.blocks.getSnapshot('c'), undefined,
    'a row that is no longer a sub-agent must release its owned block')
  assert.equal(ctx.state.blocks.subscriberCount('c'), 0)

  ctx.setSessions(blockList({ main, b }))
  assert.deepEqual(plain(ctx.state.blocks.getSnapshot('b')), { reason: BLOCK_REASON_EN },
    'a sub-agent Session that returns to the list must be blocked again')
})

await check('a pre-existing foreign block is preserved and unload clears only owned composer blocks', () => {
  const sessions = blockList({
    main: { title: 'Main' },
    foreign: { title: 'Foreign', origin: 'subagent' },
    owned: { title: 'Owned', origin: 'subagent' },
  })
  const ctx = fakeClientContext({ sessions })
  const config = fakeConfigObject()
  ctx.state.config = config
  ctx.state.chatRef = config.allowSubagentChat
  ctx.state.blocks.set('foreign', { reason: 'Foreign reason' })
  clientPlugin.apply(ctx, config)
  assert.equal(ctx.state.blocks.getSnapshot('foreign').reason, 'Foreign reason',
    'apply must not overwrite a pre-existing foreign block')
  assert.deepEqual(plain(ctx.state.blocks.getSnapshot('owned')), { reason: BLOCK_REASON_EN })
  ctx.state.chatRef.set(true)
  assert.equal(ctx.state.blocks.getSnapshot('owned'), undefined)
  assert.equal(ctx.state.blocks.getSnapshot('foreign').reason, 'Foreign reason')
  ctx.state.chatRef.set(false)
  assert.deepEqual(plain(ctx.state.blocks.getSnapshot('owned')), { reason: BLOCK_REASON_EN })
  assert.equal(ctx.state.blocks.getSnapshot('foreign').reason, 'Foreign reason')

  for (const dispose of ctx.state.disposers) dispose()
  assert.equal(ctx.state.blocks.getSnapshot('owned'), undefined, 'unload must clear an owned block')
  assert.equal(ctx.state.blocks.getSnapshot('foreign').reason, 'Foreign reason',
    'unload must not clear a foreign block')
  assert.equal(ctx.state.chatRef.listenerCount(), 0, 'unload must drop the config subscription')
  assert.equal(ctx.state.sessionList.listenerCount(), 0, 'unload must drop the Session-list subscription')
  assert.equal(ctx.state.blocks.subscriberCount('owned'), 0, 'unload must drop owned block-store subscriptions')
  assert.equal(ctx.state.blocks.subscriberCount('foreign'), 0, 'unload must drop foreign block-store subscriptions')
  assert.equal(ctx.state.blocks.calls.some(call => call.forget === true), false,
    'the plugin must never forget another owner\'s block store')

  ctx.state.chatRef.set(true)
  ctx.state.chatRef.set(false)
  ctx.setSessions(blockList({
    main: { title: 'Main' },
    foreign: { title: 'Foreign', origin: 'subagent' },
    owned: { title: 'Owned', origin: 'subagent' },
    added: { title: 'Added', origin: 'subagent' },
  }))
  assert.equal(ctx.state.blocks.getSnapshot('owned'), undefined, 'a disposed plugin must not re-block')
  assert.equal(ctx.state.blocks.getSnapshot('added'), undefined, 'a disposed plugin must not block new Sessions')
  assert.equal(ctx.state.blocks.getSnapshot('foreign').reason, 'Foreign reason')
})

await check('unrelated list emissions skip per-target block work while foreign overwrites still reassert', () => {
  const sessions = blockList({
    main: { title: 'Main' },
    a: { title: 'A', origin: 'subagent' },
    b: { title: 'B', origin: 'subagent' },
    c: { title: 'C', origin: 'subagent' },
  })
  const ctx = freshClientContext({ sessions })
  const initialCalls = ctx.state.blocks.calls.length
  const initialStoreFor = ctx.state.blocks.storeForCalls()
  assert.ok(initialStoreFor > 0, 'the initial pass must look up each target block store')

  // Same ordered target set, same reason: new summaries and an unrelated main change only.
  ctx.setSessions(blockList({
    main: { title: 'Main changed', projectionValues: { tokenUsage: { outputTokens: 10 } } },
    a: { title: 'A changed', origin: 'subagent' },
    b: { title: 'B changed', origin: 'subagent' },
    c: { title: 'C changed', origin: 'subagent' },
  }))
  assert.equal(ctx.state.blocks.storeForCalls(), initialStoreFor,
    'an unchanged target set must not revisit per-target block stores')
  assert.equal(ctx.state.blocks.calls.length, initialCalls,
    'an unrelated list emission must not write any composer block')
  for (const id of ['a', 'b', 'c']) {
    assert.deepEqual(plain(ctx.state.blocks.getSnapshot(id)), { reason: BLOCK_REASON_EN })
  }

  // A foreign overwrite must still trigger a recheck without being overwritten.
  const beforeForeign = ctx.state.blocks.storeForCalls()
  ctx.state.blocks.set('a', { reason: 'Foreign reason' })
  assert.equal(ctx.state.blocks.getSnapshot('a').reason, 'Foreign reason')
  assert.ok(ctx.state.blocks.storeForCalls() > beforeForeign, 'a foreign overwrite must recheck target stores')
  ctx.state.blocks.set('a', undefined)
  assert.deepEqual(plain(ctx.state.blocks.getSnapshot('a')), { reason: BLOCK_REASON_EN },
    'the owned block must return when the foreign block clears')
  assert.equal(ctx.state.blocks.calls.some(call => call.forget === true), false,
    'the plugin must never forget another owner\'s block store')
  for (const dispose of ctx.state.disposers) dispose()
})

/* ══ 7. source hygiene and documentation ══════════════════════════════════ */

await check('the client bundle has no DOM hacks, polling, or click interception beyond guarded page visibility', () => {
  for (const needle of [
    'document.', 'querySelector', 'innerHTML', 'outerHTML',
    'dangerouslySetInnerHTML', 'fetch(', 'XMLHttpRequest', 'openSession', 'setTimeout(',
  ]) {
    assert.equal(clientSource.includes(needle), false, `client.js must not contain ${needle}`)
  }
  assert.equal((clientSource.match(/\.addEventListener\(/g) ?? []).length, 1,
    'only the guarded visibilitychange listener may attach a DOM event')
  assert.equal((clientSource.match(/\.removeEventListener\(/g) ?? []).length, 1,
    'the visibility listener must be removed on cleanup')
  assert.match(clientSource, /\.addEventListener\('visibilitychange', listener\)/)
  assert.match(clientSource, /\.removeEventListener\('visibilitychange', listener\)/)
  assert.match(clientSource, /typeof document === 'undefined'/, 'the visibility source must be headless-safe')
  assert.equal((clientSource.match(/setInterval\(/g) ?? []).length, 1, 'exactly one interval is created')
  assert.equal((clientSource.match(/clearInterval\(/g) ?? []).length, 1, 'exactly one cleanup clears it')
  assert.match(clientSource, /clearInterval\(timer\)/)
})

await check('README files and metadata describe the progress tab, native composer blocks, retained footer, and readable history', () => {
  const readme = read('README.md')
  const readmeZh = read('README.zh.md')
  for (const needle of [
    'Sub-agent progress', 'subagentCatalog', 'subagentTiming', 'useSessionStatus', 'createChatPolicy',
    'read-only', 'default-off', 'Allow sub-agent chat', 'UI-level lock only', 'Esc-Esc',
    'plugins.bundle.config', 'Approvals', 'side chats',
    'formatStatus', 'aria-label',
    'every sub-agent chat window', 'message history', 'read history', 'agent-team Sessions',
    'preferNewPane: false', 'no new pane', 'active docked right-Sidebar pane',
    'replaceTab', 'revealIfOpened: false', 'not Host/API enforcement',
    'when the shipped sub-agent chat view is available',
    'conversation.composer', 'ctx.conversation.blocks', 'native composer-block registry',
    'InputBar', 'native footer the main agent gets', 'ContextMeter', 'dsh-cost-meter',
    'model picker', 'queue/steer', 'one-shot/unknown', 'projectionValues.subagent', 'byId',
    'foreign block', 'forget', 'placeholder', 'no replacement composer',
    'localized block reason', 'never hidden or rewritten', 'Opening from this panel',
    'pre-blocks the decoded child Session', 'best-effort bridge',
    'Performance', 'no polling loop', 'useTabInfo().tab.visible', 'visibilitychange',
    'ctx.sidebarRightTabs.subscribe', 'clock-isolated ticks',
    'agent name', 'name · description', 'researcher · Build the widget',
    'entry.name', 'entry.label', 'displayTitle', 'late-arriving name',
    'Child-chat tab title', '@deepseek-ai/dsh-client-ui-subagent',
    'name · captured title', 'cross-plugin', 'never localized',
    'status dot', 'tooltip', 'role="img"', 'data-dsors-state', 'Active', 'Inactive',
    'Row state dots', 'Running', 'Done', 'Idle', 'External', 'Done/Idle/External',
    'Automatic opening', 'Baseline first', 'ctx.sidebarRight.mounted',
    'ctx.sidebarRight.active()', 'ctx.sidebarRight.openTab', 'open-but-hidden',
    'Authoritative catalog only', 'refreshProjections', 'cached list hint',
  ]) {
    assert.ok(readme.includes(needle), `README.md is missing "${needle}"`)
  }
  for (const needle of [
    '子代理进度', 'subagentCatalog', 'subagentTiming', 'useSessionStatus', 'createChatPolicy',
    '只读', '默认关闭', '允许子代理聊天', '界面层级的锁定', 'Esc-Esc',
    'conversation.composer', 'plugins.bundle.config', '审批', '旁聊天', 'formatStatus', 'aria-label',
    '每个子代理聊天窗口', '消息历史', 'preferNewPane: false', '不会新建窗格', '活动停靠窗格',
    'replaceTab', 'revealIfOpened: false', 'agent-team 会话',
    '并非宿主或 API 的强制执行', '子代理聊天视图可用时',
    'ctx.conversation.blocks', '原生输入框屏蔽', 'InputBar', '同一套原生页脚',
    'ContextMeter', 'dsh-cost-meter', '模型选择器', '排队/引导', 'one-shot/unknown',
    'projectionValues.subagent', 'byId', '外部屏蔽', '插件从不调用', '占位',
    '替代输入框', '本地化屏蔽原因', '不会被隐藏或改写', '从本面板打开子会话',
    '预屏蔽原生输入框', '尽力桥接',
    '性能', '轮询循环', 'useTabInfo().tab.visible', 'visibilitychange',
    'ctx.sidebarRightTabs.subscribe', '时钟隔离',
    '代理名称', '名称 · 描述', 'researcher · Build the widget',
    'entry.name', 'entry.label', 'displayTitle', '延迟到达的名称',
    '子代理聊天标签页标题', '@deepseek-ai/dsh-client-ui-subagent',
    '名称 · 捕获标题', '跨插件', '不本地化',
    '状态圆点', '工具提示', '无障碍标签', 'role="img"', 'data-dsors-state', '运行中', '未运行',
    '行状态圆点', '已完成/空闲/外部',
    '自动打开', '基线优先', 'ctx.sidebarRight.mounted', 'ctx.sidebarRight.active()',
    'ctx.sidebarRight.openTab', '已打开但隐藏',
    '仅使用权威目录', 'refreshProjections', '缓存列表提示',
  ]) {
    assert.ok(readmeZh.includes(needle), `README.zh.md is missing "${needle}"`)
  }
  assert.equal(readme.includes('never opens a tab on its own'), false,
    'README.md still claims the bundle never opens a tab on its own')
  assert.equal(readmeZh.includes('标签页始终需要用户显式打开'), false,
    'README.zh.md still claims the tab is always explicitly opened')
  for (const needle of [
    'Sub-agent progress', 'right Sidebar', 'sub-agent chat', 'plugin detail page',
    'Allow sub-agent chat', 'defaults off', 'UI-level lock only', 'Esc-Esc',
    'Approvals and questions', 'does not block the Host',
    'every sub-agent Session', 'existing right-sidebar pane', 'no new pane',
    'message history is not hidden', 'Only the chatbox is blocked',
    'agent-team Sessions', 'not Host/API enforcement',
    'Every local row can open its child conversation to read history',
    'when the sub-agent chat view is available',
    'native composer-block registry', 'InputBar', 'its dock, and its footer stay mounted',
    'footer activity/usage, ContextMeter, and an installed dsh-cost-meter',
    'model picker', 'Stop remains usable while running',
    'queue/steer controls above the card may remain',
    'One-shot/unknown child chats still use DSH',
    'Turning the switch on clears the blocks live',
    'Turning the bundle off removes the tab type, its composer blocks',
    'opens or surfaces itself in the right Sidebar', 'authoritative projections read',
    'cached or hydrated historical catalogs', 'auto-show watcher',
    'agent name first', 'sub-agent chat tab titles also lead with the agent name',
    'extra chat-tab title cell',
    'status dot', 'tooltip', 'Active', 'Inactive',
    'list rows', 'state-colored status dot', 'Running/Done/Idle/External',
  ]) {
    assert.ok(localeEn.meta.description.includes(needle), `en meta.description is missing "${needle}"`)
  }
  for (const needle of [
    '子代理进度', '右侧栏', '插件详情页', '允许子代理聊天', '默认关闭',
    '界面层级的锁定', 'Esc-Esc', '审批与提问', '不会阻止宿主',
    '每个子代理会话', '右侧栏现有窗格', '不会新建窗格',
    '不会隐藏消息历史', '仅在显示原生输入框的窗口中禁用聊天框', 'agent-team 会话',
    '并非宿主或 API 的强制执行', '每个本地行都可以打开其子会话以阅读历史',
    '子代理聊天视图可用时', '原生输入框屏蔽机制', 'InputBar',
    '页脚中的活动/用量、ContextMeter 以及已安装的 dsh-cost-meter 费用',
    '模型选择器仍可交互', '运行中 Stop 仍可用', '排队/引导控件',
    'one-shot/unknown 子会话仍使用 DSH', '开启该开关会即时清除屏蔽',
    '停用插件包会移除该标签类型、其输入框屏蔽与设置单元格',
    '该页面还会在右侧栏自动打开或显示自身', '显式权威投影读取',
    '缓存中或历史水合得到的旧目录', '自动显示监视器',
    '优先显示代理名称', '子代理聊天标签页标题也会先显示代理名称',
    '额外的聊天标签页标题单元格',
    '状态圆点', '工具提示', '无障碍标签', '运行中', '未运行',
    '列表行', '状态色圆点', '运行中/已完成/空闲/外部',
  ]) {
    assert.ok(localeZh.meta.description.includes(needle), `zh meta.description is missing "${needle}"`)
  }
  assert.ok(manifest.description.includes('auto-opens'),
    'package.json description must mention automatic opening')
})

await check('CONTRACT.md freezes the identities, config, settings cell, and native composer block', () => {
  const contract = read('CONTRACT.md')
  for (const needle of [
    'dsh-subagent-on-right-sidebar', 'subagent-on-right-sidebar',
    'sidebar.right.pane.tab', 'sidebar.right.pane.tab.title',
    'plugins.bundle.config', 'allowSubagentChat', 'configForms',
    'settings.configure({ auto: false }, ctx.fiber)',
    'conversation.composer', 'ctx.conversation.blocks', 'ComposerBlock', 'storeFor', 'forget',
    'pendingInteraction', 'Esc-Esc', 'UI-level lock only', 'form.set',
    'formatStatus', 'aria-label', 'padding-left',
    'subagentCatalog', 'subagentTiming', 'tokenUsage',
    'useSessions', 'useSessionStatus',
    'subagentchat', 'preferNewPane', 'sidebarRightTabs.claim',
    'createChatPolicy', 'enabled', 'migration-required', 'external',
    'dsh-resource://subagentchat/session/',
    'preferNewPane: false', 'no new pane', 'every sub-agent chat window',
    'main-view child Session', 'agent-team',
    'no conversation, visual, input-dock, or', 'footer slot',
    'no extra history/content/message behavior', 'panel-only',
    'Host/API', 'native footer', 'ContextMeter', 'dsh-cost-meter',
    'priority `1`', 'priority `-10`', 'foreign block', 'placeholder',
    'byId', "origin === 'subagent'", "origin === 'side'", 'projectionValues.subagent',
    'beforeOpen', 'pre-open hook', 'best-effort',
    'Performance and event budget', 'useTabInfo', 'chatAvailability', 'visibilitychange',
    'sidebarRightTabs.subscribe', 'sameSessionView', 'createSessionViewSelector',
    'createChatAvailability', 'ClockRow', 'usesClock',
    'Shipped chat tab title', '@deepseek-ai/dsh-client-ui-subagent',
    'definition id', 'cross-plugin', 'tab.contentId', 'tab.title', 'parentId',
    'entry.name', 'displayTitle', 'name · description', 'name · tab.title',
    'late-arriving name', 'never null', 'unrelated Session',
    'status dot', 'tooltip', 'role="img"', 'data-dsors-state',
    'group.active', 'group.idle', 'two-state', 'Active', 'Inactive',
    'data-dsors-dot', 'dsors-dot-done', 'state.running', 'state.done', 'state.idle',
    'state.external', 'Done/Idle/External',
    'Auto-show sources', 'Auto-show authority', 'Auto-show baseline', 'Auto-show trigger',
    'Auto-show main Session', 'Auto-show open API', 'Auto-show already shown',
    'createSubagentPageAutoShow', 'ctx.sidebarRight.mounted',
    'ctx.sidebarRight.openTab', 'ctx.sessions.refreshProjections',
  ]) {
    assert.ok(contract.includes(needle), `CONTRACT.md is missing "${needle}"`)
  }
  assert.equal(contract.includes('No `openTab`, `mounted` subscription'), false,
    'CONTRACT.md still claims there is no openTab or mounted subscription')
})

/* ══ summary ══════════════════════════════════════════════════════════════ */

const passed = checks - failures.length - skips.length
if (failures.length > 0) {
  process.stdout.write(`\n${passed} of ${checks} checks passed${skips.length > 0 ? `, ${skips.length} skipped` : ''}; failed checks:\n`)
  for (const failure of failures) process.stdout.write(`  - ${failure.label}: ${failure.message}\n`)
  process.exitCode = 1
} else {
  process.stdout.write(`\n# ${passed} checks passed${skips.length > 0 ? `, ${skips.length} skipped` : ''}\n`)
}
