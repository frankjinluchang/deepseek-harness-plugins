#!/usr/bin/env node
/**
 * Hermetic self-check for `dsh-session-archiver`.
 *
 * Runs offline: no Host, no model, no network, no filesystem write, and no DSH
 * instance. It asserts the manifest, the bundle patch (deep-parsed with the
 * checkout's own js-yaml), the host/client identity pair, the locale dictionaries,
 * and the page's whole behaviour by mounting the real `client.js` in a VM with a
 * fake `window.__ModuleLoader__`, a minimal React stub, and fake `sessions` /
 * `workspaces` snapshots. The two native archive commands are fakes, so every
 * assertion about WHAT the page calls — including the `{ stopActivity: true }`
 * retry — is visible here.
 *
 * Run (from this directory or the repository root):
 *   DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node verify.mjs
 *
 * Exit code 0 means every check passed. What it does NOT cover: the live Host
 * write, profile installation, and browser rendering; those are the installer's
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
 * The bundle ships no node_modules, so the library is borrowed from the
 * installation; `DSH_HARNESS_CHECKOUT` is the explicit offline anchor.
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

/* ══ doubles ═══════════════════════════════════════════════════════════════ */

/**
 * Minimal React double: `createElement` produces render trees and the hooks
 * drive them. `useSyncExternalStore` is multi-slot on purpose — this page reads
 * TWO snapshots (sessions and workspaces), unlike the single-store siblings.
 * @returns the stub React object plus its mount helper.
 */
function createReactStub() {
  let current = null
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
    if (inst.hooks[slot] === undefined) inst.hooks[slot] = `:r${inst.hooks.length}:`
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
  const useEffect = (effect, deps) => {
    const [inst, slot] = slotOf()
    inst.effects.set(slot, { effect, deps })
  }
  const useSyncExternalStore = (subscribe, getSnapshot) => {
    const [inst, slot] = slotOf()
    inst.storeSlots.set(slot, { subscribe, getSnapshot })
    return getSnapshot()
  }

  const commitStores = inst => {
    for (const [slot, active] of inst.stores) {
      if (!inst.storeSlots.has(slot)) {
        active.unsubscribe()
        inst.stores.delete(slot)
      }
    }
    for (const [slot, wanted] of inst.storeSlots) {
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

  // The real slot component is a detail-page gate that returns an element
  // whose type is the page component; real React renders that nested element,
  // so the stub must resolve function-typed nodes too. The gate owns no hooks,
  // so the page's hooks keep the same slot order on this instance.
  const expand = node => {
    if (node === null || typeof node !== 'object') return node
    if (typeof node.type === 'function') return expand(node.type(node.props))
    if (Array.isArray(node.children)) return { ...node, children: node.children.map(expand) }
    return node
  }

  const render = inst => {
    inst.hookIndex = 0
    inst.effects = new Map()
    inst.storeSlots = new Map()
    current = inst
    try {
      inst.tree = expand(inst.component(inst.props))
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
      effects: new Map(),
      effectState: new Map(),
      storeSlots: new Map(),
      stores: new Map(),
    }
    render(inst)
    inst.unmount = () => {
      for (const previous of inst.effectState.values()) {
        if (typeof previous.cleanup === 'function') previous.cleanup()
      }
      inst.effectState = new Map()
      for (const active of inst.stores.values()) active.unsubscribe()
      inst.stores = new Map()
    }
    return inst
  }

  return {
    React: { createElement, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore },
    mount,
  }
}

/** An observable snapshot double with an observable-identity change on `set`. */
function makeStore(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set(next) {
      value = next
      for (const listener of [...listeners]) listener()
    },
    value: () => value,
  }
}

/**
 * Fake client root context with the seams the client half declares.
 * @param {{ uiWorkspace?: object }} [options] - the native archive service double.
 * @returns {object} the context double plus its recording state.
 */
function fakeClientContext({ uiWorkspace } = {}) {
  const state = {
    language: 'en',
    dictionaries: [],
    registered: [],
    effects: [],
    injections: [],
    serviceReads: [],
    uiWorkspace,
  }
  const ctx = {
    state,
    /** Service resolution, faithful to cordis: only exact keys resolve. */
    get(name) {
      state.serviceReads.push(name)
      if (name === 'uiWorkspace') return state.uiWorkspace
      return undefined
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

/** The native archive service double; every call is recorded in `calls`. */
function fakeUiWorkspace(impl = {}) {
  const calls = []
  return {
    calls,
    archiveSession(sessionId, options) {
      calls.push({ action: 'archive', sessionId, options })
      return impl.archiveSession === undefined ? Promise.resolve() : impl.archiveSession(sessionId, options)
    },
    unarchiveSession(sessionId) {
      calls.push({ action: 'restore', sessionId })
      return impl.unarchiveSession === undefined ? Promise.resolve() : impl.unarchiveSession(sessionId)
    },
  }
}

/** A promise whose settlement the test drives. */
function deferred() {
  let resolve
  let reject
  const promise = new Promise((settle, fail) => {
    resolve = settle
    reject = fail
  })
  return { promise, resolve, reject }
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
  return (node.children ?? []).filter(child => typeof child === 'string').join('')
}

/** Every string rendered anywhere in a tree. */
function renderedText(tree) {
  let text = ''
  walk(tree, node => { text += directText(node) })
  return text
}

/* ══ fixture data ══════════════════════════════════════════════════════════ */

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.now()

/** One `SessionSummary`-shaped row. */
function sessionRow(id, title, cwd, updatedAt) {
  return {
    id,
    ...title === undefined ? {} : { title },
    ...title === undefined ? {} : { displayTitle: title },
    ...cwd === undefined ? {} : { cwd },
    updatedAt,
    blank: false,
    running: false,
    retainedBy: {},
  }
}

/**
 * One delegated `SessionSummary` row. The stock conversation list keys this
 * distinction off `origin`; `parentId` rides along but never classifies on its
 * own (an ordinary fork may carry a parent id).
 */
function delegatedRow(id, title, cwd, updatedAt, origin, parentId) {
  return {
    ...sessionRow(id, title, cwd, updatedAt),
    origin,
    ...(parentId === undefined ? {} : { parentId }),
  }
}

/** A ready `SessionListState` from rows, preserving the given order. */
function sessionsSnapshot(rows, phase = 'ready') {
  const byId = {}
  for (const row of rows) byId[row.id] = row
  return { ids: rows.map(row => row.id), byId, phase, projectionsBySession: {} }
}

/** A ready `WorkspaceSnapshot` carrying only the fields this page reads. */
function workspacesSnapshot(archivedSessionIds = [], phase = 'ready') {
  return { items: [], archivedSessionIds, pinnedSessionIds: [], state: 'idle', phase, error: null }
}

/**
 * Four sessions: three active and one archived. Ages are relative to NOW so
 * "older than 30 days" stays meaningful without a fake clock.
 */
function baseSessions() {
  return [
    sessionRow('s-new', 'Fresh shell', '/repo/fresh', NOW - DAY_MS),
    sessionRow('s-mid', 'Kernel notes', '/repo/mid', NOW - 10 * DAY_MS),
    sessionRow('s-old', 'Ancient log', '/repo/old', NOW - 40 * DAY_MS),
    sessionRow('s-arch', 'Restored topic', '/repo/arch', NOW - 20 * DAY_MS),
  ]
}

/** The archived membership that pairs with {@link baseSessions}. */
const BASE_ARCHIVED = ['s-arch']

/* ══ client module load ════════════════════════════════════════════════════ */

const manifest = readJson('package.json')
const clientSource = read('client.js')
const react = createReactStub()
const requested = []
const clientWindow = { __reloads: 0 }
let captured
clientWindow.__ModuleLoader__ = { load: options => { captured = options } }
const clientVm = createContext({ window: clientWindow, console, Date: globalThis.Date })
runInContext(clientSource, clientVm, { filename: 'client.js' })
const clientPlugin = captured.factory(specifier => {
  requested.push(specifier)
  if (specifier === 'react') return react.React
  throw new Error(`client.js requested "${specifier}", which is not in the baseline module table`)
})

/**
 * Apply the real client plugin once from a fresh fake context.
 * @returns {object} that context, carrying the registered dictionaries.
 */
function freshClientContext() {
  const ctx = fakeClientContext({ uiWorkspace: fakeUiWorkspace() })
  clientPlugin.apply(ctx)
  return ctx
}

/**
 * Mount the page against fresh snapshot stores and a fake native archive
 * service.
 * @param {object} [options] - snapshot overrides, service double, language.
 * @returns {object} the mounted double plus its drivers.
 */
function mount(options = {}) {
  const sessionStore = makeStore(options.sessions ?? sessionsSnapshot(baseSessions()))
  const workspaceStore = makeStore(options.workspaces ?? workspacesSnapshot(BASE_ARCHIVED))
  const uiWorkspace = Object.prototype.hasOwnProperty.call(options, 'uiWorkspace')
    ? options.uiWorkspace
    : fakeUiWorkspace()
  const ctx = fakeClientContext({ uiWorkspace })
  ctx.state.language = options.language ?? 'en'
  clientPlugin.apply(ctx)
  const registration = ctx.state.registered.find(entry => entry.options.name === 'plugins.bundle.config')
  const face = registration.options.inject()
  const t = ctx.locale.bind(registration.options.locale)
  const instance = react.mount(registration.component, {
    ...face,
    view: 'page',
    useSessions: selector => selector(react.React.useSyncExternalStore(sessionStore.subscribe, sessionStore.getSnapshot)),
    useWorkspaces: selector => selector(react.React.useSyncExternalStore(workspaceStore.subscribe, workspaceStore.getSnapshot)),
    t,
  })
  return {
    ctx,
    registration,
    instance,
    sessionStore,
    workspaceStore,
    uiWorkspace,
    t,
    tree: () => instance.tree,
    settle,
    /** Buttons carrying the page's own action marker. */
    button: action => findAll(instance.tree, node => node.type === 'button' && node.props?.['data-action'] === action)[0],
    /** Session rows in rendered order. */
    rows: () => findAll(instance.tree, node => node.type === 'li' && typeof node.props?.['data-session-id'] === 'string'),
    /** One count figure by name. */
    count: name => {
      const node = findAll(instance.tree, candidate => candidate.props?.['data-count'] === name)[0]
      return node === undefined ? undefined : directText(node)
    },
    /** The search box. */
    searchBox: () => findAll(instance.tree, node => node.type === 'input' && node.props?.type === 'search')[0],
    /** The age-threshold box. */
    ageBox: () => findAll(instance.tree, node => node.type === 'input' && node.props?.type === 'number')[0],
    /** The "Include subagent sessions" toggle. */
    subagentToggle: () => findAll(instance.tree, node => node.type === 'input' && node.props?.['data-toggle'] === 'include-subagents')[0],
    /** The checkbox of one row. */
    checkbox: id => {
      const row = findAll(instance.tree, node => node.type === 'li' && node.props?.['data-session-id'] === id)[0]
      return row === undefined ? undefined : findAll(row, node => node.type === 'input' && node.props?.type === 'checkbox')[0]
    },
    /** The whole rendered text, for copy assertions. */
    text: () => renderedText(instance.tree),
  }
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
  assert.equal(manifest.name, 'dsh-session-archiver')
  assert.equal(manifest.version, '0.4.0-alpha.1')
  assert.equal(manifest.private, false, 'the package must be publicly publishable')
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.license, 'GPL-3.0-or-later')
  assert.equal(manifest.engines?.dsh, '^0.4.0-alpha.1')
  assert.equal(manifest.author?.name, 'Luchang Jin')
  assert.equal(manifest.author?.email, 'ljin.luchang@gmail.com')
  assert.equal(manifest.repository?.directory, 'dsh-session-archiver')
  assert.ok(manifest.repository?.url.startsWith('git+https://github.com/'), 'repository.url drifted')
  assert.ok(manifest.homepage?.endsWith('/dsh-session-archiver'), 'homepage must point at the package directory')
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
  assert.equal(manifest.dependencies, undefined, 'the plugin must ship no dependencies: an install step could reach the network')
  assert.equal(manifest.devDependencies, undefined, 'the plugin must ship no devDependencies: verify runs on the checkout')
})

await check('the manifest declares a Web client half with informational package edges only', () => {
  assert.equal(manifest.dsh?.client?.platform, 'web')
  const inject = manifest.dsh?.client?.inject
  assert.ok(Array.isArray(inject), 'dsh.client.inject must be a string array')
  for (const id of inject) assert.match(id, /^@deepseek-ai\/dsh-[a-z-]+$/, `dsh.client.inject entry "${id}" is not a bare package id`)
  const expected = [
    '@deepseek-ai/dsh-client-locale',
    '@deepseek-ai/dsh-client-ui-renderer',
    '@deepseek-ai/dsh-client-ui-layout',
    '@deepseek-ai/dsh-client-ui-session',
    '@deepseek-ai/dsh-client-ui-workspace',
    '@deepseek-ai/dsh-api-workspace-controller',
  ]
  assert.deepEqual([...inject].sort(), [...expected].sort(), 'dsh.client.inject drifted from the packages this page consumes')
  assert.equal(new Set(inject).size, inject.length, 'dsh.client.inject contains a duplicate')
})

await check('the manifest and the export map both declare the package icon', () => {
  assert.equal(manifest.icon, './icon.svg', 'the top-level package.json icon is what the plugin metadata reader loads')
  assert.equal(manifest.dsh?.icon, undefined, 'dsh.icon is not a manifest-schema field and must stay absent')
  assert.equal(manifest.exports?.['./icon'], './icon.svg')
  const icon = read('icon.svg')
  assert.match(icon, /^<svg[^>]*viewBox="0 0 36 36"/, 'icon.svg must stay a 36x36 SVG')
  assert.ok(icon.includes('stroke="#658EFF"'), 'the icon must keep its own stroke color')
  const sibling = join(here, '..', 'dsh-backend-restart', 'icon.svg')
  if (existsSync(sibling)) {
    assert.notEqual(readFileSync(sibling, 'utf8'), icon, 'the icon must not be a copy of a sibling icon')
  }
})

await check('"files" lists the shipped contract exactly and every entry exists', () => {
  assert.deepEqual(manifest.files, SHIPPED_FILES)
  for (const entry of manifest.files) {
    if (entry.includes('*')) continue
    assert.ok(existsSync(join(here, entry)), `${entry} is listed but missing`)
  }
  // The locale glob ships this directory, so both language files must be there.
  const locales = readdirSync(join(here, 'locale')).sort()
  assert.deepEqual(locales, ['en.json', 'zh.json'])
})

await check('the package directory holds exactly the shipped files plus package.json', () => {
  const expected = [...manifest.files.map(entry => entry.replace(/\/[^/]*\*[^/]*$/u, '')), 'package.json'].sort()
  assert.deepEqual(readdirSync(here).sort(), expected, 'an unlisted stray file would fail')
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
    const [entry] = doc
    assert.deepEqual(Object.keys(entry), ['insert'], 'the top-level entry only inserts')
    assert.ok(Array.isArray(entry.insert), 'insert must hold a sequence of rows')
    assert.equal(entry.insert.length, 1, 'exactly one inserted row')
    const [row] = entry.insert
    assert.deepEqual(Object.keys(row).sort(), ['id', 'name'], 'the row carries exactly id and name')
    assert.equal(row.id, 'session-archiver')
    assert.equal(row.name, 'dsh-session-archiver')
  })
}

await check('the bundle patch passes the strict text fallback and seeds nothing', () => {
  assert.match(patchText, /^- insert:$/m)
  assert.match(patchText, /^ {4}- id: session-archiver$/m, 'the row id is indented exactly under insert')
  assert.match(patchText, /^ {6}name: 'dsh-session-archiver'$/m, 'the row name is a property of that row')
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
  assert.equal(localeEn.meta.title, 'Session archive')
  assert.equal(localeZh.meta.title, '会话归档')
})

await check('both locale files declare a detail document that exists', () => {
  for (const [language, locale] of [['en', localeEn], ['zh', localeZh]]) {
    const detail = locale.meta?.detail
    assert.equal(typeof detail, 'string', `${language} has no meta.detail`)
    assert.ok(existsSync(join(here, detail)), `${language} names ${detail}, which does not exist`)
  }
})

await check('the English and Chinese dictionaries are key-for-key identical', () => {
  const stripMeta = locale => Object.fromEntries(Object.entries(locale).filter(([key]) => key !== 'meta'))
  const en = stripMeta(localeEn)
  const zh = stripMeta(localeZh)
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort(), 'an en/zh key drifted')
  for (const key of Object.keys(en)) assert.ok(en[key].length > 0 && zh[key].length > 0, `blank copy for "${key}"`)
  for (const key of ['title', 'filter.active', 'filter.archived', 'filter.all', 'selectOld', 'stop.action']) {
    assert.ok(key in en, `the page dictionary is missing "${key}"`)
  }
  // The page is localized, not just decorated: most Chinese values must be Chinese.
  const translated = Object.keys(en).filter(key => /[\u4e00-\u9fff]/u.test(zh[key]))
  assert.ok(translated.length >= Object.keys(en).length - 3, `only ${translated.length} Chinese values carry Chinese text`)
  assert.notEqual(en['filter.active'], zh['filter.active'])
})

await check('the client dictionaries mirror the locale files exactly', () => {
  const dicts = freshClientContext().state.dictionaries
  assert.equal(dicts.length, 1, 'apply() must register exactly one namespace')
  assert.equal(dicts[0].ns, 'session-archiver', 'the dictionary namespace is the profile row id')
  const stripMeta = locale => Object.fromEntries(Object.entries(locale).filter(([key]) => key !== 'meta'))
  // The dictionaries were created in the client VM realm, so compare plain JSON.
  const plain = value => JSON.parse(JSON.stringify(value))
  assert.deepEqual(plain(dicts[0].dictionary.en), stripMeta(localeEn), 'client.js en dictionary drifted from locale/en.json')
  assert.deepEqual(plain(dicts[0].dictionary.zh), stripMeta(localeZh), 'client.js zh dictionary drifted from locale/zh.json')
})

/* ══ 4. host half ═════════════════════════════════════════════════════════ */

await check('the host half is a no-op row with the stable name', () => {
  assert.equal(host.name, 'session-archiver')
  assert.equal('default' in host, false, 'index.js must not have a default export')
  assert.equal(typeof host.apply, 'function')
  for (const forbidden of ['Config', 'schemaLibrary']) {
    assert.equal(forbidden in host, false, `index.js must not export ${forbidden}`)
  }
  assert.doesNotThrow(() => host.apply())
  assert.equal(host.apply({}), undefined, 'the host apply must contribute nothing and return nothing')
})

await check('the host half stays minimal and semicolon-free', () => {
  const source = read('index.js')
  assert.equal(source.includes(';'), false, 'index.js follows the sibling no-semicolon house style')
  assert.doesNotMatch(source, /ctx\.(tool|command|route|webServer|systemPrompt|configForms)/, 'the host half must not register runtime surfaces')
  assert.doesNotMatch(source, /workspaceRegistry\.(archiveSession|unarchiveSession)\(/, 'the host half must not duplicate the native archive write')
  assert.match(source, /export const name = 'session-archiver'/)
  assert.match(source, /export function apply\(\) \{\}/)
})

/* ══ 5. client module identity ════════════════════════════════════════════ */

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

await check('the client plugin declares the waitable services and no settings page', () => {
  assert.equal(clientPlugin.name, manifest.name)
  assert.deepEqual([...clientPlugin.inject].sort(), ['locale', 'slots', 'uiWorkspace'], 'the runtime inject list drifted')
  assert.equal(/settings\.section/.test(clientSource), false, 'this bundle must not register a Settings section')
  const ctx = freshClientContext()
  assert.equal(ctx.state.registered.some(entry => entry.options.name === 'settings.section'), false)
})

await check('apply() registers exactly one plugins.bundle.config cell', () => {
  const ctx = fakeClientContext({ uiWorkspace: fakeUiWorkspace() })
  clientPlugin.apply(ctx)
  assert.deepEqual(ctx.state.injections, ['plugins.bundle.config'])
  assert.equal(ctx.state.registered.length, 1)
  const [entry] = ctx.state.registered
  assert.equal(entry.options.name, 'plugins.bundle.config')
  assert.equal(entry.options.key, 'dsh-session-archiver')
  assert.equal(entry.options.id, undefined, 'a keyed config cell carries no list id')
  assert.equal(entry.options.locale, 'session-archiver')
  // A keyed cell takes no order and no label: the page owns its heading and
  // dispatches the cell by key.
  assert.equal(entry.options.order, undefined)
  assert.equal(entry.options.label, undefined)
  assert.equal(entry.options.store, undefined, 'the page owns no store')
  assert.equal(typeof entry.options.inject, 'function')
  const face = entry.options.inject()
  assert.equal(typeof face.archiveSession, 'function')
  assert.equal(typeof face.unarchiveSession, 'function')
})

await check('the page dictionary is the declared locale namespace', () => {
  const ctx = freshClientContext().state
  assert.equal(ctx.dictionaries[0].ns, 'session-archiver')
  const registered = ctx.registered.find(entry => entry.options.name === 'plugins.bundle.config')
  assert.equal(registered.options.locale, ctx.dictionaries[0].ns)
})

await check('the config cell is keyed by the exact package name and carries no list fields', () => {
  const ctx = freshClientContext().state
  const entry = ctx.registered.find(item => item.options.name === 'plugins.bundle.config')
  assert.equal(typeof entry.component, 'function')
  assert.equal(entry.options.key, 'dsh-session-archiver', 'the keyed cell must use the exact package name')
  assert.equal(entry.options.id, undefined, 'a keyed cell carries no list id')
  assert.equal(entry.options.order, undefined)
  assert.equal(entry.options.label, undefined)
})

await check('a Chinese locale renders Chinese page copy', () => {
  const ui = mount({ language: 'zh' })
  assert.ok(ui.text().includes('未归档'), 'the filter tabs are not localized')
  assert.ok(ui.text().includes(ui.t('note.native')), 'the page note is not localized')
  // The Plugins detail page above the section draws the bundle title, so the
  // section must not repeat it with its own page heading.
  assert.equal(findAll(ui.tree(), node => node.type === 'h2' || node.type === 'h3').length, 0,
    'the page must not draw its own heading inside the plugin section')
})

/* ══ 6. page data projection ══════════════════════════════════════════════ */

await check('the default view lists active sessions newest-first and hides archived ones', () => {
  const ui = mount()
  const ids = ui.rows().map(row => row.props['data-session-id'])
  assert.deepEqual(ids, ['s-new', 's-mid', 's-old'], `rendered rows drifted: ${JSON.stringify(ids)}`)
  assert.equal(ui.rows().some(row => row.props['data-archived'] === 'true'), false)
  assert.equal(ui.count('total'), '4')
  assert.equal(ui.count('matching'), '3')
  assert.equal(ui.count('archived'), '1')
  assert.equal(ui.count('selected'), '0')
})

await check('the default data set matches the stock conversation list and hides subagent/side rows', () => {
  const rows = [
    sessionRow('s-root', 'Root conversation', '/repo/root', NOW - DAY_MS),
    delegatedRow('s-sub', 'Delegated child', '/repo/sub', NOW - 2 * DAY_MS, 'subagent', 's-root'),
    delegatedRow('s-side', 'Side chat', '/repo/side', NOW - 3 * DAY_MS, 'side', 's-root'),
    // An ordinary fork keeps its source id but no delegated origin, so the
    // stock list still shows it as its own top-level row.
    { ...sessionRow('s-fork', 'Ordinary fork', '/repo/fork', NOW - 4 * DAY_MS), parentId: 's-root' },
  ]
  const ui = mount({ sessions: sessionsSnapshot(rows) })
  assert.deepEqual(ui.rows().map(row => row.props['data-session-id']), ['s-root', 's-fork'],
    'delegated subagent/side rows leaked into the default list')
  assert.equal(ui.count('total'), '2', 'the total must count the stock conversation set')
  assert.equal(ui.count('matching'), '2')
  assert.equal(ui.count('archived'), '0')
  assert.equal(ui.subagentToggle().props.checked, false, 'the toggle must default off')
  assert.ok(ui.text().includes(ui.t('subagents.hidden', { n: 2 })), 'the hidden subagent count is missing')
})

await check('Include subagent sessions reveals delegated rows and the same rows drive the counts', () => {
  const rows = [
    sessionRow('s-root', 'Root conversation', '/repo/root', NOW - DAY_MS),
    delegatedRow('s-sub', 'Delegated child', '/repo/sub', NOW - 2 * DAY_MS, 'subagent', 's-root'),
    delegatedRow('s-side', 'Side chat', '/repo/side', NOW - 3 * DAY_MS, 'side', 's-root'),
  ]
  const ui = mount({ sessions: sessionsSnapshot(rows) })
  ui.subagentToggle().props.onChange({ target: { checked: true } })
  assert.deepEqual(ui.rows().map(row => row.props['data-session-id']), ['s-root', 's-sub', 's-side'])
  assert.equal(ui.count('total'), '3', 'the total must follow the toggle')
  assert.equal(ui.count('matching'), '3')
  assert.ok(ui.text().includes(ui.t('subagents.shown', { n: 2 })), 'the included subagent count is missing')
  ui.subagentToggle().props.onChange({ target: { checked: false } })
  assert.deepEqual(ui.rows().map(row => row.props['data-session-id']), ['s-root'])
  assert.equal(ui.count('total'), '1')
})

await check('an archived delegated session stays out of the Archived tab until the toggle is on', () => {
  const rows = [
    sessionRow('s-active', 'Active conversation', '/repo/active', NOW - DAY_MS),
    sessionRow('s-arch', 'Archived conversation', '/repo/arch', NOW - 2 * DAY_MS),
    delegatedRow('s-sub-arch', 'Archived child', '/repo/sub', NOW - 3 * DAY_MS, 'subagent', 's-active'),
  ]
  const ui = mount({ sessions: sessionsSnapshot(rows), workspaces: workspacesSnapshot(['s-arch', 's-sub-arch']) })
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-filter'] === 'archived')[0].props.onClick()
  assert.deepEqual(ui.rows().map(row => row.props['data-session-id']), ['s-arch'])
  assert.equal(ui.count('archived'), '1', 'the archived count must exclude the hidden delegated row')
  ui.subagentToggle().props.onChange({ target: { checked: true } })
  assert.deepEqual(ui.rows().map(row => row.props['data-session-id']), ['s-arch', 's-sub-arch'])
  assert.equal(ui.count('archived'), '2')
})

await check('turning the subagent toggle off drops a delegated selection instead of acting invisibly', () => {
  const rows = [
    sessionRow('s-root', 'Root conversation', '/repo/root', NOW - DAY_MS),
    delegatedRow('s-sub', 'Delegated child', '/repo/sub', NOW - 2 * DAY_MS, 'subagent', 's-root'),
  ]
  const ui = mount({ sessions: sessionsSnapshot(rows) })
  ui.subagentToggle().props.onChange({ target: { checked: true } })
  ui.checkbox('s-sub').props.onChange()
  assert.equal(ui.count('selected'), '1', 'the visible delegated row must be selectable')
  assert.equal(ui.button('bulk-archive').props.disabled, false)
  ui.subagentToggle().props.onChange({ target: { checked: false } })
  assert.equal(ui.count('selected'), '0', 'a hidden delegated id must not stay actionable')
  assert.equal(ui.button('bulk-archive').props.disabled, true)
})

await check('the Archived and All tabs switch the visible set', () => {
  const ui = mount()
  const tab = value => findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-filter'] === value)[0]
  assert.equal(tab('active').props['aria-pressed'], 'true', 'Active must be the default tab')
  tab('archived').props.onClick()
  assert.deepEqual(ui.rows().map(row => row.props['data-session-id']), ['s-arch'])
  assert.equal(tab('archived').props['aria-pressed'], 'true')
  tab('all').props.onClick()
  assert.deepEqual(ui.rows().map(row => row.props['data-session-id']), ['s-new', 's-mid', 's-arch', 's-old'])
})

await check('text search matches the title and the working directory', () => {
  const ui = mount()
  const search = ui.searchBox()
  assert.ok(search !== undefined, 'the search box is missing')
  search.props.onChange({ target: { value: 'KERNEL' } })
  assert.deepEqual(ui.rows().map(row => row.props['data-session-id']), ['s-mid'], 'title search ignored case')
  search.props.onChange({ target: { value: '/repo/old' } })
  assert.deepEqual(ui.rows().map(row => row.props['data-session-id']), ['s-old'], 'cwd search is missing')
  search.props.onChange({ target: { value: '' } })
  assert.equal(ui.rows().length, 3)
})

await check('a missing durable title falls back to localized copy, never a raw id', () => {
  const rows = [sessionRow('s-blank', undefined, undefined, 0)]
  const ui = mount({ sessions: sessionsSnapshot(rows) })
  assert.ok(ui.text().includes(ui.t('row.untitled')), 'the untitled placeholder is not rendered')
  assert.equal(ui.text().includes('s-blank'), false, 'the raw session id leaked into the row label')
  assert.ok(ui.text().includes(ui.t('row.never')), 'a missing activity timestamp renders its placeholder')
})

await check('the age threshold defaults to 30 days and is persisted on valid input', () => {
  clientWindow.localStorage = undefined
  const ui = mount()
  const age = ui.ageBox()
  assert.equal(age.props.value, '30', 'the default threshold is not 30 days')
  assert.ok(ui.text().includes(ui.t('age.hint', { days: 30 })), 'the hint does not name the threshold')
  const stored = []
  clientWindow.localStorage = {
    getItem: key => (key === 'dsh-session-archiver:age-days' ? '7' : undefined),
    setItem: (key, value) => { stored.push({ key, value }) },
  }
  const persisted = mount()
  assert.equal(persisted.ageBox().props.value, '7', 'the persisted threshold was not read back')
  persisted.ageBox().props.onChange({ target: { value: '45' } })
  persisted.ageBox().props.onChange({ target: { value: 'abc' } })
  assert.deepEqual(stored, [{ key: 'dsh-session-archiver:age-days', value: '45' }], 'only valid thresholds are persisted')
  clientWindow.localStorage = undefined
})

await check('an invalid age threshold blocks selection with localized copy', () => {
  const ui = mount()
  for (const value of ['', 'abc', '0', '-3', '1.5']) {
    ui.ageBox().props.onChange({ target: { value } })
    assert.ok(ui.text().includes(ui.t('age.invalid')), `"${value}" did not render the invalid hint`)
    assert.equal(findAll(ui.tree(), node => node.props?.role === 'alert').length >= 1, true)
  }
  assert.equal(ui.button('select-old').props.disabled, true, 'selection must stay disabled on an invalid threshold')
})

await check('"Select old sessions" selects only visible unarchived sessions past the threshold', () => {
  const ui = mount()
  assert.equal(ui.button('select-old').props.disabled, false, 's-old is 40 days old, selection should be possible')
  ui.button('select-old').props.onClick()
  assert.equal(ui.count('selected'), '1', 'exactly the one 40-day-old session must be selected')
  assert.equal(ui.checkbox('s-old').props.checked, true)
  assert.equal(ui.checkbox('s-mid').props.checked, false)
  assert.equal(ui.checkbox('s-new').props.checked, false)
  assert.ok(ui.text().includes(ui.t('notice.selectedOld', { n: 1 })))
  // Archived rows are never selected by the age rule, even when old.
  const archivedOld = mount({ workspaces: workspacesSnapshot(['s-old']) })
  archivedOld.button('select-old').props.onClick()
  assert.equal(archivedOld.count('selected'), '0')
  // Delegated rows are outside the default data set, so the age rule skips
  // them even when they are old and unarchived.
  const withDelegated = mount({
    sessions: sessionsSnapshot([
      ...baseSessions(),
      delegatedRow('s-sub-old', 'Old child', '/repo/sub', NOW - 60 * DAY_MS, 'subagent', 's-new'),
    ]),
  })
  withDelegated.button('select-old').props.onClick()
  assert.equal(withDelegated.count('selected'), '1', 'the age rule must not select a hidden delegated row')
  assert.equal(withDelegated.checkbox('s-sub-old'), undefined)
})

await check('a smaller persisted threshold widens the old-session selection', () => {
  clientWindow.localStorage = {
    getItem: key => (key === 'dsh-session-archiver:age-days' ? '5' : undefined),
    setItem: () => {},
  }
  const ui = mount()
  assert.equal(ui.ageBox().props.value, '5')
  ui.button('select-old').props.onClick()
  assert.equal(ui.count('selected'), '2', 'the 10- and 40-day-old sessions both pass a 5-day threshold')
  assert.equal(ui.checkbox('s-mid').props.checked, true)
  assert.equal(ui.checkbox('s-new').props.checked, false)
  clientWindow.localStorage = undefined
})

await check('the age selection is catalog-wide and resets the view to show the accepted rows', () => {
  const ui = mount()
  ui.searchBox().props.onChange({ target: { value: 'Fresh' } })
  assert.equal(ui.rows().length, 1, 'the search narrows the rendered rows')
  assert.equal(ui.button('select-old').props.disabled, false, 'the age rule must not depend on the search phrase')
  ui.button('select-old').props.onClick()
  assert.equal(ui.searchBox().props.value, '', 'the action must clear the search that hides the accepted rows')
  assert.equal(ui.count('selected'), '1')
  assert.equal(ui.checkbox('s-old').props.checked, true)
  assert.equal(ui.checkbox('s-new').props.checked, false)
})

await check('an invalid persisted threshold falls back to the 30-day default', () => {
  clientWindow.localStorage = {
    getItem: key => (key === 'dsh-session-archiver:age-days' ? 'not-a-number' : undefined),
    setItem: () => {},
  }
  const ui = mount()
  assert.equal(ui.ageBox().props.value, '30')
  clientWindow.localStorage = undefined
})

await check('selection survives a tab switch and can be cleared', () => {
  const ui = mount()
  ui.checkbox('s-mid').props.onChange()
  assert.equal(ui.count('selected'), '1')
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-filter'] === 'archived')[0].props.onClick()
  assert.equal(ui.count('selected'), '1', 'the selection must not silently drop on a tab switch')
  assert.equal(ui.button('bulk-archive').props.disabled, false, 'the selected active row is still archivable')
  assert.equal(ui.button('bulk-restore').props.disabled, true, 'no archived row is selected')
  ui.button('clear-selection').props.onClick()
  assert.equal(ui.count('selected'), '0')
})

await check('the page renders 100 rows first and "Show more" extends the window', () => {
  const rows = []
  for (let index = 0; index < 150; index += 1) {
    rows.push(sessionRow(`s-bulk-${String(index).padStart(3, '0')}`, `Bulk ${index}`, `/repo/bulk/${index}`, NOW - (index + 1) * DAY_MS))
  }
  const ui = mount({ sessions: sessionsSnapshot(rows) })
  assert.equal(ui.rows().length, 100, 'the page must window the catalog instead of mounting 150 rows')
  assert.ok(ui.text().includes(ui.t('showing', { shown: 100, total: 150 })))
  ui.button('show-more').props.onClick()
  assert.equal(ui.rows().length, 150)
  assert.equal(ui.button('show-more'), undefined, 'the button must disappear once every row is rendered')
})

await check('empty and loading states render localized copy', () => {
  const loading = mount({ sessions: sessionsSnapshot([], 'pending') })
  assert.ok(loading.text().includes(loading.t('phase.loading')), 'the loading copy is missing')
  assert.equal(loading.button('bulk-archive').props.disabled, true, 'actions must wait for the session list')
  const pendingArchive = mount({ sessions: sessionsSnapshot(baseSessions()), workspaces: workspacesSnapshot([], 'pending') })
  assert.ok(pendingArchive.text().includes(pendingArchive.t('phase.workspaces')), 'the archive-state loading copy is missing')
  const catalog = mount({ sessions: sessionsSnapshot([]) })
  assert.ok(catalog.text().includes(catalog.t('empty.catalog')))
  const filtered = mount()
  filtered.searchBox().props.onChange({ target: { value: 'nothing-matches-this' } })
  assert.ok(filtered.text().includes(filtered.t('empty.filters')))
  const noArchived = mount({ workspaces: workspacesSnapshot([]) })
  findAll(noArchived.tree(), node => node.type === 'button' && node.props?.['data-filter'] === 'archived')[0].props.onClick()
  assert.ok(noArchived.text().includes(noArchived.t('empty.archived')))
  const delegatedOnly = mount({
    sessions: sessionsSnapshot([delegatedRow('s-sub', 'Only child', '/repo/sub', NOW - DAY_MS, 'subagent', 's-parent')]),
  })
  assert.ok(delegatedOnly.text().includes(delegatedOnly.t('empty.subagents')), 'a delegated-only catalog needs the include hint')
})

await check('the row action is labeled Archive for active rows and Restore for archived rows', () => {
  const ui = mount()
  assert.equal(findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'archive').length, 3)
  assert.equal(findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'restore').length, 0)
  ui.workspaceStore.set(workspacesSnapshot(['s-arch', 's-old']))
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-filter'] === 'archived')[0].props.onClick()
  assert.equal(findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'restore').length, 2, 'archived rows must offer Restore')
  assert.ok(ui.text().includes(ui.t('row.archived')))
})

/* ══ 7. native archive actions ════════════════════════════════════════════ */

await check('a row Archive calls the native service with the session id and no stopActivity', async () => {
  const ui = mount()
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'archive')[0].props.onClick()
  await ui.settle()
  const calls = ui.uiWorkspace.calls
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], { action: 'archive', sessionId: 's-new', options: undefined })
  assert.ok(ui.text().includes(ui.t('notice.archived', { n: 1 })))
})

await check('a row Restore calls the native unarchive command', async () => {
  const ui = mount()
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-filter'] === 'archived')[0].props.onClick()
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'restore')[0].props.onClick()
  await ui.settle()
  assert.deepEqual(ui.uiWorkspace.calls, [{ action: 'restore', sessionId: 's-arch' }])
  assert.ok(ui.text().includes(ui.t('notice.restored', { n: 1 })))
})

await check('bulk archive runs one call per selected id and prunes the accepted selection', async () => {
  const ui = mount()
  ui.checkbox('s-mid').props.onChange()
  ui.checkbox('s-old').props.onChange()
  assert.equal(ui.button('bulk-archive').props.disabled, false)
  ui.button('bulk-archive').props.onClick()
  await ui.settle()
  assert.deepEqual(ui.uiWorkspace.calls.map(call => call.sessionId), ['s-mid', 's-old'], 'the batch must be sequential per selected id')
  assert.equal(ui.count('selected'), '0', 'accepted ids must leave the selection')
  assert.ok(ui.text().includes(ui.t('notice.archived', { n: 2 })))
})

await check('bulk restore runs one unarchive per selected archived id', async () => {
  const ui = mount()
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-filter'] === 'archived')[0].props.onClick()
  ui.checkbox('s-arch').props.onChange()
  assert.equal(ui.button('bulk-restore').props.disabled, false)
  ui.button('bulk-restore').props.onClick()
  await ui.settle()
  assert.deepEqual(ui.uiWorkspace.calls, [{ action: 'restore', sessionId: 's-arch' }])
  assert.equal(ui.count('selected'), '0')
})

await check('the page never calls the Workspace-wide archive command', () => {
  assert.equal(/archiveAllSessions/.test(clientSource), false, 'a Workspace-wide batch would archive sessions outside the page selection')
})

await check('the action surface locks while a batch is in flight', async () => {
  const gate = deferred()
  const uiWorkspace = fakeUiWorkspace({ archiveSession: () => gate.promise })
  const ui = mount({ uiWorkspace })
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'archive')[0].props.onClick()
  assert.equal(findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'archive')[0].props.disabled, true, 'the row action must lock while busy')
  assert.equal(ui.checkbox('s-mid').props.disabled, true, 'row checkboxes must lock while busy')
  assert.equal(ui.subagentToggle().props.disabled, true, 'the data-set toggle must lock while busy')
  assert.ok(ui.text().includes(ui.t('bulk.archiving')), 'the busy copy must be visible')
  gate.resolve()
  await ui.settle()
  assert.equal(findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'archive')[0].props.disabled, false, 'the action surface must unlock after the batch')
  assert.equal(ui.subagentToggle().props.disabled, false)
})

/** A WorkspaceArchiveError-shaped refusal for the given code. */
function archiveRefusalError(code, message = 'DIAGNOSTIC-ONLY') {
  const error = new Error(`workspace session archive failed: ${code}: ${message}`)
  error.name = 'WorkspaceArchiveError'
  error.rpcError = { code, message, details: { activity: [{ kind: 'probe' }] } }
  return error
}

await check('an active-session refusal surfaces localized copy and the explicit retry', async () => {
  const uiWorkspace = fakeUiWorkspace({ archiveSession: () => Promise.reject(archiveRefusalError('workspace/session-active', 'SESSION-ACTIVE-DIAGNOSTIC')) })
  const ui = mount({ uiWorkspace })
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'archive')[0].props.onClick()
  await ui.settle()
  const text = ui.text()
  assert.ok(text.includes(ui.t('error.activeOne', { title: 'Fresh shell' })), `the active copy is missing: ${text}`)
  assert.equal(text.includes('SESSION-ACTIVE-DIAGNOSTIC'), false, 'the Host diagnostic message leaked into the UI')
  assert.ok(ui.button('stop-activity') !== undefined, 'the stop-activity retry is missing')
  assert.equal(ui.button('stop-activity').props.disabled, false)
})

await check('the retry asks for confirmation, then calls archiveSession with stopActivity', async () => {
  let attempts = 0
  const uiWorkspace = fakeUiWorkspace({
    archiveSession: () => {
      attempts += 1
      return attempts === 1
        ? Promise.reject(archiveRefusalError('workspace/session-active'))
        : Promise.resolve()
    },
  })
  const ui = mount({ uiWorkspace })
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'archive')[0].props.onClick()
  await ui.settle()
  ui.button('stop-activity').props.onClick()
  const dialog = findAll(ui.tree(), node => node.props?.role === 'dialog')[0]
  assert.ok(dialog !== undefined, 'the confirmation dialog is missing')
  assert.ok(renderedText(dialog).includes(ui.t('stop.confirmTitle')), 'the dialog title is missing')
  assert.ok(renderedText(dialog).includes(ui.t('stop.confirmBody', { title: 'Fresh shell' })), 'the dialog body must name the session')
  assert.equal(ui.uiWorkspace.calls.length, 1, 'opening the dialog must not call the Host again')
  ui.button('stop-confirm').props.onClick()
  await ui.settle()
  assert.equal(ui.uiWorkspace.calls.length, 2)
  // The options object is created in the client VM's realm, so compare fields
  // (and values), never the object identity.
  assert.equal(ui.uiWorkspace.calls[1].action, 'archive')
  assert.equal(ui.uiWorkspace.calls[1].sessionId, 's-new')
  assert.equal(ui.uiWorkspace.calls[1].options?.stopActivity, true, 'the retry must pass { stopActivity: true }')
  assert.equal(findAll(ui.tree(), node => node.props?.role === 'alert').length, 0, 'the refusal banner must clear after the retry')
  assert.ok(ui.text().includes(ui.t('notice.archived', { n: 1 })))
})

await check('cancelling the confirmation calls nothing', async () => {
  const uiWorkspace = fakeUiWorkspace({ archiveSession: () => Promise.reject(archiveRefusalError('workspace/session-active')) })
  const ui = mount({ uiWorkspace })
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'archive')[0].props.onClick()
  await ui.settle()
  ui.button('stop-activity').props.onClick()
  ui.button('stop-cancel').props.onClick()
  assert.equal(findAll(ui.tree(), node => node.props?.role === 'dialog').length, 0, 'Cancel must close the dialog')
  assert.equal(ui.uiWorkspace.calls.length, 1, 'Cancel must not retry the Host call')
})

await check('a bulk active refusal keeps the failed ids selected and offers the stop retry', async () => {
  const uiWorkspace = fakeUiWorkspace({
    archiveSession: sessionId => sessionId === 's-old'
      ? Promise.resolve()
      : Promise.reject(archiveRefusalError('workspace/session-active')),
  })
  const ui = mount({ uiWorkspace })
  ui.checkbox('s-mid').props.onChange()
  ui.checkbox('s-old').props.onChange()
  ui.button('bulk-archive').props.onClick()
  await ui.settle()
  assert.equal(ui.count('selected'), '1', 'the refused id must stay selected, the accepted one must not')
  assert.ok(ui.text().includes(ui.t('notice.partialArchive', { succeeded: 1, failed: 1, total: 2 })))
  assert.ok(ui.text().includes(ui.t('error.activeOne', { title: 'Kernel notes' })))
  assert.ok(ui.button('stop-activity') !== undefined)
})

await check('an unknown refusal renders the generic archive failure, never silent', async () => {
  const uiWorkspace = fakeUiWorkspace({ archiveSession: () => Promise.reject(new Error('transport died')) })
  const ui = mount({ uiWorkspace })
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'archive')[0].props.onClick()
  await ui.settle()
  assert.ok(ui.text().includes(ui.t('error.archiveFailed', { failed: 1 })))
  assert.ok(ui.text().includes(ui.t('notice.noneArchive', { failed: 1 })))
  assert.equal(ui.button('stop-activity'), undefined, 'a non-active refusal must not offer stopActivity')
})

await check('a restore refusal renders generic localized copy', async () => {
  const uiWorkspace = fakeUiWorkspace({ unarchiveSession: () => Promise.reject(new Error('nope')) })
  const ui = mount({ uiWorkspace })
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-filter'] === 'archived')[0].props.onClick()
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'restore')[0].props.onClick()
  await ui.settle()
  assert.ok(ui.text().includes(ui.t('error.restoreFailed', { failed: 1 })))
})

await check('a missing uiWorkspace service fails loudly instead of pretending', async () => {
  const ui = mount({ uiWorkspace: undefined })
  findAll(ui.tree(), node => node.type === 'button' && node.props?.['data-action'] === 'archive')[0].props.onClick()
  await ui.settle()
  assert.ok(ui.text().includes(ui.t('error.archiveFailed', { failed: 1 })))
  assert.equal(ui.text().includes(ui.t('notice.archived', { n: 1 })), false, 'an unavailable service must not report success')
})

/* ══ 8. contract and documentation ════════════════════════════════════════ */

await check('the page never offers deletion, a plugin store, or a cross-page dependency', () => {
  assert.doesNotMatch(clientSource, /deleteSession|removeSession|deleteAllSessions/, 'DSH has no session deletion; the page must not offer one')
  assert.doesNotMatch(clientSource, /dsh-llm-api-call-tuning|models-page|settings\.section/, 'the page must not reference another plugin or a Settings section')
  assert.doesNotMatch(clientSource, /createSnapshotStore|archivedSessionIds\s*=\s*\[/, 'the client must not declare archive state; it reads the snapshot')
})

await check('the README states the native semantics and the install command', () => {
  const readme = read('README.md')
  for (const needle of ['dsh plugin --profile web add link:"$PWD/dsh-session-archiver"', 'archivedSessionIds', 'workspace/session-active', 'stopActivity', 'restore', 'no session deletion', 'Include subagent sessions', 'origin']) {
    assert.ok(readme.includes(needle), `README.md is missing "${needle}"`)
  }
})

await check('CONTRACT.md freezes the identities, data rows, and error semantics', () => {
  const contract = read('CONTRACT.md')
  for (const needle of [
    'session-archiver', 'dsh-session-archiver',
    'useSessions', 'useWorkspaces', 'uiWorkspace',
    'archiveSession', 'unarchiveSession', 'workspace/session-active', 'stopActivity',
    'archivedSessionIds', 'updatedAt', 'plugins.bundle.config',
    'origin', 'Include subagent sessions', 'top-level conversations',
  ]) {
    assert.ok(contract.includes(needle), `CONTRACT.md is missing "${needle}"`)
  }
})

/* ══ summary ══════════════════════════════════════════════════════════════ */

const passed = checks - failures.length
if (failures.length > 0) {
  process.stdout.write(`\n${passed} of ${checks} checks passed; failed checks:\n`)
  for (const failure of failures) process.stdout.write(`  - ${failure.label}: ${failure.message}\n`)
  process.exitCode = 1
} else {
  process.stdout.write(`\n# ${passed} checks passed\n`)
}
