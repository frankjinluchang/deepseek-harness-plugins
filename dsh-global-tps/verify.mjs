#!/usr/bin/env node
/**
 * Hermetic self-check for `dsh-global-tps`.
 *
 * Runs offline: no Host, no model, no network, no filesystem write, and no DSH
 * instance. It asserts the manifest, the bundle patch (deep-parsed with the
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
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'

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
/** Mutable wall clock the Host half reads through `Date.now()`. */
let clock = BASE
const realDateNow = Date.now

// `MODULE_STARTED_AT` is captured when the Host module evaluates, so import it
// under the fake clock, then restore the real one until a Host check needs it.
Date.now = () => clock
const host = await import('./index.js')
Date.now = realDateNow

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

  return { React: { createElement, useEffect, useRef, useState, useSyncExternalStore }, mount }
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
  }
  const ctx = {
    sessions: { list: () => state.sessions },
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
function mountHost({ sessions = [] } = {}) {
  const { ctx, state } = fakeHostContext(sessions)
  host.apply(ctx)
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
    for (const chunk of chunks) yield chunk
  })()
}

/** Feed one fake model stream through the registered waterfall. */
async function feed(mount, chunks) {
  const seen = []
  for await (const chunk of mount.waterfall({}, () => streamOf(chunks))) seen.push(chunk)
  return seen
}

/* ══ Client doubles ════════════════════════════════════════════════════════ */

/** Snapshot fixture used by every Client render check. */
const SNAPSHOT = {
  output: { s3: 3.33, m1: 12.6, m10: 250, h1: 1200 },
  input: { s3: 1.2, m1: 4, m10: 40, h1: 400 },
  cacheRead: { s3: 0.5, m1: 2, m10: 20, h1: 200 },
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

/** Fake Client root context with the seams the Client half declares. */
function fakeClientContext() {
  const state = {
    language: 'en',
    dictionaries: [],
    registered: [],
    injections: [],
    effects: [],
    effectEntries: [],
  }
  const ctx = {
    state,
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
        callback()
      },
      register(options, component) {
        state.registered.push({ options, component })
        return () => {}
      },
    },
  }
  return ctx
}

/**
 * Apply the real Client plugin once and mount its one footer entry.
 * @param {{ data?: object, language?: string, wide?: boolean, hidden?: boolean }} [options] - fixture.
 * @returns the client harness plus the registration, bind, and component instance.
 */
function bootClient({ data = SNAPSHOT, language = 'en', wide = true, hidden = false } = {}) {
  const harness = createClientHarness()
  harness.document.hidden = hidden
  harness.fetchLog.handler = async () => ({ ok: true, json: async () => data })
  const ctx = fakeClientContext()
  ctx.state.language = language
  harness.plugin.apply(ctx)
  const registration = ctx.state.registered[0]
  const t = ctx.locale.bind(registration.options.locale)
  const instance = harness.react.mount(registration.component, { wide, t })
  return { ...harness, ctx, registration, t, instance }
}

/** The text of the injected `<style>` child. */
function styleText(tree) {
  return directText(findAll(tree, node => node.type === 'style')[0])
}

/** One rendered row's numeric cells, left to right. */
function rowCells(row) {
  return (row?.children ?? []).slice(1).map(directText)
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
  assert.equal(manifest.version, '0.3.0-rc.1')
  assert.equal(manifest.private, false, 'the package must be publicly publishable')
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.license, 'GPL-3.0-or-later')
  assert.equal(manifest.engines?.dsh, '^0.3.0-rc.1')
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
  assert.deepEqual(manifest.dsh?.client?.inject, ['@deepseek-ai/dsh-client-ui-sidebar'],
    'dsh.client.inject must name the package that declares sidebar.footer.action')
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
    'cache', 'cacheShort', 'close', 'collapse', 'expand', 'input', 'inputShort',
    'output', 'outputShort', 'reading.one', 'reading.other', 'title',
  ]
  assert.deepEqual(Object.keys(en).sort(), expected)
  assert.deepEqual(Object.keys(zh).sort(), expected, 'an en/zh key drifted')
  for (const key of Object.keys(en)) assert.ok(en[key].length > 0 && zh[key].length > 0, `blank copy for "${key}"`)
  assert.match(zh.title, /[\u4e00-\u9fff]/u, 'the Chinese dictionary is not translated')
  assert.equal(en['reading.one'].includes('{tps}'), true)
  assert.equal(en['reading.other'].includes('{sessions}'), true)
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

await check('the host half declares the row id, the services, and no Config', () => {
  assert.equal(host.name, 'global-tps')
  assert.deepEqual([...host.inject].sort(), ['sessions', 'webServer'])
  assert.equal('default' in host, false, 'index.js must not have a default export')
  assert.equal(typeof host.apply, 'function')
  for (const forbidden of ['Config', 'schemaLibrary']) {
    assert.equal(forbidden in host, false, `index.js must not export ${forbidden}`)
  }
  assert.match(read('index.js'), /export const name = 'global-tps'/)
})

Date.now = () => clock
try {
  await check('apply() registers exactly one exact anonymous state route', () => {
    clock = BASE + 500
    const mount = mountHost()
    assert.equal(mount.state.routes.length, 1)
    assert.equal(mount.route.kind, 'exact')
    assert.equal(mount.route.path, '/dsh-global-tps/state.json')
    assert.equal(mount.route.auth, 'anonymous')
    assert.equal(typeof mount.route.handler, 'function')
    assert.equal(typeof mount.waterfall, 'function')
    assert.deepEqual(mount.state.effects.map(effect => effect.label), ['dsh-global-tps: state route'])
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
      assert.deepEqual(Object.keys(payload[series]).sort(), ['h1', 'm1', 'm10', 's3'])
      for (const value of Object.values(payload[series])) assert.equal(typeof value, 'number')
    }
    assert.equal(typeof payload.sessions, 'number', 'sessions must be a count, not a list')
    assert.equal(payload.sessions, 0)
    assert.equal(payload.inflight, 0)
    assert.equal(payload.updatedAt, clock)
    assert.deepEqual(Object.keys(payload.coverage).sort(), ['abortedWithoutUsage', 'uptimeMs', 'usageStreams'])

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
    assert.deepEqual(mount.snapshot().output, { s3: 0, m1: 0, m10: 0, h1: 0 })
    assert.equal(mount.snapshot().coverage.uptimeMs, 500)
    await feed(mount, [{ type: 'text-delta', text: 'abcd' }])
    const payload = mount.snapshot()
    // One token over 0.5 s of uptime: every window divides by 0.5, not by its width.
    assert.deepEqual(payload.output, { s3: 2, m1: 2, m10: 2, h1: 2 })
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
    assert.deepEqual(payload.output, { s3: 3.33, m1: 1, m10: 1, h1: 1 })
    assert.deepEqual(payload.input, { s3: 2.33, m1: 0.7, m10: 0.7, h1: 0.7 })
    assert.deepEqual(payload.cacheRead, { s3: 1, m1: 0.3, m10: 0.3, h1: 0.3 })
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
    assert.deepEqual(payload.output, { s3: 2, m1: 0.3, m10: 0.3, h1: 0.3 })
    assert.equal(payload.coverage.usageStreams, 0)
    assert.equal(payload.coverage.abortedWithoutUsage, 1, 'an ended stream without usage is counted')
  })

  await check('usage without output deltas books the exact count at the current slot', async () => {
    clock = BASE + 30_000
    const mount = mountHost()
    await feed(mount, [{ type: 'usage', usage: { outputTokens: 9, inputTokens: 0, cacheReadTokens: 0 } }])
    const payload = mount.snapshot()
    assert.deepEqual(payload.output, { s3: 3, m1: 0.3, m10: 0.3, h1: 0.3 })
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
    assert.deepEqual(payload.output, { s3: 3.33, m1: 0.17, m10: 0.17, h1: 0.17 })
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
    assert.deepEqual(payload.output, { s3: 0, m1: 0, m10: 0, h1: 0 })
    // The prompt lump is attributed to dispatch (40 s), not settlement (44 s):
    // the 3 s fine ring has already dropped it, while the 60 s window keeps it.
    assert.equal(payload.input.s3, 0)
    assert.equal(payload.input.m1, 0.68)
    assert.equal(payload.input.m10, 0.68)
    assert.equal(payload.input.h1, 0.68)
    assert.equal(payload.cacheRead.s3, 0)
    assert.equal(payload.cacheRead.m1, 0.27)
    assert.equal(payload.coverage.usageStreams, 1)
  })

  await check('the four windows read separate ring spans over two hours of uptime', async () => {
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
    assert.deepEqual(payload.output, { s3: 33.33, m1: 1.67, m10: 0.33, h1: 0.06 })
    assert.equal(payload.coverage.uptimeMs, 7_200_450)
  })

  await check('windows age out independently as the clock advances', async () => {
    clock = BASE + 100_000
    const mount = mountHost()
    await feed(mount, [{ type: 'text-delta', text: 'x'.repeat(400) }])
    assert.deepEqual(mount.snapshot().output, { s3: 33.33, m1: 1.67, m10: 1, h1: 1 })
    clock = BASE + 104_000
    assert.deepEqual(mount.snapshot().output, { s3: 0, m1: 1.67, m10: 0.96, h1: 0.96 })
    clock = BASE + 161_000
    assert.deepEqual(mount.snapshot().output, { s3: 0, m1: 0, m10: 0.62, h1: 0.62 })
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

await check('the client plugin declares the sidebar services and one footer entry', () => {
  const harness = createClientHarness()
  assert.equal(harness.plugin.name, manifest.name)
  assert.deepEqual([...harness.plugin.inject].sort(), ['locale', 'slots'], 'the runtime inject list drifted')
  assert.equal(/conversation\.composer\.dock/.test(clientSource), false, 'the composer dock must be gone')
  assert.equal(/dgt-pill/.test(clientSource), false, 'the composer pill must be gone')
  assert.equal(/plugins\.bundle\.config/.test(clientSource), false, 'this bundle owns no config cell')
  assert.equal(/settings\.section/.test(clientSource), false, 'this bundle must not register a Settings section')

  const ctx = fakeClientContext()
  harness.plugin.apply(ctx)
  assert.deepEqual(ctx.state.injections, ['sidebar.footer.action'])
  assert.equal(ctx.state.registered.length, 1)
  const [entry] = ctx.state.registered
  assert.equal(entry.options.name, 'sidebar.footer.action')
  assert.equal(entry.options.id, 'global-tps')
  assert.equal(entry.options.order, -10)
  assert.equal(entry.options.locale, 'dsh-global-tps')
  assert.equal(entry.options.key, undefined)
  assert.equal(entry.options.inject, undefined)
  assert.equal(typeof entry.component, 'function')
})

await check('the block renders nothing until the first snapshot and then the transposed 3x4 matrix', async () => {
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
  assert.equal(rows.length, 4, 'one row per window')
  assert.deepEqual(rows.map(row => directText(row.children[0])), ['3s', '1m', '10m', '1h'], 'window rows drifted or reordered')
  assert.deepEqual(rowCells(rows[0]), ['3.3', '1.2', '0.5'], '3s row formatting drifted')
  assert.deepEqual(rowCells(rows[1]), ['13', '4', '2'], '1m row formatting drifted')
  assert.deepEqual(rowCells(rows[2]), ['250', '40', '20'], '10m row formatting drifted')
  assert.deepEqual(rowCells(rows[3]), ['1.2k', '400', '200'], '1h row formatting drifted')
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
  assert.ok(cardText.includes('3 / 60 / 600 / 3600 s'))
  assert.ok(cardText.includes('Uncached input'))
  assert.equal(findAll(card, node => node?.props?.className === 'dgt-card-row').length, 4, 'the card shows one row per window')
  assert.deepEqual(
    findAll(card, node => node?.props?.className === 'dgt-card-col').map(renderedText),
    ['Output', 'Uncached input', 'Cached input'],
    'the card header must label the three metric columns',
  )
  assert.deepEqual(
    findAll(card, node => node?.props?.className === 'dgt-card-row').map(row => directText(row.children[0])),
    ['3s', '1m', '10m', '1h'],
    'the card must keep the window rows in order',
  )
  // Three metric cells in each of the four window rows.
  assert.equal(findAll(card, node => node?.props?.className === 'dgt-num').length, 12)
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
  // Every change is below the display precision, so the 12 cells and the
  // summary are identical even though the raw floats and updatedAt moved.
  const nudged = {
    ...SNAPSHOT,
    output: { s3: 3.331, m1: 12.61, m10: 250.1, h1: 1200.1 },
    input: { s3: 1.201, m1: 4.001, m10: 40.01, h1: 400.1 },
    cacheRead: { s3: 0.501, m1: 2.001, m10: 20.01, h1: 200.1 },
    updatedAt: SNAPSHOT.updatedAt + 300,
  }
  ui.fetchLog.handler = async () => ({ ok: true, json: async () => nudged })
  ui.intervalLog.intervals[0].fn()
  await settle()
  assert.equal(summary(), before)
  assert.equal(ui.instance.renders, renders, 'a same-display tick must not re-render')

  ui.fetchLog.handler = async () => ({ ok: true, json: async () => ({ ...SNAPSHOT, output: { ...SNAPSHOT.output, s3: 4.44 } }) })
  ui.intervalLog.intervals[0].fn()
  await settle()
  assert.equal(summary(), '⚡ 4.4 tok/s · 2 sessions')
  assert.ok(ui.instance.renders > renders, 'a display-visible tick must re-render')
})

await check('the poll runs every 300 ms, skips hidden tabs, aborts, and cleans up', async () => {
  const ui = bootClient({ data: { ...SNAPSHOT, output: { s3: 4, m1: 4, m10: 4, h1: 4 } } })
  await settle()
  assert.equal(ui.intervalLog.intervals.length, 1)
  assert.equal(ui.intervalLog.intervals[0].ms, 300, 'the poll period drifted')
  assert.equal(ui.fetchLog.calls.length, 1)

  ui.fetchLog.handler = async () => ({ ok: true, json: async () => ({ ...SNAPSHOT, output: { s3: 20, m1: 20, m10: 20, h1: 20 } }) })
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
  for (const declaration of [
    'border-top: 0.5px solid var(--dsw-alias-border-l3)',
    'border-radius: var(--dsw-radius-md)',
    'background: var(--dsw-alias-bg-overlay)',
    'box-shadow: var(--dsw-elevation-prominent)',
    'font-variant-numeric: tabular-nums',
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
    '3 s, 1 min, 10 min, and 1 h',
    'Uncached input',
    'Cached input',
    'GET /dsh-global-tps/state.json',
    'coverage.abortedWithoutUsage',
    'cacheReadTokens',
    'claude-code, codex, and ACP',
    'global, not per Session',
    'dsh plugin --profile web add link:"$PWD/dsh-global-tps"',
    'no settings page',
    'Host restart',
    'Focus moves into the card',
    '×',
    'module observation age',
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
    '3 秒、1 分钟、10 分钟和 1 小时',
    '非缓存输入',
    '缓存输入',
    'GET /dsh-global-tps/state.json',
    'coverage.abortedWithoutUsage',
    'cacheReadTokens',
    'claude-code、codex、ACP',
    '不区分会话',
    'dsh plugin --profile web add link:"$PWD/dsh-global-tps"',
    '没有设置页',
    '重启 Host',
    '**×**',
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
    '@deepseek-ai/dsh-client-ui-sidebar', 'settings.section',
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
