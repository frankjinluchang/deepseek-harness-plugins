#!/usr/bin/env node
/**
 * Hermetic self-check for `dsh-global-tps`.
 *
 * Runs offline: no Host, no model, no network, and no DSH instance. Persistence
 * checks use a throwaway directory under the repository's `tmp/`, which is
 * removed afterwards; nothing else writes. It asserts the manifest, the bundle patch (deep-parsed with the
 * checkout's own js-yaml), the Host half against a fake Context and controlled
 * clock, and the Client half by mounting the real `client.js` in a VM with a
 * fake `window.__ModuleLoader__`, a React stub, fake fetch/timers, and a fake
 * document.
 *
 * Run (from this directory or the repository root):
 *   DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node verify.mjs
 *
 * `DSH_HARNESS_CHECKOUT` is optional: without it the patch check skips loudly
 * and every other check still runs. What this file does NOT cover: the live
 * Host, profile installation, and browser layout; those are the installer's
 * end-to-end smoke, not this file.
 */

import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'
import { gunzipSync, gzipSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
/** Read one file of this bundle as UTF-8 text. */
const read = file => readFileSync(join(here, file), 'utf8')
/** Read one file of this bundle as parsed JSON. */
const readJson = file => JSON.parse(read(file))

let checks = 0
/** Checks deliberately skipped; they are not counted as passed. */
let skipped = 0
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
  skipped += 1
  skips.push(label)
  process.stdout.write(`skip ${checks} - ${label} # SKIP ${reason}\n`)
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

/* ══ fake clock ═══════════════════════════════════════════════════════════ */

/** Module evaluation instant; the Host's window denominators start here. */
const BASE = 1_700_000_000_000
/** One minute in milliseconds, matching the Host's minute ring. */
const MINUTE_MS = 60_000
/** Mutable wall clock the Host half reads through `Date.now()`. */
let clock = BASE
const realDateNow = Date.now

// `MODULE_STARTED_AT` is captured when the Host module evaluates, so import it
// under the fake clock, then restore the real one until a Host check needs it.
Date.now = () => clock
const host = await import('./index.js')
Date.now = realDateNow
// Persistence is off unless a check opts in with its own throwaway directory.
delete process.env.DSH_GLOBAL_TPS_DATA_DIR

/* ══ doubles ═══════════════════════════════════════════════════════════════ */

/**
 * Minimal React double: `createElement` produces render trees; `useState`,
 * `useEffect`, and `useSyncExternalStore` drive re-renders and subscriptions.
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
  const sameDeps = (left, right) => left.length === right.length && left.every((value, index) => Object.is(value, right[index]))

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
    inst.renders += 1
    inst.hookIndex = 0
    inst.effects = new Map()
    inst.storeSlots = new Map()
    current = inst
    try {
      inst.tree = inst.component(inst.props)
    } finally {
      current = null
    }
    // A real React commit assigns DOM refs before effects run. Trees are plain
    // objects here, so attach the ref and give the node a focus recorder.
    walk(inst.tree, node => {
      const ref = node?.props?.ref
      if (ref !== null && typeof ref === 'object') {
        ref.current = node
        if (typeof node.focus !== 'function') {
          node.focus = () => { inst.focusLog.push(node) }
        }
      }
    })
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
      renders: 0,
      focusLog: [],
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

/** AbortController double whose signal the checks can inspect. */
class FakeAbortController {
  constructor() {
    this.signal = { aborted: false }
  }

  abort() {
    this.signal.aborted = true
  }
}

/** A promise whose settlement the test drives. */
function deferred() {
  let resolve
  const promise = new Promise(settle => { resolve = settle })
  return { promise, resolve }
}

/** Let every queued microtask and the async passes draining them finish. */
async function settle() {
  for (let round = 0; round < 8; round += 1) await new Promise(resolve => setImmediate(resolve))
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
  return (node?.children ?? []).filter(child => typeof child === 'string').join('')
}

/** JSON round-trip, so structures created in the Client VM compare by value. */
function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

/** Every string rendered anywhere in a tree. */
function renderedText(tree) {
  let text = ''
  walk(tree, node => { text += directText(node) })
  return text
}

/* ══ Host doubles ══════════════════════════════════════════════════════════ */

/**
 * Fake Host Context with the seams the Host half uses.
 * @param {Array<object>} initialSessions - rows returned by `sessions.list()`.
 * @returns the context plus its recording state.
 */
function fakeHostContext(initialSessions = []) {
  const state = {
    handlers: new Map(),
    effects: [],
    routes: [],
    sessions: initialSessions,
    injected: [],
    settingsPolicies: [],
    settingsEffects: [],
    services: new Map(),
  }
  const fiber = { id: 'global-tps-fiber' }
  const ctx = {
    fiber,
    sessions: { list: () => state.sessions },
    /**
     * Cordis child-injection double: the callback runs immediately with a child
     * that carries the one requested service, so the guarded settings policy is
     * exercised exactly as the real host would run it.
     * @param services - requested service names.
     * @param callback - child setup.
     */
    inject(services, callback) {
      state.injected.push([...services])
      const child = {
        effect(effect) {
          const disposer = effect()
          state.settingsEffects.push(disposer)
          return () => { if (typeof disposer === 'function') disposer() }
        },
        settings: {
          configure(policy, target) {
            state.settingsPolicies.push({ policy, fiber: target })
            return () => {}
          },
        },
      }
      callback(child)
    },
    get(service) {
      return state.services.get(service)
    },
    on(event, handler) {
      const list = state.handlers.get(event) ?? []
      list.push(handler)
      state.handlers.set(event, list)
      return () => {
        state.handlers.set(event, (state.handlers.get(event) ?? []).filter(candidate => candidate !== handler))
      }
    },
    effect(callback, label) {
      const disposer = callback()
      state.effects.push({ label, disposer })
      return () => { if (typeof disposer === 'function') disposer() }
    },
    webServer: {
      register(route) {
        state.routes.push(route)
        return () => { state.routes.splice(state.routes.indexOf(route), 1) }
      },
    },
  }
  return { ctx, state }
}

/** Apply the real Host half once against a fresh fake Context. */
function mountHost({ sessions = [], plugin = host, profileContext } = {}) {
  const { ctx, state } = fakeHostContext(sessions)
  if (profileContext !== undefined) state.services.set('profileContext', profileContext)
  plugin.apply(ctx)
  return {
    ctx,
    state,
    route: state.routes[0],
    waterfall: state.handlers.get('llm/stream')?.[0],
    emit(event, payload) {
      for (const handler of state.handlers.get(event) ?? []) handler(payload)
    },
    snapshot() {
      const reply = routeReply(this, 'GET')
      return JSON.parse(reply.body)
    },
    disposeRoute() {
      const entry = state.effects.find(effect => effect.label === 'dsh-global-tps: state route')
      entry.disposer()
    },
    dispose() {
      for (const effect of [...state.effects].reverse()) effect.disposer()
    },
  }
}

/** One fake `ServerResponse`. */
function fakeResponse() {
  const out = { status: undefined, headers: undefined, body: undefined, ended: false }
  return {
    out,
    writeHead(status, headers) {
      out.status = status
      out.headers = headers ?? {}
    },
    end(body) {
      out.ended = true
      out.body = body
    },
  }
}

/** Drive the registered route once. */
function routeReply(mount, method) {
  const response = fakeResponse()
  mount.route.handler({ method }, response)
  return response.out
}

/** An async iterable over the given chunks. */
function streamOf(chunks) {
  return (async function* stream() {
    for await (const chunk of chunks) yield chunk
  })()
}

/** Feed one fake model stream through the registered waterfall. */
async function feed(mount, chunks) {
  const seen = []
  for await (const chunk of mount.waterfall({}, () => streamOf(chunks))) seen.push(chunk)
  return seen
}

/* ── persistence helpers ─────────────────────────────────────────────────── */

/** Create a throwaway data directory under the repository's `tmp/`. */
function makeDataDir() {
  const root = join(here, '..', 'tmp')
  mkdirSync(root, { recursive: true })
  return mkdtempSync(join(root, 'dsh-global-tps-'))
}

/** The rate-file paths inside one data directory. */
function ratePaths(dir) {
  const main = join(dir, 'rates.json.gz')
  return { dir, main, temp: `${main}.tmp`, backup: `${main}.bak` }
}

/** Decode one rate file the way the Host does. */
function readRateFile(path) {
  return JSON.parse(gunzipSync(readFileSync(path)).toString('utf8'))
}

/** Capture the persistence flush timer without firing the real 60 s interval. */
function captureFlushTimers() {
  const real = { setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval }
  const timers = []
  globalThis.setInterval = (fn, ms) => {
    const timer = { fn, ms, unref() { return this }, cleared: false }
    timers.push(timer)
    return timer
  }
  globalThis.clearInterval = (timer) => { if (timer !== undefined) timer.cleared = true }
  return {
    timers,
    restore() {
      globalThis.setInterval = real.setInterval
      globalThis.clearInterval = real.clearInterval
    },
  }
}

/* ══ Client doubles ════════════════════════════════════════════════════════ */

/** The ten period keys, ascending, and the ten display-toggle config fields. */
const RATE_KEYS = ['s3', 's10', 'm1', 'm10', 'h1', 'h8', 'd1', 'd7', 'd30', 'y1']
const SHOW_KEYS = [
  'showS3', 'showS10', 'showM1', 'showM10', 'showH1',
  'showH8', 'showD1', 'showD7', 'showD30', 'showY1',
]
const SHOW_DEFAULTS = Object.fromEntries(SHOW_KEYS.map(key => [key, true]))
const uniformRates = value => Object.fromEntries(RATE_KEYS.map(key => [key, value]))
const EN_PERIOD_LABELS = {
  showS3: '3 seconds', showS10: '10 seconds', showM1: '1 minute', showM10: '10 minutes',
  showH1: '1 hour', showH8: '8 hours', showD1: '1 day', showD7: '7 days',
  showD30: '30 days', showY1: '1 year',
}
const enPeriodLabel = key => EN_PERIOD_LABELS[key]

/** Snapshot fixture used by every Client render check. */
const SNAPSHOT = {
  output: {
    s3: 3.33, s10: 8, m1: 12.6, m10: 250, h1: 1200,
    h8: 5000, d1: 4800, d7: 12000, d30: 15000, y1: 20000,
  },
  input: {
    s3: 1.2, s10: 3, m1: 4, m10: 40, h1: 400,
    h8: 1500, d1: 160, d7: 400, d30: 500, y1: 600,
  },
  cacheRead: {
    s3: 0.5, s10: 1, m1: 2, m10: 20, h1: 200,
    h8: 700, d1: 80, d7: 200, d30: 250, y1: 300,
  },
  inflight: 1,
  sessions: 2,
  updatedAt: 1760000000000,
  coverage: { usageStreams: 12, abortedWithoutUsage: 1, uptimeMs: 600000 },
}

const clientSource = read('client.js')

/**
 * Load a fresh copy of `client.js` so the module-level poll store and listeners
 * are isolated per check.
 * @returns the harness: React stub, fake document, logs, and the plugin object.
 */
function createClientHarness() {
  const react = createReactStub()
  const requested = []
  const listeners = new Map()
  const document_ = {
    hidden: false,
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set()
      set.add(listener)
      listeners.set(type, set)
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener)
    },
    dispatch(type, event) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener(event)
    },
  }
  const intervalLog = { intervals: [], cleared: [] }
  const fetchLog = {
    calls: [],
    handler: async () => ({ ok: true, json: async () => SNAPSHOT }),
  }
  const window_ = {}
  let captured
  window_.__ModuleLoader__ = { load: options => { captured = options } }
  const vm = createContext({
    window: window_,
    console,
    document: document_,
    fetch: (url, init) => {
      fetchLog.calls.push({ url, init })
      return fetchLog.handler(url, init)
    },
    setInterval: (fn, ms) => {
      const token = { fn, ms }
      intervalLog.intervals.push(token)
      return token
    },
    clearInterval: token => { intervalLog.cleared.push(token) },
    AbortController: FakeAbortController,
    innerWidth: 1200,
    innerHeight: 800,
  })
  runInContext(clientSource, vm, { filename: 'client.js' })
  const plugin = captured.factory(specifier => {
    requested.push(specifier)
    if (specifier === 'react') return react.React
    throw new Error(`client.js requested "${specifier}", which is not in the baseline module table`)
  })
  return { react, requested, document: document_, intervalLog, fetchLog, window: window_, plugin }
}

/**
 * One mutable synced config reference, the shape `apply(ctx, config)` receives:
 * `get()`/`getSnapshot()` plus `subscribe()`.
 * @param initial - the current value.
 * @returns the reference double, with a test-only `set`.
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
      if (Object.is(next, value)) return
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

/**
 * The shared config-form double the settings cell reads and writes through:
 * `getSnapshot`/`subscribe` for the section, `mutate`/`set`/`unset` for writes.
 * @returns the form double.
 */
function fakeConfigForm() {
  const state = {
    status: 'ready',
    value: { ownRow: true, footerOrder: -10, ...SHOW_DEFAULTS },
    writable: true,
    revision: 4,
    accept: true,
    calls: [],
    listeners: new Set(),
  }
  const snapshot = () => ({
    status: state.status,
    value: state.value,
    base: undefined,
    user: undefined,
    writable: state.writable,
    revision: state.revision,
  })
  return {
    state,
    getSnapshot: () => snapshot(),
    subscribe(listener) {
      state.listeners.add(listener)
      return () => { state.listeners.delete(listener) }
    },
    /** Replace the section and notify, the way the mirror does. */
    setSnapshot(next) {
      Object.assign(state, next)
      for (const listener of [...state.listeners]) listener()
    },
    mutate(ops, revision) {
      state.calls.push({ ops, revision })
      return Promise.resolve(state.accept === true)
    },
    set(field, value) {
      state.calls.push({ ops: [{ op: 'set', path: [field], value }], revision: state.revision })
      return Promise.resolve(true)
    },
    unset(field) {
      state.calls.push({ ops: [{ op: 'unset', path: [field] }], revision: state.revision })
      return Promise.resolve(true)
    },
  }
}

/** Fake Client root context with the seams the Client half declares. */
function fakeClientContext() {
  const state = {
    language: 'en',
    dictionaries: [],
    registered: [],
    injections: [],
    injectionEntries: [],
    effects: [],
    effectEntries: [],
    formNamespaces: [],
  }
  const form = fakeConfigForm()
  const ctx = {
    state,
    form,
    fiber: {},
    effect(callback, label) {
      const disposer = callback()
      state.effects.push(label)
      state.effectEntries.push({ label, disposer })
      return () => { if (typeof disposer === 'function') disposer() }
    },
    locale: {
      register(ns, language, dictionary) {
        state.dictionaries.push({ ns, language, dictionary })
        return () => {}
      },
      bind(ns) {
        return (key, params) => {
          const entry = state.dictionaries.find(candidate => candidate.ns === ns && candidate.language === state.language)
          let text = typeof entry?.dictionary?.[key] === 'string' ? entry.dictionary[key] : `«missing:${ns}.${key}»`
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
        const dispose = callback()
        const entry = { slot, dispose, disposed: false }
        state.injectionEntries.push(entry)
        return () => {
          if (entry.disposed) return
          entry.disposed = true
          if (typeof dispose === 'function') dispose()
        }
      },
      register(options, component) {
        const entry = { options, component, disposed: false }
        state.registered.push(entry)
        return () => { entry.disposed = true }
      },
    },
    configForms: {
      get(namespace) {
        state.formNamespaces.push(namespace)
        return form
      },
    },
  }
  return ctx
}

/**
 * Apply the real Client plugin once and mount its one footer entry.
 * @param {{ data?: object, language?: string, wide?: boolean, hidden?: boolean, ownRow?: boolean, footerOrder?: number, config?: boolean }} [options] - fixture.
 * @returns the client harness plus the registration, bind, and component instance.
 */
function bootClient({
  data = SNAPSHOT, language = 'en', wide = true, hidden = false,
  ownRow = true, footerOrder = -10, show = {}, config = true,
} = {}) {
  const harness = createClientHarness()
  harness.document.hidden = hidden
  harness.fetchLog.handler = async () => ({ ok: true, json: async () => data })
  const ctx = fakeClientContext()
  ctx.state.language = language
  const refs = config === false
    ? undefined
    : {
      ownRow: fakeSyncedRef(ownRow),
      footerOrder: fakeSyncedRef(footerOrder),
      ...Object.fromEntries(SHOW_KEYS.map(key => [key, fakeSyncedRef(show[key] ?? true)])),
    }
  harness.plugin.apply(ctx, refs)
  const registration = ctx.state.registered.find(entry => entry.options?.name === 'sidebar.footer.action')
  assert.ok(registration !== undefined, 'apply() must register the sidebar foot entry')
  const t = ctx.locale.bind(registration.options.locale)
  const instance = harness.react.mount(registration.component, { wide, t })
  return { ...harness, ctx, config: refs, registration, t, instance }
}

/**
 * Apply the real Client plugin and mount its keyed `plugins.bundle.config` cell.
 * @param {{ view?: string, language?: string, status?: string, value?: object, writable?: boolean, revision?: number, accept?: boolean }} [options] - fixture.
 * @returns the client harness plus the cell registration and mounted instance.
 */
function bootSettings({
  view = 'page', language = 'en', status = 'ready',
  value = { ownRow: true, footerOrder: -10, ...SHOW_DEFAULTS }, writable = true, revision = 4, accept = true,
} = {}) {
  const harness = createClientHarness()
  const ctx = fakeClientContext()
  ctx.state.language = language
  ctx.form.setSnapshot({ status, value, writable, revision, accept })
  harness.plugin.apply(ctx, {
    ownRow: fakeSyncedRef(true),
    footerOrder: fakeSyncedRef(-10),
    ...Object.fromEntries(SHOW_KEYS.map(key => [key, fakeSyncedRef(true)])),
  })
  const cell = ctx.state.registered.find(entry => entry.options?.name === 'plugins.bundle.config')
  assert.ok(cell !== undefined, 'apply() must register the keyed settings cell')
  const t = ctx.locale.bind(cell.options.locale)
  const injected = typeof cell.options.inject === 'function' ? cell.options.inject() : {}
  const instance = harness.react.mount(cell.component, { view, t, ...injected })
  return { ...harness, ctx, cell, t, instance, form: ctx.form }
}

/** The text of the injected `<style>` child. */
function styleText(tree) {
  return directText(findAll(tree, node => node.type === 'style')[0])
}

/** One rendered row's numeric cells, left to right. */
function rowCells(row) {
  return (row?.children ?? []).slice(1).map(directText)
}

/** The full (non-compact) label of one window row. */
function windowLabel(row) {
  return directText(row?.children?.[0]?.children?.[0])
}

/** The first node carrying one `data-dsh-global-tps` marker. */
function marker(tree, value) {
  return findAll(tree, node => node?.props?.['data-dsh-global-tps'] === value)[0]
}

/** The open card node. */
function cardNode(tree) {
  return findAll(tree, node => node?.props?.role === 'dialog' && node?.props?.['data-dgt-card'] !== undefined)[0]
}

/**
 * Click a rendered trigger and return the fake DOM element it was clicked on.
 * @param ui - the mounted client from {@link bootClient}.
 * @returns the element double so a check can assert focus restoration.
 */
function clickTrigger(ui) {
  const trigger = findAll(ui.instance.tree, node => node?.type === 'button' && node.props?.['data-dgt-trigger'] !== undefined)[0]
  assert.ok(trigger !== undefined, 'the sidebar trigger is missing')
  const element = {
    isConnected: true,
    focused: false,
    getBoundingClientRect: () => ({ left: 12, top: 600, width: 200, height: 64 }),
    focus() { this.focused = true },
  }
  trigger.props.onClick({ currentTarget: element })
  return element
}

/* ══ fixtures ══════════════════════════════════════════════════════════════ */

const manifest = readJson('package.json')
const localeEn = readJson('locale/en.json')
const localeZh = readJson('locale/zh.json')
const patchText = read('cordis.patch.yml')

/** Strip `meta` from a locale file, leaving the UI dictionary. */
function uiDictionary(locale) {
  return Object.fromEntries(Object.entries(locale).filter(([key]) => key !== 'meta'))
}

/* ══ 1. manifest ═══════════════════════════════════════════════════════════ */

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
  assert.equal(manifest.name, 'dsh-global-tps')
  assert.equal(manifest.version, '0.5.0-rc.4')
  assert.equal(manifest.private, false, 'the package must be publicly publishable')
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.license, 'GPL-3.0-or-later')
  assert.equal(manifest.engines?.dsh, '^0.4.0-alpha.1')
  assert.equal(manifest.author?.name, 'Luchang Jin')
  assert.equal(manifest.author?.email, 'ljin.luchang@gmail.com')
  assert.equal(manifest.repository?.directory, 'dsh-global-tps')
  assert.ok(manifest.repository?.url.startsWith('git+https://github.com/'), 'repository.url drifted')
  assert.ok(manifest.homepage?.endsWith('/dsh-global-tps'), 'homepage must point at the package directory')
  assert.ok(typeof manifest.bugs?.url === 'string', 'bugs.url is missing')
})

await check('the manifest is a standalone bundle with load-bearing export targets', () => {
  assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.equal(manifest.main, undefined, 'the bundle must not declare a CJS main')
  assert.deepEqual(manifest.exports, {
    '.': './index.js',
    './client': './client.js',
    './package.json': './package.json',
    './locale/*.json': './locale/*.json',
    './icon': './icon.svg',
  })
  assert.equal(manifest.scripts?.verify, 'node verify.mjs')
  assert.equal(manifest.dependencies, undefined, 'the plugin must ship no dependencies')
  assert.equal(manifest.devDependencies, undefined, 'verify runs on the checkout')
})

await check('the manifest declares the sidebar client edge', () => {
  assert.equal(manifest.dsh?.client?.platform, 'web')
  assert.equal(manifest.dsh?.client?.immediately, true, 'the deliberate boot-timing flag must survive')
  assert.deepEqual(manifest.dsh?.client?.inject,
    ['@deepseek-ai/dsh-client-ui-sidebar', '@deepseek-ai/dsh-client-ui-settings'],
    'dsh.client.inject must name the sidebar slot package and the settings/configForms provider')
})

await check('the manifest and the export map both declare the package icon', () => {
  assert.equal(manifest.icon, './icon.svg')
  assert.equal(manifest.dsh?.icon, undefined, 'dsh.icon is not a manifest-schema field and must stay absent')
  assert.equal(manifest.exports?.['./icon'], './icon.svg')
  const icon = read('icon.svg')
  assert.match(icon, /^<svg[^>]*viewBox="/, 'icon.svg must stay an SVG with a viewBox')
  assert.ok(icon.includes('</svg>'), 'icon.svg is truncated')
})

await check('"files" lists the shipped contract exactly and every entry exists', () => {
  assert.deepEqual(manifest.files, SHIPPED_FILES)
  for (const entry of manifest.files) {
    if (entry.includes('*')) continue
    assert.ok(existsSync(join(here, entry)), `${entry} is listed but missing`)
  }
  assert.deepEqual(readdirSync(join(here, 'locale')).sort(), ['en.json', 'zh.json'])
  assert.deepEqual(readdirSync(join(here, 'docs')).sort(), ['DETAIL.md', 'DETAIL.zh.md'])
})

await check('the package directory holds exactly the shipped files plus package.json', () => {
  const expected = [...manifest.files.map(entry => entry.replace(/\/[^/]*\*[^/]*$/u, '')), 'package.json'].sort()
  assert.deepEqual(readdirSync(here).sort(), expected, 'an unlisted stray file would fail')
})

/* ══ 2. bundle patch ══════════════════════════════════════════════════════ */

const { yaml, gap } = loadYaml()

if (yaml === undefined) {
  skip('the bundle patch deep-parses to exactly one insert row', `js-yaml unavailable (${gap})`)
} else {
  await check('the bundle patch deep-parses to exactly one insert row', () => {
    const doc = yaml.load(patchText, { schema: yaml.DEFAULT_SCHEMA })
    assert.ok(Array.isArray(doc), 'the document must be a YAML sequence')
    assert.equal(doc.length, 1, 'exactly one top-level entry')
    const [entry] = doc
    assert.deepEqual(Object.keys(entry), ['insert'], 'the top-level entry only inserts')
    assert.equal(entry.insert.length, 1, 'exactly one inserted row')
    const [row] = entry.insert
    assert.deepEqual(Object.keys(row).sort(), ['id', 'name'], 'the row carries exactly id and name')
    assert.equal(row.id, 'global-tps')
    assert.equal(row.name, 'dsh-global-tps')
  })
}

await check('the bundle patch passes the strict text fallback and seeds nothing', () => {
  assert.match(patchText, /^- insert:$/m)
  assert.match(patchText, /^ {4}- id: global-tps$/m, 'the row id is indented exactly under insert')
  assert.match(patchText, /^ {6}name: 'dsh-global-tps'$/m, 'the row name is a property of that row')
  assert.equal((patchText.match(/- insert:/g) ?? []).length, 1, 'the patch must insert exactly one row')
  assert.equal((patchText.match(/- id:/g) ?? []).length, 1, 'the patch must declare exactly one row id')
  assert.doesNotMatch(patchText, /^\s+config:\s*$/m, 'the bundle owns no config and must seed none')
})

/* ══ 3. locale dictionaries ═══════════════════════════════════════════════ */

await check('both locale files carry non-empty display metadata', () => {
  for (const [language, locale] of [['en', localeEn], ['zh', localeZh]]) {
    assert.equal(typeof locale.meta?.title, 'string', `${language} has no meta.title`)
    assert.ok(locale.meta.title.length > 0, `${language} meta.title is empty`)
    assert.equal(typeof locale.meta?.description, 'string', `${language} has no meta.description`)
    assert.ok(locale.meta.description.length > 0, `${language} meta.description is empty`)
  }
  assert.equal(localeEn.meta.title, 'Global token speed')
  assert.equal(localeZh.meta.title, '全局 Token 速度')
  // The new setting has to be discoverable from the plugin card itself.
  assert.match(localeEn.meta.description, /Sidebar placement/u, 'the English metadata does not describe the setting')
  assert.match(localeZh.meta.description, /侧边栏位置/u, 'the Chinese metadata does not describe the setting')
  assert.match(localeEn.meta.description, /period toggles/u, 'the English metadata does not describe the period toggles')
  assert.match(localeZh.meta.description, /周期开关/u, 'the Chinese metadata does not describe the period toggles')
  assert.match(localeEn.meta.description, /once every 3 seconds/u, 'the English metadata does not state the 3 s poll')
  assert.match(localeZh.meta.description, /每 3 秒/u, 'the Chinese metadata does not state the 3 s poll')
})

await check('both locale files declare a detail document that exists and is link-free', () => {
  for (const [language, locale] of [['en', localeEn], ['zh', localeZh]]) {
    const detail = locale.meta?.detail
    assert.equal(typeof detail, 'string', `${language} has no meta.detail`)
    assert.ok(existsSync(join(here, detail)), `${language} names ${detail}, which does not exist`)
    assert.doesNotMatch(read(detail), /https?:\/\//, `${language} detail must stay link-free`)
  }
})

await check('the English and Chinese dictionaries are key-for-key identical', () => {
  const en = uiDictionary(localeEn)
  const zh = uiDictionary(localeZh)
  const expected = [
    'action.reset', 'action.save', 'action.saving',
    'cache', 'cacheShort', 'close', 'collapse',
    'config.description', 'config.heading', 'config.order.default', 'config.order.description',
    'config.order.inlineOnly', 'config.order.label', 'config.order.unit',
    'config.ownRow.default', 'config.ownRow.description',
    'config.ownRow.label',
    'config.period.d1.label', 'config.period.d30.label', 'config.period.d7.label',
    'config.period.default',
    'config.period.h1.label', 'config.period.h8.label',
    'config.period.m1.label', 'config.period.m10.label',
    'config.period.s10.label', 'config.period.s3.label',
    'config.period.y1.label',
    'config.periods.description', 'config.periods.heading',
    'error.invalidOrder', 'expand', 'input', 'inputShort',
    'output', 'outputShort', 'reading.one', 'reading.other',
    'status.loading', 'status.readOnly', 'status.refused', 'status.saved', 'status.unavailable',
    'title',
  ]
  assert.deepEqual(Object.keys(en).sort(), expected)
  assert.deepEqual(Object.keys(zh).sort(), expected, 'an en/zh key drifted')
  for (const key of Object.keys(en)) assert.ok(en[key].length > 0 && zh[key].length > 0, `blank copy for "${key}"`)
  assert.match(zh.title, /[\u4e00-\u9fff]/u, 'the Chinese dictionary is not translated')
  assert.equal(en['reading.one'].includes('{tps}'), true)
  assert.equal(en['reading.other'].includes('{sessions}'), true)
  assert.ok(en['config.order.description'].includes('0'), 'the order copy must name the cost-meter baseline')
  assert.ok(en['config.order.description'].includes('-10'), 'the order copy must name the default')
})

await check('the client dictionaries mirror the locale files exactly', () => {
  const harness = createClientHarness()
  const ctx = fakeClientContext()
  harness.plugin.apply(ctx)
  assert.equal(ctx.state.dictionaries.length, 2, 'apply() must register both languages')
  const plain = value => JSON.parse(JSON.stringify(value))
  for (const entry of ctx.state.dictionaries) {
    assert.equal(entry.ns, 'dsh-global-tps', 'the dictionary namespace is the package/loader id')
    const locale = entry.language === 'en' ? localeEn : localeZh
    assert.deepEqual(plain(entry.dictionary), uiDictionary(locale), `client.js ${entry.language} dictionary drifted`)
  }
})

/* ══ 4. host half ═════════════════════════════════════════════════════════ */

await check('the host half declares the row id, the services, and the schema resolver', () => {
  assert.equal(host.name, 'global-tps')
  assert.deepEqual([...host.inject].sort(), ['sessions', 'webServer'])
  assert.equal('default' in host, false, 'index.js must not have a default export')
  assert.equal(typeof host.apply, 'function')
  assert.equal('schemaLibrary' in host, true, 'the resolver result must be exported for the offline suite')
  assert.equal('Config' in host, true, 'the Host half must declare a real schemastery Config')
  assert.match(read('index.js'), /export const name = 'global-tps'/)
  assert.match(read('index.js'), /settings\.configure\(\{ auto: false \}, ctx\.fiber\)/u,
    'the guarded automatic-settings policy must stay on this row fiber')
})

if (host.Config === undefined || host.schemaLibrary === undefined) {
  skip('the real schemastery Config declares the placement and period-display fields',
    'the schema library did not resolve (set DSH_HARNESS_CHECKOUT to a DSH checkout)')
} else {
  await check('the real schemastery Config declares the placement and period-display fields', () => {
    assert.equal(typeof host.schemaLibrary.object, 'function', 'the resolved library is not schemastery')
    assert.deepEqual(Object.keys(host.Config.dict), ['ownRow', 'footerOrder', ...SHOW_KEYS],
      'the Config must declare ownRow, footerOrder, then the ten show* fields')

    const ownRow = host.Config.dict.ownRow
    const footerOrder = host.Config.dict.footerOrder
    assert.equal(ownRow.meta.volatile, true, 'ownRow must be volatile: a remount would reset the TPS rings')
    assert.equal(ownRow.meta.default, true, 'ownRow must default to on')
    assert.equal(footerOrder.meta.volatile, true, 'footerOrder must be volatile: a remount would reset the TPS rings')
    assert.equal(footerOrder.meta.default, -10, 'footerOrder must default to -10')
    assert.deepEqual(
      [footerOrder.meta.step, footerOrder.meta.min, footerOrder.meta.max],
      [1, -9999, 9999],
      'the footerOrder bounds drifted',
    )
    for (const key of SHOW_KEYS) {
      const field = host.Config.dict[key]
      assert.equal(field.meta.volatile, true, `${key} must be volatile: a remount would reset the TPS rings`)
      assert.equal(field.meta.default, true, `${key} must default to on`)
    }
    // Every field must resolve as a cosmokit volatile wrapper, not a plain
    // value: that is what the loader commits in place instead of remounting the row.
    const defaults = host.Config({})
    assert.equal(typeof defaults.ownRow?.get, 'function', 'ownRow did not resolve to a volatile wrapper')
    assert.equal(typeof defaults.footerOrder?.get, 'function', 'footerOrder did not resolve to a volatile wrapper')
    assert.equal(defaults.ownRow.get(), true)
    assert.equal(defaults.footerOrder.get(), -10)
    for (const key of SHOW_KEYS) {
      assert.equal(typeof defaults[key]?.get, 'function', `${key} did not resolve to a volatile wrapper`)
      assert.equal(defaults[key].get(), true, `${key} must ship visible`)
    }

    const valid = host.Config({ ownRow: false, footerOrder: 25, showS3: false, showY1: false })
    assert.equal(valid.ownRow.get(), false)
    assert.equal(valid.footerOrder.get(), 25)
    assert.equal(valid.showS3.get(), false)
    assert.equal(valid.showY1.get(), false)
    assert.equal(valid.showS10.get(), true)
    assert.equal(host.Config({ footerOrder: -9999 }).footerOrder.get(), -9999)
    assert.equal(host.Config({ footerOrder: 9999 }).footerOrder.get(), 9999)

    for (const bad of [1.5, -10000, 10000]) {
      assert.throws(() => host.Config({ footerOrder: bad }), `footerOrder accepted ${String(bad)}`)
    }
    assert.throws(() => host.Config({ ownRow: 'yes' }), 'ownRow accepted a non-boolean')
    for (const key of SHOW_KEYS) {
      assert.throws(() => host.Config({ [key]: 'yes' }), `${key} accepted a non-boolean`)
    }
  })
}

Date.now = () => clock
try {
  await check('apply() suppresses the automatic settings page on its own row fiber', () => {
    clock = BASE + 500
    const mount = mountHost()
    assert.deepEqual(mount.state.injected, [['settings']], 'the settings child injection drifted')
    assert.equal(mount.state.settingsPolicies.length, 1, 'settings.configure must run exactly once')
    assert.deepEqual(mount.state.settingsPolicies[0].policy, { auto: false })
    assert.equal(mount.state.settingsPolicies[0].fiber, mount.ctx.fiber,
      'the policy must target this row fiber, not the root')
  })

  await check('apply() registers exactly one exact anonymous state route', () => {
    clock = BASE + 500
    const mount = mountHost()
    assert.equal(mount.state.routes.length, 1)
    assert.equal(mount.route.kind, 'exact')
    assert.equal(mount.route.path, '/dsh-global-tps/state.json')
    assert.equal(mount.route.auth, 'anonymous')
    assert.equal(typeof mount.route.handler, 'function')
    assert.equal(typeof mount.waterfall, 'function')
    assert.deepEqual(mount.state.effects.map(effect => effect.label),
      ['dsh-global-tps: state route', 'dsh-global-tps: rate persistence'])
  })

  await check('the route disposer removes the registration', () => {
    clock = BASE + 500
    const mount = mountHost()
    mount.disposeRoute()
    assert.equal(mount.state.routes.length, 0, 'the route disposer must release the path')
  })

  await check('GET and HEAD answer 200 JSON and every other method answers 405', () => {
    clock = BASE + 500
    const mount = mountHost()
    const got = routeReply(mount, 'GET')
    assert.equal(got.status, 200)
    assert.equal(got.headers['content-type'], 'application/json; charset=utf-8')
    assert.equal(got.headers['cache-control'], 'no-store, max-age=0')
    assert.equal(got.headers['x-content-type-options'], 'nosniff')
    assert.equal(Number(got.headers['content-length']), Buffer.byteLength(got.body))
    const payload = JSON.parse(got.body)
    assert.deepEqual(Object.keys(payload).sort(),
      ['cacheRead', 'coverage', 'inflight', 'input', 'output', 'sessions', 'updatedAt'])
    for (const series of ['output', 'input', 'cacheRead']) {
      assert.deepEqual(Object.keys(payload[series]).sort(),
        ['d1', 'd30', 'd7', 'h1', 'h8', 'm1', 'm10', 's10', 's3', 'y1'])
      for (const value of Object.values(payload[series])) assert.equal(typeof value, 'number')
    }
    assert.equal(typeof payload.sessions, 'number', 'sessions must be a count, not a list')
    assert.equal(payload.sessions, 0)
    assert.equal(payload.inflight, 0)
    assert.equal(payload.updatedAt, clock)
    assert.deepEqual(Object.keys(payload.coverage).sort(), [
      'abortedWithoutUsage', 'observationStartedAt', 'persistence', 'restoredFromDisk',
      'savedAt', 'uptimeMs', 'usageStreams',
    ])
    assert.equal(payload.coverage.persistence, 'unavailable',
      'a context with no profile data directory disables persistence')
    assert.equal(payload.coverage.restoredFromDisk, false)
    assert.equal(payload.coverage.savedAt, null)
    assert.equal(payload.coverage.observationStartedAt, BASE)

    const head = routeReply(mount, 'HEAD')
    assert.equal(head.status, 200)
    assert.equal(head.body, undefined, 'HEAD must not carry a body')
    assert.equal(head.headers['content-length'], got.headers['content-length'])

    const refused = routeReply(mount, 'POST')
    assert.equal(refused.status, 405)
    assert.equal(refused.headers.allow, 'GET, HEAD')
    assert.equal(refused.headers['content-type'], 'text/plain; charset=utf-8')
    assert.equal(refused.body, 'method not allowed')
  })

  await check('a young Host divides by uptime and reports its whole history', async () => {
    clock = BASE + 500
    const mount = mountHost()
    assert.deepEqual(mount.snapshot().output, {
      s3: 0, s10: 0, m1: 0, m10: 0, h1: 0, h8: 0, d1: 0, d7: 0, d30: 0, y1: 0,
    })
    assert.equal(mount.snapshot().coverage.uptimeMs, 500)
    await feed(mount, [{ type: 'text-delta', text: 'abcd' }])
    const payload = mount.snapshot()
    // One token over 0.5 s of uptime: every window divides by 0.5, not by its width.
    assert.deepEqual(payload.output, {
      s3: 2, s10: 2, m1: 2, m10: 2, h1: 2, h8: 2, d1: 2, d7: 2, d30: 2, y1: 2,
    })
    assert.equal(payload.coverage.uptimeMs, 500)
  })

  await check('output is estimated live and rescaled to exact usage at settlement', async () => {
    clock = BASE + 10_000
    const mount = mountHost()
    await feed(mount, [
      { type: 'text-delta', text: 'abcdefgh' },
      { type: 'usage', usage: { outputTokens: 10, inputTokens: 7, cacheReadTokens: 3 } },
    ])
    const payload = mount.snapshot()
    assert.deepEqual(payload.output, {
      s3: 3.33, s10: 1, m1: 1, m10: 1, h1: 1, h8: 1, d1: 1, d7: 1, d30: 1, y1: 1,
    })
    assert.deepEqual(payload.input, {
      s3: 2.33, s10: 0.7, m1: 0.7, m10: 0.7, h1: 0.7, h8: 0.7, d1: 0.7, d7: 0.7, d30: 0.7, y1: 0.7,
    })
    assert.deepEqual(payload.cacheRead, {
      s3: 1, s10: 0.3, m1: 0.3, m10: 0.3, h1: 0.3, h8: 0.3, d1: 0.3, d7: 0.3, d30: 0.3, y1: 0.3,
    })
    assert.equal(payload.coverage.usageStreams, 1)
    assert.equal(payload.coverage.abortedWithoutUsage, 0)
    assert.equal(payload.inflight, 0)
  })

  await check('all three output delta types shape the curve; other chunks do not', async () => {
    clock = BASE + 20_000
    const mount = mountHost()
    const chunks = [
      { type: 'text-delta', text: 'abcd' },
      { type: 'reasoning-delta', text: 'abcdefgh' },
      { type: 'tool-call-delta', index: 0, id: 'c1', name: 'not-counted', argumentsDelta: 'abcdefghijkl' },
      { type: 'tool-call-delta', index: 0, id: 'c1', name: 'also-not-counted', argumentsDelta: '' },
      { type: 'text-delta', text: 42 },
      { type: 'block-start', index: 1, blockType: 'text' },
    ]
    const seen = await feed(mount, chunks)
    assert.deepEqual(seen, chunks, 'the wrapper must re-emit chunks unmodified')
    const payload = mount.snapshot()
    // 1 + 2 + 3 tokens over the 3 s window.
    assert.deepEqual(payload.output, {
      s3: 2, s10: 0.6, m1: 0.3, m10: 0.3, h1: 0.3, h8: 0.3, d1: 0.3, d7: 0.3, d30: 0.3, y1: 0.3,
    })
    assert.equal(payload.coverage.usageStreams, 0)
    assert.equal(payload.coverage.abortedWithoutUsage, 1, 'an ended stream without usage is counted')
  })

  await check('usage without output deltas books the exact count at the current slot', async () => {
    clock = BASE + 30_000
    const mount = mountHost()
    await feed(mount, [{ type: 'usage', usage: { outputTokens: 9, inputTokens: 0, cacheReadTokens: 0 } }])
    const payload = mount.snapshot()
    assert.deepEqual(payload.output, {
      s3: 3, s10: 0.9, m1: 0.3, m10: 0.3, h1: 0.3, h8: 0.3, d1: 0.3, d7: 0.3, d30: 0.3, y1: 0.3,
    })
    assert.equal(payload.coverage.usageStreams, 1)
  })

  await check('output deltas after a usage chunk are ignored, not double-counted', async () => {
    clock = BASE + 60_000
    const mount = mountHost()
    await feed(mount, [
      { type: 'text-delta', text: 'abcd' },
      { type: 'usage', usage: { outputTokens: 10 } },
      // Late chunks after settlement belong to no counted output; counting
      // these three 100-token shapes would inflate the exact 10-token total.
      { type: 'text-delta', text: 'x'.repeat(400) },
      { type: 'reasoning-delta', text: 'x'.repeat(400) },
      { type: 'tool-call-delta', argumentsDelta: 'x'.repeat(400) },
    ])
    const payload = mount.snapshot()
    assert.deepEqual(payload.output, {
      s3: 3.33, s10: 1, m1: 0.17, m10: 0.17, h1: 0.17, h8: 0.17, d1: 0.17, d7: 0.17, d30: 0.17, y1: 0.17,
    })
    assert.equal(payload.coverage.usageStreams, 1)
    assert.equal(payload.coverage.abortedWithoutUsage, 0)
  })

  await check('input and cacheRead are booked at dispatch, and the fine ring drops expired lumps', async () => {
    clock = BASE + 40_000
    const mount = mountHost()
    const gate = deferred()
    const source = async function* source() {
      await gate.promise
      yield { type: 'usage', usage: { outputTokens: 0, inputTokens: 30, cacheReadTokens: 12 } }
    }
    const iterator = mount.waterfall({}, () => source())[Symbol.asyncIterator]()
    const pending = iterator.next()
    // The stream was dispatched at 40 s; its usage settles four seconds later.
    clock = BASE + 44_000
    gate.resolve()
    await pending
    assert.equal((await iterator.next()).done, true)
    const payload = mount.snapshot()
    assert.deepEqual(payload.output, {
      s3: 0, s10: 0, m1: 0, m10: 0, h1: 0, h8: 0, d1: 0, d7: 0, d30: 0, y1: 0,
    })
    // The prompt lump is attributed to dispatch (40 s), not settlement (44 s):
    // the 3 s window has dropped it, while the 10 s window and longer keep it.
    assert.equal(payload.input.s3, 0)
    assert.equal(payload.input.s10, 3, 'the 10 s fine span includes the dispatch lump')
    assert.equal(payload.input.m1, 0.68)
    assert.equal(payload.input.m10, 0.68)
    assert.equal(payload.input.h1, 0.68)
    assert.equal(payload.input.h8, 0.68)
    assert.equal(payload.input.d1, 0.68, 'the minute ring also books input at dispatch')
    assert.equal(payload.input.d7, 0.68)
    assert.equal(payload.input.d30, 0.68)
    assert.equal(payload.input.y1, 0.68)
    assert.equal(payload.cacheRead.s3, 0)
    assert.equal(payload.cacheRead.s10, 1.2)
    assert.equal(payload.cacheRead.m1, 0.27)
    assert.equal(payload.cacheRead.m10, 0.27)
    assert.equal(payload.cacheRead.h1, 0.27)
    assert.equal(payload.cacheRead.h8, 0.27)
    assert.equal(payload.cacheRead.d1, 0.27)
    assert.equal(payload.cacheRead.d7, 0.27)
    assert.equal(payload.cacheRead.d30, 0.27)
    assert.equal(payload.cacheRead.y1, 0.27)
    assert.equal(payload.coverage.usageStreams, 1)
  })

  await check('the ten windows read separate ring spans over two hours of uptime', async () => {
    // A fractional second proves the coarse windows include the current partial
    // second instead of starting at the last completed boundary.
    clock = BASE + 7_200_450
    const mount = mountHost()
    await feed(mount, [{ type: 'text-delta', text: 'x'.repeat(400) }])
    clock = BASE + 7_080_450
    await feed(mount, [{ type: 'text-delta', text: 'x'.repeat(400) }])
    clock = BASE + 7_200_450
    const payload = mount.snapshot()
    // 100 tokens now and 100 tokens two minutes ago.
    // The 3 s and 10 s windows see only the newest 100 tokens; the 1 min and
    // 10 min second ring and the longer rings see both events.
    assert.deepEqual(payload.output, {
      s3: 33.33, s10: 10, m1: 1.67, m10: 0.33, h1: 0.06, h8: 0.03,
      d1: 0.03, d7: 0.03, d30: 0.03, y1: 0.03,
    })
    assert.equal(payload.coverage.uptimeMs, 7_200_450)
  })

  await check('windows age out independently as the clock advances', async () => {
    clock = BASE + 100_000
    const mount = mountHost()
    await feed(mount, [{ type: 'text-delta', text: 'x'.repeat(400) }])
    assert.deepEqual(mount.snapshot().output, {
      s3: 33.33, s10: 10, m1: 1.67, m10: 1, h1: 1, h8: 1, d1: 1, d7: 1, d30: 1, y1: 1,
    })
    clock = BASE + 104_000
    assert.deepEqual(mount.snapshot().output, {
      s3: 0, s10: 10, m1: 1.67, m10: 0.96, h1: 0.96, h8: 0.96, d1: 0.96, d7: 0.96, d30: 0.96, y1: 0.96,
    })
    clock = BASE + 161_000
    assert.deepEqual(mount.snapshot().output, {
      s3: 0, s10: 0, m1: 0, m10: 0.62, h1: 0.62, h8: 0.62, d1: 0.62, d7: 0.62, d30: 0.62, y1: 0.62,
    })
  })

  await check('d1 and d7 divide by their own min(window, uptime) denominators', async () => {
    // Two days of uptime: the minute ring's single 3600-token lump is divided by
    // 86400 for d1 but by the full 172800 s uptime for d7.
    clock = BASE + 2 * 86_400_000
    const mount = mountHost()
    await feed(mount, [{ type: 'usage', usage: { outputTokens: 3_600 } }])
    let payload = mount.snapshot()
    assert.equal(payload.output.d1, 0.04, '3600 tokens / min(86400, 172800)')
    assert.equal(payload.output.d7, 0.02, '3600 tokens / min(604800, 172800)')

    // Four days: the data is still inside the 7-day window but outside the day.
    clock = BASE + 4 * 86_400_000
    payload = mount.snapshot()
    assert.equal(payload.output.d1, 0, 'a day-old lump must leave d1')
    assert.equal(payload.output.d7, 0.01, 'the same lump is 3600 / 345600 for d7')

    // Nine days: the lump has left the 7-day ring as well.
    clock = BASE + 9 * 86_400_000
    payload = mount.snapshot()
    assert.equal(payload.output.d7, 0, 'a nine-day-old lump must leave d7')
  })

  await check('the minute window includes the current partial minute', async () => {
    // 90 s of uptime is one full minute plus 30 s of the second; a completed-
    // minute-only sweep would report zero.
    clock = BASE + 90_000
    const mount = mountHost()
    await feed(mount, [{ type: 'usage', usage: { outputTokens: 90 } }])
    const payload = mount.snapshot()
    assert.equal(payload.output.d1, 1, 'the partial current minute must be included')
    assert.equal(payload.output.d7, 1)
  })

  await check('output settlement rescales every touched minute slot on the minute ring', async () => {
    clock = BASE + 200_000
    const mount = mountHost()
    // Two 10-token shaped estimates in two different minute slots, then an exact
    // 300-token usage: the minute ring must rescale both slots (300 total).
    const source = async function* source() {
      yield { type: 'text-delta', text: 'x'.repeat(40) }
      clock = BASE + 260_000
      yield { type: 'text-delta', text: 'x'.repeat(40) }
      yield { type: 'usage', usage: { outputTokens: 300 } }
    }
    await feed(mount, source())
    // 300 s of uptime: an unrescaled 20-token shape would read 0.07.
    clock = BASE + 300_000
    const payload = mount.snapshot()
    assert.equal(payload.output.d1, 1, 'the touched minute slots must sum to exactly outputTokens')
    assert.equal(payload.output.d7, 1)
  })

  await check('input and cacheRead fall back to the current slot past their ring spans', async () => {
    // Dispatch at day 8 and settle at day 16: every ring that was live at day 8
    // has revolved, so the lumps land on the current slot in each wider ring,
    // where d1/d7 (and m1/h1) still see them.
    clock = BASE + 8 * 86_400_000
    const mount = mountHost()
    const source = async function* source() {
      yield { type: 'text-delta', text: 'abcd' }
      clock = BASE + 16 * 86_400_000
      yield { type: 'usage', usage: { outputTokens: 1, inputTokens: 604_800, cacheReadTokens: 1_209_600 } }
    }
    await feed(mount, source())
    const payload = mount.snapshot()
    assert.equal(payload.input.d1, 7, '604800 tokens / min(86400, 16 d)')
    assert.equal(payload.input.d7, 1, '604800 tokens / min(604800, 16 d)')
    assert.equal(payload.input.m1, 10_080, 'the second ring also falls back to now')
    assert.equal(payload.input.h1, 168)
    assert.equal(payload.cacheRead.d1, 14)
    assert.equal(payload.cacheRead.d7, 2)
  })

  await check('the data directory resolves from the env override, then the profile context', () => {
    const ctx = { get: () => ({ dir: '/profiles/web' }) }
    assert.equal(host.resolveDataDirectory(ctx, { DSH_GLOBAL_TPS_DATA_DIR: '/override' }), '/override')
    assert.equal(host.resolveDataDirectory(ctx, {}), join('/profiles/web', 'data', 'dsh-global-tps'))
    assert.equal(host.resolveDataDirectory({ get: () => undefined }, {}), undefined)
  })

  await check('the rate history round-trips through gzip and flushes only when dirty', async () => {
    const dir = makeDataDir()
    const paths = ratePaths(dir)
    const timers = captureFlushTimers()
    process.env.DSH_GLOBAL_TPS_DATA_DIR = dir
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
    let mount
    try {
      clock = BASE + 10_000
      mount = mountHost()
      const initial = mount.snapshot()
      assert.equal(initial.coverage.persistence, 'ok')
      assert.equal(initial.coverage.restoredFromDisk, false)
      assert.equal(initial.coverage.savedAt, null)
      assert.equal(timers.timers.length, 1, 'persistence must arm exactly one flush timer')
      assert.equal(timers.timers[0].ms, 60_000, 'the flush cadence drifted')

      // A clean history performs no I/O at all.
      timers.timers[0].fn()
      await pause(30)
      assert.equal(existsSync(paths.main), false, 'a clean history must not create the file')

      await feed(mount, [
        { type: 'text-delta', text: 'abcdefgh' },
        { type: 'usage', usage: { outputTokens: 10, inputTokens: 7, cacheReadTokens: 3 } },
      ])
      timers.timers[0].fn()
      await pause(60)
      assert.equal(existsSync(paths.main), true, 'a dirty history must flush')
      const firstFine = Math.floor((BASE + 10_000) / 125)
      const firstSec = Math.floor((BASE + 10_000) / 1_000)
      const firstMin = Math.floor((BASE + 10_000) / MINUTE_MS)
      const firstTenMin = Math.floor((BASE + 10_000) / 600_000)
      const firstSixHour = Math.floor((BASE + 10_000) / 21_600_000)
      const first = readRateFile(paths.main)
      assert.deepEqual(Object.keys(first), ['v', 'savedAt', 'observationStartedAt', 'rings'])
      assert.deepEqual(Object.keys(first.rings), ['fine', 'seconds', 'minutes', 'tenMinutes', 'sixHours'])
      assert.equal(first.v, 2)
      assert.equal(first.savedAt, BASE + 10_000)
      assert.equal(first.observationStartedAt, BASE)
      assert.deepEqual(first.rings.fine, [[firstFine, 10, 7, 3]])
      assert.deepEqual(first.rings.seconds, [[firstSec, 10, 7, 3]])
      assert.deepEqual(first.rings.minutes, [[firstMin, 10, 7, 3]])
      assert.deepEqual(first.rings.tenMinutes, [[firstTenMin, 10, 7, 3]])
      assert.deepEqual(first.rings.sixHours, [[firstSixHour, 10, 7, 3]])
      assert.equal(statSync(paths.main).mode & 0o777, 0o600, 'the rate file must be 0600')
      assert.equal(statSync(dir).mode & 0o777, 0o700, 'the data directory must be 0700')

      // Advancing time without new buckets must not rewrite (savedAt stays put).
      clock = BASE + 70_000
      timers.timers[0].fn()
      await pause(30)
      assert.equal(readRateFile(paths.main).savedAt, BASE + 10_000, 'a clean tick must not save')

      // A new bucket marks it dirty again.
      await feed(mount, [{ type: 'usage', usage: { outputTokens: 4 } }])
      timers.timers[0].fn()
      await pause(60)
      const secondFine = Math.floor((BASE + 70_000) / 125)
      const secondSec = Math.floor((BASE + 70_000) / 1_000)
      const secondMin = Math.floor((BASE + 70_000) / MINUTE_MS)
      const second = readRateFile(paths.main)
      assert.equal(second.savedAt, BASE + 70_000)
      // The fine ring spans only 10 s, so the first bucket has already aged out
      // at 70 s while the longer rings still retain it.
      assert.deepEqual(second.rings.fine, [[secondFine, 4, 0, 0]])
      assert.deepEqual(second.rings.seconds, [[firstSec, 10, 7, 3], [secondSec, 4, 0, 0]])
      assert.deepEqual(second.rings.minutes, [[firstMin, 10, 7, 3], [secondMin, 4, 0, 0]])
      assert.deepEqual(second.rings.tenMinutes, [[firstTenMin, 14, 7, 3]])
      assert.deepEqual(second.rings.sixHours, [[firstSixHour, 14, 7, 3]])

      // Dispose writes synchronously, without waiting for the timer.
      await feed(mount, [{ type: 'text-delta', text: 'abcd' }])
      mount.dispose()
      assert.equal(timers.timers[0].cleared, true, 'dispose must clear the flush timer')
      const final = readRateFile(paths.main)
      assert.deepEqual(final.rings.fine.at(-1), [secondFine, 5, 0, 0], 'the estimate must flush on dispose')
      assert.deepEqual(final.rings.seconds.at(-1), [secondSec, 5, 0, 0])
      assert.deepEqual(final.rings.minutes.at(-1), [secondMin, 5, 0, 0])
      assert.deepEqual(final.rings.tenMinutes.at(-1), [firstTenMin, 15, 7, 3])
      assert.deepEqual(final.rings.sixHours.at(-1), [firstSixHour, 15, 7, 3])
    } finally {
      timers.restore()
      delete process.env.DSH_GLOBAL_TPS_DATA_DIR
      if (mount !== undefined) mount.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  await check('a restart restores the long windows and counts downtime in the denominators', async () => {
    const dir = makeDataDir()
    process.env.DSH_GLOBAL_TPS_DATA_DIR = dir
    let firstMount
    let secondMount
    try {
      clock = BASE + 10_000
      firstMount = mountHost()
      await feed(firstMount, [{ type: 'usage', usage: { outputTokens: 10, inputTokens: 7, cacheReadTokens: 3 } }])
      firstMount.dispose()

      clock = BASE + 130_000
      const restarted = await import('./index.js?restart=1')
      secondMount = mountHost({ plugin: restarted })
      const restored = secondMount.snapshot()
      assert.equal(restored.coverage.restoredFromDisk, true)
      assert.equal(restored.coverage.observationStartedAt, BASE, 'restore must keep the earlier start')
      assert.equal(restored.coverage.uptimeMs, 130_000, 'downtime belongs to the observation age')
      assert.equal(restored.coverage.savedAt, BASE + 10_000)
      // 10 tokens over 130 s of observation: the old bucket is outside the
      // 10 s fine span and the 1-minute window, but inside every longer one.
      assert.equal(restored.output.s3, 0, 'the old fine bucket is outside the 10 s span')
      assert.equal(restored.output.s10, 0)
      assert.equal(restored.output.m1, 0)
      assert.equal(restored.output.m10, 0.08)
      assert.equal(restored.output.h1, 0.08)
      assert.equal(restored.output.d1, 0.08)
      assert.equal(restored.output.d7, 0.08)
      assert.equal(restored.input.d1, 0.05)
      assert.equal(restored.cacheRead.d1, 0.02)

      // A fresh delta divides the 3 s rate by 3 s of observation, not by zero.
      await feed(secondMount, [{ type: 'text-delta', text: 'abcd' }])
      const live = secondMount.snapshot()
      assert.equal(live.output.s3, 0.33)
      assert.equal(live.output.m1, 0.02, 'only the new second slot is in the 1-minute window')
      assert.equal(live.output.m10, 0.08)
    } finally {
      delete process.env.DSH_GLOBAL_TPS_DATA_DIR
      if (firstMount !== undefined) firstMount.dispose()
      if (secondMount !== undefined) secondMount.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  await check('a restart restores the fine 10 s ring as well as every longer ring', async () => {
    const dir = makeDataDir()
    process.env.DSH_GLOBAL_TPS_DATA_DIR = dir
    let firstMount
    let secondMount
    try {
      clock = BASE + 10_000
      firstMount = mountHost()
      await feed(firstMount, [{ type: 'usage', usage: { outputTokens: 10, inputTokens: 7, cacheReadTokens: 3 } }])
      firstMount.dispose()

      // Restart half a second later: the old 125 ms bucket is still inside the
      // 10 s fine ring, so s3 and s10 must both come back from disk.
      clock = BASE + 10_500
      const restarted = await import('./index.js?restart-fine=1')
      secondMount = mountHost({ plugin: restarted })
      const restored = secondMount.snapshot()
      assert.equal(restored.coverage.restoredFromDisk, true)
      assert.equal(restored.coverage.observationStartedAt, BASE)
      assert.equal(restored.output.s3, 3.33, 'the fine ring must be persisted and restored')
      assert.equal(restored.output.s10, 1)
      assert.equal(restored.output.m1, 0.95)
      assert.equal(restored.output.h1, 0.95)
      assert.equal(restored.output.d1, 0.95)
      assert.equal(restored.output.d30, 0.95)
      assert.equal(restored.output.y1, 0.95)
      assert.equal(restored.input.s3, 2.33)
      assert.equal(restored.cacheRead.s3, 1)
    } finally {
      delete process.env.DSH_GLOBAL_TPS_DATA_DIR
      if (firstMount !== undefined) firstMount.dispose()
      if (secondMount !== undefined) secondMount.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  await check('a corrupt main file falls back to the backup, and both corrupt boots empty', async () => {
    const dir = makeDataDir()
    const paths = ratePaths(dir)
    process.env.DSH_GLOBAL_TPS_DATA_DIR = dir
    try {
      // Two generations: the backup then holds the first one only.
      clock = BASE + 10_000
      let mount = mountHost()
      await feed(mount, [{ type: 'usage', usage: { outputTokens: 10 } }])
      mount.dispose()
      clock = BASE + 20_000
      mount = mountHost()
      await feed(mount, [{ type: 'usage', usage: { outputTokens: 20 } }])
      mount.dispose()
      assert.equal(existsSync(paths.backup), true)

      writeFileSync(paths.main, Buffer.from('not a gzip envelope'))
      clock = BASE + 30_000
      mount = mountHost()
      const fromBackup = mount.snapshot()
      assert.equal(fromBackup.coverage.restoredFromDisk, true)
      assert.equal(fromBackup.output.h1, 0.33, 'the backup holds only the first 10 tokens')
      assert.equal(fromBackup.output.m1, 0.33, 'a young observation divides every window by its age')

      // The next save must not copy the still-corrupt main over the good
      // backup before the replacement lands.
      await feed(mount, [{ type: 'usage', usage: { outputTokens: 5 } }])
      mount.dispose()
      const keptBackup = readRateFile(paths.backup)
      const firstSec = Math.floor((BASE + 10_000) / 1_000)
      assert.equal(keptBackup.savedAt, BASE + 10_000, 'the good backup generation must survive the save')
      assert.deepEqual(keptBackup.rings.seconds, [[firstSec, 10, 0, 0]],
        'a corrupt main must not overwrite the recovery copy')
      assert.equal(readRateFile(paths.main).savedAt, BASE + 30_000, 'the new main must still be written')

      writeFileSync(paths.main, Buffer.from('corrupt again'))
      writeFileSync(paths.backup, Buffer.from('also corrupt'))
      clock = BASE + 40_000
      mount = mountHost()
      const empty = mount.snapshot()
      assert.equal(empty.coverage.restoredFromDisk, false, 'corrupt files must boot empty')
      assert.deepEqual(empty.output, {
        s3: 0, s10: 0, m1: 0, m10: 0, h1: 0, h8: 0, d1: 0, d7: 0, d30: 0, y1: 0,
      })
      assert.equal(empty.coverage.persistence, 'ok', 'a corrupt file must still be overwritten later')
      mount.dispose()
    } finally {
      delete process.env.DSH_GLOBAL_TPS_DATA_DIR
      rmSync(dir, { recursive: true, force: true })
    }
  })

  await check('v1 history migrates onto the new rings, dropping future and expired buckets', async () => {
    const dir = makeDataDir()
    const paths = ratePaths(dir)
    process.env.DSH_GLOBAL_TPS_DATA_DIR = dir
    try {
      clock = BASE + 8 * 86_400_000
      const nowSec = Math.floor(clock / 1_000)
      const nowMin = Math.floor(clock / MINUTE_MS)
      const payload = {
        v: 1,
        savedAt: clock,
        observationStartedAt: BASE,
        seconds: [
          [nowSec - 10, 100, 0, 0],
          [nowSec + 10, 999, 0, 0],
          [nowSec - 3_605, 50, 0, 0],
        ],
        minutes: [
          [nowMin - 10, 1_000_000, 0, 0],
          [nowMin + 10, 999_000, 0, 0],
          [nowMin - 10_085, 50_000, 0, 0],
        ],
      }
      writeFileSync(paths.main, gzipSync(Buffer.from(JSON.stringify(payload))))
      const mount = mountHost()
      const restored = mount.snapshot()
      assert.equal(restored.coverage.restoredFromDisk, true)
      assert.equal(restored.output.s3, 0, 'v1 never persisted the fine ring')
      assert.equal(restored.output.s10, 0)
      assert.equal(restored.output.m1, 1.67, 'the old 1 s ring maps to the new second ring')
      assert.equal(restored.output.m10, 0.17)
      assert.equal(restored.output.h1, 277.78, 'the old 1 min ring maps to the new minute ring')
      assert.equal(restored.output.h8, 34.72)
      assert.equal(restored.output.d1, 11.57, 'only the recent minute bucket survives')
      assert.equal(restored.output.d7, 1.65)
      assert.equal(restored.output.d30, 1.52,
        'old minute buckets inside 30 days seed the six-hour ring; the future one is dropped')
      assert.equal(restored.output.y1, 1.52)

      // A save writes v2 and prunes as well: none of the dropped slots may reappear.
      await feed(mount, [{ type: 'usage', usage: { outputTokens: 5 } }])
      mount.dispose()
      const saved = readRateFile(paths.main)
      assert.equal(saved.v, 2)
      const retention = [
        ['fine', 125, 80], ['seconds', 1_000, 600], ['minutes', MINUTE_MS, 480],
        ['tenMinutes', 600_000, 1_008], ['sixHours', 21_600_000, 1_460],
      ]
      for (const [key, width, slots] of retention) {
        const nowSlot = Math.floor(clock / width)
        for (const [slot] of saved.rings[key]) {
          assert.ok(slot <= nowSlot && nowSlot - slot < slots,
            `${key} slot ${slot} is outside retention`)
        }
      }
      assert.equal(saved.observationStartedAt, BASE)
    } finally {
      delete process.env.DSH_GLOBAL_TPS_DATA_DIR
      rmSync(dir, { recursive: true, force: true })
    }
  })

  await check('v2 load and save drop future and expired buckets in every ring', async () => {
    const dir = makeDataDir()
    const paths = ratePaths(dir)
    process.env.DSH_GLOBAL_TPS_DATA_DIR = dir
    try {
      clock = BASE + 8 * 86_400_000
      const widthOf = {
        fine: 125, seconds: 1_000, minutes: MINUTE_MS, tenMinutes: 600_000, sixHours: 21_600_000,
      }
      const slot = key => Math.floor(clock / widthOf[key])
      const payload = {
        v: 2,
        savedAt: clock,
        observationStartedAt: BASE,
        rings: {
          fine: [
            [slot('fine') - 4, 100, 0, 0],
            [slot('fine') + 10, 999_000, 0, 0],
            [slot('fine') - 100, 50_000, 0, 0],
          ],
          seconds: [
            [slot('seconds') - 10, 200, 0, 0],
            [slot('seconds') + 10, 999_000, 0, 0],
            [slot('seconds') - 605, 50_000, 0, 0],
          ],
          minutes: [
            [slot('minutes') - 10, 300, 0, 0],
            [slot('minutes') + 10, 999_000, 0, 0],
            [slot('minutes') - 485, 50_000, 0, 0],
          ],
          tenMinutes: [
            [slot('tenMinutes') - 10, 8_640_000, 0, 0],
            [slot('tenMinutes') + 10, 999_000, 0, 0],
            [slot('tenMinutes') - 1_010, 50_000, 0, 0],
          ],
          sixHours: [
            [slot('sixHours') - 10, 500_000_000, 0, 0],
            [slot('sixHours') + 10, 999_000, 0, 0],
            [slot('sixHours') - 1_465, 50_000, 0, 0],
          ],
        },
      }
      writeFileSync(paths.main, gzipSync(Buffer.from(JSON.stringify(payload))))
      const mount = mountHost()
      const restored = mount.snapshot()
      assert.equal(restored.coverage.restoredFromDisk, true)
      assert.equal(restored.output.s3, 33.33, 'the fine ring keeps a 3 s bucket and drops the rest')
      assert.equal(restored.output.s10, 10)
      assert.equal(restored.output.m1, 3.33)
      assert.equal(restored.output.m10, 0.33)
      assert.equal(restored.output.h1, 0.08)
      assert.equal(restored.output.h8, 0.01)
      assert.equal(restored.output.d1, 100)
      assert.equal(restored.output.d7, 14.29)
      assert.equal(restored.output.d30, 723.38)
      assert.equal(restored.output.y1, 723.38)

      await feed(mount, [{ type: 'usage', usage: { outputTokens: 5 } }])
      mount.dispose()
      const saved = readRateFile(paths.main)
      assert.equal(saved.v, 2)
      const maxSlots = {
        fine: 80, seconds: 600, minutes: 480, tenMinutes: 1_008, sixHours: 1_460,
      }
      for (const [key, width] of Object.entries(widthOf)) {
        const nowSlot = Math.floor(clock / width)
        for (const [entrySlot] of saved.rings[key]) {
          assert.ok(entrySlot <= nowSlot && nowSlot - entrySlot < maxSlots[key],
            `${key} slot ${entrySlot} is outside retention`)
        }
        assert.ok(saved.rings[key].length >= 1, `${key} lost its data`)
      }
    } finally {
      delete process.env.DSH_GLOBAL_TPS_DATA_DIR
      rmSync(dir, { recursive: true, force: true })
    }
  })

  await check('a missing or unwritable data directory degrades without failing boot', async () => {
    clock = BASE + 2_000
    const mount = mountHost()
    const payload = mount.snapshot()
    assert.equal(payload.coverage.persistence, 'unavailable')
    await feed(mount, [{ type: 'usage', usage: { outputTokens: 1 } }])
    assert.equal(mount.snapshot().output.d1, 0.5, 'rates must still work in memory')
    mount.dispose()

    const dir = makeDataDir()
    const blocker = join(dir, 'file')
    writeFileSync(blocker, 'x')
    process.env.DSH_GLOBAL_TPS_DATA_DIR = join(blocker, 'nested')
    let broken
    try {
      clock = BASE + 1_000
      broken = mountHost()
      const state = broken.snapshot()
      assert.equal(state.coverage.persistence, 'error')
      assert.equal(typeof state.coverage.persistenceError, 'string')
      broken.dispose()
    } finally {
      delete process.env.DSH_GLOBAL_TPS_DATA_DIR
      if (broken !== undefined) broken.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  await check('inflight, live Sessions, and abandonment coverage move together', async () => {
    clock = BASE + 200_000
    const mount = mountHost({ sessions: [{ id: 'a' }, { id: 'b' }] })
    mount.emit('session/created', { id: 'c' })
    mount.emit('session/disposed', { id: 'a' })
    const gate = deferred()
    const source = async function* source() {
      yield { type: 'text-delta', text: 'abcd' }
      await gate.promise
      yield { type: 'reasoning-delta', text: 'done' }
    }
    const iterator = mount.waterfall({}, () => source())[Symbol.asyncIterator]()
    await iterator.next()
    const during = mount.snapshot()
    assert.equal(during.inflight, 1)
    assert.equal(during.sessions, 2)
    await iterator.return()
    const afterAbort = mount.snapshot()
    assert.equal(afterAbort.inflight, 0)
    assert.equal(afterAbort.coverage.abortedWithoutUsage, 1)

    await feed(mount, [{ type: 'usage', usage: { outputTokens: 1 } }])
    const afterUsage = mount.snapshot()
    assert.equal(afterUsage.coverage.usageStreams, 1)
    assert.equal(afterUsage.coverage.abortedWithoutUsage, 1)
    assert.equal(afterUsage.sessions, 2)
    assert.equal(afterUsage.coverage.uptimeMs, 200_000)

    // Creating the wrapper without ever pulling it is not an abandoned stream.
    mount.waterfall({}, () => streamOf([{ type: 'text-delta', text: 'abcd' }]))
    const afterIdle = mount.snapshot()
    assert.equal(afterIdle.inflight, 0)
    assert.equal(afterIdle.coverage.abortedWithoutUsage, 1)
    assert.equal(afterIdle.coverage.usageStreams, 1)
  })
} finally {
  Date.now = realDateNow
}

/* ══ 5. client module identity ════════════════════════════════════════════ */

await check('the client module id is the exact package name', () => {
  const textual = /__ModuleLoader__\.load\(\{\s*id:\s*'([^']+)'/.exec(clientSource)
  assert.ok(textual !== null, 'client.js does not call window.__ModuleLoader__.load({ id: ... })')
  assert.equal(textual[1], manifest.name, 'the client module id drifted from the package name')
})

await check('the client artifact requests only react and imports no Harness package', () => {
  const requires = [...clientSource.matchAll(/require\(\s*'([^']+)'\s*\)/g)].map(match => match[1])
  assert.deepEqual([...new Set(requires)], ['react'], `client.js require() calls drifted: ${JSON.stringify(requires)}`)
  assert.equal(/@deepseek-ai\//.test(clientSource), false, 'client.js references a package the module table would refuse')
})

await check('the client plugin declares the placement services, the footer entry, and the keyed cell', () => {
  const harness = createClientHarness()
  assert.equal(harness.plugin.name, manifest.name)
  assert.deepEqual([...harness.plugin.inject].sort(), ['configForms', 'locale', 'slots'],
    'the runtime inject list drifted')
  assert.equal(/conversation\.composer\.dock/.test(clientSource), false, 'the composer dock must be gone')
  assert.equal(/dgt-pill/.test(clientSource), false, 'the composer pill must be gone')
  assert.equal(/plugins\.bundle\.config/.test(clientSource), true, 'the placement cell must stay registered')
  assert.equal(/settings\.section/.test(clientSource), false, 'this bundle must not register a Settings section')

  const ctx = fakeClientContext()
  harness.plugin.apply(ctx)
  assert.deepEqual(ctx.state.injections, ['plugins.bundle.config', 'sidebar.footer.action'])
  assert.equal(ctx.state.registered.length, 2, 'one footer entry and one keyed config cell')

  const footer = ctx.state.registered.find(entry => entry.options.name === 'sidebar.footer.action')
  assert.ok(footer !== undefined, 'the footer entry is missing')
  assert.equal(footer.options.id, 'global-tps')
  assert.equal(footer.options.order, -9999,
    'above mode must register at the fixed first order instead of the configured footerOrder')
  assert.equal(footer.options.locale, 'dsh-global-tps')
  assert.equal(footer.options.key, undefined)
  assert.equal(footer.options.inject, undefined)
  assert.equal(typeof footer.component, 'function')

  const cell = ctx.state.registered.find(entry => entry.options.name === 'plugins.bundle.config')
  assert.ok(cell !== undefined, 'the keyed settings cell is missing')
  assert.equal(cell.options.key, 'dsh-global-tps', 'the cell is keyed by the package name, not the row id')
  assert.equal(cell.options.locale, 'dsh-global-tps')
  assert.equal(cell.options.id, undefined)
  assert.equal(typeof cell.component, 'function')
  assert.equal(typeof cell.options.inject, 'function')
  assert.equal(cell.options.inject().form, ctx.form, 'the cell must inject the shared config form')
  assert.deepEqual(ctx.state.formNamespaces, ['global-tps'],
    'the form namespace is the patch row id, not the package name')

  // Registration policy: the configured footer order is used only inline.
  const aboveCtx = fakeClientContext()
  harness.plugin.apply(aboveCtx, { ownRow: fakeSyncedRef(true), footerOrder: fakeSyncedRef(5) })
  assert.equal(
    aboveCtx.state.registered.find(entry => entry.options.name === 'sidebar.footer.action').options.order,
    -9999, 'ownRow on must ignore a configured 5 and register first',
  )
  const inlineCtx = fakeClientContext()
  harness.plugin.apply(inlineCtx, { ownRow: fakeSyncedRef(false), footerOrder: fakeSyncedRef(5) })
  assert.equal(
    inlineCtx.state.registered.find(entry => entry.options.name === 'sidebar.footer.action').options.order,
    5, 'ownRow off must register at the configured footer order',
  )
})

await check('the block renders nothing until the first snapshot and then the transposed 3x10 matrix', async () => {
  const ui = bootClient()
  assert.equal(ui.instance.tree, null, 'the footer must not flash an empty matrix')
  await settle()
  assert.notEqual(ui.instance.tree, null)
  assert.equal(ui.fetchLog.calls.length, 1)
  assert.equal(ui.fetchLog.calls[0].url, '/dsh-global-tps/state.json')
  assert.equal(ui.fetchLog.calls[0].init.cache, 'no-store')
  assert.equal(ui.fetchLog.calls[0].init.credentials, 'same-origin')
  const block = marker(ui.instance.tree, 'block')
  assert.ok(block !== undefined, 'the wide block is missing')
  assert.equal(block.props.className, 'dgt-block')
  assert.equal(block.props['aria-expanded'], 'false')
  const head = findAll(ui.instance.tree, node => node?.props?.className === 'dgt-head')[0]
  const columns = findAll(head, node => node?.props?.className === 'dgt-col')
  assert.equal(columns.length, 3, 'the header must label the three metric columns')
  for (const label of ['Output', 'Uncached input', 'Cached input', 'out', 'in', 'cache']) {
    assert.ok(renderedText(head).includes(label), `the column header is missing "${label}"`)
  }
  const rows = findAll(ui.instance.tree, node => node?.props?.className === 'dgt-row')
  assert.equal(rows.length, 10, 'one row per window')
  assert.deepEqual(rows.map(windowLabel),
    ['3s', '10s', '1m', '10m', '1h', '8h', '1 day', '7 days', '30 days', '1 year'],
    'window rows drifted or reordered')
  assert.deepEqual(
    rows.map(row => directText(row.children[0].children[1])),
    ['3s', '10s', '1m', '10m', '1h', '8h', '1d', '7d', '30d', '1y'],
    'the compact window labels drifted',
  )
  assert.deepEqual(rowCells(rows[0]), ['3.3', '1.2', '0.5'], '3s row formatting drifted')
  assert.deepEqual(rowCells(rows[1]), ['8', '3', '1'], '10s row formatting drifted')
  assert.deepEqual(rowCells(rows[2]), ['13', '4', '2'], '1m row formatting drifted')
  assert.deepEqual(rowCells(rows[3]), ['250', '40', '20'], '10m row formatting drifted')
  assert.deepEqual(rowCells(rows[4]), ['1.2k', '400', '200'], '1h row formatting drifted')
  assert.deepEqual(rowCells(rows[5]), ['5k', '1.5k', '700'], '8h row formatting drifted')
  assert.deepEqual(rowCells(rows[6]), ['4.8k', '160', '80'], '1 day row formatting drifted')
  assert.deepEqual(rowCells(rows[7]), ['12k', '400', '200'], '7 days row formatting drifted')
  assert.deepEqual(rowCells(rows[8]), ['15k', '500', '250'], '30 days row formatting drifted')
  assert.deepEqual(rowCells(rows[9]), ['20k', '600', '300'], '1 year row formatting drifted')
  const summary = findAll(ui.instance.tree, node => node?.props?.className === 'dgt-sum')[0]
  assert.equal(directText(summary), '⚡ 3.3 tok/s · 2 sessions')
})

await check('the rail renders a chip and the summary is localized', async () => {
  const chipUi = bootClient({ wide: false })
  await settle()
  const chip = marker(chipUi.instance.tree, 'chip')
  assert.ok(chip !== undefined, 'the rail chip is missing')
  assert.equal(chip.props.className, 'dgt-chip')
  assert.equal(renderedText(chip), '⚡')
  assert.equal(marker(chipUi.instance.tree, 'block'), undefined)

  const zh = bootClient({ language: 'zh', data: { ...SNAPSHOT, sessions: 1 } })
  await settle()
  const summary = findAll(zh.instance.tree, node => node?.props?.className === 'dgt-sum')[0]
  assert.equal(directText(summary), '⚡ 3.3 tok/s · 1 个会话')
})

await check('clicking opens the full matrix card; Escape and outside clicks close it', async () => {
  const ui = bootClient()
  await settle()
  const element = clickTrigger(ui)
  const card = cardNode(ui.instance.tree)
  assert.ok(card !== undefined, 'the click did not open the card')
  assert.equal(card.props.className, 'dgt-card')
  assert.equal(card.props['aria-label'], 'Global token speed')
  // The style object is created in the Client VM realm, so compare its fields.
  assert.deepEqual(JSON.parse(JSON.stringify(card.props.style)), { left: '12px', bottom: '206px', width: '280px' })
  const cardText = renderedText(card)
  assert.ok(cardText.includes('Global token speed'))
  assert.ok(cardText.includes('3 / 10 / 60 / 600 / 3600 / 28800 / 86400 / 604800 / 2592000 / 31536000 s'))
  assert.ok(cardText.includes('Uncached input'))
  assert.equal(findAll(card, node => node?.props?.className === 'dgt-card-row').length, 10, 'the card shows one row per window')
  assert.deepEqual(
    findAll(card, node => node?.props?.className === 'dgt-card-col').map(renderedText),
    ['Output', 'Uncached input', 'Cached input'],
    'the card header must label the three metric columns',
  )
  assert.deepEqual(
    findAll(card, node => node?.props?.className === 'dgt-card-row').map(row => directText(row.children[0])),
    ['3s', '10s', '1m', '10m', '1h', '8h', '1 day', '7 days', '30 days', '1 year'],
    'the card must keep the window rows in order',
  )
  // Three metric cells in each of the ten window rows.
  assert.equal(findAll(card, node => node?.props?.className === 'dgt-num').length, 30)
  const trigger = findAll(ui.instance.tree, node => node?.props?.['data-dgt-trigger'] !== undefined)[0]
  assert.equal(trigger.props['aria-expanded'], 'true')
  assert.equal(trigger.props['aria-controls'], card.props.id)

  // A pointerdown inside the card leaves it open.
  ui.document.dispatch('pointerdown', { target: { closest: selector => selector === '[data-dgt-card]' ? {} : null } })
  assert.ok(cardNode(ui.instance.tree) !== undefined, 'an inside click must not close the card')

  ui.document.dispatch('keydown', { key: 'Escape', stopPropagation() {} })
  assert.equal(cardNode(ui.instance.tree), undefined, 'Escape must close the card')
  assert.equal(element.focused, true, 'Escape must restore focus to the trigger')

  clickTrigger(ui)
  assert.ok(cardNode(ui.instance.tree) !== undefined)
  ui.document.dispatch('pointerdown', { target: { closest: () => null } })
  assert.equal(cardNode(ui.instance.tree), undefined, 'an outside click must close the card')
})

await check('the card is focusable, announced, and has its own close button', async () => {
  const ui = bootClient()
  await settle()
  const element = clickTrigger(ui)
  const card = cardNode(ui.instance.tree)
  assert.ok(card !== undefined)
  assert.equal(card.props.id, 'dsh-global-tps-card', 'the card needs the id aria-controls names')
  assert.equal(card.props.tabIndex, -1, 'the card must be programmatically focusable')
  assert.equal(card.props.role, 'dialog')
  assert.equal(card.props['aria-label'], 'Global token speed')
  assert.equal(card.props['aria-modal'], undefined, 'the card stays non-modal')
  assert.equal(ui.instance.focusLog.at(-1), card, 'opening must move focus into the card')

  const close = findAll(card, node => node?.props?.className === 'dgt-card-close')[0]
  assert.ok(close !== undefined, 'the card has no visible close button')
  assert.equal(close.props['aria-label'], 'Close global token speed')
  assert.equal(directText(close), '×')
  close.props.onClick()
  assert.equal(cardNode(ui.instance.tree), undefined, 'the close button must close the card')
  assert.equal(element.focused, true, 'the close button must restore focus to the trigger')
})

await check('malformed route payloads keep the last good reading on screen', async () => {
  const ui = bootClient()
  await settle()
  const summary = () => directText(findAll(ui.instance.tree, node => node?.props?.className === 'dgt-sum')[0])
  const before = summary()
  const renders = ui.instance.renders
  const malformed = [
    [],
    null,
    { output: SNAPSHOT.output, input: SNAPSHOT.input },
    { ...SNAPSHOT, cacheRead: { s3: 0.5 } },
    { ...SNAPSHOT, output: { s3: 1 } },
    { ...SNAPSHOT, output: { ...SNAPSHOT.output, d7: undefined } },
    { ...SNAPSHOT, sessions: '2' },
  ]
  for (const data of malformed) {
    ui.fetchLog.handler = async () => ({ ok: true, json: async () => data })
    ui.intervalLog.intervals[0].fn()
    await settle()
    assert.equal(summary(), before, `malformed payload ${JSON.stringify(data)} blanked the reading`)
  }
  assert.equal(ui.instance.renders, renders, 'a malformed payload must not publish or re-render')

  // A malformed first reply leaves the footer absent instead of drawing zeros.
  const blank = bootClient({ data: [] })
  await settle()
  assert.equal(blank.instance.tree, null, 'a malformed first payload must not render zeros')

  // A valid reply still publishes normally.
  ui.fetchLog.handler = async () => ({ ok: true, json: async () => ({ ...SNAPSHOT, output: { ...SNAPSHOT.output, s3: 5.5 } }) })
  ui.intervalLog.intervals[0].fn()
  await settle()
  assert.equal(summary(), '⚡ 5.5 tok/s · 2 sessions')
  assert.ok(ui.instance.renders > renders, 'a visible change must still re-render')
})

await check('same-reading ticks do not re-render the block', async () => {
  const ui = bootClient()
  await settle()
  const renders = ui.instance.renders
  const summary = () => directText(findAll(ui.instance.tree, node => node?.props?.className === 'dgt-sum')[0])
  const before = summary()
  // Every change is below the display precision, so the 30 cells and the
  // summary are identical even though the raw floats and updatedAt moved.
  const nudged = {
    ...SNAPSHOT,
    output: {
      s3: 3.331, s10: 8.001, m1: 12.61, m10: 250.1, h1: 1200.1,
      h8: 5000.1, d1: 4800.1, d7: 12000.1, d30: 15000.1, y1: 20000.1,
    },
    input: {
      s3: 1.201, s10: 3.001, m1: 4.001, m10: 40.01, h1: 400.1,
      h8: 1500.1, d1: 160.1, d7: 400.1, d30: 500.1, y1: 600.1,
    },
    cacheRead: {
      s3: 0.501, s10: 1.001, m1: 2.001, m10: 20.01, h1: 200.1,
      h8: 700.1, d1: 80.1, d7: 200.1, d30: 250.1, y1: 300.1,
    },
    updatedAt: SNAPSHOT.updatedAt + 300,
  }
  ui.fetchLog.handler = async () => ({ ok: true, json: async () => nudged })
  ui.intervalLog.intervals[0].fn()
  await settle()
  assert.equal(summary(), before)
  assert.equal(ui.instance.renders, renders, 'a same-display tick must not re-render')

  // A change only in a long window is display-visible and must repaint.
  ui.fetchLog.handler = async () => ({
    ok: true,
    json: async () => ({ ...SNAPSHOT, output: { ...SNAPSHOT.output, d7: 20_000 } }),
  })
  ui.intervalLog.intervals[0].fn()
  await settle()
  assert.equal(summary(), before, 'a long-window change must not touch the summary')
  assert.ok(ui.instance.renders > renders, 'sameReading must compare the 1 day and 7 days cells')

  ui.fetchLog.handler = async () => ({ ok: true, json: async () => ({ ...SNAPSHOT, output: { ...SNAPSHOT.output, s3: 4.44 } }) })
  ui.intervalLog.intervals[0].fn()
  await settle()
  assert.equal(summary(), '⚡ 4.4 tok/s · 2 sessions')
  assert.ok(ui.instance.renders > renders, 'a display-visible tick must re-render')
})

await check('the poll runs every 3 s, skips hidden tabs, aborts, and cleans up', async () => {
  const ui = bootClient({ data: { ...SNAPSHOT, output: uniformRates(4) } })
  await settle()
  assert.equal(ui.intervalLog.intervals.length, 1)
  assert.equal(ui.intervalLog.intervals[0].ms, 3_000, 'the poll period drifted')
  assert.equal(ui.fetchLog.calls.length, 1, 'the first read must happen immediately, before the interval')

  ui.fetchLog.handler = async () => ({ ok: true, json: async () => ({ ...SNAPSHOT, output: uniformRates(20) }) })
  ui.intervalLog.intervals[0].fn()
  await settle()
  assert.equal(ui.fetchLog.calls.length, 2, 'the interval must poll')
  assert.equal(ui.fetchLog.calls[0].init.signal.aborted, true, 'a new read must abort the previous request')
  const summary = findAll(ui.instance.tree, node => node?.props?.className === 'dgt-sum')[0]
  assert.equal(directText(summary), '⚡ 20 tok/s · 2 sessions')

  ui.document.hidden = true
  ui.intervalLog.intervals[0].fn()
  await settle()
  assert.equal(ui.fetchLog.calls.length, 2, 'a hidden document must skip the request')

  ui.document.hidden = false
  ui.intervalLog.intervals[0].fn()
  await settle()
  assert.equal(ui.fetchLog.calls.length, 3)

  const poll = ui.ctx.state.effectEntries.find(entry => entry.label === 'dsh-global-tps: state poll')
  assert.ok(poll !== undefined, 'the poll must be an effect')
  poll.disposer()
  assert.equal(ui.intervalLog.cleared.includes(ui.intervalLog.intervals[0]), true, 'the effect disposer must clear the interval')
  assert.equal(ui.fetchLog.calls[2].init.signal.aborted, true, 'the effect disposer must abort the live request')
})

await check('the settings cell renders only on the page pass', () => {
  const summary = bootSettings({ view: 'summary' })
  assert.equal(summary.instance.tree, null, 'the summary pass must render no cell')
  const page = bootSettings()
  assert.notEqual(page.instance.tree, null, 'the page pass must render the cell')
})

await check('the placement cell renders its heading, switch, bounded order input, and disabled Save', () => {
  const ui = bootSettings()
  const tree = ui.instance.tree
  const text = renderedText(tree)
  assert.ok(text.includes('Sidebar placement'), 'the heading is missing')
  assert.ok(text.includes('Own row above the footer'), 'the switch label is missing')
  assert.ok(text.includes('Footer order'), 'the order label is missing')
  assert.ok(text.includes('Displayed periods'), 'the periods heading is missing')
  assert.ok(text.includes('3 seconds'), 'the 3 s period label is missing')
  assert.ok(text.includes('1 year'), 'the 1 year period label is missing')
  assert.ok(text.includes('Default: on'), 'the own-row default is missing')
  assert.ok(text.includes('Default: -10'), 'the order default is missing')
  assert.ok(text.includes('cost meter'), 'the order copy must name the cost meter')
  assert.equal(findAll(tree, node => node.type === 'style').length, 1, 'the cell must carry its stylesheet')

  const switches = findAll(tree, node => node.props?.role === 'switch')
  assert.equal(switches.length, 11, 'one own-row switch plus one switch per period')
  const toggle = switches[0]
  assert.ok(toggle !== undefined, 'the own-row switch is missing')
  assert.equal(toggle.props['aria-checked'], 'true', 'ownRow must default on')
  assert.equal(toggle.props.disabled, false)
  assert.equal(toggle.props['aria-label'], 'Own row above the footer')
  assert.equal(toggle.children[0].props.className, 'dgt-switch-thumb')
  for (const [index, key] of SHOW_KEYS.entries()) {
    assert.equal(switches[index + 1].props['aria-checked'], 'true', `${key} must default on`)
    assert.equal(switches[index + 1].props.disabled, false)
    assert.equal(switches[index + 1].props['aria-label'], enPeriodLabel(key))
  }

  const input = findAll(tree, node => node.type === 'input' && node.props?.type === 'number')[0]
  assert.ok(input !== undefined, 'the footer-order input is missing')
  assert.equal(input.props.value, '-10')
  assert.equal(input.props.step, 1)
  assert.equal(input.props.min, -9999)
  assert.equal(input.props.max, 9999)
  assert.equal(input.props.disabled, true, 'above mode must disable the footer-order input')
  assert.ok(text.includes('Applies only while the block is inline'),
    'the disabled order control needs its inline-only hint')
  assert.equal(findAll(tree, node => node.props?.className === 'dgt-field').length, 12, 'one row per control')
  assert.equal(findAll(tree, node => node.props?.className === 'dgt-field-label').length, 12)

  const save = findAll(tree, node => node.props?.className === 'dgt-save')[0]
  assert.ok(save !== undefined, 'the Save action is missing')
  assert.equal(save.props.disabled, true, 'Save must stay disabled until the draft is dirty')
  const reset = findAll(tree, node => node.props?.className === 'dgt-button dgt-outline')[0]
  assert.ok(reset !== undefined, 'the Reset action is missing')
  assert.equal(reset.props.disabled, false)

  // Every class the cell renders must be defined in the same STYLE_TEXT, so the
  // page never ships an unstyled control.
  const css = styleText(tree)
  const tokens = []
  walk(tree, node => {
    if (typeof node?.props?.className === 'string') tokens.push(...node.props.className.split(/\s+/))
  })
  assert.ok(tokens.includes('dgt-cell'))
  assert.ok(tokens.includes('dgt-switch'))
  for (const token of tokens) assert.ok(css.includes(`.${token}`), `cell class "${token}" is unstyled`)

  // Inline mode enables the order control again and drops the hint.
  const inline = bootSettings({ value: { ownRow: false, footerOrder: 25 } })
  const inlineTree = inline.instance.tree
  assert.equal(findAll(inlineTree, node => node.props?.role === 'switch')[0].props['aria-checked'], 'false')
  assert.equal(findAll(inlineTree, node => node.type === 'input' && node.props?.type === 'number')[0].props.disabled,
    false, 'inline mode must enable the footer-order input')
  assert.equal(renderedText(inlineTree).includes('Applies only while the block is inline'), false)
})

await check('staging a switch and an order edit enables Save and writes one atomic mutate', async () => {
  const ui = bootSettings()
  const toggle = findAll(ui.instance.tree, node => node.props?.role === 'switch')[0]
  toggle.props.onClick()
  const periodToggle = findAll(ui.instance.tree, node => node.props?.role === 'switch')[9]
  periodToggle.props.onClick()
  const input = findAll(ui.instance.tree, node => node.type === 'input' && node.props?.type === 'number')[0]
  assert.equal(input.props.value, '-10', 'the order draft must keep the accepted value text')
  input.props.onChange({ target: { value: '25' } })

  const edited = ui.instance.tree
  assert.equal(findAll(edited, node => node.props?.role === 'switch')[0].props['aria-checked'], 'false',
    'the switch must stage the flipped value')
  assert.equal(findAll(edited, node => node.props?.role === 'switch')[9].props['aria-checked'], 'false',
    'the period switch must stage the flipped value')
  assert.equal(findAll(edited, node => node.type === 'input' && node.props?.type === 'number')[0].props.value, '25')
  const save = findAll(edited, node => node.props?.className === 'dgt-save')[0]
  assert.equal(save.props.disabled, false, 'Save must enable once the draft differs')
  save.props.onClick()
  await settle()

  assert.equal(ui.form.state.calls.length, 1, 'one Save must submit exactly one mutation')
  assert.deepEqual(plain(ui.form.state.calls[0].ops), [
    { op: 'set', path: ['ownRow'], value: false },
    { op: 'set', path: ['footerOrder'], value: 25 },
    ...SHOW_KEYS.map(key => ({ op: 'set', path: [key], value: key !== 'showD30' })),
  ], 'the write must set every field atomically')
  assert.equal(ui.form.state.calls[0].revision, 4, 'the write must pin the revision it read')
  assert.ok(renderedText(ui.instance.tree).includes('Saved.'), 'an accepted write must report itself')
})

await check('an out-of-range or fractional order is refused locally without a write', async () => {
  for (const bad of ['1.5', '10000', '-10000', '']) {
    const ui = bootSettings({ value: { ownRow: false, footerOrder: -10 } })
    const input = findAll(ui.instance.tree, node => node.type === 'input' && node.props?.type === 'number')[0]
    input.props.onChange({ target: { value: bad } })
    const save = findAll(ui.instance.tree, node => node.props?.className === 'dgt-save')[0]
    save.props.onClick()
    await settle()
    assert.equal(ui.form.state.calls.length, 0, `"${bad}" must not reach the Host`)
    assert.ok(renderedText(ui.instance.tree).includes('whole number'), `"${bad}" must show the range note`)
  }
})

await check('a Host-refused write surfaces the refusal and re-seeds the accepted values', async () => {
  const ui = bootSettings({ accept: false, value: { ownRow: false, footerOrder: -10 } })
  const input = findAll(ui.instance.tree, node => node.type === 'input' && node.props?.type === 'number')[0]
  input.props.onChange({ target: { value: '25' } })
  const save = findAll(ui.instance.tree, node => node.props?.className === 'dgt-save')[0]
  save.props.onClick()
  await settle()
  assert.equal(ui.form.state.calls.length, 1, 'the write must still be attempted')
  assert.ok(renderedText(ui.instance.tree).includes('refused'), 'the refusal note is missing')
  assert.equal(findAll(ui.instance.tree, node => node.type === 'input' && node.props?.type === 'number')[0].props.value,
    '-10', 'a refusal must fall back to the accepted values')
})

await check('Reset stages the shipped defaults without writing until Save', async () => {
  const ui = bootSettings({ value: { ownRow: false, footerOrder: 25, showD30: false } })
  assert.equal(findAll(ui.instance.tree, node => node.props?.role === 'switch')[0].props['aria-checked'], 'false')
  assert.equal(findAll(ui.instance.tree, node => node.props?.role === 'switch')[9].props['aria-checked'], 'false')
  const reset = findAll(ui.instance.tree, node => node.props?.className === 'dgt-button dgt-outline')[0]
  reset.props.onClick()
  const staged = ui.instance.tree
  assert.equal(findAll(staged, node => node.props?.role === 'switch')[0].props['aria-checked'], 'true')
  assert.equal(findAll(staged, node => node.props?.role === 'switch')[9].props['aria-checked'], 'true',
    'Reset must restore every period switch')
  assert.equal(findAll(staged, node => node.type === 'input' && node.props?.type === 'number')[0].props.value, '-10')
  assert.equal(ui.form.state.calls.length, 0, 'Reset itself must not write')
  const save = findAll(staged, node => node.props?.className === 'dgt-save')[0]
  assert.equal(save.props.disabled, false, 'the staged defaults differ from the stored values')
  save.props.onClick()
  await settle()
  assert.deepEqual(plain(ui.form.state.calls[0].ops), [
    { op: 'set', path: ['ownRow'], value: true },
    { op: 'set', path: ['footerOrder'], value: -10 },
    ...SHOW_KEYS.map(key => ({ op: 'set', path: [key], value: true })),
  ])
})

await check('loading, unavailable, and read-only sections each degrade to their note', () => {
  const loading = bootSettings({ status: 'loading' })
  const loadingText = renderedText(loading.instance.tree)
  assert.ok(loadingText.includes('Loading the sidebar placement'), 'the loading note is missing')
  assert.equal(findAll(loading.instance.tree, node => node.props?.role === 'switch').length, 0,
    'the loading state must not render controls')
  assert.equal(findAll(loading.instance.tree, node => node.props?.className === 'dgt-save').length, 0)

  const unavailable = bootSettings({ status: 'unavailable' })
  assert.ok(renderedText(unavailable.instance.tree).includes('does not serve the global-tps settings namespace'),
    'the unavailable note is missing')
  assert.equal(findAll(unavailable.instance.tree, node => node.props?.role === 'switch').length, 0)

  const readOnly = bootSettings({ writable: false })
  const readOnlyText = renderedText(readOnly.instance.tree)
  assert.ok(readOnlyText.includes('read-only'), 'the read-only note is missing')
  assert.equal(findAll(readOnly.instance.tree, node => node.props?.role === 'switch')[0].props.disabled, true)
  assert.equal(findAll(readOnly.instance.tree, node => node.type === 'input' && node.props?.type === 'number')[0].props.disabled, true)
  assert.equal(findAll(readOnly.instance.tree, node => node.props?.className === 'dgt-save')[0].props.disabled, true)
})

await check('the block root carries the above/inline placement marker from the config ref', async () => {
  const above = bootClient({ ownRow: true })
  await settle()
  const aboveRoot = findAll(above.instance.tree, node => node.props?.['data-dgt-placement'] !== undefined)[0]
  assert.equal(aboveRoot.props['data-dgt-placement'], 'above', 'ownRow=true must mark the above placement')
  assert.equal(findAll(above.instance.tree, node => node.props?.['data-dsh-global-tps'] === 'block').length, 1)

  const inline = bootClient({ ownRow: false })
  await settle()
  const inlineRoot = findAll(inline.instance.tree, node => node.props?.['data-dgt-placement'] !== undefined)[0]
  assert.equal(inlineRoot.props['data-dgt-placement'], 'inline', 'ownRow=false must keep the inline placement')

  const noConfig = bootClient({ config: false })
  await settle()
  assert.equal(findAll(noConfig.instance.tree, node => node.props?.['data-dgt-placement'] !== undefined)[0]
    .props['data-dgt-placement'], 'above', 'a missing config must fall back to the shipped default')
})

await check('period toggles filter only display and repaint without re-registering the footer', async () => {
  const ui = bootClient({ show: { showS3: false, showD30: false } })
  await settle()
  const rowLabels = () => findAll(ui.instance.tree, node => node?.props?.className === 'dgt-row').map(windowLabel)
  assert.deepEqual(rowLabels(),
    ['10s', '1m', '10m', '1h', '8h', '1 day', '7 days', '1 year'],
    'hidden periods must not render as rows')
  const summary = () => directText(findAll(ui.instance.tree, node => node?.props?.className === 'dgt-sum')[0])
  assert.equal(summary(), '⚡ 8 tok/s · 2 sessions',
    'the summary must use the first visible period, not a hidden 3 s value')

  // The open card filters the same way and its legend lists only visible windows.
  clickTrigger(ui)
  const card = cardNode(ui.instance.tree)
  assert.ok(card !== undefined, 'the card must open')
  assert.deepEqual(
    findAll(card, node => node?.props?.className === 'dgt-card-row').map(row => directText(row.children[0])),
    ['10s', '1m', '10m', '1h', '8h', '1 day', '7 days', '1 year'],
  )
  assert.ok(renderedText(card).includes('10 / 60 / 600 / 3600 / 28800 / 86400 / 604800 / 31536000 s'),
    'the card legend must list only visible windows')

  // A live display toggle repaints the mounted block and keeps the open card
  // and the footer registration in place; it must not re-register/remount.
  ui.config.showS3.set(true)
  await settle()
  assert.equal(ui.registration.disposed, false, 'a display toggle must not re-register the footer entry')
  assert.ok(cardNode(ui.instance.tree) !== undefined, 'a display toggle must not close the open card')
  assert.deepEqual(rowLabels(),
    ['3s', '10s', '1m', '10m', '1h', '8h', '1 day', '7 days', '1 year'])
  assert.equal(summary(), '⚡ 3.3 tok/s · 2 sessions')

  // Hiding every period stands the block down; showing one brings it back.
  for (const key of SHOW_KEYS) ui.config[key].set(false)
  await settle()
  assert.equal(ui.instance.tree, null, 'all periods hidden must render no block')
  ui.config.showY1.set(true)
  await settle()
  assert.notEqual(ui.instance.tree, null, 'showing a period must restore the block')
  assert.deepEqual(rowLabels(), ['1 year'])

  // A missing config falls back to every period visible.
  const noConfig = bootClient({ config: false })
  await settle()
  assert.equal(findAll(noConfig.instance.tree, node => node?.props?.className === 'dgt-row').length, 10)
})

await check('a live order change disposes the old registration and registers the new order', async () => {
  // The order only reaches the registration in inline mode.
  const ui = bootClient({ ownRow: false, footerOrder: 3 })
  await settle()
  const first = ui.registration
  assert.equal(first.options.order, 3, 'the configured order must reach the registration')
  const intervals = ui.intervalLog.intervals.length

  ui.config.footerOrder.set(25)
  assert.equal(first.disposed, true, 'the old footer registration must be disposed')
  const footerEntries = ui.ctx.state.registered.filter(entry => entry.options.name === 'sidebar.footer.action')
  assert.equal(footerEntries.length, 2, 'the new registration must be added')
  const second = footerEntries[1]
  assert.equal(second.options.order, 25, 'the registration must carry the new order')
  assert.equal(second.options.id, 'global-tps')
  assert.equal(ui.intervalLog.intervals.length, intervals, 're-registration must not restart the poll')

  // The module-level reading survived the re-registration: a poll tick after
  // the change feeds the freshly mounted block.
  ui.fetchLog.handler = async () => ({ ok: true, json: async () => ({ ...SNAPSHOT, output: uniformRates(5.5) }) })
  ui.intervalLog.intervals[0].fn()
  await settle()
  const remounted = ui.react.mount(second.component, { wide: true, t: ui.t })
  const summary = findAll(remounted.tree, node => node.props?.className === 'dgt-sum')[0]
  assert.equal(directText(summary), '⚡ 5.5 tok/s · 2 sessions', 'the reading must survive re-registration')

  // A same-placement notification (here a fractional order that rounds to the
  // same slot) must not churn the registration.
  ui.config.footerOrder.set(25.4)
  assert.equal(footerEntries[1].disposed, false, 'an equivalent placement must not re-register')
})

await check('a live own-row change re-registers the entry and flips the placement marker', async () => {
  const ui = bootClient({ ownRow: false })
  await settle()
  const first = ui.registration
  assert.equal(first.options.order, -10)
  ui.config.ownRow.set(true)
  assert.equal(first.disposed, true)
  const footerEntries = ui.ctx.state.registered.filter(entry => entry.options.name === 'sidebar.footer.action')
  assert.equal(footerEntries.length, 2)
  assert.equal(footerEntries[1].options.order, -9999,
    'switching own row on must move the registration to the fixed first order')
  const remounted = ui.react.mount(footerEntries[1].component, { wide: true, t: ui.t })
  const root = findAll(remounted.tree, node => node.props?.['data-dgt-placement'] !== undefined)[0]
  assert.equal(root.props['data-dgt-placement'], 'above', 'the remounted block must read the new placement')

  // Switching back inline restores the configured order.
  ui.config.ownRow.set(false)
  const entries = ui.ctx.state.registered.filter(entry => entry.options.name === 'sidebar.footer.action')
  assert.equal(entries[2].options.order, -10, 'inline mode must restore the configured footer order')
})

await check('the stylesheet uses only --dsw tokens and the tiered layout rules', async () => {
  const ui = bootClient()
  await settle()
  clickTrigger(ui)
  const css = styleText(ui.instance.tree)
  assert.ok(css.includes('.dgt-block'), 'the wide block is not styled')
  assert.ok(css.includes('.dgt-chip'), 'the rail chip is not styled')
  assert.ok(css.includes('.dgt-card'), 'the card is not styled')
  assert.ok(css.includes('container-type: inline-size'), 'the block lost its container query context')
  assert.ok(css.includes('@container (max-width: 209.99px)'), 'the compact tier is missing')
  assert.ok(css.includes('@container (max-width: 129.99px)'), 'the one-line tier is missing')
  assert.ok(css.includes('.dgt-window-short { display: none; }'), 'the compact window-label rule is missing')
  assert.ok(css.includes('.dgt-label-full, .dgt-window-full { display: none; }'),
    'the compact tier must hide the full window labels')
  assert.ok(css.includes('.dgt-label-short, .dgt-window-short { display: inline; }'),
    'the compact tier must show the short window labels')
  assert.ok(css.includes('.dgt-root[data-dgt-placement="above"] .dgt-block { flex: 0 0 100%; order: -1; }'),
    'the own-row full-width flex/order rule is missing')
  assert.ok(css.includes(':where(:has(> [data-slot="sidebar.footer.action"] .dgt-root[data-dgt-placement="above"])) { flex-wrap: wrap; align-content: flex-start; }'),
    'the shared foot-row wrap rule is missing')
  for (const declaration of [
    'border-top: 0.5px solid var(--dsw-alias-border-l3)',
    'border-radius: var(--dsw-radius-md)',
    'background: var(--dsw-alias-bg-overlay)',
    'box-shadow: var(--dsw-elevation-prominent)',
    'font-variant-numeric: tabular-nums',
    'height: 34px',
    'font-size: 13px',
    'border-top: 0.5px solid var(--dsw-alias-border-l2)',
    'background: var(--dsw-alias-label-primary)',
  ]) {
    assert.ok(css.includes(declaration), `the stylesheet is missing "${declaration}"`)
  }
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/iu, 'a hex colour literal leaked into the stylesheet')
  assert.doesNotMatch(css, /\brgba?\(/iu, 'an rgb()/rgba() literal leaked into the stylesheet')
  assert.doesNotMatch(css, /\bhsla?\(/iu, 'an hsl()/hsla() literal leaked into the stylesheet')
  assert.doesNotMatch(css, /(^|[^\w-])\d*\.?\d+(em|rem)\b/u, 'an em/rem length leaked into the stylesheet')
  const variables = [...css.matchAll(/var\(\s*(--[a-z0-9-]+)/giu)].map(match => match[1])
  assert.ok(variables.length > 0, 'the stylesheet declares no tokens')
  for (const name of variables) assert.match(name, /^--dsw-/, `non-theme variable ${name}`)

  const classes = []
  walk(ui.instance.tree, node => {
    if (typeof node?.props?.className === 'string') classes.push(...node.props.className.split(/\s+/))
  })
  assert.ok(classes.includes('dgt-card'), 'the smoke test must include the open card')
  for (const token of classes) {
    assert.match(token, /^[a-z][a-z0-9-]*$/, `unexpected class token "${token}"`)
    assert.ok(css.includes(`.${token}`), `class "${token}" is rendered but not defined in STYLE_TEXT`)
  }
  assert.equal(/dgt-pill/.test(css), false, 'a composer-pill class survived')
})

/* ══ 6. documentation ═════════════════════════════════════════════════════ */

await check('the README describes the sidebar surface, the route, and the caveats', () => {
  const readme = read('README.md')
  for (const needle of [
    'sidebar.footer.action',
    'above the Settings row',
    '36 px chip',
    '3 s, 10 s, 1 min, 10 min, 1 h, 8 h, 1 day, 7 days, 30 days, and 1 year',
    '3×10 matrix',
    'Five in-memory rings',
    'first visible period',
    'Displayed periods',
    'ten switches',
    '"v": 2',
    'tenMinutes',
    'sixHours',
    '3,628',
    'once every 3 s',
    'Uncached input',
    'Cached input',
    'GET /dsh-global-tps/state.json',
    'coverage.abortedWithoutUsage',
    'cacheReadTokens',
    'claude-code, codex, and ACP',
    'global, not per Session',
    'dsh plugin --profile web add link:"$PWD/dsh-global-tps"',
    'Enable now',
    'Sidebar placement',
    'Own row above the footer',
    'Footer order',
    'cost meter',
    'volatile',
    'open card',
    '-9999',
    'disabled',
    'Host restart',
    'Focus moves into the card',
    '×',
    'observation age',
    'rates.json.gz',
    'DSH_GLOBAL_TPS_DATA_DIR',
    '0600',
    'observationStartedAt',
    'persistence',
  ]) {
    assert.ok(readme.includes(needle), `README.md is missing "${needle}"`)
  }
  assert.equal(/composer pill/i.test(readme), false, 'the README still describes a composer pill')
})

await check('the Chinese README covers the same surface, schema, and caveats', () => {
  const readme = read('README.zh.md')
  for (const needle of [
    'sidebar.footer.action',
    '侧边栏底部',
    '36px',
    '3 秒、10 秒、1 分钟、10 分钟、1 小时、8 小时、1 天、7 天、30 天和 1 年',
    '3×10 矩阵',
    '五个分辨率递增的内存环',
    '第一个可见周期',
    '显示周期',
    '十个开关',
    '"v": 2',
    'tenMinutes',
    'sixHours',
    '3,628',
    '每 3 秒',
    '非缓存输入',
    '缓存输入',
    'GET /dsh-global-tps/state.json',
    'coverage.abortedWithoutUsage',
    'cacheReadTokens',
    'claude-code、codex、ACP',
    '不区分会话',
    'dsh plugin --profile web add link:"$PWD/dsh-global-tps"',
    '立即启用',
    '侧边栏位置',
    '在底部区域独占一行',
    '底部顺序',
    'cost meter',
    'volatile',
    '打开的卡片会关闭',
    '-9999',
    '禁用',
    '重启 Host',
    '**×**',
    'rates.json.gz',
    'DSH_GLOBAL_TPS_DATA_DIR',
    '0600',
    'observationStartedAt',
    'persistence',
  ]) {
    assert.ok(readme.includes(needle), `README.zh.md is missing "${needle}"`)
  }
  assert.equal(/输入框下方|胶囊/.test(readme), false, 'the Chinese README still describes the composer pill')
})

await check('CONTRACT.md freezes the sidebar entry, the route schema, and the host facts', () => {
  const contract = read('CONTRACT.md')
  for (const needle of [
    'dsh-global-tps', 'global-tps', 'sidebar.footer.action', 'order `-10`',
    'wide', 'role="dialog"', 'dgt-block', 'dgt-chip', 'dsh-global-tps-card',
    'aria-controls', 'tabIndex={-1}', '×', 'observation age',
    '/dsh-global-tps/state.json', 'GET', 'HEAD', '405', 'anonymous',
    'coverage', 'outputTokens', 'inputTokens', 'cacheReadTokens', 'argumentsDelta',
    'llm/stream', 'sidebar.settings', 'SidebarFooterActionOwnerProps',
    '@deepseek-ai/dsh-client-ui-sidebar', '@deepseek-ai/dsh-client-ui-settings',
    'settings.section', 'plugins.bundle.config', 'configForms', 'ownRow', 'footerOrder',
    'showS3', 'showY1', 's10', 'h8', 'd30', 'y1',
    'volatile', 'configForms.get(\'global-tps\')', 'dsh-global-tps', '-9999', 'inline-only',
    'd1', 'd7', '"v": 2', 'tenMinutes', 'sixHours', '3,628',
    'rates.json.gz', 'DSH_GLOBAL_TPS_DATA_DIR', '0600',
    'POLL_MS = 3_000',
    'observationStartedAt', 'restoredFromDisk',
  ]) {
    assert.ok(contract.includes(needle), `CONTRACT.md is missing "${needle}"`)
  }
})

/* ══ summary ══════════════════════════════════════════════════════════════ */

const passed = checks - failures.length - skipped
if (failures.length > 0) {
  process.stdout.write(`\n${passed} of ${checks} checks passed${skipped > 0 ? `, ${skipped} skipped` : ''}; failed checks:\n`)
  for (const failure of failures) process.stdout.write(`  - ${failure.label}: ${failure.message}\n`)
  process.exitCode = 1
} else {
  process.stdout.write(`\n# ${passed} checks passed${skipped > 0 ? `, ${skipped} skipped` : ''}\n`)
}
