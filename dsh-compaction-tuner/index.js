/**
 * Host half of `dsh-compaction-tuner`: one tune for every agent preset.
 *
 * A profile may declare several `@deepseek-ai/dsh-agent-preset` rows, and each
 * carries its own `compaction-basic` child with its own policy — the request
 * pressure fraction, the retention budget, the summarization target, the retry
 * counts, the per-model override table, and the on/off switch. Tuning them by
 * hand means editing the same values in every preset patch, and forgetting one
 * preset leaves it on different compaction behavior. This plugin owns the full
 * eleven-key policy surface in its OWN row (`OPTION_SPECS`, each option with its
 * upstream code default and its allowed range) and applies it **in memory** to
 * every mounted `compaction-basic` entry, so the page under Settings is the
 * single control and no preset row is rewritten.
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
 * - The cross-field rules (`retainRatio < thresholdRatio`, `retainRatio` XOR
 *   `retainTokens`, the summarization pair, the derived `maxTokens` bound, and
 *   the `modelPolicies` table rules) cannot live in `Config`:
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
 * - `thresholdRatio`, `retainRatio`: `assertRatio`, `(0, 1]` (config.ts:358-361,
 *   called at :288,:290); `retainRatio` must additionally resolve below
 *   `thresholdRatio` (config.ts:230-241) and is mutually exclusive with
 *   `retainTokens` (config.ts:292-294). The tuner's own schema narrows both
 *   ratios to a `0.01` step inside `0.01`-`1`, so the page's copy says so.
 * - `headroomTokens`, `retainTokens`: non-negative integers (config.ts:352-356,
 *   :289,:291); `retainRatio` XOR `retainTokens`.
 * - `maxTokens`: `config.maxTokens ?? headroomTokens` (config.ts:76), so its code
 *   default is DERIVED, not a constant: `65536` only while headroom is 65536. The
 *   resolved value must be a positive integer (config.ts:346-350, :77).
 * - `summarizationProvider`/`summarizationModel`: `''` (config.ts:102-103), set
 *   together as an empty or non-empty pair (config.ts:306-327).
 * - `compactionRetries` `1` (config.ts:105), `maxOverflowRetries` `1`
 *   (config.ts:106): non-negative integers (config.ts:296-301).
 * - `modelPolicies` `[]` (config.ts:244-245): array of exact-target overrides
 *   with non-empty, duplicate-free provider/model (config.ts:246-258, :340-344).
 * - `auto` `true` (config.ts:108): boolean (config.ts:71-73).
 *
 * `retainTokens` and `maxTokens` deliberately carry NO schema default: their
 * absence is meaningful (retention falls back to `retainRatio`, `maxTokens` falls
 * back to `headroomTokens`), and a schemastery `.default()` would be materialized
 * into the running config, which would make the `retainRatio` XOR `retainTokens`
 * rule undetectable. `DEFAULT_TUNE` still records their code default as
 * `undefined` — "unset, resolved upstream".
 *
 * `field(z)` is the exact schemastery field, `.volatile()` included: a settings
 * edit commits into the running fiber without a remount.
 */
const OPTION_SPECS = Object.freeze([
  {
    key: 'thresholdRatio',
    kind: 'ratio',
    default: 0.8,
    defaultText: '0.8',
    range: 'ratio in (0, 1], step 0.01',
    field: z => z.number().step(0.01).min(0.01).max(1).default(0.8).volatile(),
  },
  {
    key: 'headroomTokens',
    kind: 'nonNegativeInteger',
    default: 65_536,
    defaultText: '65536',
    range: 'integer >= 0',
    field: z => z.number().step(1).min(0).default(65_536).volatile(),
  },
  {
    key: 'retainRatio',
    kind: 'ratio',
    default: 0.16,
    defaultText: '0.16',
    range: 'ratio in (0, 1], step 0.01; below thresholdRatio; either this or retainTokens',
    field: z => z.number().step(0.01).min(0.01).max(1).volatile(),
  },
  {
    key: 'retainTokens',
    kind: 'nonNegativeInteger',
    default: undefined,
    defaultText: 'unset (the retainRatio default 0.16 governs)',
    range: 'integer >= 0; either this or retainRatio; the resolved value must stay below the target thresholdTokens',
    field: z => z.number().step(1).min(0).volatile(),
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
    defaultText: 'unset (derives from headroomTokens: 65536)',
    range: 'integer >= 1; when unset it resolves to the effective headroomTokens',
    field: z => z.number().step(1).min(1).volatile(),
  },
  {
    key: 'compactionRetries',
    kind: 'nonNegativeInteger',
    default: 1,
    defaultText: '1',
    range: 'integer >= 0',
    field: z => z.natural().default(1).volatile(),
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
    range: 'array of {provider, model, thresholdRatio, headroomTokens, retainRatio, retainTokens, summarizationProvider, summarizationModel, maxTokens, compactionRetries, maxOverflowRetries}; provider and model non-empty and unique per entry',
    field: z => z.array(z.object({
      provider: z.string().required(),
      model: z.string().required(),
      thresholdRatio: z.number().step(0.01).min(0.01).max(1),
      headroomTokens: z.number().step(1).min(0),
      retainRatio: z.number().step(0.01).min(0.01).max(1),
      retainTokens: z.number().step(1).min(0),
      summarizationProvider: z.string(),
      summarizationModel: z.string(),
      maxTokens: z.number().step(1).min(1),
      compactionRetries: z.number().step(1).min(0),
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

/** The eleven owned keys, in the order the settings page and `projectedTune()` use. */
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
 * (`packages/compaction/compaction-basic/src/config.ts:20,23,75-76,102-103,105-108,244-245`).
 * `undefined` means "unset upstream": retention then falls back to
 * `retainRatio`, and `maxTokens` resolves to `headroomTokens`.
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
 * `compactionRetries` uses `natural()` (= `number().step(1).min(0)`), which is
 * what refuses `1.5`. `retainRatio` and `retainTokens` deliberately have no
 * `.default()`: see `OPTION_SPECS`.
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
 * Read the live values from this plugin's own (possibly wrapped) config.
 *
 * Called at pass time, not captured at `apply()` time: a volatile settings edit
 * is committed into the same config object in place, so this sees the newest
 * value without the plugin having been remounted.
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
 * Three rules do not simply copy a live value:
 *
 * - the retention pair is atomic. When a live `retainTokens` exists the result
 *   carries `retainTokens` and NO `retainRatio`; otherwise it carries
 *   `retainRatio` and NO `retainTokens`, because upstream rejects the two
 *   together (`packages/compaction/compaction-basic/src/config.ts:292-294`).
 * - `maxTokens` is DERIVED when unset, exactly as upstream resolves it:
 *   `config.maxTokens ?? headroomTokens` (`config.ts:76`). It is derived from
 *   the TUNER ROW's effective headroom (or an explicit tuner `maxTokens`), not
 *   from the child's: preserving a child's own resolved cap holds only when the
 *   child's `headroomTokens` equals the tuner's (see CONTRACT "maxTokens
 *   derivation").
 * - `modelPolicies` is UNMANAGED while the live table is empty: the key is
 *   omitted, so a preset's own per-model table is neither replaced nor removed
 *   (`managesModelPolicies()`). A non-empty live table is projected as one
 *   array and replaces whatever the child had.
 * @param {object} [values] - a tune (possibly volatile-wrapped).
 * @returns {Record<string, unknown>} the child keys to write, all defined.
 */
export function projectedTune(values = {}) {
  const headroomTokens = tuneValue(values, 'headroomTokens')
  const retainTokens = tuneValue(values, 'retainTokens')
  const maxTokens = tuneValue(values, 'maxTokens')
  const projected = {
    thresholdRatio: tuneValue(values, 'thresholdRatio'),
    headroomTokens,
    summarizationProvider: tuneValue(values, 'summarizationProvider'),
    summarizationModel: tuneValue(values, 'summarizationModel'),
    maxTokens: maxTokens === undefined ? headroomTokens : maxTokens,
    compactionRetries: tuneValue(values, 'compactionRetries'),
    maxOverflowRetries: tuneValue(values, 'maxOverflowRetries'),
    auto: tuneValue(values, 'auto'),
  }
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

/** The nine policy keys an exact-target `modelPolicies` entry may mirror. */
const POLICY_TUNE_KEYS = Object.freeze(TUNE_KEYS.filter(key => key !== 'modelPolicies' && key !== 'auto'))

/** The complete accepted key set of one `modelPolicies` entry (config.ts:46-50). */
const MODEL_POLICY_KEYS = Object.freeze(['provider', 'model', ...POLICY_TUNE_KEYS])

/**
 * Validate the policy fields shared by the top level and one `modelPolicies`
 * entry, mirroring `validatePolicy()` (`config.ts:277-304`) and
 * `validateSummarizationPair()` (`config.ts:306-327`).
 * @param {object} source - the candidate policy fields.
 * @param {string} name - the diagnostic name of this scope.
 * @param {number} fallbackThresholdRatio - the threshold a missing
 *   `thresholdRatio` inherits.
 * @param {{maxTokensExplicit: boolean, resolvedMaxTokens: number}} capContext -
 *   the top-level resolution an entry's cap falls back to.
 * @returns {string|undefined} a diagnostic, or `undefined` when usable.
 */
function policyProblem(source, name, fallbackThresholdRatio, capContext) {
  const thresholdRatio = source.thresholdRatio === undefined ? fallbackThresholdRatio : source.thresholdRatio
  if (source.thresholdRatio !== undefined && !isRatio(source.thresholdRatio)) {
    return `${name}.thresholdRatio must be a finite number in (0, 1], got ${describe(source.thresholdRatio)}`
  }
  if (source.headroomTokens !== undefined && !isNonNegativeInteger(source.headroomTokens)) {
    return `${name}.headroomTokens must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(source.headroomTokens)}`
  }
  const hasRatio = source.retainRatio !== undefined
  const hasTokens = source.retainTokens !== undefined
  if (hasRatio && hasTokens) {
    return `${name}: retainRatio and retainTokens are mutually exclusive`
  }
  if (hasRatio && !isRatio(source.retainRatio)) {
    return `${name}.retainRatio must be a finite number in (0, 1], got ${describe(source.retainRatio)}`
  }
  if (hasRatio && !(source.retainRatio < thresholdRatio)) {
    return `${name}.retainRatio (${String(source.retainRatio)}) must be smaller than the resolved thresholdRatio (${String(thresholdRatio)})`
  }
  if (hasTokens && !isNonNegativeInteger(source.retainTokens)) {
    return `${name}.retainTokens must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(source.retainTokens)}`
  }
  if (source.maxTokens !== undefined && !isPositiveInteger(source.maxTokens)) {
    return `${name}.maxTokens must be a positive integer no greater than ${SAFE_INTEGER_MAX}, got ${describe(source.maxTokens)}`
  }
  // Mirror `resolveConfig()`'s per-entry cap resolution (config.ts:83-90): an
  // entry that omits maxTokens takes the top-level cap, except that when the top
  // level itself leaves maxTokens unset an entry with headroomTokens derives its
  // cap from that headroom. Validating it HERE means the tuner never projects a
  // table whose load would throw, rather than relying on projectedTune happening
  // to emit a top-level maxTokens.
  const resolvedCap = source.maxTokens !== undefined
    ? source.maxTokens
    : (capContext.maxTokensExplicit
      ? capContext.resolvedMaxTokens
      : (source.headroomTokens !== undefined ? source.headroomTokens : capContext.resolvedMaxTokens))
  if (!isPositiveInteger(resolvedCap)) {
    return `${name}.maxTokens must resolve to a positive integer no greater than ${SAFE_INTEGER_MAX}, got ${describe(resolvedCap)}`
  }
  if (source.compactionRetries !== undefined && !isNonNegativeInteger(source.compactionRetries)) {
    return `${name}.compactionRetries must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(source.compactionRetries)}`
  }
  if (source.maxOverflowRetries !== undefined && !isNonNegativeInteger(source.maxOverflowRetries)) {
    return `${name}.maxOverflowRetries must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(source.maxOverflowRetries)}`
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
 * `resolveModelPolicies()`/`assertModelPolicy()` (`config.ts:243-274`): an array
 * of objects with non-empty `provider`/`model`, no unknown keys, and no
 * duplicate provider/model target.
 * @param {unknown} configured - the candidate table.
 * @param {number} thresholdRatio - the top-level threshold inherited by an entry.
 * @param {{maxTokensExplicit: boolean, resolvedMaxTokens: number}} capContext -
 *   the top-level cap resolution an entry inherits.
 * @returns {string|undefined} a diagnostic, or `undefined` when usable.
 */
function modelPoliciesProblem(configured, thresholdRatio, capContext) {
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
    const problem = policyProblem(source, name, thresholdRatio, capContext)
    if (problem !== undefined) return problem
  }
  return undefined
}

/**
 * Diagnose a tune before anything is written.
 *
 * This is where every CROSS-field rule lives, because no single schemastery
 * field can express them and the root has to stay a plain object:
 * `retainRatio < thresholdRatio` (`config.ts:230-241`), `retainRatio` XOR
 * `retainTokens` (`config.ts:292-294`), the summarization pair
 * (`config.ts:306-327`), the derived `maxTokens` positive-integer rule
 * (`config.ts:76-77`), and the `modelPolicies` table rules
 * (`config.ts:243-274`). The capacity-dependent rule "resolved `retainTokens`
 * must stay below the target `thresholdTokens`" (`config.ts:198-204`) cannot be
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
  if (raw.retainRatio !== undefined && raw.retainTokens !== undefined) {
    return 'retainRatio and retainTokens are mutually exclusive'
  }
  if (raw.retainTokens !== undefined) {
    if (!isNonNegativeInteger(raw.retainTokens)) {
      return `retainTokens must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(raw.retainTokens)}`
    }
  } else {
    const retainRatio = raw.retainRatio === undefined ? DEFAULT_TUNE.retainRatio : raw.retainRatio
    if (!isRatio(retainRatio)) {
      return `retainRatio must be a finite number in (0, 1], got ${describe(retainRatio)}`
    }
    if (!(retainRatio < thresholdRatio)) {
      return `retainRatio (${String(retainRatio)}) must be smaller than thresholdRatio (${String(thresholdRatio)})`
    }
  }
  const maxTokens = raw.maxTokens === undefined ? headroomTokens : raw.maxTokens
  if (!isPositiveInteger(maxTokens)) {
    return `maxTokens must resolve to a positive integer no greater than ${SAFE_INTEGER_MAX} (maxTokens ?? headroomTokens), got ${describe(maxTokens)}`
  }
  const compactionRetries = raw.compactionRetries === undefined ? DEFAULT_TUNE.compactionRetries : raw.compactionRetries
  if (!isNonNegativeInteger(compactionRetries)) {
    return `compactionRetries must be a non-negative integer no greater than ${SAFE_INTEGER_MAX} (the largest safe integer), got ${describe(compactionRetries)}`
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
  const policiesProblem = modelPoliciesProblem(modelPolicies, thresholdRatio, {
    maxTokensExplicit: raw.maxTokens !== undefined,
    resolvedMaxTokens: maxTokens,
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
 * Two keys are special:
 *
 * - an UNMANAGED `modelPolicies` (the live table is empty) is always equal: the
 *   projection omits the key, so a preset's own table must NOT count as a
 *   difference, or that preset would be rewritten on every pass.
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
  return volatileValue(entryConfig?.[excluded]) === undefined
}

/**
 * Project one mounted `compaction-basic` entry's config onto a tune.
 *
 * The spread keeps every key this tuner does not own — a summarizer override,
 * an expression map, any future field — exactly as the entry declared it. Both
 * retention keys are removed first, so the result can never carry
 * `retainRatio` and `retainTokens` side by side (`config.ts:292-294`); that one
 * deletion is the only way this projection removes a key.
 * @param {object} [config] - the entry's current raw config.
 * @param {object} [values] - the live tune.
 * @returns {Record<string, unknown>} the config to install in memory.
 */
export function tunedChildConfig(config = {}, values = {}) {
  const source = config !== null && typeof config === 'object' && !Array.isArray(config) ? config : {}
  const next = { ...source }
  delete next.retainRatio
  delete next.retainTokens
  return { ...next, ...projectedTune(values) }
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
