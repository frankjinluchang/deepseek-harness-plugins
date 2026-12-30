/**
 * Host half of `dsh-compaction-tuner`: one tune for every agent preset.
 *
 * A profile may declare several `@deepseek-ai/dsh-agent-preset` rows, and each
 * carries its own `compaction-basic` child with its own policy — the request
 * pressure fraction, the retention and recent-dialogue settings, the
 * summarization target, the summary caps and omissions, the per-model override
 * table, and the on/off switch. Tuning them by hand means editing the same
 * values in every preset patch, and forgetting one preset leaves it on
 * different compaction behavior. This plugin owns the full nineteen-key policy
 * surface in its OWN row (`OPTION_SPECS`, each option with its upstream code
 * default and its allowed range) and applies it **in memory** to every mounted
 * `compaction-basic` entry, so the page under Settings is the single control
 * and no preset row is rewritten.
 *
 * Mechanism, and why each seam is what it is:
 *
 * - The values are `.volatile()`: a settings edit commits straight into the
 *   running fiber without a remount (`vendor/loader/src/config/entry.ts`
 *   `_commitVolatile`), and the loader then emits `loader/volatile-update` to the
 *   OWNING fiber only (`entry.ts:202-210`). That event is the trigger for a
 *   re-apply pass, so the mounted presets follow the control while the Host runs.
 *   A volatile ARRAY field (the `modelPolicies` table) rides the same path:
 *   `equalExceptVolatile` short-circuits on `schema.meta.volatile` before any
 *   type check (`vendor/loader/src/config/diff.ts:18`), and `volatileEntries`
 *   finds the wrapper at its own path (`vendor/cosmokit/src/volatile.ts:62-76`).
 * - The apply goes through the loader `Entry.update()` API: the next raw config
 *   is first checked with the target entry's own `fiber.resolveConfig()`, then
 *   installed with `entry.update({ config }, false)`. Neither call writes a
 *   profile patch — the preset's Loader tree is in memory and its `commit()` is
 *   a no-op (`packages/preset/agent-preset-registry/src/mount.ts`), so a tune
 *   change never touches `cordis.patch.yml`.
 * - The cross-field rules (`retainRatio < thresholdRatio` when `retainTail` is
 *   true, `retainRatio` XOR `retainTokens`, the summarization pair, the derived
 *   `maxTokens` and `minSummaryTokens` bounds, the
 *   `summaryToolResultLimits` fit, and the `modelPolicies` table rules) cannot
 *   live in `Config`:
 *   `volatileForm()` only descends `type === 'object'`
 *   (`packages/settings/settings/src/schema.ts:37-47`), and any
 *   transform/refine/intersect/union node on the root would yield no settings
 *   section at all. They are checked by `tuneProblem()` before any apply, and the
 *   page refuses them in its own form.
 * - An entry that already carries the live values is skipped without an update
 *   (`sameTune` compare-and-skip), so an unchanged Host performs no remount on
 *   every pass. A target whose config its own schema rejects is reported and the
 *   remaining entries are still tuned.
 *
 * `loader/entry-init` fires for every preset child, so a boot-time mount and a
 * later preset generation are both discovered without scanning the profile. The
 * same event is the only discovery path for the in-memory preset trees, which a
 * plugin cannot enumerate through the profile Loader.
 *
 * The module has no default export: the loader reads `name`, `inject`, `Config`,
 * and `apply` as named bindings.
 *
 * @module dsh-compaction-tuner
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
 *   `meta`/`type`/`dict` (`vendor/loader/src/config/diff.ts`
 *   `equalExceptVolatile`); any other value compares the whole raw config, so a
 *   commit would remount the plugin instead of just re-running a pass;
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
 * @returns {object|undefined} the library, or `undefined` when no anchor
 *   resolves it. `Config` is then undefined: the loader skips validation, the
 *   page is lost, and `apply()` still pushes raw values.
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

/** The resolved library, or `undefined`: `apply()` still pushes raw values without it. */
const z = schemaLibrary

/** Upstream default budgets for cutting long tool arguments/results. */
const DEFAULT_SUMMARY_TOOL_RESULT_LIMITS = Object.freeze({
  thresholdChars: 2048,
  headChars: 1536,
  tailChars: 448,
})

/** Code-point length of the tool-result pruner's cut marker. */
const PRUNE_MARKER_CHARS = 39

/**
 * Upstream `compaction-basic` effective defaults
 * (`packages/compaction/compaction-basic/src/config.ts:22,25,28`).
 * `DEFAULT_SUMMARY_TOKENS` is the `maxTokens` fallback only when NO
 * `headroomTokens` is configured: an explicit headroom wins over it
 * (`config.ts:110`), so the freshest install's `maxTokens` is 65536 rather
 * than the 32768 default headroom.
 */
const DEFAULT_THRESHOLD_RATIO = 0.9
const DEFAULT_HEADROOM_TOKENS = 32_768
const DEFAULT_SUMMARY_TOKENS = 65_536

/** The three accepted `summaryToolResultLimits` subkeys. */
const SUMMARY_TOOL_RESULT_LIMIT_KEYS = Object.freeze(['thresholdChars', 'headChars', 'tailChars'])

/**
 * The complete `compaction-basic` policy surface this plugin owns, declared
 * ONCE. The schema, `TUNE_KEYS`, `DEFAULT_TUNE`, `TUNE_OPTIONS`, the
 * `tuneProblem()` rules and the docs all read this table, so a code default or
 * an allowed range cannot drift between them.
 *
 * Every code default is the upstream `compaction-basic` resolution fallback
 * (`packages/compaction/compaction-basic/src/config.ts`), and every range is the
 * upstream load-time assert, because that plugin's own schema carries no bounds:
 *
 * - `thresholdRatio`, `retainRatio`, `quoteRatio`: `assertRatio`, `(0, 1]`
 *   (config.ts:535-539, called at :415-423); `retainRatio` must resolve below
 *   `thresholdRatio` only when `retainTail` is true (config.ts:324-335, called
 *   at :115,:132), and is mutually exclusive with `retainTokens`
 *   (config.ts:420-422). The tuner's own schema narrows the ratios to a `0.01`
 *   step inside `0.01`-`1`, so the page's copy says so.
 * - `headroomTokens`, `retainTokens`, `quoteTokens`: non-negative integers
 *   (config.ts:521-525, called at :416,:419,:424).
 * - `retainTail` `false` (config.ts:113), `quoteBeforeSummary` `false`
 *   (config.ts:156), `includeFailedToolCalls` `false` (config.ts:157): booleans
 *   (config.ts:527-533).
 * - `maxTokens`: `config.maxTokens ?? config.headroomTokens ?? 65536`
 *   (config.ts:110), so its code default is DERIVED, not a constant: a
 *   configured `headroomTokens` wins, while no configured headroom resolves to
 *   `65536` — NOT to the `32768` default headroom. The resolved value must be
 *   a positive integer (config.ts:515-519, :111).
 * - `minSummaryTokens`: DERIVED as `min(16384, resolved maxTokens)`
 *   (config.ts:352-360, :138-142,:161); an explicit value is a positive integer
 *   that must not exceed the resolved `maxTokens` of its scope.
 * - `maxSummaryOmissions` `3` (config.ts:162), `maxOverflowRetries` `1`
 *   (config.ts:165): non-negative integers (config.ts:429-431,:445-448).
 * - `maxPressureFailures` `3` (config.ts:164): positive integer
 *   (config.ts:445).
 * - `summaryToolResultLimits`: defaults `{thresholdChars: 2048, headChars: 1536,
 *   tailChars: 448}` (config.ts:40); its `headChars + 39 + tailChars` must fit
 *   `thresholdChars` (config.ts:487-495, marker length :49).
 * - `summarizationProvider`/`summarizationModel`: `''` (config.ts:158-159), set
 *   together as an empty or non-empty pair (config.ts:454-474).
 * - `modelPolicies` `[]` (config.ts:166,363-381): array of exact-target overrides
 *   with non-empty, duplicate-free provider/model (config.ts:384-393, :509-513).
 * - `auto` `true` (config.ts:167): boolean (config.ts:105-107).
 *
 * `retainRatio`, `retainTokens`, `headroomTokens`, `maxTokens` and
 * `minSummaryTokens` deliberately carry NO schema default: their absence is
 * meaningful. Retention falls back to `retainRatio`, `minSummaryTokens` derives
 * from the resolved cap, and `headroomTokens` must stay absent until set
 * because upstream's `maxTokens` resolves to a CONFIGURED headroom but to
 * `65536` when none is configured (`config.ts:110`): a materialized `32768`
 * would silently turn a fresh install's cap into `32768`. A schemastery
 * `.default()` would be materialized into the running config, which would make
 * the `retainRatio` XOR `retainTokens` rule undetectable, give every per-model
 * entry an explicit `minSummaryTokens` that can exceed its own smaller
 * `maxTokens`, and erase the configured-vs-default headroom distinction.
 * `DEFAULT_TUNE` still records their code default as `undefined` — "unset,
 * resolved upstream" — except `headroomTokens`, whose code default `32768`
 * stays a default rather than a stored choice.
 *
 * `field(z)` is the exact schemastery field, `.volatile()` included: a settings
 * edit commits into the running fiber without a remount.
 */
const OPTION_SPECS = Object.freeze([
  {
    key: 'thresholdRatio',
    kind: 'ratio',
    default: DEFAULT_THRESHOLD_RATIO,
    defaultText: '0.9',
    range: 'ratio in (0, 1], step 0.01',
    field: z => z.number().step(0.01).min(0.01).max(1).default(DEFAULT_THRESHOLD_RATIO).volatile(),
  },
  {
    key: 'headroomTokens',
    kind: 'nonNegativeInteger',
    default: DEFAULT_HEADROOM_TOKENS,
    defaultText: 'unset (upstream default 32768)',
    range: 'integer >= 0',
    field: z => z.number().step(1).min(0).volatile(),
  },
  {
    key: 'retainTail',
    kind: 'boolean',
    default: false,
    defaultText: 'false',
    range: 'true or false',
    field: z => z.boolean().default(false).volatile(),
  },
  {
    key: 'retainRatio',
    kind: 'ratio',
    default: 0.16,
    defaultText: '0.16',
    range: 'ratio in (0, 1], step 0.01; below thresholdRatio only when retainTail is true; either this or retainTokens',
    field: z => z.number().step(0.01).min(0.01).max(1).volatile(),
  },
  {
    key: 'retainTokens',
    kind: 'nonNegativeInteger',
    default: undefined,
    defaultText: 'unset (the retainRatio default 0.16 governs)',
    range: 'integer >= 0; either this or retainRatio; when retainTail is true the resolved value must stay below the target thresholdTokens',
    field: z => z.number().step(1).min(0).volatile(),
  },
  {
    key: 'quoteRatio',
    kind: 'ratio',
    default: 0.16,
    defaultText: '0.16',
    range: 'ratio in (0, 1], step 0.01',
    field: z => z.number().step(0.01).min(0.01).max(1).default(0.16).volatile(),
  },
  {
    key: 'quoteTokens',
    kind: 'nonNegativeInteger',
    default: 32_768,
    defaultText: '32768',
    range: 'integer >= 0 (0 omits the quoted dialogue)',
    field: z => z.number().step(1).min(0).default(32_768).volatile(),
  },
  {
    key: 'quoteBeforeSummary',
    kind: 'boolean',
    default: false,
    defaultText: 'false',
    range: 'true or false',
    field: z => z.boolean().default(false).volatile(),
  },
  {
    key: 'includeFailedToolCalls',
    kind: 'boolean',
    default: false,
    defaultText: 'false',
    range: 'true or false',
    field: z => z.boolean().default(false).volatile(),
  },
  {
    key: 'summarizationProvider',
    kind: 'string',
    default: '',
    defaultText: "'' (inherit the routed target)",
    range: 'string; set together with summarizationModel (both empty = inherit)',
    field: z => z.string().default('').volatile(),
  },
  {
    key: 'summarizationModel',
    kind: 'string',
    default: '',
    defaultText: "'' (inherit the routed target)",
    range: 'string; set together with summarizationProvider (both empty = inherit)',
    field: z => z.string().default('').volatile(),
  },
  {
    key: 'maxTokens',
    kind: 'positiveInteger',
    default: undefined,
    defaultText: 'unset (65536, or the pressure headroom when set)',
    range: 'integer >= 1; when unset it resolves to headroomTokens when headroomTokens is set, otherwise 65536',
    field: z => z.number().step(1).min(1).volatile(),
  },
  {
    key: 'minSummaryTokens',
    kind: 'positiveInteger',
    default: undefined,
    defaultText: 'unset (derives min(16384, resolved maxTokens))',
    range: 'integer >= 1; when unset it derives min(16384, resolved maxTokens); an explicit value must not exceed the resolved maxTokens',
    field: z => z.number().step(1).min(1).volatile(),
  },
  {
    key: 'maxSummaryOmissions',
    kind: 'nonNegativeInteger',
    default: 3,
    defaultText: '3',
    range: 'integer >= 0 (0 never drops messages)',
    field: z => z.number().step(1).min(0).default(3).volatile(),
  },
  {
    key: 'summaryToolResultLimits',
    kind: 'toolResultLimits',
    default: DEFAULT_SUMMARY_TOOL_RESULT_LIMITS,
    defaultText: 'thresholdChars 2048, headChars 1536, tailChars 448',
    range: 'object {thresholdChars integer >= 1, headChars integer >= 0, tailChars integer >= 0}; headChars + 39 + tailChars <= thresholdChars',
    field: z => z.object({
      thresholdChars: z.number().step(1).min(1),
      headChars: z.number().step(1).min(0),
      tailChars: z.number().step(1).min(0),
    }).default({
      thresholdChars: 2048,
      headChars: 1536,
      tailChars: 448,
    }).volatile(),
  },
  {
    key: 'maxPressureFailures',
    kind: 'positiveInteger',
    default: 3,
    defaultText: '3',
    range: 'integer >= 1',
    field: z => z.number().step(1).min(1).default(3).volatile(),
  },
  {
    key: 'maxOverflowRetries',
    kind: 'nonNegativeInteger',
    default: 1,
    defaultText: '1',
    range: 'integer >= 0 (0 disables overflow recovery)',
    field: z => z.number().step(1).min(0).default(1).volatile(),
  },
  {
    key: 'modelPolicies',
    kind: 'modelPolicies',
    default: Object.freeze([]),
    defaultText: '[]',
    range: 'array of {provider, model, ...policy}; provider and model non-empty and unique per entry; the policy keys are thresholdRatio, headroomTokens, retainTail, retainRatio, retainTokens, quoteRatio, quoteTokens, quoteBeforeSummary, includeFailedToolCalls, summarizationProvider, summarizationModel, maxTokens, minSummaryTokens, maxSummaryOmissions, summaryToolResultLimits, maxPressureFailures, maxOverflowRetries',
    field: z => z.array(z.object({
      provider: z.string().required(),
      model: z.string().required(),
      thresholdRatio: z.number().step(0.01).min(0.01).max(1),
      headroomTokens: z.number().step(1).min(0),
      retainTail: z.boolean(),
      retainRatio: z.number().step(0.01).min(0.01).max(1),
      retainTokens: z.number().step(1).min(0),
      quoteRatio: z.number().step(0.01).min(0.01).max(1),
      quoteTokens: z.number().step(1).min(0),
      quoteBeforeSummary: z.boolean(),
      includeFailedToolCalls: z.boolean(),
      summarizationProvider: z.string(),
      summarizationModel: z.string(),
      maxTokens: z.number().step(1).min(1),
      minSummaryTokens: z.number().step(1).min(1),
      maxSummaryOmissions: z.number().step(1).min(0),
      summaryToolResultLimits: z.object({
        thresholdChars: z.number().step(1).min(1),
        headChars: z.number().step(1).min(0),
        tailChars: z.number().step(1).min(0),
      }),
      maxPressureFailures: z.number().step(1).min(1),
      maxOverflowRetries: z.number().step(1).min(0),
    })).default([]).volatile(),
  },
  {
    key: 'auto',
    kind: 'boolean',
    default: true,
    defaultText: 'true',
    range: 'true or false',
    field: z => z.boolean().default(true).volatile(),
  },
])

/** The nineteen owned keys, in the order the settings page and `projectedTune()` use. */
export const TUNE_KEYS = Object.freeze(OPTION_SPECS.map(option => option.key))

/**
 * Public option metadata: key, kind, code default, its default text, and the
 * allowed range. This is the single source the client dictionary, README and
 * CONTRACT tables are checked against.
 */
export const TUNE_OPTIONS = Object.freeze(OPTION_SPECS.map(option => Object.freeze({
  key: option.key,
  kind: option.kind,
  default: option.default,
  defaultText: option.defaultText,
  range: option.range,
})))

/**
 * Upstream `compaction-basic` code defaults, used for every key a preset's
 * `compaction-basic` child does not declare
 * (`packages/compaction/compaction-basic/src/config.ts:22,25,28,31,34,37,39,40,110,113,154-167`).
 * `undefined` means "unset upstream": retention then falls back to
 * `retainRatio`, `minSummaryTokens` derives `min(16384, resolved maxTokens)`,
 * and `maxTokens` resolves to a configured `headroomTokens` or, when none is
 * configured, to `65536` (`config.ts:110`).
 */
export const DEFAULT_TUNE = Object.freeze(Object.fromEntries(
  OPTION_SPECS.map(option => [option.key, option.default]),
))

/** Plugin name of the mounted row this tuner owns the config of. */
export const COMPACTION_PLUGIN = '@deepseek-ai/dsh-compaction-basic'

/**
 * `FiberState.ACTIVE` in the vendored Cordis enum. Kept as a number so the Host
 * supplies the loader and this module needs no Cordis import.
 */
const ACTIVE_FIBER_STATE = 2

/**
 * Backoff for a mounted entry whose fiber is still settling, in milliseconds.
 * One retry per delay, then one warning. A preset tree mounts asynchronously,
 * so the entry-init event regularly arrives before its plugin is active.
 */
export const APPLY_BACKOFF = Object.freeze([50, 100, 250, 500, 1000])

/**
 * The schema the settings page renders and the loader validates against.
 *
 * One field per owned option, all volatile: `volatileForm()` only descends an
 * object root, so a transform/refine/union anywhere here would cost the whole
 * settings section. Their per-field shape is also what makes a bad edit
 * impossible to persist — the settings service resolves the row's own fiber
 * runtime before writing, and `.step()`/`.min()`/`.max()` run there.
 *
 * `retainRatio`, `retainTokens`, `maxTokens` and `minSummaryTokens` deliberately
 * have no `.default()`: see `OPTION_SPECS`.
 */
export const Config = z === undefined ? undefined : z.object(Object.fromEntries(
  OPTION_SPECS.map(option => [option.key, option.field(z)]),
))

/** Plugin name reported to the Host loader; also the settings and locale namespace. */
export const name = 'compaction-tuner'

/** Services this plugin needs mounted before it can reach the entry tree. */
export const inject = ['loader']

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
 * Render any value for a diagnostic message.
 * @param {unknown} value - the offending value.
 * @returns {string} a short, JSON-flavored rendering (so strings are quoted).
 */
function describe(value) {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value)
  if (typeof value === 'boolean' || value === null) return String(value)
  if (value === undefined) return 'undefined'
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

/**
 * Message of a thrown value without assuming it is an `Error`.
 * @param {unknown} error - the thrown value.
 * @returns {string} its message or its string form.
 */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Read a possibly-volatile config field.
 *
 * `.volatile()` wraps its value, so a configured value and an absent key are
 * both wrapper objects; only `.get()` tells them apart (`undefined` versus a
 * number). Plain values pass through, for direct callers and tests.
 * @param {unknown} value - the raw or wrapped config field.
 * @returns {unknown} the underlying value, or `undefined` when absent.
 */
export function volatileValue(value) {
  if (value === undefined || value === null) return undefined
  return typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
}

/**
 * One tune value, with the code default standing in for an undeclared key.
 * @param {unknown} source - a possibly-volatile config object.
 * @param {string} key - one of `TUNE_KEYS`.
 * @returns {unknown} the live value, or `DEFAULT_TUNE[key]` when the key is
 *   absent (`undefined` for `retainTokens` and `maxTokens`, which are unset
 *   upstream).
 */
function tuneValue(source, key) {
  const value = volatileValue(source?.[key])
  // `summaryToolResultLimits` is one managed object whose missing members
  // inherit the upstream defaults, so read it through the same merge upstream
  // applies before it validates the fit.
  if (key === 'summaryToolResultLimits') {
    return mergeToolResultLimits(DEFAULT_SUMMARY_TOOL_RESULT_LIMITS, value)
  }
  if (value === undefined) return DEFAULT_TUNE[key]
  // `-0` is the same number as `0` but serializes and compares surprisingly;
  // normalize it ONLY here, where a value is already present, so an absent
  // optional field is never materialized (that would break the retention XOR).
  return value === 0 ? 0 : value
}

/**
 * Unwrap every owned field of a possibly-volatile config, preserving absence.
 *
 * `tuneValue()` cannot answer "was this key explicitly set?" for keys that have
 * a code default, and the `retainRatio` XOR `retainTokens` rule needs exactly
 * that: a schemastery `.default()` is materialized into the running config, so
 * presence has to be read from the raw value.
 * @param {unknown} source - a possibly-volatile config object.
 * @returns {Record<string, unknown>} one entry per `TUNE_KEYS`, `undefined` for absent.
 */
export function rawTune(source) {
  const raw = {}
  for (const key of TUNE_KEYS) raw[key] = volatileValue(source?.[key])
  return raw
}

/**
 * Deep-clone plain data, keeping every other value exactly as it was.
 *
 * `structuredClone` would rebuild a class instance as a plain object; this
 * clone passes anything with a non-plain prototype through untouched, which is
 * what "everything else preserved verbatim" needs for `{__jsExpr}` maps and any
 * opaque value a profile put in a row.
 * @param {unknown} value - the value to clone.
 * @returns {unknown} the clone.
 */
function deepClone(value) {
  if (Array.isArray(value)) return value.map(deepClone)
  if (value === null || typeof value !== 'object') return value
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return value
  const result = {}
  for (const [key, child] of Object.entries(value)) result[key] = deepClone(child)
  return result
}

/**
 * Read the live values from this plugin's own (possibly wrapped) config,
 * filling absent keys with `DEFAULT_TUNE`; a volatile in-place edit is visible on read.
 *
 * Exported helper used by `verify.mjs`, not by the apply pass, which reads the
 * raw row config itself (`ctx.fiber?.config ?? config`) to keep absent keys distinct.
 * @param {object} [config] - the row config.
 * @returns {Record<string, unknown>} the live values, with `DEFAULT_TUNE` for
 *   absent keys.
 */
export function liveTune(config = {}) {
  const values = {}
  for (const key of TUNE_KEYS) values[key] = tuneValue(config, key)
  return values
}

/**
 * The exact `compaction-basic` child config one tune is projected onto.
 *
 * Four rules do not simply copy a live value:
 *
 * - the retention pair is atomic. When a live `retainTokens` exists the result
 *   carries `retainTokens` and NO `retainRatio`; otherwise it carries
 *   `retainRatio` and NO `retainTokens`, because upstream rejects the two
 *   together (`packages/compaction/compaction-basic/src/config.ts:420-422`).
 * - `maxTokens` is DERIVED when unset, exactly as upstream resolves it:
 *   `config.maxTokens ?? config.headroomTokens ?? 65536` (`config.ts:110`).
 *   The tuner materializes the upstream effective defaults into the child:
 *   when the tuner row leaves `headroomTokens` unset it projects the upstream
 *   default `32768`, and then projects `maxTokens: 65536` (NOT `32768`, which
 *   is what upstream would derive if the child received an explicit `32768`
 *   headroom). When the tuner row sets `headroomTokens`, an unset `maxTokens`
 *   follows that headroom. It never reads the child's headroom (see CONTRACT
 *   "maxTokens derivation").
 * - `minSummaryTokens` is omitted while unset so upstream derives it per scope
 *   (`min(16384, resolved maxTokens)`, `config.ts:352-360`); a tune that gives
 *   it explicitly projects that value.
 * - `summaryToolResultLimits` is projected as a FULL object: missing members of
 *   a partial stored value inherit the upstream defaults
 *   (`config.ts:40,116-120`), so the child never sees a different merge.
 * - `modelPolicies` is UNMANAGED while the live table is empty: the key is
 *   omitted, so a preset's own per-model table is neither replaced nor removed
 *   (`managesModelPolicies()`). A non-empty live table is projected as one
 *   array and replaces whatever the child had.
 * @param {object} [values] - a tune (possibly volatile-wrapped).
 * @returns {Record<string, unknown>} the child keys to write, all defined
 *   except the optional `minSummaryTokens`, which is omitted while unset.
 */
export function projectedTune(values = {}) {
  // Read the RAW headroom and maxTokens: an absent `headroomTokens` is "no
  // configured headroom" and makes an unset `maxTokens` fall back to
  // `DEFAULT_SUMMARY_TOKENS`, while an explicit `32768` makes it follow that
  // headroom, exactly as upstream resolves `config.maxTokens ?? config.headroomTokens
  // ?? 65536` (`config.ts:110`).
  const rawHeadroom = volatileValue(values?.headroomTokens)
  const rawMaxTokens = volatileValue(values?.maxTokens)
  const headroomTokens = rawHeadroom === undefined
    ? DEFAULT_HEADROOM_TOKENS
    : (rawHeadroom === 0 ? 0 : rawHeadroom)
  const retainTokens = tuneValue(values, 'retainTokens')
  const maxTokens = rawMaxTokens !== undefined
    ? (rawMaxTokens === 0 ? 0 : rawMaxTokens)
    : (rawHeadroom === undefined ? DEFAULT_SUMMARY_TOKENS : headroomTokens)
  const minSummaryTokens = tuneValue(values, 'minSummaryTokens')
  const projected = {
    thresholdRatio: tuneValue(values, 'thresholdRatio'),
    headroomTokens,
    retainTail: tuneValue(values, 'retainTail'),
    quoteRatio: tuneValue(values, 'quoteRatio'),
    quoteTokens: tuneValue(values, 'quoteTokens'),
    quoteBeforeSummary: tuneValue(values, 'quoteBeforeSummary'),
    includeFailedToolCalls: tuneValue(values, 'includeFailedToolCalls'),
    summarizationProvider: tuneValue(values, 'summarizationProvider'),
    summarizationModel: tuneValue(values, 'summarizationModel'),
    maxTokens,
    maxSummaryOmissions: tuneValue(values, 'maxSummaryOmissions'),
    summaryToolResultLimits: tuneValue(values, 'summaryToolResultLimits'),
    maxPressureFailures: tuneValue(values, 'maxPressureFailures'),
    maxOverflowRetries: tuneValue(values, 'maxOverflowRetries'),
    auto: tuneValue(values, 'auto'),
  }
  // `minSummaryTokens` has a derived upstream default, so it is projected only
  // when the tune sets it explicitly: an explicit top-level value would
  // otherwise be inherited by every per-model entry and could exceed an entry's
  // smaller `maxTokens` (upstream rejects exactly that).
  if (minSummaryTokens !== undefined) projected.minSummaryTokens = minSummaryTokens
  if (retainTokens === undefined) projected.retainRatio = tuneValue(values, 'retainRatio')
  else projected.retainTokens = retainTokens
  if (managesModelPolicies(values)) projected.modelPolicies = deepClone(tuneValue(values, 'modelPolicies'))
  return projected
}

/**
 * Whether the live tune manages each preset's `modelPolicies` table.
 *
 * An empty table means "this install expresses no per-model policy", and the
 * tuner then leaves every preset's own table exactly as it found it. There is
 * deliberately no way to express "replace the preset's table with an empty one";
 * that is the documented trade of this rule.
 * @param {object} [values] - a tune (possibly volatile-wrapped).
 * @returns {boolean} false only when the live table is an empty array.
 */
export function managesModelPolicies(values = {}) {
  const policies = tuneValue(values, 'modelPolicies')
  return !(Array.isArray(policies) && policies.length === 0)
}

/**
 * Whether a value is a usable fraction in `(0, 1]`.
 * @param {unknown} value - the candidate.
 * @returns {boolean} true for a finite number strictly above 0 and at most 1.
 */
function isRatio(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1
}

/** Largest integer a JS number carries exactly; beyond it, arithmetic rounds silently. */
const SAFE_INTEGER_MAX = 9_007_199_254_740_991

/**
 * Whether a value is an integer `>= 0` that a JS number carries exactly.
 *
 * Stricter than upstream on purpose: upstream's `Number.isInteger(1e21)` passes,
 * and the value then loses precision on its way through YAML/JSON. A refusal is
 * cheaper than silent corruption; see CONTRACT "Honest limits".
 * @param {unknown} value - the candidate.
 * @returns {boolean} true for `0` and every safe positive integer.
 */
function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * Whether a value is an integer `>= 1` that a JS number carries exactly.
 * @param {unknown} value - the candidate.
 * @returns {boolean} true for every safe strictly positive integer.
 */
function isPositiveInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

/** The seventeen policy keys an exact-target `modelPolicies` entry may mirror. */
const POLICY_TUNE_KEYS = Object.freeze(TUNE_KEYS.filter(key => key !== 'modelPolicies' && key !== 'auto'))

/** The complete accepted key set of one `modelPolicies` entry (config.ts:80-84). */
const MODEL_POLICY_KEYS = Object.freeze(['provider', 'model', ...POLICY_TUNE_KEYS])

/** Whether a value is a non-null, non-array object. */
function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Merge a partial `summaryToolResultLimits` override over a base, mirroring
 * upstream `mergeToolResultLimits()` (config.ts:497-503).
 * @param {{thresholdChars: number, headChars: number, tailChars: number}} base - inherited budgets.
 * @param {unknown} override - a possibly partial override.
 * @returns {{thresholdChars: number, headChars: number, tailChars: number}} the merged budgets.
 */
function mergeToolResultLimits(base, override) {
  const source = isPlainRecord(override) ? override : {}
  return {
    thresholdChars: source.thresholdChars === undefined ? base.thresholdChars : source.thresholdChars,
    headChars: source.headChars === undefined ? base.headChars : source.headChars,
    tailChars: source.tailChars === undefined ? base.tailChars : source.tailChars,
  }
}

/**
 * Validate one `summaryToolResultLimits` object and the `head + marker + tail`
 * fit, mirroring `validatePolicy()` + `assertToolResultLimitsFit()`
 * (config.ts:432-444,:487-495).
 * @param {unknown} value - the candidate object.
 * @param {string} name - the diagnostic name of this scope.
 * @param {{thresholdChars: number, headChars: number, tailChars: number}} base - the inherited budgets.
 * @returns {string|undefined} a diagnostic, or `undefined` when usable.
 */
function summaryToolResultLimitsProblem(value, name, base) {
  if (!isPlainRecord(value)) {
    return `${name} must be an object, got ${describe(value)}`
  }
  for (const key of Object.keys(value)) {
    if (!SUMMARY_TOOL_RESULT_LIMIT_KEYS.includes(key)) return `${name}: unknown key "${key}"`
  }
  if (value.thresholdChars !== undefined && !isPositiveInteger(value.thresholdChars)) {
    return `${name}.thresholdChars must be a positive integer no greater than ${SAFE_INTEGER_MAX}, got ${describe(value.thresholdChars)}`
  }
  if (value.headChars !== undefined && !isNonNegativeInteger(value.headChars)) {
    return `${name}.headChars must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(value.headChars)}`
  }
  if (value.tailChars !== undefined && !isNonNegativeInteger(value.tailChars)) {
    return `${name}.tailChars must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(value.tailChars)}`
  }
  const merged = mergeToolResultLimits(base, value)
  const keptChars = merged.headChars + PRUNE_MARKER_CHARS + merged.tailChars
  if (keptChars > merged.thresholdChars) {
    return `${name}: headChars + marker + tailChars (${keptChars}) must be at most thresholdChars (${merged.thresholdChars})`
  }
  return undefined
}

/**
 * Validate the policy fields shared by the top level and one `modelPolicies`
 * entry, mirroring `validatePolicy()` (`config.ts:396-451`),
 * `validateSummarizationPair()` (`config.ts:454-474`), the retained-ratio check
 * (`config.ts:324-335`), and the minimum-summary-output check
 * (`config.ts:352-360`).
 * @param {object} source - the candidate policy fields.
 * @param {string} name - the diagnostic name of this scope.
 * @param {{thresholdRatio: number, retainTail: boolean, retainTokens: unknown,
 *   retainRatio: number, maxTokensExplicit: boolean, resolvedMaxTokens: number,
 *   minSummaryTokens: unknown, summaryToolResultLimits: object}} ctx -
 *   the top-level resolution an entry inherits.
 * @returns {string|undefined} a diagnostic, or `undefined` when usable.
 */
function policyProblem(source, name, ctx) {
  const thresholdRatio = source.thresholdRatio === undefined ? ctx.thresholdRatio : source.thresholdRatio
  if (source.thresholdRatio !== undefined && !isRatio(source.thresholdRatio)) {
    return `${name}.thresholdRatio must be a finite number in (0, 1], got ${describe(source.thresholdRatio)}`
  }
  if (source.headroomTokens !== undefined && !isNonNegativeInteger(source.headroomTokens)) {
    return `${name}.headroomTokens must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(source.headroomTokens)}`
  }
  if (source.retainTail !== undefined && typeof source.retainTail !== 'boolean') {
    return `${name}.retainTail must be a boolean, got ${describe(source.retainTail)}`
  }
  const effectiveRetainTail = source.retainTail === undefined ? ctx.retainTail : source.retainTail
  const hasRatio = source.retainRatio !== undefined
  const hasTokens = source.retainTokens !== undefined
  if (hasRatio && hasTokens) {
    return `${name}: retainRatio and retainTokens are mutually exclusive`
  }
  if (hasRatio && !isRatio(source.retainRatio)) {
    return `${name}.retainRatio must be a finite number in (0, 1], got ${describe(source.retainRatio)}`
  }
  if (hasTokens && !isNonNegativeInteger(source.retainTokens)) {
    return `${name}.retainTokens must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(source.retainTokens)}`
  }
  // Upstream calls validateRatioRetention only when retainTail is effective;
  // without a tail the ratio is ignored, so a ratio at or above the threshold
  // loads fine.
  if (effectiveRetainTail && !hasTokens) {
    let ratio
    if (hasRatio) ratio = source.retainRatio
    else if (ctx.retainTokens === undefined) ratio = ctx.retainRatio
    if (ratio !== undefined && !(ratio < thresholdRatio)) {
      return `${name}.retainRatio (${String(ratio)}) must be smaller than the resolved thresholdRatio (${String(thresholdRatio)})`
    }
  }
  if (source.quoteRatio !== undefined && !isRatio(source.quoteRatio)) {
    return `${name}.quoteRatio must be a finite number in (0, 1], got ${describe(source.quoteRatio)}`
  }
  if (source.quoteTokens !== undefined && !isNonNegativeInteger(source.quoteTokens)) {
    return `${name}.quoteTokens must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(source.quoteTokens)}`
  }
  if (source.quoteBeforeSummary !== undefined && typeof source.quoteBeforeSummary !== 'boolean') {
    return `${name}.quoteBeforeSummary must be a boolean, got ${describe(source.quoteBeforeSummary)}`
  }
  if (source.includeFailedToolCalls !== undefined && typeof source.includeFailedToolCalls !== 'boolean') {
    return `${name}.includeFailedToolCalls must be a boolean, got ${describe(source.includeFailedToolCalls)}`
  }
  if (source.maxTokens !== undefined && !isPositiveInteger(source.maxTokens)) {
    return `${name}.maxTokens must be a positive integer no greater than ${SAFE_INTEGER_MAX}, got ${describe(source.maxTokens)}`
  }
  // Mirror `resolveConfig()`'s per-entry cap resolution (config.ts:122-130): an
  // entry that omits maxTokens takes the top-level cap, except that when the top
  // level itself leaves maxTokens unset an entry with headroomTokens derives its
  // cap from that headroom. Validating it HERE means the tuner never projects a
  // table whose load would throw, rather than relying on projectedTune happening
  // to emit a top-level maxTokens.
  const resolvedCap = source.maxTokens !== undefined
    ? source.maxTokens
    : (ctx.maxTokensExplicit
      ? ctx.resolvedMaxTokens
      : (source.headroomTokens !== undefined ? source.headroomTokens : ctx.resolvedMaxTokens))
  if (!isPositiveInteger(resolvedCap)) {
    return `${name}.maxTokens must resolve to a positive integer no greater than ${SAFE_INTEGER_MAX}, got ${describe(resolvedCap)}`
  }
  if (source.minSummaryTokens !== undefined && !isPositiveInteger(source.minSummaryTokens)) {
    return `${name}.minSummaryTokens must be a positive integer no greater than ${SAFE_INTEGER_MAX}, got ${describe(source.minSummaryTokens)}`
  }
  // Mirror resolveMinSummaryTokens(policy.minSummaryTokens ?? config.minSummaryTokens, policy.maxTokens ?? maxTokens).
  const configuredMinSummary = source.minSummaryTokens !== undefined ? source.minSummaryTokens : ctx.minSummaryTokens
  if (configuredMinSummary !== undefined && configuredMinSummary > resolvedCap) {
    return `${name}.minSummaryTokens (${String(configuredMinSummary)}) must not exceed maxTokens (${String(resolvedCap)})`
  }
  if (source.maxSummaryOmissions !== undefined && !isNonNegativeInteger(source.maxSummaryOmissions)) {
    return `${name}.maxSummaryOmissions must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(source.maxSummaryOmissions)}`
  }
  if (source.maxPressureFailures !== undefined && !isPositiveInteger(source.maxPressureFailures)) {
    return `${name}.maxPressureFailures must be a positive integer no greater than ${SAFE_INTEGER_MAX}, got ${describe(source.maxPressureFailures)}`
  }
  if (source.maxOverflowRetries !== undefined && !isNonNegativeInteger(source.maxOverflowRetries)) {
    return `${name}.maxOverflowRetries must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(source.maxOverflowRetries)}`
  }
  if (source.summaryToolResultLimits !== undefined) {
    const limitsProblem = summaryToolResultLimitsProblem(
      source.summaryToolResultLimits,
      `${name}.summaryToolResultLimits`,
      ctx.summaryToolResultLimits,
    )
    if (limitsProblem !== undefined) return limitsProblem
  }
  const provider = source.summarizationProvider
  const model = source.summarizationModel
  if (provider !== undefined && typeof provider !== 'string') {
    return `${name}.summarizationProvider must be a string, got ${describe(provider)}`
  }
  if (model !== undefined && typeof model !== 'string') {
    return `${name}.summarizationModel must be a string, got ${describe(model)}`
  }
  if (provider !== undefined || model !== undefined) {
    if (provider === undefined || model === undefined || (provider.length === 0) !== (model.length === 0)) {
      return `${name}: summarizationProvider and summarizationModel must be set together as an empty or non-empty pair`
    }
  }
  return undefined
}

/**
 * Validate an exact-target `modelPolicies` table, mirroring
 * `resolveModelPolicies()`/`assertModelPolicy()` (`config.ts:363-393`): an array
 * of objects with non-empty `provider`/`model`, no unknown keys, and no
 * duplicate provider/model target.
 * @param {unknown} configured - the candidate table.
 * @param {object} ctx - the top-level policy context an entry inherits.
 * @returns {string|undefined} a diagnostic, or `undefined` when usable.
 */
function modelPoliciesProblem(configured, ctx) {
  if (configured === undefined) return undefined
  if (!Array.isArray(configured)) return `modelPolicies must be an array, got ${describe(configured)}`
  const seen = new Set()
  for (const [index, source] of configured.entries()) {
    const name = `modelPolicies[${index}]`
    if (source === null || typeof source !== 'object' || Array.isArray(source)) {
      return `${name} must be an object, got ${describe(source)}`
    }
    for (const key of Object.keys(source)) {
      if (!MODEL_POLICY_KEYS.includes(key)) return `${name}: unknown key "${key}"`
    }
    if (typeof source.provider !== 'string' || source.provider.length === 0) {
      return `${name}.provider must be a non-empty string`
    }
    if (typeof source.model !== 'string' || source.model.length === 0) {
      return `${name}.model must be a non-empty string`
    }
    const target = `${source.provider}\u0000${source.model}`
    if (seen.has(target)) return `duplicate model policy for ${source.provider}/${source.model}`
    seen.add(target)
    const problem = policyProblem(source, name, ctx)
    if (problem !== undefined) return problem
  }
  return undefined
}

/**
 * Diagnose a tune before anything is written.
 *
 * This is where every CROSS-field rule lives, because no single schemastery
 * field can express them and the root has to stay a plain object:
 * `retainRatio < thresholdRatio` when `retainTail` is true
 * (`config.ts:324-335`), `retainRatio` XOR `retainTokens` (`config.ts:420-422`),
 * the summarization pair (`config.ts:454-474`), the derived `maxTokens`
 * positive-integer rule (`config.ts:110-111`), `minSummaryTokens <= maxTokens`
 * per scope (`config.ts:352-360,:138-142`), the `summaryToolResultLimits` fit
 * (`config.ts:487-495`), and the `modelPolicies` table rules
 * (`config.ts:363-393`). The capacity-dependent rule "resolved `retainTokens`
 * must stay below the target `thresholdTokens`" (`config.ts:267-291`) cannot be
 * checked here: it needs the routed model's context window, which is not
 * available before a turn starts.
 * @param {object} [values] - a tune (possibly volatile-wrapped).
 * @returns {string|undefined} a diagnostic, or `undefined` when the tune is usable.
 */
export function tuneProblem(values = {}) {
  const raw = rawTune(values)
  const thresholdRatio = raw.thresholdRatio === undefined ? DEFAULT_TUNE.thresholdRatio : raw.thresholdRatio
  if (!isRatio(thresholdRatio)) {
    return `thresholdRatio must be a finite number in (0, 1], got ${describe(thresholdRatio)}`
  }
  const headroomTokens = raw.headroomTokens === undefined ? DEFAULT_TUNE.headroomTokens : raw.headroomTokens
  if (!isNonNegativeInteger(headroomTokens)) {
    return `headroomTokens must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(headroomTokens)}`
  }
  const retainTail = raw.retainTail === undefined ? DEFAULT_TUNE.retainTail : raw.retainTail
  if (typeof retainTail !== 'boolean') {
    return `retainTail must be a boolean, got ${describe(retainTail)}`
  }
  if (raw.retainRatio !== undefined && raw.retainTokens !== undefined) {
    return 'retainRatio and retainTokens are mutually exclusive'
  }
  if (raw.retainRatio !== undefined && !isRatio(raw.retainRatio)) {
    return `retainRatio must be a finite number in (0, 1], got ${describe(raw.retainRatio)}`
  }
  if (raw.retainTokens !== undefined && !isNonNegativeInteger(raw.retainTokens)) {
    return `retainTokens must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(raw.retainTokens)}`
  }
  if (retainTail && raw.retainTokens === undefined) {
    const retainRatio = raw.retainRatio === undefined ? DEFAULT_TUNE.retainRatio : raw.retainRatio
    if (!(retainRatio < thresholdRatio)) {
      return `retainRatio (${String(retainRatio)}) must be smaller than thresholdRatio (${String(thresholdRatio)})`
    }
  }
  const quoteRatio = raw.quoteRatio === undefined ? DEFAULT_TUNE.quoteRatio : raw.quoteRatio
  if (!isRatio(quoteRatio)) {
    return `quoteRatio must be a finite number in (0, 1], got ${describe(quoteRatio)}`
  }
  const quoteTokens = raw.quoteTokens === undefined ? DEFAULT_TUNE.quoteTokens : raw.quoteTokens
  if (!isNonNegativeInteger(quoteTokens)) {
    return `quoteTokens must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(quoteTokens)}`
  }
  const quoteBeforeSummary = raw.quoteBeforeSummary === undefined ? DEFAULT_TUNE.quoteBeforeSummary : raw.quoteBeforeSummary
  if (typeof quoteBeforeSummary !== 'boolean') {
    return `quoteBeforeSummary must be a boolean, got ${describe(quoteBeforeSummary)}`
  }
  const includeFailedToolCalls = raw.includeFailedToolCalls === undefined ? DEFAULT_TUNE.includeFailedToolCalls : raw.includeFailedToolCalls
  if (typeof includeFailedToolCalls !== 'boolean') {
    return `includeFailedToolCalls must be a boolean, got ${describe(includeFailedToolCalls)}`
  }
  // An explicitly configured headroom is the cap when maxTokens is unset; with
  // NO configured headroom, upstream resolves maxTokens to 65536 rather than
  // the 32768 default headroom (`config.ts:110`).
  const maxTokens = raw.maxTokens !== undefined
    ? raw.maxTokens
    : (raw.headroomTokens !== undefined ? raw.headroomTokens : DEFAULT_SUMMARY_TOKENS)
  if (!isPositiveInteger(maxTokens)) {
    return `maxTokens must resolve to a positive integer no greater than ${SAFE_INTEGER_MAX} (maxTokens ?? a configured headroomTokens ?? 65536), got ${describe(maxTokens)}`
  }
  if (raw.minSummaryTokens !== undefined && !isPositiveInteger(raw.minSummaryTokens)) {
    return `minSummaryTokens must be a positive integer no greater than ${SAFE_INTEGER_MAX}, got ${describe(raw.minSummaryTokens)}`
  }
  if (raw.minSummaryTokens !== undefined && raw.minSummaryTokens > maxTokens) {
    return `minSummaryTokens (${String(raw.minSummaryTokens)}) must not exceed maxTokens (${String(maxTokens)})`
  }
  const maxSummaryOmissions = raw.maxSummaryOmissions === undefined ? DEFAULT_TUNE.maxSummaryOmissions : raw.maxSummaryOmissions
  if (!isNonNegativeInteger(maxSummaryOmissions)) {
    return `maxSummaryOmissions must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(maxSummaryOmissions)}`
  }
  let limits = mergeToolResultLimits(DEFAULT_SUMMARY_TOOL_RESULT_LIMITS, undefined)
  if (raw.summaryToolResultLimits !== undefined) {
    const limitsProblem = summaryToolResultLimitsProblem(
      raw.summaryToolResultLimits,
      'summaryToolResultLimits',
      DEFAULT_SUMMARY_TOOL_RESULT_LIMITS,
    )
    if (limitsProblem !== undefined) return limitsProblem
    limits = mergeToolResultLimits(DEFAULT_SUMMARY_TOOL_RESULT_LIMITS, raw.summaryToolResultLimits)
  }
  const maxPressureFailures = raw.maxPressureFailures === undefined ? DEFAULT_TUNE.maxPressureFailures : raw.maxPressureFailures
  if (!isPositiveInteger(maxPressureFailures)) {
    return `maxPressureFailures must be a positive integer no greater than ${SAFE_INTEGER_MAX}, got ${describe(maxPressureFailures)}`
  }
  const maxOverflowRetries = raw.maxOverflowRetries === undefined ? DEFAULT_TUNE.maxOverflowRetries : raw.maxOverflowRetries
  if (!isNonNegativeInteger(maxOverflowRetries)) {
    return `maxOverflowRetries must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(maxOverflowRetries)}`
  }
  const provider = raw.summarizationProvider === undefined ? DEFAULT_TUNE.summarizationProvider : raw.summarizationProvider
  const model = raw.summarizationModel === undefined ? DEFAULT_TUNE.summarizationModel : raw.summarizationModel
  if (typeof provider !== 'string') {
    return `summarizationProvider must be a string, got ${describe(provider)}`
  }
  if (typeof model !== 'string') {
    return `summarizationModel must be a string, got ${describe(model)}`
  }
  if ((provider.length === 0) !== (model.length === 0)) {
    return 'summarizationProvider and summarizationModel must be set together as an empty or non-empty pair'
  }
  const modelPolicies = raw.modelPolicies === undefined ? DEFAULT_TUNE.modelPolicies : raw.modelPolicies
  const policiesProblem = modelPoliciesProblem(modelPolicies, {
    thresholdRatio,
    retainTail,
    retainTokens: raw.retainTokens,
    retainRatio: raw.retainRatio === undefined ? DEFAULT_TUNE.retainRatio : raw.retainRatio,
    maxTokensExplicit: raw.maxTokens !== undefined,
    resolvedMaxTokens: maxTokens,
    minSummaryTokens: raw.minSummaryTokens,
    summaryToolResultLimits: limits,
  })
  if (policiesProblem !== undefined) return policiesProblem
  const auto = raw.auto === undefined ? DEFAULT_TUNE.auto : raw.auto
  if (typeof auto !== 'boolean') {
    return `auto must be a boolean, got ${describe(auto)}`
  }
  return undefined
}

/**
 * Whether two plain data values are structurally identical.
 * @param {unknown} left - one value.
 * @param {unknown} right - the other value.
 * @returns {boolean} true when they carry the same data.
 */
function sameValue(left, right) {
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length && left.every((value, index) => sameValue(value, right[index]))
  }
  if (left !== null && right !== null && typeof left === 'object' && typeof right === 'object') {
    const keys = Object.keys(left)
    return keys.length === Object.keys(right).length
      && keys.every(key => Object.hasOwn(right, key) && sameValue(left[key], right[key]))
  }
  return left === right
}

/**
 * Whether a mounted entry already runs the live tune.
 *
 * The comparison is on the PROJECTED config, so an entry that omits a key and
 * a tune carrying that key's code default compare equal (nothing is updated),
 * while a stale key the projection excludes — a `retainTokens` on an entry
 * whose tune uses the ratio form — counts as out of tune, because
 * `tunedChildConfig()` has to remove it for the pair to stay legal. This is
 * what keeps an unchanged Host from remounting `compaction-basic` on every
 * pass.
 *
 * Several keys are special:
 *
 * - an UNMANAGED `modelPolicies` (the live table is empty) is always equal: the
 *   projection omits the key, so a preset's own table must NOT count as a
 *   difference, or that preset would be rewritten on every pass.
 * - `minSummaryTokens` is optional and omitted while unset, so an entry that
 *   still carries an explicit value counts as out of tune (the projection has
 *   to remove it).
 * - `compactionRetries` was removed from upstream and is no longer a tuner key,
 *   so an entry that still carries it counts as out of tune and the projection
 *   removes it (upstream now rejects it as an unknown key).
 * - a key the tune manages but the entry lacks still compares against the
 *   projected default, because `projectedTune()` fills every managed key for
 *   both sides.
 * @param {object} entryConfig - the mounted entry's raw config.
 * @param {object} values - the live tune.
 * @returns {boolean} true when no update is needed.
 */
function sameTune(entryConfig, values) {
  const existing = projectedTune(entryConfig)
  const wanted = projectedTune(values)
  // Every key the live tune manages must already match. `Object.hasOwn` is not
  // needed for the others: projectedTune fills all managed keys on both sides.
  if (!Object.keys(wanted).every(key => sameValue(existing[key], wanted[key]))) return false
  const excluded = Object.hasOwn(wanted, 'retainTokens') ? 'retainRatio' : 'retainTokens'
  if (volatileValue(entryConfig?.[excluded]) !== undefined) return false
  if (!Object.hasOwn(wanted, 'minSummaryTokens')
    && volatileValue(entryConfig?.minSummaryTokens) !== undefined) return false
  return volatileValue(entryConfig?.compactionRetries) === undefined
}

/**
 * Project one mounted `compaction-basic` entry's config onto a tune.
 *
 * The spread keeps every key this tuner does not own — a summarizer override,
 * an expression map, any future field — exactly as the entry declared it. Both
 * retention keys are removed first, so the result can never carry
 * `retainRatio` and `retainTokens` side by side (`config.ts:420-422`). A stale
 * `compactionRetries` is also removed, because upstream now rejects that key
 * (`compactionRetries` is absent from `POLICY_CONFIG_KEYS`, `config.ts:52-70`),
 * and an optional `minSummaryTokens` is removed when the tune leaves it unset.
 * @param {object} [config] - the entry's current raw config.
 * @param {object} [values] - the live tune.
 * @returns {Record<string, unknown>} the config to install in memory.
 */
export function tunedChildConfig(config = {}, values = {}) {
  const source = config !== null && typeof config === 'object' && !Array.isArray(config) ? config : {}
  const next = { ...source }
  delete next.retainRatio
  delete next.retainTokens
  delete next.compactionRetries
  const projected = projectedTune(values)
  if (!Object.hasOwn(projected, 'minSummaryTokens')) delete next.minSummaryTokens
  return { ...next, ...projected }
}

/**
 * Whether an entry is still the live member of its parent group.
 *
 * A removed entry is disposed but the object survives in a plugin's target set;
 * checking the group's options list (which `EntryGroup.remove()` splices) keeps
 * a stale generation from being updated after its preset was retired.
 * @param {object} entry - a loader entry candidate.
 * @returns {boolean} true while the entry still owns its place in the group.
 */
function entryIsLive(entry) {
  const data = entry?.parent?.data
  return Array.isArray(data) && data.includes(entry.options)
}

/**
 * Human-readable target for a warning.
 * @param {object} entry - a loader entry candidate.
 * @returns {string} its row id (the preset trees all use `compaction-basic`).
 */
function entryLabel(entry) {
  return String(entry?.options?.id ?? 'compaction-basic')
}

/**
 * Apply the live tune to one mounted `compaction-basic` entry, in memory.
 *
 * The order is deliberate:
 *
 * 1. a non-target, a removed entry, and a disabled row are ignored;
 * 2. an entry that already carries the projected tune is skipped with no
 *    `Entry.update()`, so an unchanged Host performs no remount;
 * 3. the next raw config is validated with the target entry's own runtime
 *    (`fiber.resolveConfig`) before `Entry.update()` can dispose the running
 *    instance, so a field the target schema refuses never replaces a working
 *    engine;
 * 4. `Entry.update({ config }, false)` installs the config into the preset's
 *    in-memory Loader tree; its `commit()` is a no-op, so nothing is persisted.
 * @param {object} entry - the loader entry for `@deepseek-ai/dsh-compaction-basic`.
 * @param {object} values - the live tune.
 * @param {(message: string) => void} [warn] - warning sink.
 * @returns {Promise<'ignored'|'dropped'|'pending'|'skipped'|'changed'|'failed'>} the outcome.
 */
export async function applyToEntry(entry, values, warn = () => {}) {
  if (entry?.options?.name !== COMPACTION_PLUGIN) return 'ignored'
  if (!entryIsLive(entry)) return 'dropped'
  if (entry.disabled) return 'dropped'

  const fiber = entry.fiber
  // PENDING/LOADING settle by themselves; do not force `entry.init()` from
  // inside a running pass (it can await the same startup work this pass is
  // holding), and never busy-wait on the fiber.
  if (!fiber || fiber.state === 0 || fiber.state === 1) return 'pending'
  if (fiber.state === 4) return 'dropped'
  if (fiber.state !== ACTIVE_FIBER_STATE) {
    warn(`${name}: the mounted "${entryLabel(entry)}" entry is not active (state ${String(fiber.state)}); it was not tuned`)
    return 'failed'
  }

  const existing = entry.options.config ?? {}
  if (sameTune(existing, values)) return 'skipped'
  const next = tunedChildConfig(existing, values)
  try {
    fiber.resolveConfig(next)
  } catch (error) {
    warn(`${name}: the mounted "${entryLabel(entry)}" entry refused the tune: ${errorMessage(error)}`)
    return 'failed'
  }
  try {
    await entry.update({ config: next }, false)
    return 'changed'
  } catch (error) {
    warn(`${name}: the mounted "${entryLabel(entry)}" entry was not tuned: ${errorMessage(error)}`)
    return 'failed'
  }
}

/**
 * Apply the tuner to every mounted `compaction-basic` entry.
 *
 * Discovery is the `loader/entry-init` event, which fires in every Loader tree
 * as an entry is constructed (`vendor/loader/src/config/entry.ts:60`). The
 * event arrives before `EntryGroup.create()` assigns `options`, so a microtask
 * defers the name check until the row is populated. Preset compositions built
 * by `agent-preset-registry` live in their own in-memory `PresetTree`, which is
 * not reachable from this profile's Loader — the event is the supported way to
 * see those entries. An initial walk of `ctx.loader.entries()` covers rows that
 * were already mounted in the profile tree before this plugin activated.
 *
 * Three triggers schedule a pass:
 *
 * - `loader/volatile-update`, dispatched to this row's own fiber after a
 *   settings save commits volatile values;
 * - `app-boot/config-reload`, a profile-recompose fallback;
 * - `loader/entry-init` for a newly mounted preset generation.
 *
 * Passes are debounced through one `setTimeout(..., 0)`; one pass runs at a
 * time and a trigger arriving mid-pass coalesces into exactly one more pass.
 * A pass reads its values from `ctx.fiber?.config` (the live row config, which
 * the volatile commit may have replaced) and applies them with
 * `Entry.update(..., false)` only. No configuration editor is consulted and no
 * profile patch is written.
 * @param {import('@deepseek-ai/cordis').Context} ctx - the plugin context.
 * @param {object} [config] - row config; every owned option is optional and
 *   falls back to its `DEFAULT_TUNE` code default. See `TUNE_OPTIONS` for each
 *   option's kind, default and allowed range.
 */
export function apply(ctx, config = {}) {
  // The bundle ships its own page on the plugin's Plugins detail page, so
  // suppress the auto-generated generic config form for this same row;
  // otherwise the row would render a second, generic settings surface. This is
  // a HOST call by construction: only the Host can register an instance page
  // policy (`settings.configure`, see the ui-settings precedent
  // packages/client/ui-settings/src/index.ts:23-24). Guarded, because a policy
  // conflict must not fail the boot.
  ctx.inject(['settings'], child => child.effect(() => {
    try {
      return child.settings.configure({ auto: false }, ctx.fiber)
    } catch (error) {
      warn(ctx, `${name}: the automatic settings page could not be suppressed: ${errorMessage(error)}`)
      return () => {}
    }
  }))

  /** The live `compaction-basic` entries seen in this Host. */
  const targets = new Set()
  /** Pending debounce timer, if one is armed. */
  let timer
  /** Pending backoff timer for entries whose fibers are still settling. */
  let retryTimer
  /** Retries already scheduled in the current pending sequence. */
  let attempt = 0
  /** Whether a pass is in flight. */
  let running = false
  /** Whether a trigger arrived while a pass was in flight. */
  let rerun = false
  /** Whether this plugin's effects were disposed. */
  let disposed = false

  /** Cancel a pending backoff retry, if one is armed. */
  function clearRetry() {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer)
      retryTimer = undefined
    }
  }

  /** Request a pass, coalescing with one already pending or running. */
  function schedule() {
    if (disposed) return
    clearRetry()
    attempt = 0
    if (running) {
      rerun = true
      return
    }
    if (timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      void pass()
    }, 0)
  }

  /**
   * Arm one bounded retry when a mounted entry's fiber is still PENDING or
   * LOADING. The preset tree mounts asynchronously, so this is the normal
   * startup race rather than a failure.
   */
  function retry() {
    if (disposed) return
    if (attempt >= APPLY_BACKOFF.length) {
      warn(ctx, `${name}: ${APPLY_BACKOFF.length} backoff attempts exhausted with mounted entries still settling; they will be retried on the next trigger`)
      attempt = 0
      return
    }
    const delay = APPLY_BACKOFF[attempt]
    attempt += 1
    clearRetry()
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      if (disposed) return
      if (running) {
        rerun = true
        return
      }
      void pass()
    }, delay)
  }

  /** Track one entry once its options are populated. */
  function track(entry) {
    if (disposed) return
    if (entry?.options?.name !== COMPACTION_PLUGIN) return
    if (targets.has(entry)) return
    targets.add(entry)
    schedule()
  }

  /** Defer the name check past `EntryGroup.create()`'s `entry.update()`. */
  function trackLater(entry) {
    queueMicrotask(() => { track(entry) })
  }

  /** Run one pass to completion, then honor a trigger that arrived meanwhile. */
  async function pass() {
    running = true
    try {
      const values = ctx.fiber?.config ?? config
      // Diagnose the RAW row config, not `liveTune(values)`: an absent
      // `retainRatio` must stay distinguishable from a code-defaulted one for
      // the retention XOR rule.
      const problem = tuneProblem(values)
      if (problem !== undefined) {
        warn(ctx, `${name}: ${problem}; no mounted entry was changed`)
        return
      }
      let pending = false
      for (const entry of [...targets]) {
        let outcome
        try {
          outcome = await applyToEntry(entry, values, message => warn(ctx, message))
        } catch (error) {
          warn(ctx, `${name}: the mounted "${entryLabel(entry)}" entry was not tuned: ${errorMessage(error)}`)
          outcome = 'failed'
        }
        // A removed generation is dropped; a failed target stays tracked so the
        // next trigger (a tune change, or another mount) can retry it.
        if (outcome === 'dropped') targets.delete(entry)
        else if (outcome === 'pending') pending = true
      }
      if (pending) retry()
      else {
        attempt = 0
        clearRetry()
      }
    } catch (error) {
      warn(ctx, `${name}: the apply pass failed: ${errorMessage(error)}`)
    } finally {
      running = false
      if (rerun) {
        rerun = false
        schedule()
      }
    }
  }

  ctx.effect(() => () => {
    disposed = true
    rerun = false
    targets.clear()
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    clearRetry()
  }, `${name}: apply pass`)

  // This plugin's own volatile commits: the settings form's live values.
  ctx.on('loader/volatile-update', () => schedule())
  // A profile recompose can remount preset trees; re-apply after it settles.
  ctx.on('app-boot/config-reload', () => schedule())
  // Every preset child is announced here, including later generations.
  ctx.on('loader/entry-init', entry => trackLater(entry))

  // Rows already mounted in the profile tree when this plugin activated.
  try {
    for (const entry of ctx.loader?.entries?.() ?? []) track(entry)
  } catch (error) {
    warn(ctx, `${name}: the mounted entry tree could not be scanned: ${errorMessage(error)}`)
  }
}
