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

/**
 * Option keys removed from upstream `compaction-basic` over time. They are no
 * longer part of the tuner's managed surface, but an older profile or preset
 * child may still carry them. The same list applies at the top level and inside
 * a `modelPolicies` entry.
 */
export const OBSOLETE_TUNE_KEYS = Object.freeze([
  'retainAs',
  'quotePosition',
  'compactionRetries',
])

/** Membership set for `OBSOLETE_TUNE_KEYS`, shared by validation and cleanup. */
const OBSOLETE_TUNE_KEY_SET = new Set(OBSOLETE_TUNE_KEYS)

/**
 * Entries whose raw config was sanitized while their fiber was PENDING or
 * LOADING. A LOADING activation may already have read the stale config, so a
 * subsequent failure must still be eligible for the FAILED repair even though
 * `entry.options.config` is already clean.
 */
const sanitizedPendingEntries = new WeakSet()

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
 * NO field carries a concrete schemastery default. Absence is the tuner's
 * representation of "let upstream resolve it", so a schema default would
 * materialize a value into the running config and change the upstream result.
 * (The two container fields call `.default(undefined)` to clear schemastery's
 * automatic `{}`/`[]` container default as well.) That matters for every key,
 * not only the optional ones: an absent
 * `headroomTokens` lets upstream's `maxTokens` resolve to `65536` when no
 * headroom is configured (`config.ts:110`), whereas a materialized `32768`
 * would silently turn the cap into `32768`; a materialized `retainRatio` would
 * make the `retainRatio` XOR `retainTokens` rule undetectable; and a
 * materialized `minSummaryTokens` could exceed a per-model entry's smaller
 * `maxTokens`. The code defaults above are metadata for validation, the page's
 * placeholders and the docs — never values the tuner writes on the user's
 * behalf. `DEFAULT_TUNE` records `undefined` for keys whose upstream default is
 * itself "unset, resolved upstream" (`retainTokens`, `maxTokens`,
 * `minSummaryTokens`).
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
    field: z => z.number().step(0.01).min(0.01).max(1).volatile(),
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
    field: z => z.boolean().volatile(),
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
    field: z => z.number().step(0.01).min(0.01).max(1).volatile(),
  },
  {
    key: 'quoteTokens',
    kind: 'nonNegativeInteger',
    default: 32_768,
    defaultText: '32768',
    range: 'integer >= 0 (0 omits the quoted dialogue)',
    field: z => z.number().step(1).min(0).volatile(),
  },
  {
    key: 'quoteBeforeSummary',
    kind: 'boolean',
    default: false,
    defaultText: 'false',
    range: 'true or false',
    field: z => z.boolean().volatile(),
  },
  {
    key: 'includeFailedToolCalls',
    kind: 'boolean',
    default: false,
    defaultText: 'false',
    range: 'true or false',
    field: z => z.boolean().volatile(),
  },
  {
    key: 'summarizationProvider',
    kind: 'string',
    default: '',
    defaultText: "'' (inherit the routed target)",
    range: 'string; set together with summarizationModel (both empty = inherit)',
    field: z => z.string().volatile(),
  },
  {
    key: 'summarizationModel',
    kind: 'string',
    default: '',
    defaultText: "'' (inherit the routed target)",
    range: 'string; set together with summarizationProvider (both empty = inherit)',
    field: z => z.string().volatile(),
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
    field: z => z.number().step(1).min(0).volatile(),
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
    }).volatile().default(undefined),
  },
  {
    key: 'maxPressureFailures',
    kind: 'positiveInteger',
    default: 3,
    defaultText: '3',
    range: 'integer >= 1',
    field: z => z.number().step(1).min(1).volatile(),
  },
  {
    key: 'maxOverflowRetries',
    kind: 'nonNegativeInteger',
    default: 1,
    defaultText: '1',
    range: 'integer >= 0 (0 disables overflow recovery)',
    field: z => z.number().step(1).min(0).volatile(),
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
      }).default(undefined),
      maxPressureFailures: z.number().step(1).min(1),
      maxOverflowRetries: z.number().step(1).min(0),
    })).volatile().default(undefined),
  },
  {
    key: 'auto',
    kind: 'boolean',
    default: true,
    defaultText: 'true',
    range: 'true or false',
    field: z => z.boolean().volatile(),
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
 * `FiberState` values in the vendored Cordis enum. Kept as numbers so the Host
 * supplies the loader and this module needs no Cordis import.
 */
const PENDING_FIBER_STATE = 0
const LOADING_FIBER_STATE = 1
const ACTIVE_FIBER_STATE = 2
const FAILED_FIBER_STATE = 3
const DISPOSED_FIBER_STATE = 4

/**
 * Backoff for a mounted entry whose fiber is still settling, in milliseconds.
 * One retry per delay, then one warning. A preset tree mounts asynchronously,
 * so the entry-init event regularly arrives before its plugin is active.
 */
export const APPLY_BACKOFF = Object.freeze([50, 100, 250, 500, 1000])

/**
 * Delay after each failed stale-row cleanup attempt, in milliseconds. The
 * initial attempt runs immediately; these two retries make a bounded cycle of
 * three attempts. A later loader pass rearms one fresh cycle.
 */
export const STALE_CLEANUP_RETRY_MS = Object.freeze([50, 100])

/** Total cleanup attempts in one bounded cycle (initial + two retries). */
const STALE_CLEANUP_MAX_ATTEMPTS = STALE_CLEANUP_RETRY_MS.length + 1

/**
 * The schema the settings page renders and the loader validates against.
 *
 * One field per owned option, all volatile: `volatileForm()` only descends an
 * object root, so a transform/refine/union anywhere here would cost the whole
 * settings section. Their per-field shape is also what makes a bad edit
 * impossible to persist — the settings service resolves the row's own fiber
 * runtime before writing, and `.step()`/`.min()`/`.max()` run there.
 *
 * No field has a concrete default: absence means "unset upstream", see
 * `OPTION_SPECS` (the two containers use `.default(undefined)` to clear
 * schemastery's automatic empty-container default). The three known obsolete
 * keys are declared as hidden, volatile legacy fields so the settings layer
 * can see them in the stored user layer and accept an `unset` op that removes
 * them; they are never projected into a preset child.
 */
export const Config = z === undefined ? undefined : z.object({
  ...Object.fromEntries(OPTION_SPECS.map(option => [option.key, option.field(z)])),
  ...Object.fromEntries(OBSOLETE_TUNE_KEYS.map(key => [key, z.any().volatile().hidden()])),
})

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
 * Used for metadata reads and validation fallbacks only; `projectedTune()`
 * never uses this fallback, so an absent key is never written.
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
 * filling absent keys with `DEFAULT_TUNE` for display/metadata; a volatile
 * in-place edit is visible on read. This is NOT the write projection: use
 * `projectedTune()` for what is installed into a child.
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

/** Normalize negative zero to positive zero for a value that is actually set. */
function normalizeZero(value) {
  return value === 0 ? 0 : value
}

/** Whether a raw or volatile-wrapped config explicitly carries `key`. */
function hasExplicitKey(source, key) {
  if (source === null || typeof source !== 'object' || !Object.hasOwn(source, key)) return false
  const value = source[key]
  if (value === undefined) return false
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    return value.get() !== undefined
  }
  return true
}

/**
 * The known obsolete keys explicitly present on a raw or volatile config.
 * @param {unknown} source - a tune or stored user layer.
 * @returns {string[]} the obsolete keys present, in `OBSOLETE_TUNE_KEYS` order.
 */
function obsoleteKeysIn(source) {
  return OBSOLETE_TUNE_KEYS.filter(key => hasExplicitKey(source, key))
}

/**
 * Remove known obsolete keys from every plain-object entry of a
 * `modelPolicies` table, preserving provider/model-only entries and every
 * other field. Non-array tables and non-object entries pass through.
 * @param {unknown} value - a possibly obsolete-bearing table.
 * @returns {{value: unknown, changed: boolean}} the cleaned table and whether it changed.
 */
function sanitizeModelPolicies(value) {
  if (!Array.isArray(value)) return { value, changed: false }
  let changed = false
  const next = value.map((entry) => {
    if (!isPlainRecord(entry)) return entry
    const stale = OBSOLETE_TUNE_KEYS.filter(key => Object.hasOwn(entry, key))
    if (stale.length === 0) return entry
    changed = true
    const copy = { ...entry }
    for (const key of stale) delete copy[key]
    return copy
  })
  return { value: changed ? next : value, changed }
}

/** Whether any `modelPolicies` entry still carries a known obsolete key. */
function modelPoliciesHaveObsolete(value) {
  if (!Array.isArray(value)) return false
  return value.some(entry => isPlainRecord(entry)
    && OBSOLETE_TUNE_KEYS.some(key => Object.hasOwn(entry, key)))
}

/**
 * Whether a raw config still carries a known obsolete key, at the top level or
 * inside a `modelPolicies` entry.
 * @param {unknown} config - a raw child config or stored user layer.
 * @returns {boolean} true when cleanup is needed.
 */
function configHasObsoleteKeys(config) {
  return obsoleteKeysIn(config).length > 0
    || modelPoliciesHaveObsolete(volatileValue(config?.modelPolicies))
}

/**
 * Remove only the known obsolete keys from a raw child config, preserving every
 * other key (including the nineteen managed keys and unknown unmanaged keys).
 * Used before activation so an obsolete key cannot fail upstream validation
 * before the normal apply pass can clean it.
 * @param {object} [config] - the raw child config.
 * @returns {Record<string, unknown>} a shallow copy without obsolete keys.
 */
function stripObsoleteKeys(config = {}) {
  const source = config !== null && typeof config === 'object' && !Array.isArray(config) ? config : {}
  const next = { ...source }
  for (const key of OBSOLETE_TUNE_KEYS) delete next[key]
  if (Object.hasOwn(next, 'modelPolicies')) {
    const sanitized = sanitizeModelPolicies(volatileValue(next.modelPolicies))
    if (sanitized.changed) next.modelPolicies = sanitized.value
  }
  return next
}

/**
 * Keep only the explicitly provided `summaryToolResultLimits` members. The
 * upstream defaults stay unprojected so an absent member keeps resolving
 * upstream rather than being frozen to today's default.
 * @param {unknown} value - the explicit field value.
 * @returns {unknown} an object with only provided known members, or the value unchanged.
 */
function explicitSummaryToolResultLimits(value) {
  if (!isPlainRecord(value)) return value
  const result = {}
  let hasMember = false
  for (const key of SUMMARY_TOOL_RESULT_LIMIT_KEYS) {
    if (Object.hasOwn(value, key) && value[key] !== undefined) {
      result[key] = normalizeZero(value[key])
      hasMember = true
    }
  }
  return hasMember ? result : undefined
}

/**
 * The exact `compaction-basic` child config one tune is projected onto.
 *
 * Projection is EXPLICIT-ONLY: a key the user did not set is omitted from the
 * result (and removed from the child), so upstream's own default resolves it.
 * The tuner never materializes `headroomTokens`, `maxTokens`, `retainRatio`,
 * `minSummaryTokens` or merged `summaryToolResultLimits` defaults on the
 * user's behalf.
 *
 * The remaining rules are:
 *
 * - `summaryToolResultLimits` keeps only the members explicitly provided; a
 *   missing member inherits upstream's default (`config.ts:40,116-120`).
 * - `modelPolicies` is UNMANAGED while the table is absent or empty: the key
 *   is omitted, so a preset's own per-model table is neither replaced nor
 *   removed (`managesModelPolicies()`). A non-empty table is projected as one
 *   array, with known obsolete keys stripped from its entries.
 * - the retention pair stays atomic because `tuneProblem()` rejects a tune
 *   that sets both; explicit-only projection therefore emits whichever one the
 *   tune sets, or neither.
 * @param {object} [values] - a tune (possibly volatile-wrapped).
 * @returns {Record<string, unknown>} the child keys to write, only for keys
 *   explicitly set on the tune.
 */
export function projectedTune(values = {}) {
  const projected = {}
  for (const key of TUNE_KEYS) {
    if (key === 'modelPolicies') {
      if (!managesModelPolicies(values)) continue
      const policies = volatileValue(values?.modelPolicies)
      projected.modelPolicies = deepClone(sanitizeModelPolicies(policies).value)
      continue
    }
    const raw = volatileValue(values?.[key])
    if (raw === undefined) continue
    if (key === 'summaryToolResultLimits') {
      const limits = explicitSummaryToolResultLimits(raw)
      if (limits !== undefined) projected[key] = limits
      continue
    }
    projected[key] = normalizeZero(raw)
  }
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
 * Settings path ops that remove known obsolete keys from a stored tuner row.
 *
 * Only the obsolete keys are touched: an explicit valid choice such as
 * `thresholdRatio: 0.3` or `headroomTokens: 65536` stays exactly as stored.
 * `modelPolicies` is rewritten as a whole array when any entry carries an
 * obsolete key, which is the shape `settings.mutate()` accepts for an array.
 * @param {unknown} user - the stored user layer of the tuner row.
 * @returns {Array<{op: 'unset', path: string[]} | {op: 'set', path: string[], value: unknown}>}
 *   the ops to apply, or an empty array when nothing is stale.
 */
export function staleRowOps(user) {
  const ops = []
  for (const key of obsoleteKeysIn(user)) ops.push({ op: 'unset', path: [key] })
  const policies = volatileValue(user?.modelPolicies)
  const sanitized = sanitizeModelPolicies(policies)
  if (sanitized.changed) {
    ops.push({ op: 'set', path: ['modelPolicies'], value: deepClone(sanitized.value) })
  }
  return ops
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
      // Known obsolete keys are tolerated here so a stored tune carrying one
      // does not block every pass; the projection and row cleanup remove them.
      if (OBSOLETE_TUNE_KEY_SET.has(key)) continue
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
 * The comparison is on the EXPLICIT projection: every key the tune sets must
 * match the entry, and every managed key the tune does not set must be ABSENT
 * from the entry. A managed key the tune leaves unset is therefore removed
 * from the entry, so upstream's own default applies.
 * This is what keeps an unchanged Host from remounting `compaction-basic` on
 * every pass, while still cleaning a child left behind by an earlier tune.
 *
 * Several keys are special:
 *
 * - an UNMANAGED `modelPolicies` (the live table is empty) is skipped by the
 *   absence rule: the projection omits the key, so a preset's own table must
 *   NOT count as a difference, or that preset would be rewritten on every pass.
 *   A nested obsolete key still counts as out of tune so it can be stripped.
 * - every known obsolete key on the entry, top level or nested in
 *   `modelPolicies`, counts as out of tune and the projection removes it.
 * @param {object} entryConfig - the mounted entry's raw config.
 * @param {object} values - the live tune.
 * @returns {boolean} true when no update is needed.
 */
function sameTune(entryConfig, values) {
  const existing = projectedTune(entryConfig)
  const wanted = projectedTune(values)
  const unmanagedPolicies = !managesModelPolicies(values)
  for (const key of TUNE_KEYS) {
    if (key === 'modelPolicies' && unmanagedPolicies) continue
    if (key === 'summaryToolResultLimits') {
      // Compare the RAW limits object, not the projected one: an empty `{}` or
      // an unknown-only object must still count as a stale managed key so it
      // is removed (or replaced with only the explicit members).
      const rawLimits = volatileValue(entryConfig?.summaryToolResultLimits)
      if (Object.hasOwn(wanted, key)) {
        if (rawLimits === undefined || !sameValue(rawLimits, wanted[key])) return false
      } else if (rawLimits !== undefined) {
        return false
      }
      continue
    }
    if (Object.hasOwn(wanted, key)) {
      if (!Object.hasOwn(existing, key) || !sameValue(existing[key], wanted[key])) return false
    } else if (Object.hasOwn(existing, key)) {
      return false
    }
  }
  if (obsoleteKeysIn(entryConfig).length > 0) return false
  return !modelPoliciesHaveObsolete(volatileValue(entryConfig?.modelPolicies))
}

/**
 * Project one mounted `compaction-basic` entry's config onto a tune.
 *
 * Every managed key is removed first, then only the tune's EXPLICIT keys are
 * merged back. A key the tune leaves unset therefore disappears from the
 * child, so upstream's default applies rather than a value materialized by the
 * tuner. Known obsolete keys are removed at
 * the top level and, for an unmanaged `modelPolicies` table, from its entries.
 * The spread keeps every key this tuner does not own — a summarizer override,
 * an expression map, any future field — exactly as the entry declared it.
 * @param {object} [config] - the entry's current raw config.
 * @param {object} [values] - the live tune.
 * @returns {Record<string, unknown>} the config to install in memory.
 */
export function tunedChildConfig(config = {}, values = {}) {
  const source = config !== null && typeof config === 'object' && !Array.isArray(config) ? config : {}
  const next = { ...source }
  const unmanagedPolicies = !managesModelPolicies(values)
  for (const key of TUNE_KEYS) {
    if (key === 'modelPolicies' && unmanagedPolicies) continue
    delete next[key]
  }
  for (const key of OBSOLETE_TUNE_KEYS) delete next[key]
  if (unmanagedPolicies && Object.hasOwn(next, 'modelPolicies')) {
    const sanitized = sanitizeModelPolicies(next.modelPolicies)
    if (sanitized.changed) next.modelPolicies = sanitized.value
  }
  const projected = projectedTune(values)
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
 * Strip known obsolete keys from a raw config before the entry's fiber exists.
 *
 * `loader/entry-init` fires in the `Entry` constructor, before
 * `EntryGroup.create()` assigns `options` and before `Entry._init()` imports
 * the plugin. The deferred track microtask therefore sees the assigned
 * `options.config` while the fiber is still undefined; replacing it with a
 * copy that omits only obsolete keys lets activation validate, after which the
 * ordinary pass applies the tune and removes unset managed keys.
 * @param {object} entry - a loader entry candidate.
 */
function sanitizeBeforeActivation(entry) {
  if (entry?.options?.name !== COMPACTION_PLUGIN) return
  if (entry.fiber !== undefined) return
  const existing = entry.options.config
  if (!configHasObsoleteKeys(existing)) return
  entry.options.config = stripObsoleteKeys(existing)
}

/**
 * Best-effort cleanup for a PENDING/LOADING entry that already has a fiber.
 * The raw config is replaced on both the entry and the real Fiber when
 * obsolete keys are present, so an activation that has not resolved its config
 * yet can still succeed. `entry.fiber` is a Loader wrapper (`Object.create`
 * over the real Fiber); writing `fiber.config` would shadow the wrapper and
 * leave the real activation config stale, so a wrapper is updated through the
 * real Fiber's write-through `rawConfig` accessor. If activation already
 * failed, the FAILED repair path handles it on a later pass.
 * @param {object} entry - a loader entry candidate with a live fiber.
 * @returns {boolean} whether any raw config was changed.
 */
function sanitizePendingEntry(entry) {
  const fiber = entry.fiber
  if (!fiber || (fiber.state !== PENDING_FIBER_STATE && fiber.state !== LOADING_FIBER_STATE)) return false
  let changed = false
  if (configHasObsoleteKeys(entry.options?.config)) {
    entry.options.config = stripObsoleteKeys(entry.options.config)
    changed = true
  }
  const realFiber = fiber.ctx?.fiber ?? fiber
  if (realFiber.config !== undefined && configHasObsoleteKeys(realFiber.config)) {
    const cleaned = stripObsoleteKeys(realFiber.config)
    if (realFiber === fiber) fiber.config = cleaned
    else realFiber.rawConfig = cleaned
    changed = true
  }
  return changed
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
 *    in-memory Loader tree; its `commit()` is a no-op, so nothing is persisted;
 * 5. a FAILED entry whose raw config still carries a known obsolete key (or
 *    that was sanitized while pending/loading) is repaired through the same
 *    in-memory `Entry.update()`, because upstream rejects those keys during
 *    activation before a normal pass can clean them. A failed entry that was
 *    not sanitized and has no obsolete key is left alone and only warned about.
 * @param {object} entry - the loader entry for `@deepseek-ai/dsh-compaction-basic`.
 * @param {object} values - the live tune.
 * @param {(message: string) => void} [warn] - warning sink.
 * @returns {Promise<'ignored'|'dropped'|'pending'|'skipped'|'changed'|'failed'>} the outcome.
 */
export async function applyToEntry(entry, values, warn = () => {}) {
  if (entry?.options?.name !== COMPACTION_PLUGIN) return 'ignored'
  if (!entryIsLive(entry) || entry.disabled) {
    sanitizedPendingEntries.delete(entry)
    return 'dropped'
  }

  // A fiber-less entry may still be waiting for activation; strip obsolete keys
  // from its raw config before `EntryGroup.create()` hands it to the registry.
  sanitizeBeforeActivation(entry)
  const fiber = entry.fiber
  // PENDING/LOADING settle by themselves; do not force `entry.init()` from
  // inside a running pass (it can await the same startup work this pass is
  // holding), and never busy-wait on the fiber.
  if (!fiber || fiber.state === PENDING_FIBER_STATE || fiber.state === LOADING_FIBER_STATE) {
    if (sanitizePendingEntry(entry)) sanitizedPendingEntries.add(entry)
    return 'pending'
  }
  if (fiber.state === DISPOSED_FIBER_STATE) {
    sanitizedPendingEntries.delete(entry)
    return 'dropped'
  }
  const existing = entry.options.config ?? {}
  const realFiber = fiber.ctx?.fiber ?? fiber
  if (fiber.state === FAILED_FIBER_STATE && (
    configHasObsoleteKeys(existing)
    || configHasObsoleteKeys(realFiber.config)
    || sanitizedPendingEntries.has(entry)
  )) {
    sanitizedPendingEntries.delete(entry)
    // Upstream validation refuses known obsolete keys before the entry can
    // become ACTIVE, so the normal "already active, then update" path can
    // never clean a persisted child that failed for this reason. `Entry.update`
    // clears the failed fiber's error and restarts it with the cleaned config.
    const next = tunedChildConfig(existing, values)
    try {
      fiber.resolveConfig(next)
    } catch (error) {
      warn(`${name}: the failed mounted "${entryLabel(entry)}" entry refused the stale-key repair: ${errorMessage(error)}`)
      return 'failed'
    }
    try {
      await entry.update({ config: next }, false)
    } catch (error) {
      warn(`${name}: the failed mounted "${entryLabel(entry)}" entry was not repaired: ${errorMessage(error)}`)
      return 'failed'
    }
    if (entry.fiber?.state === ACTIVE_FIBER_STATE) return 'changed'
    warn(`${name}: the mounted "${entryLabel(entry)}" entry did not become active after stale-key repair (state ${String(entry.fiber?.state)})`)
    return 'failed'
  }
  if (fiber.state !== ACTIVE_FIBER_STATE) {
    warn(`${name}: the mounted "${entryLabel(entry)}" entry is not active (state ${String(fiber.state)}); it was not tuned`)
    return 'failed'
  }
  sanitizedPendingEntries.delete(entry)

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
 * A `loader/patch-context` listener additionally strips obsolete keys from a
 * `compaction-basic` entry's raw config before any `Entry.update()` activates
 * it, so a reconcile-style stale root/profile-layer row does not reject the
 * tuner's own saved-row cleanup write.
 *
 * Passes are debounced through one `setTimeout(..., 0)`; one pass runs at a
 * time and a trigger arriving mid-pass coalesces into exactly one more pass.
 * A pass reads its values from `ctx.fiber?.config` (the live row config, which
 * the volatile commit may have replaced) and applies them with
 * `Entry.update(..., false)` only. No configuration editor is consulted. The
 * only profile write is the bounded cleanup of known obsolete keys on this
 * tuner's own saved row, performed through `settings.mutate()` when the
 * settings service exposes it; it retries on a short timer, rearms on a later
 * pass, and triggers when the settings service appears. Explicit valid values
 * are never touched.
 * @param {import('@deepseek-ai/cordis').Context} ctx - the plugin context.
 * @param {object} [config] - row config; every owned option is optional, and
 *   an absent option is left unset in every child so upstream resolves it.
 *   See `TUNE_OPTIONS` for each option's kind, metadata default and allowed
 *   range.
 */
export function apply(ctx, config = {}) {
  // The bundle ships its own page on the plugin's Plugins detail page, so
  // suppress the auto-generated generic config form for this same row;
  // otherwise the row would render a second, generic settings surface. This is
  // a HOST call by construction: only the Host can register an instance page
  // policy (`settings.configure`, see the ui-settings precedent
  // packages/client/ui-settings/src/index.ts:23-24). Guarded, because a policy
  // conflict must not fail the boot.
  /** Settings service captured from the optional injection, for row cleanup. */
  let settingsService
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
  /** Whether the one-time stale-row cleanup has completed. */
  let staleCleanupDone = false
  /** Whether a stale-row cleanup attempt is in flight. */
  let staleCleanupInFlight = false
  /** Bounded attempts to reach the settings row while boot settles. */
  let staleCleanupAttempts = 0
  /** Pending one-shot cleanup timer, if one is armed. */
  let cleanupTimer
  /** Pending bounded retry timer for stale-row cleanup, if one is armed. */
  let cleanupRetryTimer

  ctx.inject(['settings'], child => child.effect(() => {
    settingsService = child.settings
    let configured
    try {
      configured = child.settings.configure({ auto: false }, ctx.fiber)
    } catch (error) {
      warn(ctx, `${name}: the automatic settings page could not be suppressed: ${errorMessage(error)}`)
      configured = () => {}
    }
    // A settings service that appears after this plugin activates is a fresh
    // cleanup trigger: reset the bounded cycle and try the saved row now.
    resetCleanupAttempts()
    scheduleCleanupSoon()
    return configured ?? (() => {})
  }))

  /** Reset one bounded stale-row cleanup cycle. */
  function resetCleanupAttempts() {
    staleCleanupAttempts = 0
  }

  /** Coalesce a cleanup request onto the next macrotask. */
  function scheduleCleanupSoon() {
    if (disposed || staleCleanupDone || cleanupTimer !== undefined) return
    cleanupTimer = setTimeout(() => {
      cleanupTimer = undefined
      requestCleanup()
    }, 0)
  }

  /** Arm the next bounded retry after an incomplete cleanup attempt. */
  function scheduleCleanupRetry() {
    if (disposed || staleCleanupDone || cleanupRetryTimer !== undefined) return
    const delay = STALE_CLEANUP_RETRY_MS[staleCleanupAttempts - 1]
    if (delay === undefined) return
    cleanupRetryTimer = setTimeout(() => {
      cleanupRetryTimer = undefined
      void cleanupStaleRow()
    }, delay)
  }

  /**
   * Start a cleanup attempt unless one is in flight, a retry timer is armed,
   * or the current bounded cycle is exhausted. A later loader pass can rearm
   * one fresh cycle.
   * @param {{rearm?: boolean}} [options] - rearm an exhausted cycle when true.
   */
  function requestCleanup({ rearm = false } = {}) {
    if (disposed || staleCleanupDone) return
    if (rearm && !staleCleanupInFlight && cleanupRetryTimer === undefined
      && staleCleanupAttempts >= STALE_CLEANUP_MAX_ATTEMPTS) {
      resetCleanupAttempts()
    }
    if (staleCleanupInFlight || cleanupRetryTimer !== undefined) return
    if (staleCleanupAttempts >= STALE_CLEANUP_MAX_ATTEMPTS) return
    void cleanupStaleRow()
  }

  /**
   * Remove known obsolete keys from this tuner's own saved row, once.
   *
   * The settings service exposes the raw stored user layer and its revision,
   * so only the obsolete keys are unset; explicit valid values and unknown
   * keys stay exactly as stored. `describe()` may omit this row while its
   * fiber is still settling, so a missing row or failed write arms the next
   * bounded retry (two short delays). The settings injection triggers a fresh
   * cycle when the service appears, and a later loader pass can rearm one more
   * cycle after exhaustion. The operation is guarded against re-entry because
   * the write itself emits `loader/volatile-update` and schedules another pass.
   */
  async function cleanupStaleRow() {
    if (disposed || staleCleanupDone || staleCleanupInFlight) return
    if (staleCleanupAttempts >= STALE_CLEANUP_MAX_ATTEMPTS) return
    const settings = settingsService
    if (typeof settings?.describe !== 'function' || typeof settings?.mutate !== 'function') return
    const ns = ctx.fiber?.entry?.options?.id
    if (typeof ns !== 'string' || ns.length === 0) return
    staleCleanupInFlight = true
    staleCleanupAttempts += 1
    let retryable = false
    let warned = false
    try {
      const rows = settings.describe()
      const row = Array.isArray(rows) ? rows.find(candidate => candidate?.ns === ns) : undefined
      if (row === undefined) {
        retryable = true
        if (staleCleanupAttempts >= STALE_CLEANUP_MAX_ATTEMPTS) {
          warned = true
          warn(ctx, `${name}: the saved tuner row was not found after ${STALE_CLEANUP_MAX_ATTEMPTS} cleanup attempts; obsolete keys may remain until the next loader pass or Save/Reset`)
        }
        return
      }
      const ops = staleRowOps(row.user)
      if (ops.length === 0) {
        staleCleanupDone = true
        return
      }
      await settings.mutate(ns, ops, typeof row.revision === 'number' ? row.revision : undefined)
      staleCleanupDone = true
    } catch (error) {
      retryable = true
      warned = true
      warn(ctx, `${name}: the saved tuner row still carries obsolete keys: ${errorMessage(error)}`)
    } finally {
      staleCleanupInFlight = false
      if (retryable && !staleCleanupDone) {
        if (staleCleanupAttempts < STALE_CLEANUP_MAX_ATTEMPTS) {
          scheduleCleanupRetry()
        } else if (!warned) {
          warn(ctx, `${name}: stale-row cleanup stopped after ${STALE_CLEANUP_MAX_ATTEMPTS} attempts; obsolete keys may remain until the next loader pass or Save/Reset`)
        }
      }
    }
  }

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
    sanitizeBeforeActivation(entry)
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
      requestCleanup({ rearm: true })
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
    if (cleanupTimer !== undefined) {
      clearTimeout(cleanupTimer)
      cleanupTimer = undefined
    }
    if (cleanupRetryTimer !== undefined) {
      clearTimeout(cleanupRetryTimer)
      cleanupRetryTimer = undefined
    }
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
  // A profile reconcile updates mounted entries directly, bypassing
  // `loader/entry-init`. Strip known obsolete keys from a compaction-basic
  // entry's raw config before the update activates it, so an active stale root
  // or profile-layer row cannot fail the reconcile that carries this tuner's
  // own saved-row cleanup write.
  ctx.on('loader/patch-context', async (entry, next) => {
    if (entry?.options?.name === COMPACTION_PLUGIN && configHasObsoleteKeys(entry.options.config)) {
      entry.options.config = stripObsoleteKeys(entry.options.config)
    }
    return next()
  })
  // Every preset child is announced here, including later generations.
  ctx.on('loader/entry-init', entry => trackLater(entry))

  // Rows already mounted in the profile tree when this plugin activated.
  try {
    for (const entry of ctx.loader?.entries?.() ?? []) track(entry)
  } catch (error) {
    warn(ctx, `${name}: the mounted entry tree could not be scanned: ${errorMessage(error)}`)
  }

  // The initial pass may not run when the profile has no compaction entries,
  // so schedule the bounded stale-row cleanup independently after this
  // plugin's fiber becomes ready. The settings injection above also triggers
  // a fresh cycle if that service appears later.
  scheduleCleanupSoon()
}
