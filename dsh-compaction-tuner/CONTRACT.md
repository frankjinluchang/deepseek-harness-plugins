# Frozen interface: `dsh-compaction-tuner`

Package directory: `dsh-compaction-tuner/` (installed into the active DSH profile as a bundle).
Host half: `index.js`. Client half: `client.js`. Mount patch: `cordis.patch.yml`.

## Why this exists

A profile may declare several `@deepseek-ai/dsh-agent-preset` rows, and each one carries its own
`compaction-basic` child with its own policy — `thresholdRatio`, `headroomTokens`, `retainTail`,
`retainRatio`, `retainTokens`, `quoteRatio`, `quoteTokens`, `quoteBeforeSummary`,
`includeFailedToolCalls`, `summarizationProvider`, `summarizationModel`, `maxTokens`,
`minSummaryTokens`, `maxSummaryOmissions`, `summaryToolResultLimits`, `maxPressureFailures`,
`maxOverflowRetries`, `modelPolicies`, and `auto`. Tuning them by hand means editing the same values in
every preset patch, and forgetting one preset leaves it on different compaction behaviour. This plugin
owns the full key set in its **own** row, renders it as one page on the plugin's own Plugins detail page, and applies it **in memory** to every mounted `compaction-basic` entry. Each option is documented with its **upstream code default** and its
**allowed range** (`index.js` `OPTION_SPECS`, the single source of both).

The tune is **explicit-only**: a tuner field with a stored value writes that value into every child, and
a blank field removes that managed key from every child so upstream's own default applies. The tuner
never materializes a code default into a child.

Non-goals: it is not a per-preset knob, it does not touch another profile, it is not a global setting,
and it does not touch the separate `@deepseek-ai/dsh-compaction-tool-result-pruner` sibling (its
`thresholdChars` / `headChars` / `tailChars` are out of scope; see *Honest limits*).

## Identity (do not change without updating both halves)

`file:line` references in this document are kept current with the checkout they describe; the named
symbol is authoritative, and `verify.mjs` resolves every citation against that checkout's file content.

| Item | Value |
| --- | --- |
| Package | `dsh-compaction-tuner` |
| Loader entry id | `compaction-tuner` — the row `id` in the profile's `cordis.patch.yml` |
| Settings namespace | `compaction-tuner` — the same id, read with `ctx.configForms.get('compaction-tuner')` |
| Locale namespace | `compaction-tuner` |
| Host `name` export | `compaction-tuner` (`name` `index.js:493`) |
| Client module id | `dsh-compaction-tuner` — the exact package name (`__ModuleLoader__.load` `client.js:58`) |
| Client plugin `name` | `dsh-compaction-tuner` (`name` `client.js:1911`) |
| Host ↔ Client wire | **No RPC channel of its own.** The tuner's values travel over the ui-settings form mirror: `configForms.get('compaction-tuner')` whose `mutate()` calls the Host's `settings.mutate` (`packages/client/ui-settings/src/client/config-form.ts:128`). The restart action separately calls a sibling-owned channel — see *Restart action (soft dependency)*. |
| Host `inject` | `['loader']` (`inject` `index.js:496`) |
| Client `inject` | `['slots', 'locale', 'configForms', 'connection', 'remote']` (`inject` `client.js:1912`) |
| Restart channel | `/backend-restart`, owned by `dsh-backend-restart`, called through `ctx.get('connection').rpc.call('/backend-restart', endpoint, payload, signal)` |
| Bundle config cell | `plugins.bundle.config`, `key: 'dsh-compaction-tuner'` (the exact package name the page dispatches), `locale: 'compaction-tuner'`, no `id`, no `order`, and no `label` — the keyed cell renders only on this bundle's page, and the page renders its own heading (`ctx.slots.register` `client.js:1958`) |

The two halves never import each other's values. The Host owns the numbers; the Client reads and
writes them only through the config-form service.

## Config fields (the one namespace, `index.js` `OPTION_SPECS` → `Config`)

Nineteen `.volatile()` fields, one per owned option, plus three hidden volatile legacy fields for the
known obsolete keys (`retainAs`, `quotePosition`, `compactionRetries`). The root must stay a plain
schemastery object: `volatileForm()` only descends `type === 'object'`
(`packages/settings/settings/src/schema.ts:37-47`), so a transform/refine/intersect/union node anywhere
at the root would yield **no settings form at all**. The `modelPolicies` field is a volatile **array**
and `summaryToolResultLimits` a volatile **object**; both are still supported, because `volatileForm()`
returns a volatile node before it ever looks at `type`.

The *Code default* column is the upstream `compaction-basic` resolution fallback
(`resolveConfig` `packages/compaction/compaction-basic/src/config.ts:22,25,28,31,34,37,39,40,110,113,154-167`); the
*Range (enforced by)* column is the load-time assert. **Precisely:** upstream's own `Config` declares
**no `.max()`** and leaves the two ratio nodes bare `z.number()`
(`z.number()` `packages/compaction/compaction-basic/src/index.ts:107,110,112`), so the `(0, 1]` ratio bound lives
ONLY in `assertRatio`; the token/count nodes do carry `.min(0)`/`.min(1)` (`.min(1)` `index.ts:118-119,126`).

**No field carries a concrete schema default.** `cordis.patch.yml` inserts the row with no `config`, and
a blank field means "remove this managed key from the child". The *Code default* column is metadata for
validation, placeholders and documentation, never a value the tuner writes. The two container fields
(`summaryToolResultLimits`, `modelPolicies`) call `.default(undefined)` to clear schemastery's automatic
`{}`/`[]` container default, so parsing a sparse row leaves every unset field `undefined`. The three
obsolete keys are declared `z.any().volatile().hidden()` so `settings.describe()` exposes their presence
in the stored `user` layer and `settings.mutate()` accepts an `unset` op that removes them; they are
never projected into a child.

| Field | Schemastery shape | Code default | Range (enforced by) |
| --- | --- | --- | --- |
| `thresholdRatio` | `number().step(0.01).min(0.01).max(1).volatile()` — **no default** | `0.9` (metadata; upstream resolves it when the key is absent) | ratio in (0, 1], step 0.01 (upstream `assertRatio`, `config.ts:535-539`); upstream accepts any finite `(0, 1]`, the tuner schema narrows it to 0.01-multiples |
| `headroomTokens` | `number().step(1).min(0).volatile()` — **no default** | unset (upstream default 32768) | integer >= 0 (`assertNonNegativeInteger` `config.ts:521-525`); a blank field runs the upstream default 32768, while a set value also becomes the unset `maxTokens` |
| `retainTail` | `boolean().volatile()` — **no default** | `false` (metadata; upstream resolves it when the key is absent) | true or false (`assertBoolean` `config.ts:527-533`); when false, `retainRatio`/`retainTokens` are ignored and the checkpoint quotes recent dialogue |
| `retainRatio` | `number().step(0.01).min(0.01).max(1).volatile()` — **no default** | `0.16` (metadata; upstream resolves it when the key is absent) | ratio in (0, 1], step 0.01; **below the resolved `thresholdRatio` only when `retainTail` is true** (`validateRatioRetention` `config.ts:324-335`); mutually exclusive with `retainTokens` (`config.ts:420-422`) |
| `retainTokens` | `number().step(1).min(0).volatile()` — **no default** | unset (the retainRatio default 0.16 governs) | integer `>= 0`; mutually exclusive with `retainRatio`; when `retainTail` is true the resolved value must stay below the target `thresholdTokens` (`config.ts:267-291`, capacity-dependent) |
| `quoteRatio` | `number().step(0.01).min(0.01).max(1).volatile()` — **no default** | `0.16` (metadata; upstream resolves it when the key is absent) | ratio in (0, 1], step 0.01 (`assertRatio` `config.ts:535-539`); without `retainTail`, the smaller of this and `quoteTokens` caps the checkpoint's quoted dialogue |
| `quoteTokens` | `number().step(1).min(0).volatile()` — **no default** | `32768` (metadata; upstream resolves it when the key is absent) | integer >= 0; `0` omits the quoted dialogue (`assertNonNegativeInteger` `config.ts:521-525`) |
| `quoteBeforeSummary` | `boolean().volatile()` — **no default** | `false` (metadata; upstream resolves it when the key is absent) | true or false (`assertBoolean` `config.ts:527-533`) |
| `includeFailedToolCalls` | `boolean().volatile()` — **no default** | `false` (metadata; upstream resolves it when the key is absent) | true or false (`assertBoolean` `config.ts:527-533`) |
| `summarizationProvider` | `string().volatile()` — **no default** | `''` (inherit the routed target) | any string; must be set together with `summarizationModel` as an empty or non-empty pair (`validateSummarizationPair` `config.ts:454-474`) |
| `summarizationModel` | `string().volatile()` — **no default** | `''` (inherit the routed target) | any string; same pair rule |
| `maxTokens` | `number().step(1).min(1).volatile()` — **no default** | `unset (65536, or the pressure headroom when set)` (metadata; upstream resolves `config.maxTokens ?? config.headroomTokens ?? 65536`; the tuner writes only an explicit `maxTokens`) | integer >= 1 on the resolved value (`assertPositiveInteger` `config.ts:515-519`); a configured headroom is followed, otherwise the cap resolves to 65536 |
| `minSummaryTokens` | `number().step(1).min(1).volatile()` — **no default** | `unset (derives min(16384, resolved maxTokens))` (metadata; upstream derives it when the key is absent, `resolveMinSummaryTokens` `config.ts:352-360`); an explicit value must not exceed the resolved `maxTokens` of its scope | integer >= 1 (`assertPositiveInteger` `config.ts:515-519`); per-model entries inherit the top-level explicit value and are checked against their own resolved cap |
| `maxSummaryOmissions` | `number().step(1).min(0).volatile()` — **no default** | `3` (metadata; upstream resolves it when the key is absent) | integer >= 0 (`assertNonNegativeInteger` `config.ts:521-525`); `0` never drops messages |
| `summaryToolResultLimits` | `object({thresholdChars, headChars, tailChars}).volatile().default(undefined)` — **no concrete default** | thresholdChars 2048, headChars 1536, tailChars 448 (metadata; only explicitly provided members are projected) | object {thresholdChars integer >= 1, headChars integer >= 0, tailChars integer >= 0}; headChars + 39 + tailChars <= thresholdChars (`summaryToolResultLimits` `config.ts:432-444`, `mergeToolResultLimits` `config.ts:497-503`, `assertToolResultLimitsFit` `config.ts:487-495`, marker length `PRUNE_MARKER_CHARS` `config.ts:49`); unknown subkeys refused by the tuner |
| `maxPressureFailures` | `number().step(1).min(1).volatile()` — **no default** | `3` (metadata; upstream resolves it when the key is absent) | integer >= 1 (`assertPositiveInteger` `config.ts:515-519`) |
| `maxOverflowRetries` | `number().step(1).min(0).volatile()` — **no default** | `1` (metadata; upstream resolves it when the key is absent) | integer >= 0; 0 disables overflow recovery (`maxOverflowRetries` `config.ts:446-448`) |
| `modelPolicies` | `array(object({provider, model, + the seventeen policy keys})).volatile().default(undefined)` — **no concrete default** | `[]` (metadata; an empty or absent table is unmanaged) | array of `{provider, model, ...policy}`; each entry an object with non-empty `provider`/`model`, duplicate `provider\0model` rejected (`resolveModelPolicies` `config.ts:363-381`, `assertNonEmptyString` `config.ts:509-513`); known obsolete keys in a stored entry are tolerated and stripped; any other unknown key is refused; per-entry policy fields and the entry's RESOLVED cap obey the top-level rules (`policy.maxTokens` `config.ts:122-130`) |
| `auto` | `boolean().volatile()` — **no default** | `true` (metadata; upstream resolves it when the key is absent) | true or false (`auto` `config.ts:105-107`) |

The accepted `modelPolicies` table, as the page's picker and the Host both check it:

```json
[
  { "provider": "openai", "model": "gpt-5", "thresholdRatio": 0.7 },
  { "provider": "anthropic", "model": "claude-sonnet-4", "retainTail": true, "retainTokens": 4096, "quoteTokens": 8192 }
]
```

The page never accepts or emits JSON text: the provider and model come from `<select>` elements
populated by the deployment's own model catalog, and each override card carries one labelled input per
policy key. Exactly those nineteen key names are accepted per entry (`provider`, `model`, plus the seventeen
policy keys); a missing or empty `provider`/`model`, a duplicate pair, or an out-of-range entry field is
refused before any write. Known obsolete keys (`retainAs`, `quotePosition`, `compactionRetries`) in a
stored entry are tolerated and stripped; any other unknown key is refused. An override whose seventeen
boxes are all empty is **kept** as a provider/model-only entry; an entirely empty table is submitted as
`unset`.

`.volatile()` is what makes a save commit into the running fiber without a remount, and what makes
the loader emit `loader/volatile-update` to the owning fiber
(`loader/volatile-update` `vendor/loader/src/index.ts:29-34`, `loader/volatile-update` `vendor/loader/src/config/entry.ts:202-210`). That event is the trigger for the apply pass; see *Live save
behaviour*. The volatile-array field rides the same path: `equalExceptVolatile` short-circuits on
the volatile flag before any type check (`schema?.meta?.volatile` `vendor/loader/src/config/diff.ts:18`), and
`volatileEntries` finds the wrapper at its own path (`vendor/cosmokit/src/volatile.ts:62-76`).

**Why no field carries a concrete `.default()`.** A schemastery default is materialized into the running
config by `resolveConfig`, and the tuner must keep "unset" expressible for every key. If `retainRatio`
had a default it would always be present next to an explicit `retainTokens`, the XOR could never be
observed, and every token retention tune would refuse itself. `maxTokens` stays absent so it can follow
a configured headroom exactly like upstream (`config.maxTokens ?? config.headroomTokens` `config.ts:110`, then 65536), and `minSummaryTokens` stays absent so upstream can derive it per scope; a
materialized top-level value would be inherited by a per-model entry whose smaller cap cannot hold
it. `headroomTokens` stays absent because that configured-vs-default distinction is what selects
`maxTokens`: a materialized `32768` would make upstream read a configured headroom and resolve the
fresh-install cap to `32768` instead of `65536`. The same reasoning applies to every field whose
upstream default is concrete: a materialized `thresholdRatio` or `quoteRatio` would also make a
stored-default indistinguishable from a deliberate override. The page submits a blank field as an
`unset` op (`packages/settings/settings/src/index.ts:83,86-110`); adding a `.default()` to any field
silently breaks that contract, and `verify.mjs` asserts the absence for all nineteen fields (the two
containers assert `.default(undefined)` / no materialized empty container). Because those fields are
therefore blank while their effective values are concrete, the page shows the value in force as each
input's placeholder (`0.9`; `0.16`; `32768`; `65536` or a set headroom; `min(16384, resolved maxTokens)`;
and so on); the blank value still submits `unset`.

The tuner's own pre-write check (`tuneProblem()`) mirrors the upstream asserts and the cross-field
rules; it does not enforce the `0.01` floor/step, which lives in the schema above (the same split as
upstream: `compaction-basic`'s ratios are bare `z.number()` and the bounds are asserts). A `0.005`
retainRatio passes the page's local check and is refused by the Host schema on the way to disk; a
`0.005` entry ratio inside `modelPolicies` is refused by the tuner's schema the same way. See "Honest
limits".

`DEFAULT_TUNE` is the nineteen-key upstream code-default set derived from `OPTION_SPECS`; `TUNE_KEYS` is
the key order; `TUNE_OPTIONS` is the public metadata (key, kind, default, default text, range). The
mount patch seeds nothing, so the page note states that a blank field removes its key and upstream
resolves the code default; `verify.mjs` checks the note against that rule.

## Persistence rule

The nineteen values live in the **tuner row's `config`** — `compaction-tuner` — in the active profile's
`cordis.patch.yml`. The bundle mount patch seeds nothing, so a fresh install stores no values. Each
stored field is an explicit override; a blank field means "remove this managed key from every child", so
upstream's own default resolves. The first save writes the edited values into the profile's own patch
file, which is `PROFILE_PATCH_FILENAME = 'cordis.patch.yml'` (`packages/boot/app-boot/src/profile.ts:32`).

No other row is written. The tuner applies the values **in memory** to every mounted
`@deepseek-ai/dsh-compaction-basic` entry with that entry's `update({ config }, false)`. A preset
composition's Loader tree is the in-memory `PresetTree` from
`packages/preset/agent-preset-registry/src/mount.ts`, whose `commit()` is a no-op, so the update cannot
reach a patch file. The only profile patch writes are to the tuner's own row: the page's Save/Reset and
the bounded stale-key cleanup described under *Install behaviour change*. The profile patch keeps
exactly the lines it had (plus the tuner row's own values); there is no per-preset projection to grow it.

A profile that installed an earlier revision still stores the legacy seed `0.5 / 0.15 / 2` in its own
patch file, and may carry old projected values in its preset rows. The tuner row's values still drive
the in-memory tune, and the old projected preset values are inert while this plugin is installed. Known
obsolete keys are cleaned automatically, while explicit valid seed values such as `thresholdRatio: 0.5`
and `retainRatio: 0.15` are preserved (see *Install behaviour change* and *Reset to system defaults*).

### Reset to system defaults (explicit, manual)

The page's secondary **Reset to system defaults** action clears the row explicitly, and only on the
user's Save. It blanks the whole draft (all nineteen keys, per-model table included) and writes nothing
itself; Save then emits the same one atomic mutate with an **`unset` op for all nineteen managed keys**
plus an `unset` for any stored top-level obsolete key. `settings.mutate` resolves each unset against
the `inherited` layer and applies either the deletion or a set of the inherited value
(`packages/settings/settings/src/index.ts:375-376`); the write then calls `configEditor.edit`
(`packages/settings/settings/src/index.ts:393-401`). When the resulting config deep-equals that
inherited layer, the config editor removes the row's `config` from the profile patch — and deletes the
row itself when only `id`/`name` remain (the `next` it derives at
`packages/boot/config-editor/src/index.ts:232-249`).

The save's `loader/volatile-update` then schedules an apply pass. `projectedTune()` on an empty row is
`{}`, so `tunedChildConfig()` removes every managed key and every known obsolete key from each mounted
`compaction-basic` entry and upstream's code defaults then apply. An unmanaged `modelPolicies` table
declared by a preset is not a managed key and survives, so a preset's per-model overrides can still
apply. The profile patch's preset rows are untouched: the behaviour becomes the defaults, the file is
not edited. There is no heuristic that guesses whether a stored valid value was once a default;
automatic cleanup is limited to the known obsolete keys.

### Install behaviour change (the nineteen managed keys)

The tuner owns every `compaction-basic` option and applies its stored tune **in memory** to every
mounted entry. A stored tuner value is written into the child; a **blank tuner field removes that
managed key from the child**, so upstream resolves its own code default. On a fresh install every field
is blank, so the first pass removes any of the nineteen keys a preset child declares; a preset whose
child declares none is skipped. Nothing is written into the profile's `cordis.patch.yml` for preset
rows, and **uninstalling the plugin restores each preset's declared values on the next boot**.

| Key | Effect on each mounted child |
| --- | --- |
| `thresholdRatio` | set: written; blank: removed (upstream code default `0.9`) |
| `headroomTokens` | set: written; blank: removed (upstream default `32768`). A set value also feeds an unset `maxTokens` through upstream's resolution |
| `retainTail` | set: written; blank: removed (upstream default `false`) |
| `retainRatio` | set: written; blank: removed. Setting `retainRatio` removes `retainTokens`; setting `retainTokens` removes `retainRatio` |
| `retainTokens` | set: written; blank: removed. Same either/or rule with `retainRatio` |
| `quoteRatio` | set: written; blank: removed (upstream default `0.16`) |
| `quoteTokens` | set: written; blank: removed (upstream default `32768`; `0` omits the quoted dialogue) |
| `quoteBeforeSummary` | set: written; blank: removed (upstream default `false`) |
| `includeFailedToolCalls` | set: written; blank: removed (upstream default `false`) |
| `summarizationProvider` | set: written; blank: removed (upstream default `''`, inherit the routed target) |
| `summarizationModel` | set: written; blank: removed, as the other half of the pair |
| `maxTokens` | set: written; blank: removed (upstream resolves `maxTokens ?? a configured headroomTokens ?? 65536`; the tuner does not derive it) |
| `minSummaryTokens` | set: written; blank: removed so upstream derives `min(16384, resolved maxTokens)` per scope |
| `maxSummaryOmissions` | set: written; blank: removed (upstream default `3`; `0` never drops messages) |
| `summaryToolResultLimits` | set: only the explicitly provided members are written; blank: removed (upstream defaults `2048 / 1536 / 448`) |
| `maxPressureFailures` | set: written; blank: removed (upstream default `3`) |
| `maxOverflowRetries` | set: written; blank: removed (upstream default `1`) |
| `auto` | set: written; blank: removed (upstream default `true`) |

`modelPolicies` is the deliberate exception: an empty tuner table leaves each entry's own table
untouched (the `unmanaged` rule), so per-model overrides are replaced only when the user enters a
non-empty table. Known obsolete keys are still stripped from an unmanaged table's entries, and a
provider/model-only entry is kept. There is no expression for "clear every entry's table".

**Known obsolete keys are cleaned automatically.** `retainAs`, `quotePosition` and `compactionRetries`
are removed from every discovered tuned child and from the saved tuner row. In a child they are deleted
by `tunedChildConfig()` and count as out of tune in `sameTune()`; inside an unmanaged `modelPolicies`
table they are stripped. A child that still carries an obsolete key before its fiber exists is
sanitized in the deferred `loader/entry-init` microtask (`sanitizeBeforeActivation()`), and a
PENDING/LOADING child with a fiber gets the same raw-config cleanup without forcing `init()`
(`sanitizePendingEntry()`). A Loader wrapper is updated through the real Fiber's write-through
`rawConfig` accessor, and the entry is recorded as sanitized so a LOADING activation that already read
the stale config remains eligible for FAILED repair on the next pass. `loader/patch-context` strips
known obsolete keys from a `compaction-basic` entry's options before an `Entry.update()` activates it,
so a profile reconcile that re-applies a stale root/profile-layer row cannot reject the tuner's own
saved-row cleanup write; the saved root/profile-layer row itself is not rewritten. A discovered FAILED
child whose config still carries an obsolete key (or that was sanitized while pending/loading) is
repaired in memory through `entry.update({ config: tunedChildConfig(...) }, false)` after
`fiber.resolveConfig()` accepts the cleaned config; the pass reports `changed` only when the fiber
reaches ACTIVE. A FAILED child with no obsolete key, a refused cleaned config, or a repair that does
not reach ACTIVE is warned about and left unchanged. In the saved row, `apply()` cleans through
`settings.mutate()`: `staleRowOps()` unsets top-level obsolete keys and rewrites `modelPolicies`
without nested obsolete keys, using the revision read from `settings.describe()`. Each cleanup cycle is
bounded to three attempts with 50 ms and 100 ms timer retries; a missing row, revision conflict, or
failed write retries, a later loader pass rearms one fresh cycle, and the settings injection triggers a
cycle when that service appears. After exhaustion the tuner warns and waits for the next trigger or the
page's Save/Reset fallback. Explicit valid values such as `thresholdRatio: 0.3` or `headroomTokens:
65536` are preserved.

**Legacy seed, no migration of valid values.** A profile that installed an earlier revision stored
`thresholdRatio: 0.5`, `retainRatio: 0.15` and `compactionRetries: 2` in its own `cordis.patch.yml` (or a
`--patch` overlay), and already-projected preset children carry those values. The tuner row's stored
values still drive the in-memory tune; the old preset values are inert while installed, and reappear if
the plugin is uninstalled. `compactionRetries` is a known obsolete key and is removed automatically;
`thresholdRatio: 0.5` and `retainRatio: 0.15` are explicit valid values and are preserved. The profile
moves off those two only when the user clears the tuner row with the explicit **Reset to system
defaults** action; the old projected preset rows are not rewritten.

### Live save behaviour (observed)

A save writes the tuner row and commits its volatile values. The loader emits `loader/volatile-update`
on the tuner's own fiber (`vendor/loader/src/config/entry.ts` `_commitVolatile`), which schedules an
apply pass. The pass reads the live row config, and for each mounted entry whose projected config
differs calls `entry.update({ config }, false)`; `compaction-basic`'s options are ordinary fields, so
that call disposes and re-creates the plugin instance with the new policy. No configuration editor is
used in this path. The only profile write is the tuner row's own bounded stale-key cleanup
(`settings.mutate`), which never touches preset rows.

Measured on a real DSH headless boot on an earlier release (before the automatic obsolete-key cleanup
existed): five preset `compaction-basic` entries were discovered
through `loader/entry-init`, each was updated to the tuner's tune (`0.8 → 0.3`, `0.16 → 0.1`, the tuner's
`modelPolicies` table), a second pass skipped all of them, and the profile patch hash and line count were
unchanged. The old "live save does not propagate" failure was a property of the profile-editor path;
the in-memory path does not use it.

A save that changes nothing does not call `Entry.update()` (`sameTune` compare-and-skip), so an
unchanged Host performs no remount. A tune change does remount each target engine; an in-flight
compaction on the old instance is not migrated, and the next request uses the new policy.

## Host apply rules (`applyToEntry()` / `apply()`)

`applyToEntry(entry, values, warn)` returns
`'ignored' | 'dropped' | 'pending' | 'skipped' | 'changed' | 'failed'` and drives only a loader entry
shaped like `{ options, fiber, parent.data, disabled, update }`, so the mechanism is testable without a
Host. `apply(ctx, config)` discovers targets and schedules passes.

1. **Read live, then validate first.** The tune is read from the (possibly volatile-wrapped) row config
   at pass time (`ctx.fiber?.config ?? config`), and `tuneProblem()` is run on the **raw** row config —
   not on the derived tune — because `liveTune()` fills the code default for an absent `retainRatio` and
   the XOR rule has to see that the key was not actually set. A blank field is valid and means "unset";
   known obsolete keys are tolerated and ignored by validation. If `tuneProblem()` reports anything, the
   pass **updates nothing at all**, logs the reason, and returns; there is never a partial apply. The
   rules it enforces: every per-field bound, each an integer within the SAFE range
   (`SAFE_INTEGER_MAX` `index.js:823`, enforced by `isNonNegativeInteger` `index.js:834`) rather than
   merely `Number.isInteger`; `retainRatio` XOR `retainTokens`; `retainRatio` below `thresholdRatio`
   only when `retainTail` is effective (`validateRatioRetention` `config.ts:324-335`); the summarization pair; resolved
   `maxTokens = maxTokens ?? configured headroomTokens ?? 65536` a positive safe integer; explicit `minSummaryTokens <=
   resolved maxTokens` for the top level and for each per-model entry (inheriting the top-level
   explicit value); the `summaryToolResultLimits` fit for the top level and each entry; and the
   `modelPolicies` table rules (array, non-empty unique provider/model, no unknown non-obsolete keys, per-entry
   policy fields, and each entry's RESOLVED cap positive — mirroring `resolveConfig()`'s per-entry
   resolution (`policy.maxTokens` `config.ts:122-130`).
2. **Compare-and-skip.** An entry is **skipped with no `update()` call** only when every key the tune
   explicitly sets matches the entry, every managed key the tune leaves unset is **absent** from the
   entry (except an unmanaged `modelPolicies`), and no known obsolete key is present at the top level or
   nested in `modelPolicies`. A stale managed key the projection would delete counts as out of tune, and
   so does a nested obsolete key in an unmanaged table. An **unmanaged** `modelPolicies` is otherwise
   equal (the projection omits the key), so an entry whose only difference is its own per-model table is
   skipped; a stale-only child is updated once to remove the stale key and then skipped.
3. **Target schema before update.** The merged raw config is checked with the target entry's own
   `fiber.resolveConfig()` before `entry.update()`. A per-field violation is logged, the entry is left
   unchanged, and the remaining entries are still tuned. This is the only per-target schema gate; the
   tuner's own `Config` covers the tuner row.
4. **Liveness and generations.** A disabled entry, or one removed from its parent group
   (`entry.parent.data` no longer lists its options), is dropped. A new generation's entries arrive
   through `loader/entry-init` and are tuned; a retired generation's entries are dropped.
5. **Pending and failed entries.** A target whose fiber is PENDING/LOADING (or absent) returns
   `'pending'`; its raw config is sanitized of known obsolete keys first when the entry or its fiber
   still carries them. The cleanup writes the real Fiber's `rawConfig` when `entry.fiber` is a Loader
   wrapper and records that the entry was sanitized, so a LOADING activation that already read the
   stale config and then fails remains eligible for repair even when its options are clean. The pass
   arms the bounded `APPLY_BACKOFF` schedule (`[50, 100, 250, 500, 1000]` ms) and retries; after the
   last delay it warns once and waits for the next trigger. A FAILED target with a known obsolete key,
   or one recorded as sanitized while pending/loading, is repaired through
   `entry.update({ config }, false)` after `fiber.resolveConfig()` accepts the cleaned config;
   `'changed'` is returned only if the fiber becomes ACTIVE. A FAILED target that was not sanitized
   and has no obsolete key, a refused cleaned config, a rejecting update, or a repair that leaves the
   fiber non-ACTIVE is warned about and left for the next trigger; a DISPOSED target is dropped.
6. **No preset persistence.** The only preset mutation is `entry.update({ config }, false)`.
   `PresetTree.commit()` is a no-op, no `configEditor` service is injected or called, and no preset row
   or patch file is written.
7. **Bounded cleanup of the tuner's own row.** When the optional `settings` service exposes
   `describe()`/`mutate()`, `apply()` reads this row's stored `user` layer and, if `staleRowOps()`
   reports known obsolete keys, issues one `settings.mutate(ns, ops, revision)` that unsets top-level
   obsolete keys and rewrites `modelPolicies` without nested obsolete keys. The namespace comes from
   `ctx.fiber.entry.options.id`. The cleanup is guarded against re-entry, bounded to three attempts per
   cycle with 50 ms and 100 ms timer retries, and writes nothing for a clean row. A missing row while
   the fiber settles, a revision conflict, or a failed write retries; a later loader pass rearms one
   fresh cycle, and the settings injection triggers a cycle when that service appears. After
   exhaustion it warns and leaves the row for the next trigger or the page's Save/Reset fallback. This
   is the only profile patch write in the apply path, and it never touches a preset row.

### What triggers a pass (`apply()`)

- `loader/volatile-update`, which the loader dispatches to the **owning fiber only**, i.e. this
  plugin's own volatile commits. A save on the plugin's detail page is what this carries.
- `app-boot/config-reload`, the profile-reconcile completion signal, as a recompose fallback.
- `loader/entry-init` for every newly constructed entry: a `compaction-basic` entry is tracked (after a
  microtask, so its options are populated), which is the discovery path for preset compositions.
- `loader/patch-context` is not a pass trigger but sanitizes a `compaction-basic` entry's options
  before an `Entry.update()` activates it, so a reconcile-style stale root/profile-layer row does not
  reject the tuner's own saved-row cleanup write.
- One initial walk of `ctx.loader.entries()` for entries already mounted in the profile tree.
- A one-shot timer after activation (independent of the initial pass), the settings injection when
  that service appears, and `pass()` itself trigger the bounded stale-row cleanup; its own write emits
  `loader/volatile-update`, which schedules a pass but does not re-run cleanup once it has completed.

Passes are debounced through a single `setTimeout(..., 0)`; one pass runs at a time and a trigger that
arrives mid-pass coalesces into exactly one more pass afterwards. A fresh trigger resets the
`APPLY_BACKOFF` sequence. Disposal clears the debounce and backoff timers and empties the target set.

`apply()` also suppresses the auto-generated generic config form for this same row
(`ctx.settings.configure({ auto: false }, ctx.fiber)`, guarded so a policy conflict cannot fail the
boot), because the bundle ships its own page.

## Client contract

Module artifact: one `window.__ModuleLoader__.load({ id: 'dsh-compaction-tuner', factory })`
closure (`__ModuleLoader__.load` `client.js:58`). The factory requests exactly one module-table entry, `react`
(`React` `client.js:61`), and returns `{ name, inject, apply }` with
`inject = ['slots', 'locale', 'configForms', 'connection', 'remote']` (`inject` `client.js:1912`).
`remote` is the client Remote parent service; the plugin resolves the nested models catalog through
the associated service key `ctx.get('remote:models')` rather than property access off the parent
proxy (`ctx.get('remote').models`/`ctx.remote.models`), which cordis rejects with
`cannot get property "remote.models" without inject`. Cordis associated service keys use `:`; the
dotted property path itself stays dotted.

`apply(ctx)`:

1. `ctx.effect(() => ctx.locale.register('compaction-tuner', { en, zh }), ...)` registers the
   complete English + Chinese dictionary (`ctx.locale.register` `client.js:1921`).
2. `const form = ctx.configForms.get('compaction-tuner')` (`ctx.configForms.get` `client.js:1922`).
3. Resolves the restart caller lazily (`callBackend`, `client.js:1924`): it reads
   `ctx.get('connection')` on every call and rejects when the service or `connection.rpc.call` is
   absent, so a composition without the connection service still registers the page.
4. Wraps the model-catalog read lazily (`readCatalog`, `client.js:1940`): it reads
   `ctx.get('remote:models')` and resolves a refusal envelope when `models.catalog` is absent,
   so a composition without the Remote models service still registers the page and renders the
   "catalog not available" note.
5. Registers the page in the bundle's own `plugins.bundle.config` cell with
   `key: 'dsh-compaction-tuner'` (the exact package name the page dispatches), `locale:
   'compaction-tuner'`, no `id`/`order`/`label` (a keyed cell has none), and an inject face
   exposing `{ form, t, callBackend, readCatalog }` (`ctx.slots.register` `client.js:1958`).
   The page dispatches the cell only for this bundle's own package, so `TunerSection` needs no
   subject gate and accepts the owner's `view: 'page'` payload unchanged.

The page (`TunerSection`):

- State comes from `React.useSyncExternalStore(form.subscribe, form.getSnapshot)`, with the two
  methods memoized per form so the subscribe identity is stable.
- `status === 'loading'` renders the localized loading text; `status === 'unavailable'` renders the
  localized note with **all nineteen fields** disabled and **never attempts a write**; `ready` renders
  one labelled control per owned option, seeded from the snapshot's **raw `user` layer**
  (`seedDraft()`): a numeric input
  for `ratio`/`integer`, a text input for `string`, a checkbox for every `boolean` field
  (`retainTail`, `quoteBeforeSummary`, `includeFailedToolCalls`, `auto`), three number boxes for
  `summaryToolResultLimits`, and the composite per-model editor for `modelPolicies` (a provider/model
  picker plus one labelled box per policy key, with three small boxes for a per-entry
  `summaryToolResultLimits` and checkboxes for per-entry booleans). **Every** managed field renders
  **blank** when the raw user layer omits it, because "unset" is a real state the Host schema does not
  default away; a stored value is shown in the field. Each blank field carries the value in force as its
  `placeholder` when it is numeric or a string with a concrete upstream default (`thresholdRatio`:
  `0.9`; `retainRatio`: `0.16`; `headroomTokens`: `32768`; `quoteRatio`: `0.16`; `quoteTokens`:
  `32768`; `maxTokens`: `65536`, or a headroom the draft sets; `minSummaryTokens`: `min(16384,
  resolved maxTokens)`; and so on), so the empty field and that value are both visible without
  materializing the key. Booleans render unchecked and the composite fields start empty; their code
  defaults are stated in the descriptions. Each top-level boolean field and each per-model boolean box
  also renders a localized **Default** button with an accessible name naming its field; it is enabled
  only while that boolean has an explicit `true`/`false` value and clears the draft value back to
  unset (`unset` for a top-level field, key deletion for a per-model entry), so an explicit boolean can
  return to the upstream default without the global Reset. The checkbox itself still toggles only
  between `true` and `false`.
- The per-model editor reads the catalog once per mount through the injected Remote caller
  (`readCatalog`) and renders the result: a ready catalog renders the provider-group selects and Add;
  a refused reply, a rejection and a missing Remote service each render their own localized note (the
  missing service a distinct "not available" one); an empty catalog renders its note. A saved override
  whose pair is not in the catalog stays listed, marked as out of catalog, and removable; Add is
  disabled for a pair that already has an override.
- The page note above the controls states the rule that the request is about: every field's **upstream
  code default** is shown beside its description and as the placeholder; a blank field removes that
  managed key so the upstream default applies, while a stored value is shown in the field.
- **One atomic write.** The draft is validated locally first (`validateDraft()`): each ratio in
  `(0, 1]`, `retainRatio` XOR `retainTokens`, the effective tail below `thresholdRatio` only under
  `retainTail`, the summarization pair, resolved `maxTokens = maxTokens ?? set headroomTokens ?? 65536 >= 1`,
  `minSummaryTokens <= resolved maxTokens`, the merged `summaryToolResultLimits` fit, each boolean
  field, and each `modelPolicies` entry's raw box text normalized (decimal-only numbers, safe
  integers) and checked against the upstream entry rules — known obsolete keys stripped, a
  provider/model-only entry kept, an unknown non-obsolete stored key preserved so it is still refused.
  A blank field of any key is `undefined` (unset); the cross-field checks resolve a blank
  threshold/headroom to the code defaults `0.9`/`32768`, and a blank cap to `65536` when no headroom is
  set. On failure the page shows the matching
  localized message and calls **no** Host method. On
  success it calls `form.mutate(ops, snapshot.revision)` **once**, where `ops` is one op per owned
  option in `FIELDS` order — `{ op: 'set', … }` for a value, `{ op: 'unset', path: [key] }` for a blank
  field — plus one `unset` for each stored top-level obsolete key in `snapshot.user`. A non-empty
  `modelPolicies` table is `set`; an empty table is `unset`. `settings.mutate` applies `unset` by
  deleting the key (`packages/settings/settings/src/index.ts:83,86-110`), which is what restores
  "unset upstream".
- The Save action is disabled while the namespace is unwritable, while a write is in flight, and while
  the draft equals the snapshot **and** no stored obsolete key needs cleanup.
- **Reset to system defaults** is a secondary `.dct-outline` button in the same `.dct-actions` row,
  disabled on exactly the Save rule (not-ready/not-writable or a write in flight) and never on
  `!dirty`. Its click stages a blank text for every `FIELDS` entry (`''` for `modelPolicies`, blank
  for the three `summaryToolResultLimits` boxes) and calls **no** Host method. The staged edit is scoped
  to the seed key (snapshot revision plus raw user layer), so a recovery read re-seeds the draft and
  drops the staged reset. Save then emits one atomic mutate with `{ op: 'unset', path: [key] }` for
  all nineteen `FIELDS` in order plus any stored top-level obsolete key. The i18n'd `note.resetDefaults`
  beside the action states that it writes nothing until Save, that Save removes the managed keys from
  the presets while each preset's own per-model table is left in place and can still apply, and that
  there is no undo from the page.
- `mutate` resolving `true` shows no separate confirmation line: the live-apply notice below the
  Save button IS the post-save message. Resolving `false` (or rejecting) shows the localized refused copy
  in a `role="alert"`, and the draft is re-seeded from whatever the Host reports next — the controller
  performs its own recovery read (`mutate` `packages/client/ui-settings/src/client/config-form.ts:123-143`).
  The stored values are accurate for the tuner's own namespace; the mounted presets follow live on the
  next apply pass (see *Live save behaviour*).
- Accessibility: real `htmlFor`/`id` pairs via `React.useId()` (one id per field, allocated in a
  fixed-length loop over `FIELDS`), `role="alert"` for failures, no colour-only signalling; no
  `role="status"` node remains, because a successful save adds no separate confirmation line.
- Styling is a component-local `<style>` string inside the section tree, class names namespaced
  `dct-`, and only `--dsw-alias-*` host theme tokens.
- `close` is passed by the shell but this page never calls it.

### Restart contract (Client)

- **Bold notice in every state.** The live-apply fact renders as a real `<strong>`
  (`strongNote` `client.js:1539`, class `dct-restart-note`) inside `restartBlock`, returned in the
  `confirming`, `timeout`, and default (ready/manual/restarting) states alike (`restartBlock` `client.js:1567`),
  part of the `loading` return (`loading` `client.js:1587`), and — in the main render — the last child of
  `dct-page` (`dct-page` `client.js:1878`), directly below the Save button; a successful save adds no
  separate confirmation line, so this notice is the post-save message. The English copy is `restart.note` —
  "Saving applies the tune to every mounted preset immediately. A backend restart is not required for these values." (`restart.note` `client.js:298`); the Chinese copy is `restart.note` `client.js:445`.
- **Availability probe.** On mount an effect owns an `AbortController` (`client.js:1248`) and calls
  `probeRestartable()` (`client.js:1123`): `status` on `/backend-restart`, retried up to
  `STATUS_ATTEMPTS` (`client.js:215`, `= 3`) times at `STATUS_RETRY_MS` (`client.js:216`, `= 1000` ms) on a
  transport miss only. A resolved reply is judged by `statusOutcome()` (`client.js:1084`): only
  `ok:true` with `value.restartable === true` yields `ready`; anything else yields `manual`, and the
  action is disabled with the localized manual copy beside it (`restart.manual`, `client.js:300`;
  rendered by `manualNote` `client.js:1549`).
- **Inline confirmation.** The action opens a `role="group"` confirm block
  (`confirmBlock` `client.js:1552`); no native dialog is used. Cancel leaves the channel untouched
  (`cancelRestart()`, `client.js:1486`).
- **Exactly one `restart` call.** Confirm (`confirmRestart()`, `client.js:1510`) calls `restart`
  once on `/backend-restart` with the mount controller's signal.
- **Refusals are localized, diagnostics never rendered.** `restartFailureKey()` (`client.js:1070`)
  maps `backend-restart/busy`, `.../unsupported`, `.../spawn-failed` to their copy and everything else
  to a generic message; the channel's `message` field is never product text. The refusal renders in a
  `role="alert"` (`restartAlert` `client.js:1540-1542`).
- **Transport rejection means possibly-restarting.** A rejected `restart` call enters recovery rather
  than reporting failure (`recover` `client.js:1498`), because the process may exit before its reply arrives —
  the rule (`transport rejection` `dsh-backend-restart/CONTRACT.md:60`) sets for that channel's own client.
- **Bounded recovery.** `recover()` (`client.js:1498`) runs `awaitSuccessor()` (`client.js:1170`):
  poll the document root (`probeRoot()`, `client.js:1142`; GET, `cache:'no-store'`, same-origin, 5 s
  probe timeout) until the old listener stops answering, for up to `DOWN_BUDGET_MS = 20000`
  (`DOWN_BUDGET_MS` `client.js:208`), then until the successor answers, for up to `UP_BUDGET_MS = 60000`
  (`UP_BUDGET_MS` `client.js:209`), at `POLL_INTERVAL_MS = 500` (`POLL_INTERVAL_MS` `client.js:210`). `ready` calls
  `window.location.reload()` (`reloadPage` `client.js:1491`); `timeout` renders the manual **Reload page** block
  (`timeoutBlock` `client.js:1561`).
- **Unmount aborts.** The mount effect's cleanup aborts the controller (`controller.abort()` `client.js:1257`), and every
  call and poll rides that signal: `delay()` and `probeRoot()` forward the abort
  (`delay()` `client.js:1096`, `probeRoot()` `client.js:1142`), and `recover()` ignores a result after an abort
  (`signal.aborted` `client.js:1500`).

## Restart action (soft dependency)

The restart action calls the authenticated Connection channel `/backend-restart`
(`dsh-backend-restart/CONTRACT.md:19`), owned and registered by `dsh-backend-restart` and frozen
in that package's CONTRACT.md (`status` / `restart`). This is a **soft runtime dependency, not a
required one**: nothing is imported from that package, the host half never references it, this plugin
loads and its page renders without it, and only the restart action degrades — to the localized manual
copy with the action disabled. The manifest declares the connection client in `dsh.client.inject`
(`package.json`) and the client half injects `connection` (`inject` `client.js:1912`).

## Honest limits

- **In-memory only while the plugin is installed.** The tune is not written into preset rows; those
  rows keep their declared values, and uninstalling the plugin returns them on the next boot. An
  explicit tuner value wins while installed, and a blank tuner field removes that managed key from the
  child (so a preset's own declared value for that key is removed too). A profile that stored projected
  preset values under an earlier revision still has them in its patch; they are inert while this plugin
  is installed and reappear after uninstall.
- **The saved tuner row is cleaned automatically on load.** When the row carries a known obsolete key,
  `apply()` issues a bounded `settings.mutate()` write to the tuner's own row in the profile patch
  (unsets top-level obsolete keys and rewrites `modelPolicies` without nested obsolete keys, using the
  revision it read). Each cycle is three attempts with 50 ms and 100 ms timer retries; a missing row,
  revision conflict, or failed write retries, a later loader pass rearms one fresh cycle, and the
  settings injection triggers one when the service appears. After exhaustion the tuner warns and
  leaves the row for the next trigger or the page's Save/Reset fallback; a persistent read-only
  namespace likewise ends at Save/Reset. Only the three known obsolete keys are removed; unknown
  non-obsolete keys are preserved and may still be refused upstream.
- **Stale-key child repair is bounded by discovery and target validation.** A discovered child is
  sanitized before activation when its fiber is still absent, and a FAILED child with obsolete keys is
  repaired through `Entry.update()` only if `fiber.resolveConfig()` accepts the cleaned config and the
  fiber reaches ACTIVE. PENDING/LOADING cleanup writes the real Fiber's raw config and records the
  entry, so a LOADING failure after the cleanup remains eligible for repair. A FAILED child with no
  obsolete key, a still-refused config, or a repair that never becomes ACTIVE is warned about and left
  unchanged. A preset tree mounted before this plugin activates and never remounted is not discovered,
  so its children (including FAILED ones carrying obsolete keys) are not repaired.
- **A stale root or profile-layer row's saved config is not rewritten.** The tuner only writes its own
  row. `loader/patch-context` sanitizes the child before each activation or update so the stale row
  cannot reject a profile reconcile, but the row's obsolete keys remain in its bundle/profile patch.
- **A tune change remounts each `compaction-basic` instance.** Its policy fields are ordinary fields,
  so `Entry.update()` disposes and re-creates the engine with the new config. An in-flight compaction
  on the old instance is not migrated; the next request uses the new policy. A save that changes
  nothing takes the compare-and-skip path and does not remount.
- **Discovery depends on `loader/entry-init`.** Preset compositions live in an in-memory `PresetTree`
  that a plugin cannot enumerate from the profile Loader, so the event is the discovery seam. A preset
  tree mounted before this plugin activates, with no later mount or tune change, would not be seen; the
  normal boot attaches before the preset trees mount.
- **The cross-field rules are not in the schema.** `retainRatio < thresholdRatio` only under
  `retainTail`, `retainRatio` XOR `retainTokens`, the summarization pair, the derived `maxTokens` and
  `minSummaryTokens` bounds, the `summaryToolResultLimits` marker fit and the `modelPolicies` table
  rules cannot be expressed in schemastery without breaking the settings form, because `volatileForm()`
  only descends a plain object root (`packages/settings/settings/src/schema.ts:37-47`). They are
  enforced by the page before it writes and by `tuneProblem()` before the tuner applies. A direct
  `settings.mutate` that bypasses the page can persist an inconsistent tuple in the tuner's own row;
  the tuner then refuses to apply it to any entry and logs the reason.
- **A target-schema refusal is per entry.** The projected config is checked with the target entry's own
  `fiber.resolveConfig()` before `Entry.update()`; a config that entry refuses is logged and the other
  entries still receive the tune. The next tune change retries the refused entry.
- **The retention form is a single switch, not two knobs.** Applying `retainTokens` deletes
  `retainRatio` from the entry (and the reverse), because upstream rejects the two together
  (`config.ts:420-422`). An entry that declares its own `retainTokens` therefore moves to the ratio
  form unless the tuner's `retainTokens` is set; when the tuner leaves both blank, both keys are
  removed from the child and upstream's ratio default applies.
- **`retainTail` selects whether the retention or quote family is active.** With `retainTail: false`
  (the default) upstream ignores `retainRatio`/`retainTokens` and quotes recent dialogue; with
  `retainTail: true` it keeps the verbatim tail and ignores `quoteRatio`/`quoteTokens`/
  `quoteBeforeSummary`/`includeFailedToolCalls`. The tuner still validates the shape of both families.
- **The retention capacity rule cannot be checked before a turn.** "Resolved `retainTokens` must stay
  below the target `thresholdTokens`" (`config.ts:256-268`) needs the routed model's context window.
- **`minSummaryTokens` is derived and inherited per scope.** Upstream defaults it to
  `min(16384, resolved maxTokens)` and validates an explicit value against the resolved cap of its
  scope. The tuner checks the top level and each `modelPolicies` entry against its own cap, and omits
  the key from the projection while unset so a per-model entry with a smaller cap still loads.
- **`summaryToolResultLimits` projects only the members it provides, and unknown subkeys are refused.**
  A partial stored value writes only those members (an absent member resolves upstream); the tuner
  merges the provided members over the defaults before checking
  `headChars + 39 + tailChars <= thresholdChars`, and rejects an unknown subkey rather than ignoring it
  as upstream does; valid budgets the upstream loader accepts still load.
- **`modelPolicies` is unmanaged while empty and a whole-table override when not.** An empty live table
  leaves every entry's own per-model table untouched (known obsolete keys are still stripped from its
  entries); a non-empty table replaces it. There is
  deliberately no "clear every entry's table" expression. The page checks the picker's box values
  (including each entry's resolved cap), and `tuneProblem()` re-checks it Host-side before any apply,
  mirroring `resolveConfig()`'s per-entry cap resolution (`policy.maxTokens` `config.ts:122-130`), so an
  accepted table cannot abort `compaction-basic`'s load at runtime.
- **Each `modelPolicies` entry accepts `provider`, `model` and the seventeen policy keys.** Known
  obsolete keys (`retainAs`, `quotePosition`, `compactionRetries`) are tolerated in stored data and
  stripped; any other unknown key is refused by both the page and `tuneProblem()`. A
  provider/model-only entry is kept, and a non-empty table replaces every entry's table.
- **The integer range is narrower than upstream's.** Every integer field, and the DERIVED `maxTokens`
  value, is checked with `Number.isSafeInteger` Host-side and page-side, so `9007199254740993` and `1e21`
  are refused instead of being silently rounded, and the page requires decimal text (`0x10` is not read
  as `16`). `compaction-basic` itself accepts those values and loses precision on the way to YAML/JSON.
  `-0` is normalized to `0` only where a value is already present, so an absent optional field is never
  materialized.
- **The page's pre-check is coarser than the Host schema.** It accepts any ratio in `(0, 1]`, while the
  schema requires `0.01`–`1` on a `0.01` step; an out-of-step value survives the local check and is
  refused by the Host with the generic refused copy. That narrowing is the tuner's own schema:
  `compaction-basic` accepts any finite ratio in `(0, 1]` (`config.ts:535-539`), so the tuner can refuse
  a value the upstream loader would take.
- **The `compaction-basic` surface is complete; the sibling pruner is a recommended FOLLOW-UP.**
  The `compaction-basic` surface is all nineteen keys, including `summaryToolResultLimits` (which is
  compaction-basic's own summary-request budget, not a pruner option).
  `@deepseek-ai/dsh-compaction-tool-result-pruner` (`thresholdChars`, `headChars`, `tailChars`, defaults
  `8192` / `4096` / `1024`, with `headChars + 39-codepoint PRUNE_MARKER + tailChars <= thresholdChars`)
  is a different plugin with its own `Config`; shipped presets already set those values
  (`tailChars` `standard.patch.yml:90-92`), and it is a second row family. This contract never matches,
  reads or writes a pruner row — it matches only `@deepseek-ai/dsh-compaction-basic`. Making it tunable
  is a separate change with its own contract, not an omission here.
- **The reset is explicit and does not need a restart.** The **Reset to system defaults** action is the
  only path that clears valid stored values: no heuristic guesses whether such a value was once a
  default, automatic cleanup on load is limited to the three known obsolete keys, and the click writes
  nothing until Save. Once saved, the tuner row's `config` is deleted and the save's own
  `loader/volatile-update` applies the code defaults to the mounted entries in the next pass; an
  unmanaged preset `modelPolicies` table survives. The profile patch's preset rows are untouched. The
  page offers no undo, and the profile patch
  (`~/.dsh/profiles/<profile>/cordis.patch.yml`) is outside version control with no automatic backup:
  copy it before pressing Reset.
- **Reload semantics.** A tune change applies to the mounted entries on the next pass; a session already
  running keeps the engine instance it started with until that instance is remounted, and the next
  request after the remount uses the new policy. New sessions and new preset generations are tuned when
  their `compaction-basic` entries are constructed.
- **The restart path has not been exercised end to end.** The element tree, the channel calls, the
  recovery sequencing and the abort contract are pinned by the hermetic stub suite, but no real browser
  render, no real process restart and no real `location.reload()` have been exercised on a live profile.
  Tune changes do not need the restart action.
- **Live verification is headless.** A real DSH headless boot on an earlier release discovered and updated all five
  preset entries in memory, skipped them on a second pass, and left the profile patch byte-identical.
  The browser/GUI path and a page-driven live save remain stub-verified only.
- **No `node_modules`.** If `@deepseek-ai/schemastery` resolves from none of the three anchors,
  `Config` is `undefined`: the loader skips validation, there is no settings namespace, the page renders
  the unavailable note, and `apply()` still applies raw values.

## Build rules

- Plain ESM JavaScript, no build step, no dependencies. The host half resolves schemastery at runtime;
  the manifest ships no `dependencies` so an install step never needs the network.
- The client artifact is hand-rolled: a CJS closure factory around
  `window.__ModuleLoader__.load({ id, factory })`. Keep the baseline externals out — `client.js`
  requests only `react`.
- The restart action is a soft dependency: the manifest declares the `connection` client in
  `dsh.client.inject` and the client half injects `connection`, but nothing is imported from
  `dsh-backend-restart`; only its `/backend-restart` channel is called at runtime.
- `locale/en.json` and `locale/zh.json` carry plugin **display metadata** only
  (`meta.title`, `meta.description`); UI copy comes from the dictionary registered by the client half.
- Style only with `--dsw-alias-*` host theme tokens; do not import Harness client packages.
