# `dsh-compaction-tuner`

English | [中文](README.zh.md)

A DSH plugin that puts **one** control on the plugin's own Plugins detail page for the compaction policy of **every agent
preset in the active profile**. A profile usually declares several
`@deepseek-ai/dsh-agent-preset` rows, each with its own `compaction-basic` child; this plugin owns the
**full nineteen-key `compaction-basic` policy surface** in its own row, renders it as the **Compaction
tuner** page on its own Plugins detail page, and applies it **in memory** to every mounted `compaction-basic` entry so all
of them run the same tune. Today those values are edited by hand in each preset patch, and forgetting
one preset leaves it on different compaction behaviour.

The tune is stored **only in this plugin's own row**. Preset rows and their `compaction-basic` children
stay byte-identical; no preset patch is rewritten, and uninstalling restores each preset's own
declared values immediately. The plugin finds mounted entries through `loader/entry-init`, updates
their raw config with the loader's `Entry.update()` API, and re-applies on a tune change; its own row is
the only persistence.

Every option is documented and rendered with **both** facts the request asks for:

- its **upstream code default** — the value `compaction-basic` itself resolves to when nothing is set
  (`packages/compaction/compaction-basic/src/config.ts`), stated per field in the page and in the
  *Use* table below; and
- its **allowed range** — the load-time asserts it runs (`validatePolicy` `config.ts:396-451`, `assertRatio` `config.ts:535-539`),
  which its own schema does NOT carry: that `Config` declares **no `.max()`** and leaves the two ratio
  nodes bare `z.number()` (`z.number()` `packages/compaction/compaction-basic/src/index.ts:107,110,112`); only the
  token/count nodes carry `.min(0)`/`.min(1)` (`.min(1)` `index.ts:118-119,126`). So the `(0, 1]` ratio bound
  lives solely in `assertRatio`, and the tuner's schema carries its own bounds and its checks mirror
  the asserts.

**Nothing is seeded.** The bundle inserts the tuner row with no stored values, so the tuner's own
defaults **are** the upstream `compaction-basic` code defaults and a fresh install changes no preset on
its own: a preset whose `compaction-basic` child already omits the nineteen keys already runs them, and
the first apply pass skips it with no update. The effective defaults are `thresholdRatio 0.9`,
`headroomTokens 32768` and, while no headroom is configured, `maxTokens 65536` — the tuner mirrors that
upstream resolution instead of equating the cap with the default headroom. The tune changes only when
the user edits a value on the page; see *Initial values* and *Install behaviour change* below.

The wire format shared by the two halves is frozen in [CONTRACT.md](CONTRACT.md).

## Install behaviour change (read before installing)

The tuner owns **every** `compaction-basic` option and applies its stored tune **in memory** to every
mounted `compaction-basic` entry. On a fresh install that tune is the upstream code defaults, and a
preset that declares a **different** value for any of these **eighteen** keys runs the tuner's value while
the plugin is installed. Nothing is written into the profile's `cordis.patch.yml`: the preset rows keep
their declared values, and **uninstalling the plugin restores them on the next boot** without a manual
edit. (A preset that already omits the keys is skipped: the install is a no-op for it. A profile
installed before the persistence model changed may still carry old projected values in its patch — see
*Initial values*.)

| Key | What the in-memory pass does to a preset that disagrees |
| --- | --- |
| `thresholdRatio` | overrides it with the tuner's value (the code default is `0.9` on a fresh install) |
| `headroomTokens` | overrides it with the tuner's value (`32768` effective on a fresh install, so `1234 → 32768`) |
| `retainTail` | overrides it with the tuner's value (`false` when unset; selects the quote form over the verbatim tail) |
| `retainRatio` | applied when the tuner is on the ratio form; a stale `retainTokens` is removed from the in-memory config |
| `retainTokens` | applied when the tuner is on the token form; a stale `retainRatio` is removed from the in-memory config |
| `quoteRatio` | overrides it with the tuner's value (`0.16` on a fresh install) |
| `quoteTokens` | overrides it with the tuner's value (`32768` on a fresh install; `0` omits the quoted dialogue) |
| `quoteBeforeSummary` | overrides it with the tuner's value (`false` when unset) |
| `includeFailedToolCalls` | overrides it with the tuner's value (`false` when unset) |
| `summarizationProvider` | overrides it with the tuner's string; `''` clears a preset's local summarizer route (`"local" → ""`) |
| `summarizationModel` | overrides it with the tuner's string, as the other half of the pair |
| `maxTokens` | overrides it with the tuner's resolved cap (`maxTokens ?? a configured headroomTokens ?? 65536`; `65536` on a fresh install) |
| `minSummaryTokens` | overrides it with the tuner's explicit value; when unset the key is removed so upstream derives `min(16384, resolved maxTokens)` per scope |
| `maxSummaryOmissions` | overrides it with the tuner's value (`3` on a fresh install; `0` never drops messages) |
| `summaryToolResultLimits` | overrides it with the tuner's full object (defaults `2048 / 1536 / 448`) |
| `maxPressureFailures` | overrides it with the tuner's value (`3` on a fresh install) |
| `maxOverflowRetries` | overrides it with the tuner's value (`1` when unset, so a preset's `0` is re-enabled: `0 → 1`) |
| `auto` | overrides it with the tuner's value (`true` when unset, so a manual-only preset is re-enabled: `false → true`) |

`modelPolicies` is the deliberate exception: an **empty** tuner table leaves each preset's own table
untouched (see *Optional fields and the retention XOR* and the page note), so a preset's per-model
overrides are replaced in memory only when the user enters a non-empty table.

The concrete consequences above are fixtures the offline suite pins: `auto: false → true`,
`summarizationProvider: "local" → ""`, `maxOverflowRetries: 0 → 1`, `headroomTokens: 1234 → 32768`,
`quoteTokens` and `retainTail` updated on a live save, a stale key removed upstream cleaned from an
in-memory child, and a preset's `retainTokens` removed in favour of the ratio form. The suite also pins
that the entry's raw config is changed and that no profile patch write occurs.

## Install

The plugin is a profile bundle, not a workspace package. Install it from this repository's root with
the DSH Plugin Manager, which links the directory into the active profile and records the bundle row:

```sh
dsh plugin --profile web add link:"$PWD/dsh-compaction-tuner"
```

In a running GUI session the same step is the `plugin_manager` tool with `action: install_bundle` and
`target: <absolute path to dsh-compaction-tuner>`; `application: "applied"` means the profile changed.
The plugin then loads on the next full page load.

The sibling bundle's README states that a first install needs one Host restart for the client half to
be discovered, and that a `link:`ed client bundle needs a page reload after a rebuild. That reload/HMR
behaviour was **not** re-verified for this plugin (see Limitations).

Beyond a local checkout, the bundle is distributable without a registry: `npm pack` in this directory
produces a tarball that installs by absolute path (or an `https:` URL), and a clone installs by Git with a
subdirectory selector, because this repository has no root `package.json`:

```sh
npm pack    # -> dsh-<name>-<version>.tgz (local only; nothing is published)
```

```js
plugin_manager({ action: "install_bundle", target: "/abs/path/dsh-<name>-<version>.tgz" })
plugin_manager({ action: "install_bundle", target: "git+https://github.com/jinluchang/deepseek-harness-plugins.git#<commit>&path:/dsh-<name>" })
```

Nothing here is published to an npm registry.

## Use

Open **Plugins**, select the **Compaction tuner** plugin, and open its detail page. The page shows
one control per owned option, in this order.
The *Accepts* column is the allowed range the Host enforces (or that `compaction-basic` enforces at
load, marked *upstream*); the *Code default* column is the upstream `compaction-basic` resolution
fallback. **That code default is also what this install runs**: the bundle seeds nothing, so the tuner's
stored tune starts at these defaults and the page shows them until a value is edited and saved.

| Option | Meaning | Accepts | Code default |
| --- | --- | --- | --- |
| `thresholdRatio` | Share of the context budget at which compaction triggers. | ratio in (0, 1], step 0.01; upstream accepts any finite `(0, 1]` ratio, the tuner schema admits only 0.01-multiples | `0.9` |
| `headroomTokens` | Extra token headroom kept free before pressure is measured. Leave blank for the upstream default; a set value also feeds an unset `maxTokens`. | integer >= 0 | unset (upstream default 32768) |
| `retainTail` | Keep the newest messages after the checkpoint; off selects the quoted-dialogue form instead. | true or false | `false` |
| `retainRatio` | With `retainTail`: share of the message budget kept as the verbatim tail. | ratio in (0, 1], step 0.01; must stay below `thresholdRatio` only when `retainTail` is true; mutually exclusive with `retainTokens` | `0.16` |
| `retainTokens` | With `retainTail`: absolute verbatim-tail token budget. | integer >= 0; mutually exclusive with `retainRatio`; when `retainTail` is true the resolved value must stay below the target `thresholdTokens` (upstream, capacity-dependent) | unset (the retainRatio default 0.16 governs) |
| `quoteRatio` | Without `retainTail`: share of the whole context window capping the quoted recent dialogue. | ratio in (0, 1], step 0.01 | `0.16` |
| `quoteTokens` | Without `retainTail`: absolute token cap on the quoted recent dialogue; `0` omits it. | integer >= 0 (0 omits the quoted dialogue) | `32768` |
| `quoteBeforeSummary` | Without `retainTail`: place the quoted dialogue before the summary instead of after it. | true or false | `false` |
| `includeFailedToolCalls` | Without `retainTail`: record failed tool calls as `[Tool error]` instead of leaving them out. | true or false | `false` |
| `summarizationProvider` | Provider that writes the summary. | any string; must be set together with `summarizationModel` as an empty or non-empty pair | `''` (inherit the routed target) |
| `summarizationModel` | Model that writes the summary. | any string; same pair rule with `summarizationProvider` | `''` (inherit the routed target) |
| `maxTokens` | Provider generation cap for the summarization request. | integer >= 1; when unset it resolves to headroomTokens when headroomTokens is set, otherwise 65536 | unset (65536, or the pressure headroom when set) — an explicit cap wins; no configured headroom resolves 65536 |
| `minSummaryTokens` | Smallest output cap a summary request is sent with. | integer >= 1; when unset it derives min(16384, resolved maxTokens); an explicit value must not exceed the resolved maxTokens | unset (derives min(16384, resolved maxTokens)) |
| `maxSummaryOmissions` | Most times one compaction drops its oldest messages from a summary request that did not fit. | integer >= 0 (0 never drops messages) | `3` |
| `summaryToolResultLimits` | Character budgets for cutting long tool arguments and results. | object {thresholdChars integer >= 1, headChars integer >= 0, tailChars integer >= 0}; headChars + 39 + tailChars <= thresholdChars | thresholdChars 2048, headChars 1536, tailChars 448 |
| `maxPressureFailures` | Consecutive failed step-boundary compactions before steps stop requesting summaries. | integer >= 1 | `3` |
| `maxOverflowRetries` | Attempts after a canonical context overflow; `0` disables overflow recovery. | integer >= 0; `0` disables overflow recovery | `1` |
| `modelPolicies` | Exact-target override table (provider/model picker on the page). | array of `{provider, model, ...policy}`; `provider` and `model` non-empty and unique per entry; per-entry policy fields obey the same rules as the top level; per-entry cap obeys the resolved-cap rule | `[]` |
| `auto` | Automatic step-boundary pressure and overflow-recovery listeners. | true or false | `true` |

`modelPolicies` is the one structured option, and the page edits it without any JSON: the **provider**
and **model** selects are populated from the deployment's own model catalog (read through the nested
`ctx.get('remote:models')` associated service, `models.catalog()` — no provider or model id is
hardcoded), **Add
override** appends the selected pair, and each override card carries one labelled box for each of the
seventeen policy keys (`summaryToolResultLimits` uses three small boxes) —

```
thresholdRatio, headroomTokens, retainTail, retainRatio, retainTokens, quoteRatio,
quoteTokens, quoteBeforeSummary, includeFailedToolCalls, summarizationProvider,
summarizationModel, maxTokens, minSummaryTokens, maxSummaryOmissions,
summaryToolResultLimits, maxPressureFailures, maxOverflowRetries
```

— so the entry the page submits is exactly

```json
[
  { "provider": "openai", "model": "gpt-5", "thresholdRatio": 0.7 },
  { "provider": "anthropic", "model": "claude-sonnet-4", "retainTail": true, "retainTokens": 4096, "quoteTokens": 8192 }
]
```

Each entry requires a non-empty `provider` and `model`, may carry any of the seventeen keys above, may not
carry any other key, and may not repeat a `provider`/`model` pair. The picker cannot add a pair that
already has an override (Add disables), and a saved override whose pair is not in the current catalog
stays listed, is marked *not in the current catalog*, and remains editable and removable. An override
whose seventeen boxes are all empty changes nothing and is **dropped when you save**; if that leaves no
override, the page submits `unset` for `modelPolicies`. The page refuses an out-of-range box
(a fractional token budget, a ratio at or above the threshold under `retainTail`, both retention
forms in one entry, a `minSummaryTokens` above the entry's cap, an unfitted `summaryToolResultLimits`,
a zero resolved cap) with its own localized message, and the Host re-checks all of it before any preset
is written, so an accepted table cannot abort `compaction-basic`'s own load at runtime.

If the deployment does not expose the model catalog, the page says so (and distinguishes "not
available" from "the read failed") while any saved override keeps working; the rest of the page is
unaffected.

Edit any field and choose **Save**. The page validates the draft locally first (an out-of-range ratio,
a retained tail at or above the threshold while `retainTail` is on, both retention forms at once, a
minimum summary output above the resolved cap, unfitted summary tool-result limits, an out-of-range
per-model box, or a fractional count is refused with a localized message and no Host call), then submits
**one op per option** as **one atomic write** with the revision the page last read. A blank *optional*
field (`retainRatio`, `retainTokens`, `maxTokens`, `minSummaryTokens`) is submitted as an `unset` op — see *Optional fields
and the retention XOR*. **Save** stays disabled while nothing has changed, while a write is in flight,
and when the deployment reports the namespace read-only. A successful save shows **no separate
confirmation line** — the live-apply notice below the Save button is the post-save message. The
stored values are accurate for the tuner's own namespace; the save's `loader/volatile-update` applies them to every mounted preset entry in the next pass — see *Save and reload semantics*. A refusal by the
Host shows a localized alert and the fields re-seed from whatever the Host reports next. If the
deployment does not serve the `compaction-tuner` namespace, the page says so and disables the fields
instead of pretending to write.

### Optional fields, the retention XOR, and `retainTail`

`retainRatio` and `retainTokens` are **mutually exclusive** upstream (`config.ts:420-422`): setting
both is a load-time error, whether or not `retainTail` is on. The tuner expresses that as "exactly one
may hold a value":

- **Neither field holds a value** — the tune uses the ratio form's code default (`DEFAULT_RETAIN_RATIO` `config.ts:31`, `resolveRetention` `config.ts:314-321`), and the page submits `unset retainRatio` plus `unset retainTokens`.
- **The ratio field holds a value** — the tune is in the ratio form; `retainTokens` is unset.
- **The token field holds a value** — the tune is in the token form; `retainRatio` is unset.

The new `retainTail` key selects how compaction keeps recent context. It is `false` by default, which
records recent dialogue and tool calls inside the checkpoint as text and **ignores**
`retainRatio`/`retainTokens`; the new `quoteRatio`/`quoteTokens`/`quoteBeforeSummary`/
`includeFailedToolCalls` keys govern that quote. Setting `retainTail: true` keeps the newest messages
after the checkpoint and makes the retention pair effective; only then must `retainRatio` resolve
below `thresholdRatio` (upstream checks that only when `retainTail` is effective, `validateRatioRetention`
`config.ts:324-335`). The page mirrors that: a ratio at or above the threshold is refused when
`retainTail` is checked and accepted when it is not.

`headroomTokens`, `maxTokens` and `minSummaryTokens` are optional fields. A blank `headroomTokens` runs
the upstream default `32768`. A blank `maxTokens` resolves to a **configured** `headroomTokens` when one
is set, and otherwise to `65536` — exactly upstream's `config.maxTokens ?? config.headroomTokens`
(`config.ts:110`, whose final fallback is `DEFAULT_SUMMARY_TOKENS`, 65536). Blank `minSummaryTokens` means "omit the key so upstream
derives `min(16384, resolved maxTokens)`" (`resolveMinSummaryTokens` `config.ts:352-360`); an explicit
value must not exceed the resolved `maxTokens` of its scope (top level, or each per-model entry), so
the tuner validates that for both scopes. A blank optional field therefore **must** be written as
`unset`, and the tuner's own `Config` deliberately gives `retainRatio`, `retainTokens`,
`headroomTokens`, `maxTokens` and `minSummaryTokens` **no schemastery `.default()`**: a materialized
`retainRatio` next to an explicit `retainTokens` would make the XOR impossible to detect, a
materialized top-level `minSummaryTokens` would be inherited by a per-model entry whose smaller
`maxTokens` cannot hold it, and a materialized `headroomTokens` would erase the configured-vs-default
distinction that decides whether an unset `maxTokens` follows the headroom or resolves `65536`. A
maintainer adding `.default()` to any of those five silently breaks that rule — the offline suite
asserts its absence.

Because the tuner applies exactly one retention form, a mounted entry that declares `retainTokens` of
its own is moved onto the ratio form (and vice versa) unless the tuner's own field selects the other
form. `tunedChildConfig()` also removes a stale `minSummaryTokens` while the tune leaves it unset, and
a stale removed key that upstream now rejects. Those are the only deletions the projection makes.

**`summaryToolResultLimits` is a managed object, not an optional one.** The tuner projects a full
`{thresholdChars, headChars, tailChars}` object, merging any stored partial value over the upstream
defaults (`DEFAULT_SUMMARY_TOOL_RESULT_LIMITS` `config.ts:40`, `mergeToolResultLimits` `config.ts:497-503`)
before it validates the fit (`assertToolResultLimitsFit` `config.ts:487-495`): the 39-character cut
marker (`PRUNE_MARKER_CHARS` `config.ts:49`) counts toward `thresholdChars`, so
`headChars + 39 + tailChars <= thresholdChars`. The page exposes the three numbers as separate boxes
and the Host re-checks the merged fit for the top level and for each `modelPolicies` entry. Unknown
subkeys are refused (the tuner is deliberately stricter than upstream here, which ignores them).

**`modelPolicies` is another optional field, and empty means unmanaged.** While the tuner's own
table is empty (the default), the projection omits the key entirely: every mounted entry keeps its own
per-model overrides, and `sameTune()` treats that key as equal, so the skip is not confused with an
out-of-tune entry. Entering a non-empty table replaces every mounted entry's table with it. An explicit "clear every preset's table" is deliberately **not** offered — the empty
table already means "no opinion", and adding a second empty meaning would be ambiguous. Removing the
last override card on the page therefore returns to the default "no opinion" state, not to "clear the
presets".

The background-token budget is validated against the safe-integer range at every layer
(`Number.isSafeInteger`), which makes the tuner **narrower than upstream**: `compaction-basic` accepts
`1e21` and silently loses precision on it, while the tuner refuses anything above
`9007199254740991` and any non-decimal input (`0x10` is not `16` here). That is a deliberate refusal of
silent corruption; see Limitations.

### How `maxTokens` is derived, and which headroom decides it

`maxTokens` follows upstream's own resolution order — `config.maxTokens ?? config.headroomTokens`
(`config.ts:110`, then `DEFAULT_SUMMARY_TOKENS` 65536) — applied to the tuner's values, not the preset's. The
precise consequences:

- a fresh install sets no `headroomTokens` of its own, so the tuner projects the upstream effective
  `headroomTokens: 32768` **and** `maxTokens: 65536`; it must not derive `maxTokens` from that
  materialized 32768, because upstream would then read a *configured* headroom and resolve the cap to
  32768;
- when the tuner row sets a headroom (any value, including `32768`), an unset `maxTokens` follows that
  configured headroom, so a tuner `headroomTokens: 40000` projects `maxTokens: 40000`;
- an explicit tuner `maxTokens` wins over both;
- the tuner does not read the child's headroom when deriving the cap. A child with
  `headroomTokens: 1800` under a fresh tune is projected `headroomTokens: 32768` and
  `maxTokens: 65536`; under a tuner `headroomTokens: 40000` it is `maxTokens: 40000`. This is the
  documented projection rule, not an accident; changing it would change what "one tune for every
  preset" means.
`minSummaryTokens` is exported only when the tune sets it explicitly; when the tuner leaves it unset,
the key is removed from the child so upstream's own per-scope derivation (and a per-model entry's
smaller cap) decides. An explicit tuner value that exceeds a per-model entry's resolved cap is refused
before any apply.

**After saving, the mounted presets update immediately.** The page states this in bold — *"Saving applies
the tune to every mounted preset immediately. A backend restart is not required for these values."*
(zh: *"保存会立即将调优应用到每个已挂载的预设。这些值不需要重启后端。"*) — and still offers a
**Restart backend** action as an optional shortcut; a tune change does not need it. See *Save and
reload semantics*.

## Restart action

The page renders the bold live-apply notice in **every** state, and an optional **Restart backend** action
when the backend reports that it can restart itself. Choosing it opens an inline confirmation (never a
native dialog); confirming interrupts running turns, terminals, and open connections, and the page
reloads itself once the successor answers. If the successor does not answer inside the recovery budget
(20 s for the old listener to disappear, then 60 s for the successor), the page offers a manual
**Reload page** instead of leaving a dead tab. Unmounting the section aborts a restart already crossing
the wire.

The action calls the existing authenticated Connection channel `/backend-restart`, owned by the separate
`dsh-backend-restart` plugin — so this is a **soft runtime dependency, not a required one**:
nothing is imported from that package, this plugin loads and its page works without it, and when the
channel is absent, refuses, or reports `restartable:false`, the page degrades to localized
manual-restart copy ("This deployment cannot restart itself from here. Restart DSH yourself if you need
a backend restart."). A per-code refusal (`busy`, `unsupported`, `spawn-failed`, anything else) is shown as
localized copy; the diagnostic `message` from the channel is never rendered. A **transport rejection** is
treated as possibly restarting, because the backend may exit before its reply arrives — the same rule
`dsh-backend-restart/CONTRACT.md` sets for its own client.

The full client contract is frozen in [CONTRACT.md](CONTRACT.md).

## Initial values

The bundle's mount patch seeds **nothing**: it inserts the tuner row with no `config`, so the tuner's
own defaults are the upstream `compaction-basic` code defaults (`DEFAULT_THRESHOLD_RATIO` `config.ts:22`,
`DEFAULT_HEADROOM_TOKENS` `config.ts:25`, `DEFAULT_SUMMARY_TOKENS` `config.ts:28`,
`DEFAULT_RETAIN_RATIO` `config.ts:31`, `DEFAULT_QUOTE_RATIO` `config.ts:34`,
`DEFAULT_QUOTE_TOKENS` `config.ts:37`, `DEFAULT_MIN_SUMMARY_TOKENS` `config.ts:39`,
`DEFAULT_SUMMARY_TOOL_RESULT_LIMITS` `config.ts:40`), recorded once in `index.js` `OPTION_SPECS` and
documented with their ranges in the *Use* table above. De-seeding was a
deliberate change: the request was to use the system defaults rather than an install-time choice.

The fresh-install effective values are `thresholdRatio 0.9`, `headroomTokens 32768` and
`maxTokens 65536` (a default headroom that is not configured does not become the cap). The tuner row
itself stores no `headroomTokens`; the page leaves it blank and shows `32768` as the placeholder, and
it leaves `maxTokens` blank and shows the value in force (`65536`, or a headroom the user set, or an
explicit cap), while a blank `minSummaryTokens` shows its derived `min(16384, resolved maxTokens)`.
The projection materializes `headroomTokens: 32768` and `maxTokens: 65536` into a preset, which keeps
the effective values identical to upstream's defaults.

They were never carried over from a shipped preset patch. An earlier revision of this file claimed
`packages/bundle/web-app/presets/standard.patch.yml` committed those numbers; that was false. The
standard preset declares its `compaction-basic` child with **no** config of its own
(`compaction-basic` `standard.patch.yml:83-84`), and a grep of every `*.yml`/`*.yaml` in the checkout finds no preset or
bundle row that sets any **compaction-basic** option — only snapshot fixtures under `snapshots/` set
them. (The sibling pruner's `thresholdChars` / `headChars` / `tailChars` **are** set by shipped
presets, e.g. `tailChars` `standard.patch.yml:90-92`; this tuner does not touch that plugin.)

The consequence is a real behaviour statement, not a formality: because the pass reads this row's live
values and applies them to each mounted entry, an entry that declares none of these keys already
resolves to the same defaults and is **skipped with no update**. An entry that declares a different
value for one of the eighteen always-managed keys has its **entire projected config** replaced in memory
(the code default on a fresh install); see *Install behaviour change*.

Comparison is **whole-projection, not per-key**: `sameTune()` compares every key the tune manages, and
a pass updates nothing only when all of them already match. When any one differs, the whole projected
set is installed — including keys whose value already equals the default — so an entry with one stale
key gets all eighteen replaced (with equal values for the rest). The entry's raw config is replaced through
`entry.update()`, which remounts that `compaction-basic` instance; nothing is persisted.

The page states that rule: each field shows its upstream code default beside its description, and the
note above the fields says the bundle seeds nothing, so those defaults are what a fresh install runs
until a value is edited. `retainRatio`, `retainTokens`, `headroomTokens`, `maxTokens` and `minSummaryTokens`
carry **no** schema default — so "unset" stays expressible for the retention XOR and for the headroom/cap
resolution — and their empty inputs show the value in force as placeholders (`0.16`, `32768`, `65536`
or a set headroom, and `min(16384, resolved maxTokens)`).

**No automatic migration.** A profile that installed an earlier revision of this bundle stored
`thresholdRatio: 0.5`, `retainRatio: 0.15` in its own `cordis.patch.yml` (or a
`--patch` overlay), and already-projected preset children hold those values. The tuner row's stored
values still drive the in-memory tune; the old projected preset values are inert while the plugin is
installed (the in-memory config wins), but they remain in the profile patch and reappear if the plugin
is uninstalled. Removing the seed changed the install default only; it deliberately did not touch
existing data. The explicit **Reset to system defaults** action moves the tuner row (and therefore the
mounted entries) onto the code defaults; it does not edit the old projected preset rows.

### Reset to system defaults (the explicit, manual route)

The page has a secondary **Reset to system defaults** action next to **Save** (same enabled/disabled
rule as Save: not ready or not writable, or a write in flight). Choosing it:

1. replaces the whole draft with the **unset** state — every one of the nineteen managed fields blank and
   the per-model override table empty — and **writes nothing**;
2. lets the user review it, then **Save** issues the same one atomic mutate, now with an `unset` op for
   **all nineteen** managed keys. The settings layer resolves each `unset` against the `inherited` layer
   (`packages/settings/settings/src/index.ts:375-376`); when the resulting config deep-equals that
   inherited layer, the config editor removes the row's `config` from the profile patch — and deletes
   the row itself when only `id`/`name` remain (the `next` it derives at
   `packages/boot/config-editor/src/index.ts:232-249`). With this bundle's seedless mount patch the
   inherited config is `{}`, so a reset leaves no explicit override at all;
3. the save's `loader/volatile-update` triggers the in-memory pass, which resolves the code defaults
   (`projectedTune` on an empty row) and updates every mounted `compaction-basic` entry that still holds
   other values. The profile patch is **not** touched: the mounted entries move onto the upstream code
   defaults (`0.9`, `32768`, `65536`, `false`, `0.16`, `32768`, ...), the file keeps whatever it had.

**Adoption is immediate.** The in-memory path does not depend on the profile-reconcile/editor path: the
tuner's own volatile commit fires `loader/volatile-update`, and the next pass calls
`Entry.update()` on each mounted entry. The Reset action is not cosmetic and does not need a restart.
HMR watches only the profile patch, the home patch and the profile `package.json`
(`packages/boot/hmr/src/index.ts:384-385,406-407`), so bundle-code changes still need a recompose, but
tune changes do not.

**Back up first.** The tuner row lives in the profile patch, which is outside version control and has no
automatic backup: copy `~/.dsh/profiles/<profile>/cordis.patch.yml` before pressing Reset + Save if you
may want the old tune back. The action is deliberately explicit and manual — there is **no** automatic
migration and no heuristic that guesses whether stored values were the old seed or a deliberate choice.

The other shipped presets (`standard`, `chat`, `ptc`, `minimal`, `cordis`) commit no compaction config,
so the first pass finds no difference for them: their `compaction-basic` children already resolve to the
same code defaults. That is the point of the plugin — one tune for every preset — and with the seed
gone the install itself no longer moves them.

## Scope

- Every **mounted** `@deepseek-ai/dsh-compaction-basic` entry in the Host, in the profile Loader and in
  each preset composition's in-memory Loader tree. The tuner matches by plugin name, never by a
  hardcoded preset id or row id.
- It applies values to an existing entry and **never inserts a row** into a preset. A preset without a
  `compaction-basic` child is out of scope: it has no target.
- Not a per-preset knob, not a change to any other profile, and not a global setting.

The isolated boot runs confirm discovery end to end: in one earlier-release boot the tuner saw five
`compaction-basic` entries through `loader/entry-init` (all five shipped presets), updated each in
memory, and left the profile patch byte-identical.

## Save and reload semantics

**The save persists the tuner row; the mounted entries follow live.** On an isolated instance a real
`POST /api/settings/mutate` writes the tuner's own row (`ok:true`, `applies:"live"`,
`autoGenerate:false`), which commits its volatile values and emits `loader/volatile-update` on the
tuner's fiber. The next apply pass reads the live row config, computes the projection, and calls
`Entry.update()` on every mounted target. The profile patch gains or changes only the tuner row; no
preset row is written.

`Entry.update()` is a config update, not a volatile in-place commit: `compaction-basic`'s options are
ordinary fields, so the loader disposes and re-creates that plugin instance with the new policy. That is
the correct granularity for a policy change; an in-flight compaction on the old instance is not migrated
to the new one, and the next request uses the new values. A save that changes nothing performs no
update (`sameTune` compare-and-skip).

**Triggers.** A pass is scheduled by the tuner row's own `loader/volatile-update`, by
`app-boot/config-reload` as a recompose fallback, and by `loader/entry-init` for every newly mounted
`compaction-basic` entry. `loader/entry-init` is the discovery path for preset compositions: their
`PresetTree` is an in-memory Loader tree that a plugin cannot enumerate from the profile Loader.
Entries whose fiber is still PENDING/LOADING are retried on the bounded `APPLY_BACKOFF` schedule so a
boot-time race does not leave a preset on its old policy.

**Generations.** A new preset generation mounts new entries and fires `loader/entry-init` for each; the
tuner applies the live tune then. A retired generation's entries are dropped from the target set (the
loader group no longer lists them), so a stale mount cannot be updated after disposal.

**Direct preset edits.** The tuner applies its own tune to every target on the next trigger; editing a
preset row's `compaction-basic` config directly is not a supported way to override the tuner while it is
installed, because the tuner's value wins. Uninstall the plugin to return to the preset's declared
values (or use the tuner page).

## Maintenance cost

The tuner no longer restates preset rows, so an upstream preset edit is never hidden behind a copy. Its
remaining costs are deliberate: it depends on the loader's public `Entry.update()` and on
`loader/entry-init` to discover preset compositions, and a tune change remounts each
`compaction-basic` instance (its policy fields are ordinary, not volatile). A future Host that stops
publishing either seam would require a new in-memory update route; the compile-time contract is in
CONTRACT.md.

## Verify

```sh
DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node dsh-compaction-tuner/verify.mjs
```

Run from this repository's root (or inside the plugin directory with the same variable exported). The
suite is hermetic — `node:assert/strict`, fake Context doubles, no network, no server — and resolves
the **real** schemastery through `$DSH_HARNESS_CHECKOUT`, so set that variable or the schema checks
cannot run.

**Observed run — green, and still a regression gate.** With the in-memory redesign, the command above
prints `78 passed, 0 failed, 0 skipped (78 checks)` and exits `0`. The suite covers: the manifest; the
drift guard across the halves; the option table and `DEFAULT_TUNE` against the real schemastery; the
full `tuneProblem()` cross-field and safe-integer rules; `projectedTune()` and `tunedChildConfig()`
(derived `maxTokens`, per-scope `minSummaryTokens`, the `summaryToolResultLimits` fit, the conditional
`retainTail` rule, exactly one retention form, unrelated keys preserved); the in-memory host
mechanism (`applyToEntry()` changed/skipped/dropped/pending outcomes, target-schema refusal, disabled
and removed targets, empty and non-empty `modelPolicies`); `apply()` discovery through an initial scan
and `loader/entry-init`, live saves through `loader/volatile-update`, generation replacement, the
bounded `APPLY_BACKOFF` retry, disposal, and a check that no configuration editor or profile write is
consulted; the cleared-row reset applying the code defaults in memory; the client half's fields, copy
parity, local refusals and exact `set`/`unset` op mix; the restart action's stub-driven contract; and
the README/CONTRACT citation and option-table gates.

`verify.mjs` starts no live Host and no browser, so a green run does not itself prove the live
`Entry.update()` path. The live evidence is recorded under *Save and reload semantics*: a real
headless boot on an earlier DSH release applied the tune to five preset entries in memory and left the
profile patch byte-identical.

## Files

| File | Role |
| --- | --- |
| `index.js` | Host half: `OPTION_SPECS` declares all nineteen options once (key, kind, code default, allowed range, schemastery field); owns them, finds every mounted `compaction-basic` entry, and applies the tune in memory. |
| `client.js` | Browser half: the **Compaction tuner** detail page, one control per option, its single atomic save, and the bold live-apply notice plus an optional **Restart backend** action (soft dependency on `dsh-backend-restart`). |
| `cordis.patch.yml` | Bundle patch that inserts the tuner row with **no seed**, so the tuner runs the upstream code defaults. |
| `locale/en.json`, `locale/zh.json` | Plugin display metadata for the Plugin Manager and Settings inventory. |
| `package.json` | Bundle manifest (`dsh.bundle.patch`, `dsh.client` with the `connection` and model-catalog injects, `exports`, `files`). |
| `verify.mjs` | Hermetic self-check for the manifest, both halves, the option table, the in-memory apply mechanism, and the restart contract. |
| `CONTRACT.md` | Frozen interface: identity, fields, persistence, tuning rules, limits. |

## Limitations

- **In-memory only while the plugin is installed.** The tune is not written into preset rows. While the
  plugin is installed it wins over each preset's declared values; uninstalling it returns those values
  on the next boot. A profile that stored projected preset values under an earlier revision still has
  them in its patch; they are inert while this plugin is installed and reappear after uninstall.
- **A tune change remounts each `compaction-basic` instance.** Its policy fields are ordinary fields, so
  `Entry.update()` disposes and re-creates the engine with the new config. An in-flight compaction on the
  old instance is not migrated; the next request uses the new policy. A save that changes nothing takes
  the compare-and-skip path and does not remount.
- **Discovery depends on `loader/entry-init`.** Preset compositions live in an in-memory `PresetTree`
  that a plugin cannot enumerate from the profile Loader, so the event is the discovery seam. A preset
  tree mounted before this plugin activates, with no later mount or tune change, would not be seen; the
  normal boot (and the five-preset live run) attaches before the preset trees mount.
- **The cross-field rules are not in the schema.** `retainRatio < thresholdRatio` when `retainTail` is
  on, `retainRatio` XOR `retainTokens`, the summarization pair, the derived `maxTokens` and
  `minSummaryTokens` bounds, the `summaryToolResultLimits` marker fit and the `modelPolicies` table
  rules cannot be expressed in schemastery without breaking the settings form, because `volatileForm()`
  only descends a plain object root (`packages/settings/settings/src/schema.ts:37-47`). They are
  enforced by the page before it writes and by `tuneProblem()` before the tuner applies. A direct
  `settings.mutate` that bypasses the page can persist an inconsistent tuple in the tuner's own row;
  the tuner then refuses to apply it to any entry and logs the reason.
- **A target-schema refusal is per entry.** The projected config is checked with the target entry's own
  `fiber.resolveConfig()` before `Entry.update()`; a config that entry refuses is logged and the other
  entries still receive the tune. The next tune change retries the refused entry.
- **The retention form is a switch, not two independent knobs.** Setting `retainTokens` moves the whole
  tune onto the token form and removes `retainRatio` from each entry's in-memory config (and the
  reverse), because upstream rejects the two together (`config.ts:420-422`). An entry that declares its
  own `retainTokens` is therefore moved onto the ratio form unless the tuner's `retainTokens` is set.
- **`retainTail` selects which retention and quote keys mean anything.** With `retainTail: false` (the
  default) upstream ignores `retainRatio`/`retainTokens` and quotes recent dialogue; with
  `retainTail: true` the tail is kept verbatim and the quote keys are ignored. The tuner still
  validates the shape of both families, so a misconfigured value is refused even while its family is
  inactive.
- **The retention form cannot be capacity-checked here.** "Resolved `retainTokens` must stay below the
  target `thresholdTokens`" (`config.ts:267-291`) depends on the routed model's context window, which is
  unknown until a turn starts. A `retainTokens` that is too large for one model surfaces as that
  target's load/route error, not as a refusal here.
- **`minSummaryTokens` is derived per scope.** Upstream defaults it to `min(16384, resolved maxTokens)`
  and validates an explicit value against the resolved cap of its scope, so the tuner checks the top
  level against its own cap and each `modelPolicies` entry against its own. Leaving it unset keeps it
  out of the projected config so a per-model entry with a smaller cap still loads; setting a top-level
  value that exceeds a smaller entry's cap is refused before any apply.
- **`summaryToolResultLimits` is managed as a full object, and unknown subkeys are refused.** The
  tuner merges a partial stored value over the defaults before checking
  `headChars + 39 + tailChars <= thresholdChars`, and it rejects an unknown subkey rather than
  ignoring it as upstream does. That is deliberate strictness; valid budgets the upstream loader
  accepts all load unchanged.
- **`modelPolicies` is unmanaged while empty, and a whole-table override when not.** An empty tuner
  table means "no opinion": every mounted entry keeps its own per-model overrides. A **non-empty** tuner
  table replaces every entry's table. There is deliberately no way to express "clear every entry's
  table": `[]` already means "leave them alone". Each entry accepts exactly `provider`, `model` and the
  seventeen policy keys above; unknown keys (including keys removed upstream) are refused.
- **The tuner's integer range is narrower than upstream's.** `Number.isSafeInteger` is enforced in the
  page and in `tuneProblem()`, and on the derived `maxTokens` too, so `9007199254740993` and `1e21` are
  refused instead of silently rounded, and decimal-only text is required (`0x10` is not accepted as
  `16`). `compaction-basic` itself accepts those values and corrupts them on the way to YAML/JSON; a
  refusal is deliberate here. `-0` is normalized to `0` where a value is already present, never
  materialized for an absent optional field.
- **The page's pre-check is coarser than the Host schema.** It accepts any ratio in `(0, 1]`, while the
  schema requires `0.01`–`1` on a `0.01` step, so an out-of-step value is refused by the Host with the
  generic refused copy rather than a field-specific message. That narrowing is the tuner's own schema:
  `compaction-basic` itself accepts any finite ratio in `(0, 1]` (`config.ts:535-539`), so a value the
  upstream loader would accept can be refused here.
- **A directly edited preset row is overridden again on the next trigger.** The tuner owns the tune
  while installed; editing a preset's `compaction-basic` config is not a supported per-preset override.
- **The restart action is optional and a soft dependency.** Tune changes apply live, so the page's
  **Restart backend** action is a shortcut rather than a requirement. It calls
  `dsh-backend-restart`'s channel; a deployment without that plugin still loads this one and shows the
  manual copy instead.
- **The sibling pruner is a recommended FOLLOW-UP, not an oversight.** The `compaction-basic` surface is
  complete (all nineteen keys, per-model scope and `summaryToolResultLimits` included).
  `@deepseek-ai/dsh-compaction-tool-result-pruner`
  is a *different plugin* with its own `Config` and its own three options (`thresholdChars`, `headChars`,
  `tailChars`, defaults `8192` / `4096` / `1024`) and a constraint no per-field schema can express
  (`headChars + 39-codepoint PRUNE_MARKER + tailChars <= thresholdChars`). Shipped presets already set
  them (`tailChars` `standard.patch.yml:90-92`), it is a second row family, and this tuner matches only
  `@deepseek-ai/dsh-compaction-basic`, so it never reads or writes a pruner row. Making it tunable is a
  separate change with its own contract.
- **Live verification is headless.** The five-preset run used a real DSH process on an earlier release, but not a browser:
  no real DOM render, detail-page entry, or page-driven save round-trip is claimed here. The restart action's
  element tree and channel behaviour are pinned by the hermetic suite, and a real process restart and a
  real `location.reload()` were not exercised.
- **No `node_modules`.** If `@deepseek-ai/schemastery` cannot be resolved from any of the plugin's
  anchors, there is no settings namespace and the page shows the unavailable note; the host half still
  applies the raw tune.

## License

The bundles in this repository are licensed under **GPL-3.0-or-later**. The canonical GNU GPL v3 text
ships with the package as [LICENSE](LICENSE); the "or later" grant lives in the `license` field of
`package.json` and in this notice, not in the unchanged license text.

Copyright (c) 2026 Luchang Jin.

Nothing here is published to an npm registry: installing a bundle means a local checkout, a local
`npm pack` tarball, or a Git URL pointing at this repository.
