# Frozen interface: `dsh-llm-api-call-tuning`

Package directory: `dsh-llm-api-call-tuning/` (installed into the active DSH profile as a bundle).
Host half: `index.js`. Client half: `client.js`. Mount patch: `cordis.patch.yml`.

## Why this exists

DSH resolves one model-request **retry policy** for every provider route it registers
(`packages/llm/llm/src/retry-policy.ts` `RetryPolicySchema`): a retry mode (`normal` | `always`), a
bounded retry count, the failure codes eligible for a retry, and a bounded exponential backoff with
symmetric jitter. Those values are **provider-owned**: `llm-deepseek` and `llm-deepseek-account` read
`retryPolicy` at their own settings root (`llm-deepseek/src/config.ts:119`, `llm-deepseek-account/src/config.ts:20-31`
spreads the shared `deepSeekConfigFields`), and `llm-pi-ai` reads
`providers.<id>.retryPolicy` in its provider dictionary (`llm-pi-ai/src/config.ts:398`). DSH ships
**no** global settings namespace, CLI flag, environment variable, or GUI-core control for them, so a
deployment that wants one policy for every route has to hand-edit each provider row.

This plugin fills that gap with **one** page on its own Plugins detail page, in two tiers:

- a **Global settings** card, first, holding every global knob in two labeled sub-groups inside the one
  card: **Retries** (the six retry values stored as a preset in this plugin's own settings namespace,
  `llm-api-call-tuning`; the code checklist offers eleven codes but defaults to the six upstream ones, and
  the extras are opt-in and off by default) and **Fetch timeouts** (the two **process-wide** HTTP timers
  `headersTimeoutMs`, `bodyTimeoutMs` that the Host applies to the undici dispatcher every provider
  route, web search, and HTTP MCP server shares). Both timers are `unset` by default, so a fresh
  install changes no behavior. This part is adapted from the MIT-licensed `dsh-fetch-timeouts` project:
  it is a **stopgap** until DSH offers a native setting, and the upstream attribution lives in the
  repository root `THIRD-PARTY-NOTICES.md` (not edited by this bundle); and
- one **per-route** tier: a native route picker above the list, then one **merged card per deviating
  provider route**, carrying that route's retry policy and its application-layer timeouts
  (`streamIdleTimeoutMs` on every route, `timeoutMs` on `llm-pi-ai` routes, `filesApiTimeoutMs` on the
  two DeepSeek routes) as two labeled sub-groups. The card writes leaf-path operations **directly into
  that provider's own settings namespace**. A route is listed only when it deviates: its effective
  stored retry policy differs in at least one leaf from the global retry values, or its user layer
  explicitly stores one of its timeout leaves.

Retry and timeout are **not** separate sections: they share one card and one write per route, because
both groups address the same provider namespace and the same provider settings path.

A **second, independent** contribution is the **manual same-turn retry** (documented under *Manual
same-turn retry*): when a model request fails and every automatic recovery in the `agent/request-finish`
chain has declined, the Host parks that one request for up to 90 s and a bar above the composer offers
**Retry** / **Dismiss**. The bar is not a settings tier; the settings page only tunes the policy the
automatic chain uses.

Non-goals: the plugin owns no projection state and never copies the retry defaults onto a provider on
its own. It is not a new retry engine, it does not change any other profile, and it does not touch
provider configuration outside `retryPolicy` and the three explicitly documented timeout leaves. It is
also **per route, never per model**: DSH captures one retry policy per provider route at adapter
registration (keyed on the provider only, with no model input in the policy seam), so a per-model
override dict would be stored and rendered but never applied (see *Known limitations*). It does not install a
per-provider **HTTP transport** timeout (`connectTimeoutMs` is out of scope; see *Provider timeout
fields*) or replace the Host's dispatcher with a bare agent: the fetch feature only wraps the current
dispatcher, only while a timer is set, and restores it on clear/dispose.

## Identity (do not change without updating both halves)

`file:line` references name the revision the contract was written against; the named symbol is
authoritative, and `verify.mjs` pins behaviour and the upstream constants rather than line numbers.

| Item | Value |
| --- | --- |
| Package | `dsh-llm-api-call-tuning` |
| Client module id | `dsh-llm-api-call-tuning` — the exact package name (`window.__ModuleLoader__.load` `client.js:99`) |
| Client plugin `name` | `dsh-llm-api-call-tuning` (`client.js:2900`) |
| Loader entry id / row id | `llm-api-call-tuning` (`cordis.patch.yml`) |
| Settings namespace | `llm-api-call-tuning` — this plugin's own `Config`, read/written with `ctx.configForms.get('llm-api-call-tuning')` |
| Locale namespace | `llm-api-call-tuning` |
| Host `name` export | `llm-api-call-tuning` (`index.js:643`) |
| Host module surface | `name`, `Config`, `DEFAULT_TUNE`, `TUNE_KEYS`, `TUNE_OPTIONS`, `TUNE_PROBLEMS`, `RETRY_MODES`, `RETRYABLE_CODES`, `OFFERED_RETRYABLE_CODES`, `DEFAULT_FETCH`, `FETCH_KEYS`, `FETCH_OPTIONS`, `PROVIDER_TIMEOUT_FIELDS`, `PROVIDER_TIMEOUT_KEYS`, `PROVIDER_TIMEOUT_OPTIONS`, `schemaLibrary`, `validateTune`, `apply`; **no** default export |
| Host `inject` | none exported — `apply()` calls `ctx.inject(['settings'], …)` for the page policy, mounts its fetch-timeout effect itself (see *Fetch timeout dispatcher*), registers the `agent/request-finish` waterfall listener, and mounts the manual-retry Web route through `ctx.inject(['connection', 'webServer'], …)`; inside that scope it registers a nested `ctx.inject(['connection', 'connection:authentication'], …)` that activates **only where the post-rc.5 Host provides that sub-service**, so `connection.admit()` runs on a context that injected the credential registry. Released `rc.5`-tag Hosts do not have the sub-service, the nested inject never activates, and the direct `admit()` call is the fallback (which needs no inject there) |
| Host side effect | A process-wide undici dispatcher wrapper, installed only while at least one fetch value is a number; the previous dispatcher is restored on clear/dispose only while the wrapper is still the current dispatcher. With both values `unset` — the shipped default — nothing is installed. Separately, one **in-memory** manual-retry desk per activation (no persisted state) and one authenticated prefix route on `/llm-api-call-tuning`. |
| Client `inject` | `['slots', 'locale', 'configForms', 'remote', 'connection']` (`client.js:2901`) |
| Bundle config cell | `plugins.bundle.config`, `key: 'dsh-llm-api-call-tuning'` (the exact package name the page dispatches), `locale: 'llm-api-call-tuning'`, no `id`, no `order`, and no `label` — the keyed cell renders only on this bundle's page, and the page renders its own heading (`client.js:2956-2963`) |
| Manual-retry dock | `conversation.input.dock`, `id: 'manual-retry'`, `order: 20`, `locale: 'llm-api-call-tuning'`, registered **before** the `configForms` guard (`client.js:2937-2942`) |
| Manifest client injects | five entries in `package.json` `dsh.client.inject`: `dsh-client-connection`, `dsh-client-locale`, `dsh-client-ui-conversation` (dock slot), `dsh-client-ui-settings`, `dsh-api-remotes` |
| Host ↔ Client wire | Settings reads/writes ride the shared settings form mirror (`configForms`), whose `mutate()` calls the Host `settings.mutate` (`packages/client/ui-settings/src/client/config-form.ts:123-142`). The provider directory is read from the Client Remote namespace `llm`. The **only** plugin-owned RPC is the authenticated manual-retry route (`/llm-api-call-tuning`, endpoints `state`/`decide`), called through `connection.rpc.call` and specified under *Manual same-turn retry → Wire contract*. |
| Mount patch seed | **nothing**: the row carries no `config`, so the global defaults start on the upstream code defaults, both fetch timers start `unset`, and a fresh install changes no provider behavior |

The host `Config` is registered with `settings.configure({ auto: false }, ctx.fiber)` so the
auto-generated generic page for this namespace is suppressed and the hand-written page is the only page
for the row. This is the documented own-page idiom, but the suppression itself is currently a **no-op
guarantee**: `autoGenerate` exists for clients that build pages from a namespace schema, and no shipped
DSH client does so yet (`packages/settings/settings/README.md:39`), so that call is future-proofing. It
is guarded: a policy conflict warns instead of failing boot.

`apply(ctx, config)` has **two further, independent jobs** besides that page policy: it installs,
updates, and restores the process-wide fetch-timeout dispatcher (see *Fetch timeout dispatcher*), and it
registers the manual same-turn retry — the `agent/request-finish` waterfall listener plus the
authenticated `state`/`decide` route (see *Manual same-turn retry*). Each job lives in its own
`ctx.effect`, so the wrapper, the listener, and the route are all owned by this row's fiber and a
disposal declines every parked prompt. `apply()` still owns no projection state and never copies a
retry value onto a provider.

## Config fields (this plugin's own namespace)

Six retry fields, one per retry value, **plus two process-wide fetch fields** — eight fields total, in
that order in `Config.dict`. **Every leaf is `.volatile()`**: a settings edit commits into the running
fiber without a remount (`vendor/loader/src/config/entry.ts` `_commitVolatile`,
`vendor/loader/src/config/diff.ts` `equalExceptVolatile`). The root is a plain schemastery object
because `volatileForm()` only descends object roots
(`packages/settings/settings/src/schema.ts:37-47`); a transform/refine/union at the root would cost the
whole settings section.

For the six retry rows, the *Code default* column is the upstream resolution fallback
(`retry-policy.ts:15-26`), also the value an unconfigured provider route resolves to
(`retry-policy.ts:160-166`). It is recorded once in `index.js` (`DEFAULT_TUNE`, `TUNE_OPTIONS`) and
pinned by `verify.mjs` against the upstream file text. The two fetch rows carry `unset` because their
schema deliberately has no `.default()`: see *Fetch timeout fields (tri-state)*.

`RETRYABLE_CODES` stays exactly the six upstream defaults, and every `.default()`, `DEFAULT_TUNE`,
`DEFAULT_POLICY` and runtime fallback resolves to that array. `OFFERED_RETRYABLE_CODES` is the **eleven**
codes the schema's union and `validateTune()` accept: the same six followed by the opt-in extras
`STREAM_CLOSED`, `MALFORMED_RESPONSE`, `PI_AI_ERROR`, `HTTP_408`, `HTTP_409`. The schema widening only
changes what may be *written*; it never changes what an absent, empty, or unrecognized stored list
resolves to.

| Field | Schemastery shape | Code default | Range (enforced by) |
| --- | --- | --- | --- |
| `mode` | `union([const('normal'), const('always')]).default('normal').volatile()` | `'normal'` | `'normal'` or `'always'` (upstream `resolveRetryPolicy` switch, `retry-policy.ts:169-202`) |
| `maxRetries` | `number().step(1).min(0).max(Number.MAX_SAFE_INTEGER).default(5).volatile()` | `5` | integer 0..9007199254740991 (upstream `number().step(1).min(0).max(Number.MAX_SAFE_INTEGER)`, `retry-policy.ts:93`; load-time `Number.isSafeInteger` assert `retry-policy.ts:174-176`) |
| `initialDelayMs` | `number().min(Number.MIN_VALUE).max(2147483647).default(500).volatile()` | `500` | finite and > 0, at most 2147483647; must not exceed maxDelayMs (upstream schema `retry-policy.ts:86`; load-time asserts `retry-policy.ts:134-142`; the order rule is cross-field and lives in `validateTune`) |
| `maxDelayMs` | `number().min(Number.MIN_VALUE).max(2147483647).default(10000).volatile()` | `10000` | finite and > 0, at most 2147483647; must not be below initialDelayMs (upstream schema `retry-policy.ts:87`; load-time asserts `retry-policy.ts:137-142`) |
| `jitterRatio` | `number().min(0).max(1).default(0.1).volatile()` | `0.1` | number in [0, 1] (upstream schema `retry-policy.ts:88`; load-time assert `retry-policy.ts:143-145`) |
| `retryableCodes` | `array(union(eleven consts)).min(1).default(the six upstream codes).volatile()` — the union is `OFFERED_RETRYABLE_CODES` | `'EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'` | non-empty array of unique codes from the eleven offered codes; defaults to the six upstream codes (upstream schema `retry-policy.ts:96-97` is `z.array(z.union([...RETRY_CODE_CHOICES.map(code => z.const(code)), z.string().min(1)])).min(1)`: the const branches publish the built-in choices to forms while the string branch admits any non-empty provider-specific code, and `.min(1)` rejects an empty array; the executor matches exact strings, `packages/llm/llm-retry/src/index.ts:207`; upstream load-time asserts `retry-policy.ts:177-185` cover non-empty, non-empty-string and uniqueness only; the membership narrowing and the uniqueness guard on this plugin's own row are cross-field and live in `validateTune`) |
| `headersTimeoutMs` | `number().step(1).min(0).max(2147483647).volatile()` — deliberately **no** `.default()` | `unset` | `unset` (absent materializes as `undefined`; `null` in `DEFAULT_FETCH`), or integer `0..2147483647`; `0` disables the timer (Host schema; `.step(1)` refuses fractions, `.min(0)` allows disabled, `.max` is the timer cap) |
| `bodyTimeoutMs` | `number().step(1).min(0).max(2147483647).volatile()` — deliberately **no** `.default()` | `unset` | `unset` (absent materializes as `undefined`; `null` in `DEFAULT_FETCH`), or integer `0..2147483647`; `0` disables the timer (same Host schema bounds) |

`DEFAULT_TUNE` is frozen, and so is its `retryableCodes` array.

### Fetch timeout fields (tri-state)

The two process-wide fetch fields are the last two rows of the field table above; they are declared once
in `FETCH_FIELDS`/`FETCH_OPTIONS` and merged after the retry fields in `Config`. They are deliberately
**not** in `TUNE_KEYS`, `TUNE_OPTIONS`, `DEFAULT_TUNE`, or `validateTune()`: the retry surface is
pinned and documented separately.

The tri-state contract is exactly three states per field:

- **absent / `null` = `unset`** — the shipped state and what a fresh install resolves. `unset` means
  **no behavior change**: no wrapper timeout is filled, the Host/Node/undici default applies, and the
  plugin installs no timer. `Config({})` materializes both leaves as absent volatile nodes; an explicit
  `null` input is accepted and materializes `null`.
- **`0` = explicitly disabled** — a real value, not unset. The wrapper passes it through, and undici
  treats a zero timeout as disabled.
- **integer `1..2147483647` = custom milliseconds** — the wrapper fills that value on requests that do
  not set their own.

`FETCH_KEYS`, `DEFAULT_FETCH`, and `FETCH_OPTIONS` are frozen. `DEFAULT_FETCH` is the single place the
unset default lives; flipping it to a number would seed a timer and is not the shipped state.

### Why the delay floor is `Number.MIN_VALUE`

schemastery has **no exclusive minimum**. Upstream states the same floor in its own schema
(`initialDelayMs` / `maxDelayMs`: `z.number().min(Number.MIN_VALUE).max(MAX_TIMER_DELAY_MS)`,
`retry-policy.ts:86-87`) and its `resolveBackoff` rejects non-finite values and `<= 0`
(`retry-policy.ts:134-139`). `Number.MIN_VALUE` is the smallest positive double, so
`0 < Number.MIN_VALUE`: `0` and every negative value are refused by `Config` while any positive
configured delay passes. A delay of exactly `0` is therefore a Host-schema refusal, not a page-only
refusal, and the page's own pre-check uses the same `> 0` rule.

### Rules the schema cannot express

- **`initialDelayMs <= maxDelayMs`** (`retry-policy.ts:140-142`). Both fields are individually in range
  and schemastery accepts the tuple; `validateTune()` (Host) and `validateDraft()` (page) refuse it.
- **Unique `retryableCodes`** (`retry-policy.ts:183-185`). A schemastery array cannot express "no
  duplicates", so `Config` accepts `['SERVER','SERVER']` and `validateTune()` is what refuses it. The
  page never submits duplicates, but a direct `settings.mutate` that bypasses the page can persist them
  in this plugin's own defaults row.
- **The provider-owned schema is looser than this `Config`.** Upstream's schema is
  `retryableCodes: z.array(z.union([...RETRY_CODE_CHOICES.map(code => z.const(code)), z.string().min(1)])).min(1)`
  (`retry-policy.ts:96-97`), so it publishes the built-in choices as constants, admits any non-empty
  string, and rejects an empty array; the resolver's load-time asserts still reject empty strings and
  duplicates (`retry-policy.ts:177-185`) and the executor compares the stored strings with
  `includes` (`packages/llm/llm-retry/src/index.ts:207`). The six-code list is **this plugin's own
  default**, not an upstream limit. This page offers the eleven `OFFERED_RETRYABLE_CODES`; a hand-written
  provider `retryPolicy` naming another string is shown as the offered subset (unknown entries are dropped
  from the draft; an all-unknown list falls back to the six defaults), and the code list is only
  rewritten when the user edits it.
- **The fetch fields have no cross-field rule.** Their whole contract is the per-field tri-state above,
  so `validateTune()` does not cover them: the schema is the enforcement boundary, and `0` is valid.

### `validateTune(values)` — the cross-field half

`index.js` exports `validateTune()`; it is the Host-side guard the page's rules are documented against,
and `verify.mjs` exercises it directly. It never throws, accepts a partial tune (every `undefined`
field falls back to `DEFAULT_TUNE`), and returns a **frozen** array of stable problem codes, empty when
the tune is safe to write:

| Problem code | Rule |
| --- | --- |
| `mode` | must be `'normal'` or `'always'` |
| `maxRetries` | must be a non-negative safe integer |
| `initialDelayMs` | must be finite, `> 0`, `<= 2147483647` |
| `maxDelayMs` | must be finite, `> 0`, `<= 2147483647` |
| `delayOrder` | `initialDelayMs` must not exceed `maxDelayMs` (only checked when both are individually valid) |
| `jitterRatio` | must be finite and within `[0, 1]` |
| `retryableCodes` | must be a non-empty array of unique strings from the eleven offered codes (`OFFERED_RETRYABLE_CODES`); an absent value still falls back to the six upstream codes |

Problem codes are emitted in that field order when several rules fail at once. A direct write of
`{ initialDelayMs: 20000, maxDelayMs: 10000 }` is thus refused as `['delayOrder']`, not as two field
problems.

## Source-of-truth rule

The provider rows are the **source of truth** for a route's policy; the plugin's own defaults are a
preset, never a fallback layer.

- **Provider rows are authoritative.** A route's effective retry policy is whatever the provider's own
  settings namespace resolves (`snapshot.value` of the provider's config form). The page paints that
  value; it owns no copy and projects nothing.
- **The global defaults are presets only.** Saving them writes this plugin's own six fields and changes
  no provider. They are applied only by an explicit **Use defaults** (one row, staged then Saved),
  **Reset to global** (one row, written from the SAVED preset), or **Apply defaults to all active
  providers** (each row written separately); a provider that refuses keeps its policy.
- **The plugin's row is not a fallback.** A provider with no `retryPolicy` keeps resolving the upstream
  code defaults, not this plugin's stored defaults; the defaults are a value the user can copy, not a
  layer that silently feeds every route.
- **The added retry codes are opt-in and off by default.** The page offers eleven codes but every default,
  every fallback and every untouched draft is the six upstream codes; an extra is written only after an
  explicit tick. Route saves write only the leaves the user touched, so saving an untouched or default
  route emits no `retryableCodes` op at all. The global card's preset starts on the six, and "Apply
  defaults to all" projects that preset (six, unless the user explicitly ticked an extra on the global
  card too).
- **The listing is derived from effective values, not from stored state.** The per-route tier shows a
  route only when it **deviates**: its effective stored retry policy differs in at least one leaf from
  the plugin's global effective retry values (`normalizePolicy` of this plugin's own `snapshot.value`),
  or one of its owned timeout leaves is explicitly present in the user layer. A stored retry override
  that happens to equal the global values is hidden (but the route stays pickable, so the page never
  loses the ability to address it); presence, not value, is the only meaningful timeout test because
  the global fetch timers are undici transport timers, not the route's application-layer watchdogs.
- **The fetch timers are not a preset and not a per-provider fallback.** They are a process-wide side
  effect of this plugin's row. The global card's retry half, a route card's Save/Reset, and "Apply
  defaults to all" never read, write, or project the two fetch leaves onto a provider route;
  conversely, the global card's fetch half writes only its two flat leaves in this plugin's own
  namespace.
- **Provider timeouts are provider-owned leaves, not `Config` fields and not presets.** The merged route
  card paints the row's user layer and writes only that route's changed timeout leaves in the
  provider's own namespace, in the same atomic write as its retry leaves;
  `PROVIDER_TIMEOUT_FIELDS`/`PROVIDER_TIMEOUT_KEYS`/`PROVIDER_TIMEOUT_OPTIONS` are frozen metadata for
  the page/docs/verify, and `Config` deliberately keeps its six retry + two fetch fields.
- **Per-write gate and revision fencing.** A write is attempted only when the target form's freshest
  snapshot is `ready`, not explicitly read-only (`writable !== false`), and carries a **numeric**
  revision; that same read supplies the fence as one atomic `mutate(ops, revision)`, so the page never
  sends an unconditional write (an `undefined` `expectedRevision` reaches the Host as unconditional,
  `packages/api/settings-controller/src/index.ts:191-204`). A row failing the gate is **skipped,
  not written**: the route's actions are disabled, and "Apply defaults to all" records the outcome
  `'skipped'` in the section-level summary.
  Two rows that share a namespace (`llm-pi-ai`) each read that namespace's revision immediately before
  their own write, so the second never uses a stale fence. A refusal makes the controller perform its
  own recovery read; if that read moved the revision, the page retries **once** at the fresh revision
  and never again.
- **Local-first validation.** The page refuses an invalid draft itself (no Host call). A direct
  `settings.mutate` written outside the page can bypass that, which is why `validateTune()` and the
  schema bounds are also documented as Host-side rules.

## Fetch timeout dispatcher (host side effect)

`apply(ctx, config)` mounts a second `ctx.effect` that calls `installFetchTimeouts(ctx, config)`. This
is opt-in by value, not by a flag: it performs **no** dispatcher work while both fetch fields are
`unset`, and installs only once at least one of them is a number. There is deliberately no extra
enable/disable boolean.

**Resolution.** The bundle ships no `node_modules`. The host half resolves `undici` from the running
Host through `createRequire` anchors, in order: the Host-context anchor derived from `ctx.baseUrl` (the
profile directory the deployed GUI actually resolves plugins from), this module's own location, the
process entry, and `$DSH_HARNESS_CHECKOUT`'s pnpm store. If no anchor resolves a module with
`getGlobalDispatcher`/`setGlobalDispatcher`/`EnvHttpProxyAgent`, the effect warns **once** and is a
no-op; a missing `undici` never fails the Host boot. A failed resolution is cached for the module
lifetime.

**Install / update / restore.**

- On the first numeric value it snapshots `getGlobalDispatcher()`, wraps **that** dispatcher (never a
  bare agent, so DSH's own proxy routing survives), and calls `setGlobalDispatcher()` with the wrapper.
- When `NODE_USE_ENV_PROXY` is set, the wrapper's target is a new `EnvHttpProxyAgent`; otherwise it
  wraps the snapshot dispatcher itself.
- The wrapper fills `headersTimeout`/`bodyTimeout` only for options the request left nullish. A
  per-request value always wins. `0` is passed through as a real "disabled" value; an `unset` field is
  left absent, so the dispatcher's own default applies.
- The live values are re-read on every dispatch, so changing one on an installed wrapper takes effect on
  the next request **without reinstalling**. The wrapper also delegates every other member to the
  target, so `close()`, `destroy()`, and interceptors keep working.
- Volatile-only settings commits do not re-run `apply()`, so the effect also re-reads the live values on
  `loader/volatile-update` and `app-boot/config-reload`: setting a first value installs, clearing the
  last one restores.
- Clearing every value restores the previous dispatcher **only while the wrapper is still the current
  dispatcher**; a dispatcher installed after ours wins. Both listeners stay registered while the values
  are `unset` (a later live save must be able to install again); the disposer detaches them, restores
  the previous dispatcher under the same "still current" rule, and closes an env-proxy agent it created.
- Applying with both values `unset` is a pure no-op: no dispatcher is read, replaced, or restored.

**Blast radius.** The timer limits are **process-wide** and shared by every provider route, web search,
and HTTP MCP server in the Host process; there is no per-provider HTTP timeout. A request already
in flight keeps the timeout it started with.

**Why a stopgap.** DSH has no native global fetch-timeout setting. The wrapper behavior is adapted from
the MIT-licensed `dsh-fetch-timeouts` project (© 2026 Dev Mehra); the attribution and provenance are in
the repository root `THIRD-PARTY-NOTICES.md`. The stopgap may be removed once DSH exposes an equivalent
native setting.

## Provider namespaces and retry-policy addresses

The provider directory comes from the Client Remote namespace `llm`: `listProviders()` (live routes)
joined with `listConfigurableProviders()` (declared configurable routes), exactly like the Models page
(`ui-settings-models/src/client/store.ts:363-364`). Each editable row carries a provider-owned settings
address:

| Provider route | `settingsNs` (owner row id) | `settingsPath` | Retry policy address |
| --- | --- | --- | --- |
| `deepseek-official` | `llm-deepseek` | `[]` | `['retryPolicy']` |
| `deepseek-account` | `llm-deepseek-account` | `[]` | `['retryPolicy']` |
| any `llm-pi-ai` DICT route (e.g. `openrouter`) | `llm-pi-ai` | `['providers', <id>]` | `['providers', <id>, 'retryPolicy']` |
| any `llm-pi-ai` route served by a **provider ROW** | that row's entry id (e.g. `team-gateway`) | `[]` (the whole row config is the profile) | `['retryPolicy']` |

`settingsNs` is whatever the adapter declares (`ctx.fiber.entry?.options.id ?? NS`, e.g.
`llm-pi-ai/src/index.ts:130` for the namespace and `llm-pi-ai/src/index.ts:113` for both address
shapes; `llm-deepseek/src/index.ts` for the DeepSeek namespace), so a profile that renames the row
still works; the page never hardcodes a provider namespace. A route served by a provider row (a
`@deepseek-ai/dsh-llm-pi-ai/provider` entry) is
addressed at that row's own namespace root, because the row's whole config section IS the profile;
the directory distinguishes it from a dict route by its EMPTY `settingsPath`, and from a DeepSeek route
by its provider id (see *Provider timeout families* below). Only rows that
are **active** (present in `listProviders()`), declare a non-empty `settingsNs`, and hold a live shared
form are addressable: they are the only routes the picker offers and the only ones a deviating list can
contain. A declared-but-dormant directory entry (never in `listProviders()`), a route without a settings
namespace, and a route whose namespace the deployment does not serve are **neither listed nor
pickable** — without a live config form their deviation cannot be proven, and there is no snapshot to
read.

The merged card's two halves address the **same provider namespace and the same provider settings
path**, which is what makes the merge sound: for an `llm-pi-ai` route the retry leaves sit under
`providers.<route>.retryPolicy` and the timeout leaves under `providers.<route>.` (one level up), and
for a provider-row pi-ai route both sit at the row namespace root (`retryPolicy.*` and the flat timeout
leaves), exactly like the two DeepSeek routes. One card therefore writes one provider family with one
save, at one revision fence.

The policy shape follows the upstream union (`retry-policy.ts:38-59`): `normal` carries `mode`,
`maxRetries`, `retryableCodes`, `backoff`; `always` carries `mode` and `backoff`, and the other two
leaves are inactive. In an `always` draft the code checklist is **hidden**; the maximum-retries input
stays visible and typable but is **ignored and not validated**, and a save clears any stored
`retryPolicy.maxRetries` / `retryPolicy.retryableCodes`. `always` retries **every** model-request failure
with no cap — permanent ones included (`AUTH`, `INVALID_REQUEST`, `QUOTA`,
`CONTEXT_WINDOW_EXCEEDED`, `IMAGE_OFFLOAD_REQUIRED`) — until success, cancellation, or disposal.

## Provider timeout fields (per-route, provider-owned)

The **Timeouts** sub-group inside each merged route card edits three application-layer timeout leaves
that live in the **provider's** settings namespace. They are ordinary DSH provider settings, not fields
of this plugin's `Config`; the host half only publishes frozen metadata (`PROVIDER_TIMEOUT_FIELDS`,
`PROVIDER_TIMEOUT_KEYS`, `PROVIDER_TIMEOUT_OPTIONS`) that the page, the docs, and `verify.mjs` read. The
page writes them through the provider's own shared form, exactly like `retryPolicy`, and merges them
into the same op list as the card's retry leaves.

| Field | `settingsNs` | `settingsPath` + leaf | Code default | Accepted by the page |
| --- | --- | --- | --- | --- |
| `streamIdleTimeoutMs` | `llm-pi-ai`; a pi-ai provider-row id; `llm-deepseek`; `llm-deepseek-account` | `['providers', <route>, 'streamIdleTimeoutMs']`; `['streamIdleTimeoutMs']` at a pi-ai provider-row root and at the two DeepSeek roots | `300000` ms (5 min), upstream `DEFAULT_STREAM_IDLE_TIMEOUT_MS` | blank = unset (package default), or integer `1..2147483647`; `0` refused |
| `timeoutMs` | `llm-pi-ai`; a pi-ai provider-row id | `['providers', <route>, 'timeoutMs']`; `['timeoutMs']` at a pi-ai provider-row root | `unset` = SDK default (about `600000` ms); DSH records no default (`z.natural()`) | blank = unset (SDK default), or integer `1..2147483647`; `0` refused |
| `filesApiTimeoutMs` | `llm-deepseek`; `llm-deepseek-account` only | `['filesApiTimeoutMs']` at the two DeepSeek roots (never a pi-ai route) | `20000` ms (20 s), upstream `DEFAULT_FILES_API_TIMEOUT_MS` | blank = unset (package default), or integer `1..2147483647`; `0` refused |

**Provider timeout families.** The card renders its family's fields: `streamIdleTimeoutMs` for both
families, `timeoutMs` for pi-ai and `filesApiTimeoutMs` for DeepSeek. The family is derived
structurally from the joined directory row. A `providers` first segment is an `llm-pi-ai` DICT route.
An EMPTY `settingsPath` is a **row-root** address, which is DeepSeek when the provider id is
`deepseek-official` or `deepseek-account`, and pi-ai otherwise: the two shipped DeepSeek adapters are
the only non-pi-ai LLM providers, so an `llm-pi-ai/provider` row is the only other row-root shape the
Host can produce. Any other (unrecognized) path shape keeps the previous DeepSeek fallback.
**Limitation:** a third-party adapter that exposed a row-root profile under a non-DeepSeek provider id
would be rendered with the pi-ai field set; DSH ships no such adapter, and the page still writes only
the leaves the user edits, at the row root the directory declared. `verify.mjs` pins the two DeepSeek
provider ids to the adapters that register them, so a rename fails loudly instead of silently changing
the family.

**Blank = unset = keep the package/SDK default.** The card seeds the timeout draft from the **user
layer** only: a stored override paints its number, and an untouched route paints blank even when the
effective value the Host reports is the package default (`300000` / `600000` / `20000`). Save writes only
the leaves whose draft changed; an untouched control writes nothing.

**`0` is refused, and there is no off switch.** The upstream DeepSeek and stream-idle schemas require a
strictly positive value and their load-time asserts reject `<= 0`; a zero SDK request timeout would
abort every request immediately. None of the three schemas has a "disabled" state, so the page's
**Unlimited** preset fills the maximum `2147483647` ms (about 24.8 days) — a cap, not an off switch. `zeroRejected` and `unlimitedPreset` are recorded in the metadata and pinned by `verify.mjs`.
A **direct `settings.mutate`** (or a hand-edited profile patch) can still persist `0`; for the two
watchdogs that fails the provider's load-time assert and the route then fails to resolve, which is the
failure this page prevents.

**Addressable routes only.** A route is listed and pickable only when it is active, carries a non-empty
`settingsNs`, and holds a live shared form; a dormant route, a route without a settings namespace, or a
route whose namespace is not served never appears and is never written. Each card additionally requires
a `ready` snapshot, `writable !== false`, and a numeric revision before any action is enabled. Writing a
timeout leaf into `providers.<route>` would materialize a partial provider profile and could activate
the dormant route, so the page blocks it by not addressing such a route at all.

**SDK / transport interplay.** For SSE routes the SDK request timeout (`timeoutMs`, ~600 s by default)
bounds the wait for **response headers**, `streamIdleTimeoutMs` bounds silence **between** streamed
chunks, and the process-wide fetch `bodyTimeoutMs` bounds the transport between chunks. Raising only the
idle window does not help when an SDK or transport deadline still fires first, so the card shows two
**non-blocking** advisories (`timeouts.advisory.sdkFirst`, `timeouts.advisory.transportFirst`). A
failure reported as an **`llm-pi-ai` stream idle timeout after 300000 ms** is the default idle watchdog
aborting a slow first token (TTFT stall); raise `streamIdleTimeoutMs` on the route card (and match
`timeoutMs` / `bodyTimeoutMs`) instead of hand-editing the profile.

**`connectTimeoutMs` is out of scope.** undici has no per-request connect timeout in versions 6, 7, or 8,
and only a fragile agent rebuild could express one. A transport connect limit belongs upstream in
`packages/util/http-proxy/src/install.ts` (the proxy-aware dispatcher install, around lines 154-167), not
in this page. This is recorded here so the omission is intentional, not an oversight.

The upstream defaults and schema bounds the metadata mirrors are pinned against `$DSH_HARNESS_CHECKOUT`:
`llm-deepseek/src/defaults.ts` (`DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000`,
`DEFAULT_FILES_API_TIMEOUT_MS = 20_000`), `llm-deepseek/src/config.ts` and `llm-pi-ai/src/config.ts`
(`z.number().min(Number.MIN_VALUE).max(MAX_TIMER_DELAY_MS)`, `timeoutMs: z.natural()`).

## Write operation shapes (exact)

Every write is one atomic list of **leaf-path operations** (`SettingsPathOp`):
`{ op: 'set', path: string[], value }` or `{ op: 'unset', path: string[] }`.

- **Global card Save** — one ordered list on this plugin's own namespace: the six retry `set` leaves
  (in `TUNE_KEYS` order) followed by the two fetch leaves (one op per field in `FETCH_KEYS` order; an
  empty draft field is `unset`, and a typed value — including `0` — is `set`):

  ```json
  [
    { "op": "set", "path": ["mode"], "value": "normal" },
    { "op": "set", "path": ["maxRetries"], "value": 5 },
    { "op": "set", "path": ["initialDelayMs"], "value": 500 },
    { "op": "set", "path": ["maxDelayMs"], "value": 10000 },
    { "op": "set", "path": ["jitterRatio"], "value": 0.1 },
    { "op": "set", "path": ["retryableCodes"], "value": ["EMPTY_RESPONSE", "INVALID_TOOL_ARGUMENTS", "RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT"] },
    { "op": "set", "path": ["headersTimeoutMs"], "value": 0 },
    { "op": "unset", "path": ["bodyTimeoutMs"] }
  ]
  ```

  Both sub-groups travel in that ONE write at ONE revision fence. The global card always writes all
  six retry leaves, so its `retryableCodes` leaf is the card's current draft: the six defaults on a
  fresh or untouched card, and an extra only after the user explicitly ticks it here. The global card's
  **Reset to system defaults** is the fetch-only Reset documented below; the six retry defaults have no
  reset op (saving the code-default values is the equivalent).

- **Route card Save, retry half** — the six managed leaves are

  ```
  [...settingsPath, 'retryPolicy', 'mode']
  [...settingsPath, 'retryPolicy', 'maxRetries']
  [...settingsPath, 'retryPolicy', 'retryableCodes']
  [...settingsPath, 'retryPolicy', 'backoff', 'initialDelayMs']
  [...settingsPath, 'retryPolicy', 'backoff', 'maxDelayMs']
  [...settingsPath, 'retryPolicy', 'backoff', 'jitterRatio']
  ```

  but they are written **relative to the global retry values** and **only for leaves the user actually
  touched** (`retryDraftDiff` against the seeded baseline): an untouched leaf emits no op at all, a
  touched leaf whose validated value differs from the global value is `set`, and a touched leaf that
  equals the global value is `unset` only when that global value is itself the code default
  (`CODE_RETRY_DEFAULTS`, the client mirror of the host's `DEFAULT_TUNE`) **and** the user layer stores
  it (never for `mode`; see below). An `unset` falls back to the provider schema's code defaults, never
  to this plugin's saved preset, so a touched leaf equal to a **non-default** global value is written as
  a `set` — that is what keeps a Save stable after **Reset to global**, and it is why the all-unset
  collapse below stays sound (an all-unset list means the route is at the code defaults). That is also
  what keeps the opt-in code list inert: an untouched `retryableCodes` list produces no op, so a default
  route can never gain an extra code from Save. `retryableCodes` is compared as an ordered list over the
  eleven offered codes. In an `always` draft the two normal-only leaves are inactive, so a stored
  `maxRetries`/`retryableCodes` is `unset` instead (regardless of dirtiness, because the mode change
  deactivates them), keeping the upstream union's shape. When the resulting list is non-empty and
  contains **only** unsets, it collapses into the single reset op:

  ```
  unset [...settingsPath, 'retryPolicy']
  ```

  `retryPolicy.mode` is exempt from that leaf rule: both arms of the host's retry-policy union require
  `mode`, so a touched mode is written with `set` whenever it is part of a mixed save — including when
  it reverts to the global value — and a pure mode revert (no other dirty retry leaf) emits the single
  whole-node unset above instead of a leaf op.

- **Route card Save, timeout half** — only the CHANGED leaves for the row's family, in field order. A
  pi-ai route writes under `['providers', <route>]`; the two DeepSeek routes write at the namespace
  root:

  ```json
  [
    { "op": "set", "path": ["providers", "openrouter", "streamIdleTimeoutMs"], "value": 1800000 },
    { "op": "set", "path": ["providers", "openrouter", "timeoutMs"], "value": 1800000 }
  ]
  ```

  ```json
  [
    { "op": "set", "path": ["streamIdleTimeoutMs"], "value": 600000 },
    { "op": "set", "path": ["filesApiTimeoutMs"], "value": 120000 }
  ]
  ```

  Clearing a seeded leaf emits its unset instead, for example
  `{ "op": "unset", "path": ["providers", "<route>", "timeoutMs"] }`; an untouched field emits nothing.

- **Route card Save, whole list** — one `mutate(ops, revision)` at one revision fence: the ops for the
  touched retry leaves followed by the changed timeout leaves, in that order. A route with no touched
  retry leaf and no changed timeout leaf emits an empty list and its Save stays disabled; a route whose
  retry draft is untouched contributes no retry ops.

- **Route card Reset** — one write: the whole `retryPolicy` unset followed by one unset per timeout leaf
  THIS card owns for the row's family, and nothing else:

  ```json
  [
    { "op": "unset", "path": ["providers", "openrouter", "retryPolicy"] },
    { "op": "unset", "path": ["providers", "openrouter", "streamIdleTimeoutMs"] },
    { "op": "unset", "path": ["providers", "openrouter", "timeoutMs"] }
  ]
  ```

  For a DeepSeek route the last two paths are `['streamIdleTimeoutMs']` and `['filesApiTimeoutMs']`.
  A picked card that stores nothing yet (no `retryPolicy` and no owned timeout leaf in the user layer)
  is closed **locally** by Reset: no operation at all is sent.

- **Route card Reset to global** — one write that copies the **SAVED** global retry preset onto the
  route and clears the timeout overrides, in that order. Every managed retry leaf is `set` (iterated
  from `RETRY_FIELDS`, so all six are always covered; `retryableCodes` carries exactly the saved global
  code list, never the offered eleven unless the preset stores an extra). The paths are the same
  `retryPolicy` / `backoff` paths Save uses, and in `always` mode the two normal-only leaves are still
  written: the upstream union accepts them (`ALWAYS_POLICY_KEYS`) and ignores them until the route
  returns to `normal`. The timeout half is the inherit-style `timeoutResetOps` list, because a timeout
  has no per-provider global counterpart — inheriting the package/SDK default is its global-effective
  state. For a saved preset of `{ mode: 'normal', maxRetries: 7, initialDelayMs: 800, maxDelayMs:
  20000, jitterRatio: 0.2, retryableCodes: [the six defaults] }` the write is:

  ```json
  [
    { "op": "set", "path": ["providers", "openrouter", "retryPolicy", "mode"], "value": "normal" },
    { "op": "set", "path": ["providers", "openrouter", "retryPolicy", "maxRetries"], "value": 7 },
    { "op": "set", "path": ["providers", "openrouter", "retryPolicy", "backoff", "initialDelayMs"], "value": 800 },
    { "op": "set", "path": ["providers", "openrouter", "retryPolicy", "backoff", "maxDelayMs"], "value": 20000 },
    { "op": "set", "path": ["providers", "openrouter", "retryPolicy", "backoff", "jitterRatio"], "value": 0.2 },
    { "op": "set", "path": ["providers", "openrouter", "retryPolicy", "retryableCodes"], "value": ["EMPTY_RESPONSE", "INVALID_TOOL_ARGUMENTS", "RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT"] },
    { "op": "unset", "path": ["providers", "openrouter", "streamIdleTimeoutMs"] },
    { "op": "unset", "path": ["providers", "openrouter", "timeoutMs"] }
  ]
  ```

  For a DeepSeek route the retry paths drop the `providers.<route>` prefix and the last two paths are
  `['streamIdleTimeoutMs']` and `['filesApiTimeoutMs']`. The read is of the plugin's **committed**
  section (`normalizePolicy(snapshot.value)`), never of the global card's unsaved draft. Unlike Reset
  this never short-circuits: a picked card that stores nothing is still written (the card exists
  precisely so the user can start from the effective values). A route that ends up equal to the saved
  preset stops deviating and is dropped from the listed set by the same `onSettled` path Reset uses.

- **Picking a route** — **no write**. The card is materialized in local state from the effective values
  and persists nothing until a field is edited and the card is saved.

- **Fetch timeouts Reset** (global card, "Reset to system defaults") — exactly two unsets, in field
  order, so the process-wide system defaults apply again:

  ```json
  [
    { "op": "unset", "path": ["headersTimeoutMs"] },
    { "op": "unset", "path": ["bodyTimeoutMs"] }
  ]
  ```

**Never:** a whole `retryPolicy` object set (that would materialize schema defaults over a hand-written
profile), a whole `providers` dict set (that would clobber sibling provider fields), or a profile-object
set. Every `set` op addresses one leaf; the only subtree unsets are Reset's `retryPolicy` and the
route's own timeout leaves; Reset to global sets the six retry leaves explicitly and only unsets the
route's timeout leaves. The two fetch leaves are always **flat** (`['headersTimeoutMs']`,
`['bodyTimeoutMs']`), never nested under a `fetchTimeouts` object, and they never appear in a route
card's Save/Reset or in "Apply defaults to all". A route card's op list may carry retry and timeout ops
together, but each op addresses one leaf of that route's own address; "Apply defaults to all" emits
retry ops only.

### Refusal copy, and the defensive "managed elsewhere" branch

`ConfigFormController.mutate()` converts **every** failed `settings/mutate` reply into `false`
(`packages/client/ui-settings/src/client/config-form.ts:129-131`): the gateway client returns
`{ ok: false, error }` envelopes for Host refusals (`packages/api/gateway/src/client/index.ts:469`),
the controller performs its own recovery read and resolves `false`. The refusal reason is therefore
**not observable** through the page's write API.

Consequently **every Host refusal — including a `--patch` overlay or a home patch that declares the
row (`packages/boot/config-editor/src/index.ts:384-386`; wrapped as `settings/rejected`,
`packages/api/settings-controller/src/index.ts:261-272`) — shows the generic refusal copy
(`error.refused`)**, and the fields re-seed from the Host's recovery read. The page does **not** claim
to distinguish a managed row through this path. A home patch that only overrides a bundle row's
config is not a refusal: the editor writes the edit into that patch instead.

`refusalKind()` still classifies a **rejection** as "managed elsewhere" (`error.managed`) when it
carries code `settings/rejected` or the config editor's override marker. That branch is **defensive
only and unreachable through `ConfigForm`**: the controller never rejects for a Host refusal; the only
realistic rejection is a local "no active Connection" assembly fault
(`packages/api/gateway/src/client/index.ts:464`), which is a transport failure, not a managed row.
The branch is retained so a direct `RemoteError` caller/harness gets the right copy, and `verify.mjs`
exercises it as a unit test of the classification path, explicitly marked defensive.

## Persistence and live semantics

- A save writes through the shared settings form (`configForms.get(ns).mutate`), i.e. the same
  `settings.mutate` path as the Models page; the settings service persists the change into the active
  profile's `cordis.patch.yml` (the profile's own patch, next to its `package.json`), or into the home
  patch when that patch overrides the row's config (DSH `0.3.0`+). The plugin ships no storage
  of its own.
- Retry-policy changes are expected to take effect on the **next model request**, with **no backend
  restart**: every consumer captures a route's policy at **registration** (`packages/llm/llm/src/index.ts:427-446`,
  `prepareRoutes`), and each provider re-registers its routes when the loader reports a changed
  volatile value. `llm-deepseek`/`llm-deepseek-account` do that in `llm-deepseek/src/host.ts:84-93`;
  `llm-pi-ai` does it by including `retryPolicy` in its `registrationFacts()` and re-registering on
  `loader/volatile-update` (`llm-pi-ai/src/index.ts:80-89,303-325`). That event is emitted after a
  volatile config commit (`vendor/loader/src/config/entry.ts:202-210`). `verify.mjs` pins the write
  path and the page contract, not a live save; the live latency is a deployment property.
- **A request already in flight keeps the policy it started with.** There is no mid-request update.
- **Route-card timeout changes persist in the provider's namespace** and are picked up with the next
  request/route registration; there is no global timer and no projection of these leaves onto another
  route. A dormant, unaddressed, or unserved route is not listed or pickable and is never written.
- **Picking a route persists nothing.** The card is local state until an edit plus Save; the deviating
  list and the picker recompute on any provider form snapshot change (a write from another page
  included), while the provider **directory** itself is read once per mount.
- **Fetch-timer changes take effect on the next HTTP dispatch.** The wrapper re-reads the live values on
  every request, so a save needs no backend restart. The two leaves persist in this plugin's own
  settings namespace like every other Host setting; Reset (or clearing both) restores the system-default
  state. A request already in flight keeps the timeout it started with.
- The **page itself** needs a full page reload to appear after install/upgrade; a first install may also
  need a backend restart before the bundle patch is discovered. Neither is needed for a value change.
- Uninstalling the bundle removes this plugin's row and page. It does **not** revert `retryPolicy`
  values already written into provider rows, and the plugin performs no automatic migration.
- **The manual-retry desk is in-memory only.** Nothing about a prompt or the per-turn counter is
  persisted; every parked prompt is settled (as "no retry") when the plugin is disposed, and a Host
  restart simply loses the desk.

## Manual same-turn retry

A second, independent host/client feature: when a model request fails and the automatic recovery chain
has already declined, a **Retry bar** above the composer offers the user one manual same-turn retry.
Nothing is persisted and no setting is added; the feature is purely additive to the failure path.

### Behavior

- The listener handles only a **failed attempt**: `agent/request-finish` fires after every attempt, so
  it returns `next()` untouched for any finish reason whose `kind` is neither `error` nor `aborted`
  (a successful request is never re-sent). For a failed attempt the failure must be **terminal after
  the automatic chain**: the listener calls the downstream waterfall (`next()`) FIRST and only offers
  the bar when that chain returned no action. It therefore
  never preempts `llm-retry`, and it never appears in `always` mode (that mode already retries every
  failure; the desk also refuses to offer when the payload's resolved `retryPolicy.mode` is `always`).
- The bar (`role="alert"`) renders above the composer on the Conversation page, in the session that
  owns the failed request, only while that session is **running** and a browser is watching it. It shows
  the failure code, the provider, the failure message, **Retry** / **Dismiss**, and a muted
  **`Attempt n/5`** indicator.
- **Retry** re-issues that model request in the **same turn and step**. The retry action returns to the
  agent loop, which continues its attempt loop: it re-runs `prepareRequest()` (`agent/request` waterfall
  plus `llm.prepareCall()`, so a fresh adapter call and a freshly captured retry policy), rebuilds the
  request, and streams again. The user message is not appended again and `step/start` is emitted once
  (the loop keeps one step and marks subsequent attempts as not-first), and earlier steps' tool results
  stay durable session events.
- **Dismiss** — like the 90 s deadline — settles the waterfall with no action, so the turn ends with
  the normal error row. An abort or a plugin disposal settles it immediately; a page that stops
  answering lets the 90 s deadline do it.
- The manual decision **bypasses the retry-policy budget**: `maxRetries` and `retryableCodes` are not
  consulted, and no `llm/retry` / `llm/retry-started` session event is logged (those belong to the
  automatic executor). The only stops are the manual **per-turn cap of 5** and **one click per attempt**
  (each new failure prompts once).
- A save made between attempts **does** take effect on the next request: each attempt resolves
  `prepareCall()` again, and provider plugins re-register their adapters when the loader reports a
  changed volatile value. The settings page's global-defaults card is still only a preset; saving it
  does not rewrite a provider route.

### Wire contract

The channel is a plugin-owned **prefix** Web route mounted on this plugin's own fiber (not
`ctx.connection.rpc.handle()`, which on this Cordis version cannot resolve `webServer` through the
Connection provider's def-site inject list):

| Item | Value |
| --- | --- |
| Channel | `/llm-api-call-tuning` |
| Endpoints | `state`, `decide` (each request targets `/llm-api-call-tuning/<endpoint>`) |
| Client caller | `connection.rpc.call('/llm-api-call-tuning', endpoint, payload, signal)` |
| Decision timeout | `90_000` ms |
| Watcher window | `20_000` ms (a `state` poll this recent is what authorizes offering the bar) |
| Manual retries per turn | `5` |
| Client poll cadence | `2_000` ms while the session is running |
| Body ceiling | `64 KiB` (`413` past it) |
| Id caps | session id `256` chars, nonce `128` chars |
| Failure-code prefix | `manual-retry` (so `manual-retry/stale`, `manual-retry/bad-request`) |
| Invalid-rpc fallback id | `invalid-request` |

Request envelope (POST, `content-type: application/json`):

```json
{ "type": "client-request", "rpcId": "<string>", "method": "state", "payload": { "sessionId": "<id>" } }
```

Response envelope (HTTP `200`):

```json
{ "type": "server-response", "rpcId": "<echoed>", "result": { "ok": true, "value": {} } }
```

`result` is `{ ok: true, value }` or `{ ok: false, error: { code, message, details } }`. Unknown envelope
keys are ignored, like Connection's own schema.

**Endpoint payloads and results**

- `state` — payload `{ sessionId }`. Every call records the session's watcher heartbeat (that is the
  only evidence a page is open) and answers
  `{ "pending": null }` or
  `{ "pending": { "nonce", "turn", "step", "provider", "code", "message", "expiresAt", "attemptsLeft" } }`.
  The reply never includes the `settle` callback or any other live state.
- `decide` — payload `{ sessionId, nonce, decision: "retry" | "dismiss" }`. The first valid decision
  wins: it clears the pending entry and answers `{ "accepted": true }`. A decision that arrives after the
  prompt was settled (timeout, dismiss, another tab, or a new prompt) or that carries the wrong nonce is
  answered `manual-retry/stale`. A malformed payload is answered `manual-retry/bad-request`. Every
  endpoint-level failure is carried in the HTTP `200` envelope (`ok: false`); only the request guards in
  the next list answer a non-2xx status.

**Guards, in order** (all before any endpoint work):

1. `connection.admit({ headers, method, url })` — Connection's Host/Origin fence and provider
   authentication; an admission rejection answers its status (`401`/`403`/`503`) as plain text. This is
   the route's authentication: there is no bearer token of this plugin's own. The channel mounts only
   when the peer exposes `admit`; an older Connection without it leaves the manual-retry feature off.
   On Cordis 4.3.1-alpha.1 (post-`rc.5` Hosts) `admit()` re-resolves `connection:authentication` on the
   **calling** plugin's context, so it is invoked through a nested scope that injected
   `connection:authentication`; on the released `rc.5` tag that sub-service does not exist and the
   direct call is the fallback (the plugin stays active on either Host generation).
2. Endpoint segment: only `state` and `decide` under the channel prefix, exactly one segment matching
   `[A-Za-z0-9_$.-]+`; anything else is `404`.
3. Method: `POST` only; anything else is `405` with `allow: POST`.
4. Media type: `application/json` (parameters such as `; charset=utf-8` allowed); anything else is `415`.
5. Body ceiling `64 KiB`; past it is `413` (and the connection is closed).
6. Body must parse as JSON; a parse/read failure is `400`.
7. Envelope shape: a JSON object with `type: "client-request"`, string `rpcId`, string `method`, and a
   present `payload`. A violation is still an HTTP `200` framed as
   `{ "type": "server-response", "rpcId": <echoed or "invalid-request">, "result": { "ok": false, "error":
   { "code": "manual-retry/bad-request", ... } } }`. The envelope `method` must equal the URL endpoint;
   a mismatch is the same `bad-request` result.
8. Payload validation (`state`: non-empty string `sessionId`; `decide`: also a non-empty string `nonce`
   and `decision` exactly `retry` or `dismiss`) — `manual-retry/bad-request`.

**Client dock registration**

`ctx.slots.register({ name: 'conversation.input.dock', id: 'manual-retry', order: 20, locale:
'llm-api-call-tuning', inject: () => ({ call: callHost }) }, ManualRetryDock)` — registered **before** the
`configForms` guard, so a Host that serves no settings form still gets the bar. The component polls
`state` every 2 000 ms only while the session reports `running`, posts `decide` once per click (both
buttons disabled while the call is in flight), hides itself on `ok`/`manual-retry/stale`/
`manual-retry/bad-request`, keeps the last offer across a transient transport failure, and renders
nothing when no decision is pending.

### Safety and failure modes

- **Turn held open.** While the bar is up the turn stays open and `running`, so the composer is disabled;
  the prompt holds the turn for at most 90 s. **Cancel** is the escape hatch.
- **Browser-watcher requirement.** A prompt is offered only for a session whose page polled `state`
  within the last 20 s. A headless/CLI run, a closed tab, a disconnected browser, or a page that never
  polls never parks a turn: the listener declines at once and the failure behaves exactly as before.
  Closing the page after the bar appears stops the heartbeat; the unanswered prompt then declines at its
  90 s deadline.
- **First decision wins.** One pending prompt per session (a turn runs one model request at a time).
  Every later or foreign nonce is answered `manual-retry/stale`, so a stale tab cannot settle a newer
  prompt and a replayed decision cannot retry again.
- **Resolve as "no retry".** The turn's abort signal (Cancel), plugin disposal (`settleAll()`), and an
  expired prompt all resolve the parked waterfall with no action, so the turn closes with the normal
  error row. No path throws into the Host.
- **A headless Host is never prompted**: the route needs `connection` and `webServer`, and the
  listener's watcher gate needs a recent page poll, so the plugin still boots and degrades to the old
  failure path. The nested `connection:authentication` inject is optional in the same way: an
  unsatisfied `ctx.inject` never fails the plugin, so the row also stays active on the released
  `rc.5` tag, whose `admit()` needs no inject.
- **Crash-closed turns are out of reach.** A turn already closed by a Host crash/restart (`interrupted`)
  or a headless run keeps today's behavior: there is no browser to prompt and no live waterfall to park.

## Known limitations

- **No cross-provider transaction.** "Apply defaults to all" writes one provider at a time, each at its
  own freshly read revision. If one provider refuses, the already-written providers stay written and the
  later ones are untouched; a provider whose form is not `ready`/writable/fenced is **skipped** instead
  of written, and the section-level summary reports each route's outcome (`saved` / `refused` /
  `managed`, plus `skipped`). There is no rollback.
- **An overlay-owned row refuses writes.** When the config editor refuses a row because a `--patch`
  overlay, or a home patch that declares it, owns it, the page cannot write it. Through `ConfigForm`
  that refusal resolves `false` and the page shows the **generic refusal copy**, not "managed
  elsewhere" (the managed classification is defensive-only; see *Refusal copy*). There is no force
  path and no way to see the overlay's value beyond the effective value the Host reports. A home
  patch that only overrides a bundle row's config is not an owner: since DSH `0.3.0` the
  config editor writes the edit into the home patch (`packages/boot/config-editor/src/index.ts:117-129`),
  so the row is editable and the page saves normally.
- **In-flight requests keep the old policy**, as above.
- **A manual-retry prompt holds the turn open.** While the bar is up the turn is still `running`, so the
  composer is disabled and nothing else in that session can start. The prompt lasts at most 90 s, and
  **Cancel** (the turn abort) is the escape hatch.
- **Manual retry needs a browser watcher.** The bar is offered only for a session whose page polled
  `state` within the last 20 s; a headless run, a CLI session, a closed tab, or a disconnected browser
  never parks a turn and keeps today's failure behavior.
- **Crash-closed turns and headless runs get no manual retry.** A turn already closed as `interrupted`
  by a Host crash/restart, and every run without a live browser page, fall back to the automatic chain's
  outcome: there is no waterfall left to park and no page to prompt.
- **A manual retry can repeat side effects.** Earlier steps' tool results are durable session history
  and are not re-sent as new steps, but the retried model call may re-issue the same tool calls, which
  execute again. The feature does not deduplicate tool effects.
- **The retry bar shows no model.** The bar shows the provider (`config.provider`) and the
  failure code/message (`reason.failure`) (`packages/core/agent/src/runtime-types.ts:171,173`;
  `packages/llm/llm/src/types.ts:177-178`). The payload's `config` does carry `config.model`
  (`packages/llm/llm/src/call-config.ts:30-33`), but the retry desk keeps only provider, code, and
  message, so the bar cannot name the model.
- **The manual decision ignores the retry policy budget.** The 5-per-turn manual cap and the 90 s
  decision deadline are the only bounds; `maxRetries` and `retryableCodes` are not consulted and no
  `llm/retry` event is logged, so this path is not part of the automatic retry accounting.
- **Per route, not per model, and there is no per-model seam.** DSH captures one retry policy per
  **provider route** at adapter registration (`packages/llm/llm/src/index.ts:440-445`,
  `packages/llm/llm/src/retry-policy.ts:80-81`), keyed on the provider only, with no model in the
  policy seam. The agent/request-finish payload's `config` does carry both `config.provider` and
  `config.model` (`packages/core/agent/src/runtime-types.ts:171`; `packages/llm/llm/src/call-config.ts:30-33`),
  but a per-model override would be stored and rendered and never applied, so the page deliberately
  does not offer one and does not relabel routes as models.
- **A stored retry override equal to the global values is hidden.** The list is a list of deviations,
  not of stored state, so a `retryPolicy` identical to the global retry values produces no card and a
  stored-but-equal leaf is only cleaned up by a later route-card save that emits its `unset`. A timeout
  leaf, by contrast, is listed by **presence**, even when its value equals the package default.
- **Dormant, unaddressed, and unserved routes are not listed and not pickable.** `llm-pi-ai` lists
  declared provider profiles even when the route is not currently active, but the page only addresses
  routes that are active, carry a settings namespace, and hold a live config form: without a live form
  a route's deviation cannot be proven, and writing a timeout leaf would materialize a partial provider
  profile and could activate a dormant route. Such a route therefore never appears and is never written.
- **The provider directory is read once, when the section mounts.** `readProviders()` runs in one
  mount effect (`client.js:2277-2288`) and the page does **not** subscribe to
  `llm/adapters-updated`, `settings/document-updated`, or `connection/reset` the way the Models page
  does (`packages/client/ui-settings-models/src/client/index.ts:140-149`). Provider **form** snapshots
  are subscribed, so the deviating list and the picker still recompute when a provider form changes;
  the directory itself is only re-read when the section remounts. Navigating away and back re-reads; a
  provider added or removed while the page stays open needs a page reload.
- **Only the deployment's own directory is addressable.** A provider route that is not returned by
  `llm.listProviders()` / `llm.listConfigurableProviders()` cannot be edited here; the page does not
  guess namespaces.
- **The offered list is a page-level subset, and the six-code default is this plugin's own.** Upstream's
  schema is `retryableCodes: z.array(z.union([...RETRY_CODE_CHOICES.map(code => z.const(code)), z.string().min(1)])).min(1)` (`retry-policy.ts:96-97`) and the executor matches exact
  string codes (`packages/llm/llm-retry/src/index.ts:207`), so upstream is not limited to five and does
  not check membership. The page offers eleven codes and defaults to the six upstream ones; a hand-stored
  code outside the eleven is not a Host error, is shown by normalizing the draft to the offered subset, and
  is only dropped from the user layer when the code list is actually rewritten (a route save writes only
  touched leaves, so an untouched exotic list survives; the global card's Save always rewrites its six
  leaves and therefore normalizes the plugin's own preset). The narrowing is the page's UX choice, not an
  upstream rule.
- **The added retry codes are opt-in and off by default.** Eleven codes are offered but the six upstream
  codes are pre-selected; an extra is written only after an explicit tick. An untouched or default route
  save writes no `retryableCodes` op, so merely visiting or saving the page cannot activate an extra. The
  global card's preset is the six unless an extra is ticked there, and "Apply defaults to all" projects
  that preset.
- **`CONTEXT_WINDOW_EXCEEDED` and `IMAGE_OFFLOAD_REQUIRED` are deliberately not offered.** In `normal`
  mode a listed code is retried by the retry executor **before** it delegates to `next()`
  (`packages/llm/llm-retry/src/index.ts:207`), so retrying those failures would never reach the handlers
  that actually fix them — `compaction-basic`
  (`packages/compaction/compaction-basic/src/index.ts:241-250`) and `compaction-image-offload`
  (`packages/compaction/compaction-image-offload/src/index.ts:30`). Adding them would burn retry
  attempts instead of compacting or offloading the content. Do not add them.
- **Duplicate codes are not a `Config` error.** Only `validateTune()` refuses them; a direct Host write
  can persist them in this plugin's own defaults row, and the page will refuse to submit that draft.
- **`Config`'s numeric bounds do not reject `NaN`.** schemastery compares a value against `.min()`/`.max()`
  and a `NaN` comparison is false, so `Config({ initialDelayMs: NaN })` is accepted even though the
  documented range says "finite". The page's own parser and `validateTune()` both refuse `NaN`, and
  `verify.mjs` pins this schemastery behaviour so a change in either direction is noticed.
- **The runtime policy is read from the provider, not re-validated by this plugin.** A hand-written
  provider `retryPolicy` is accepted if the provider's own schema accepts it; the page's eleven-code
  offered list and cross-field rules describe what the page will write, not a Host-side guarantee.
- **The page's local validation is not the Host schema.** A direct `settings.mutate` (or a hand-edited
  profile patch) can still write a provider policy that the provider's own loader will reject at load
  time; the page's refusal is a UX guard, not an enforcement boundary.
- **Provider timeouts are per route, and `0` is refused.** The page refuses `0` because the DeepSeek /
  stream-idle schemas reject it and a zero SDK request timeout aborts every request immediately; the
  **Unlimited** preset writes the `2147483647` ms cap (about 24.8 days) instead of an off switch. A
  direct `settings.mutate` can still persist `0`, which fails the provider's load-time assert and makes
  the route fail to resolve.
- **`connectTimeoutMs` is out of scope.** undici has no per-request connect timeout in versions 6, 7, or
  8; a transport connect limit belongs upstream in `packages/util/http-proxy/src/install.ts` (around
  lines 154-167), not in this page.
- **The route card's advisories are heuristics, not enforcement.** They compare the card's draft values
  (and the global fetch body-timeout draft) locally; a shorter deadline set through a direct write or a
  different namespace layer is not detected, and the advisories never block Save.
- **The fetch timers are process-wide.** They limit the shared undici dispatcher for every provider
  route, web search, and HTTP MCP server in the Host process. There is no per-provider HTTP timeout; a
  per-request timeout set by a caller always wins. `unset` leaves the system/DSH default untouched, `0`
  disables that timer, and a positive integer sets it.
- **The dispatcher wrapper is a stopgap adapted from upstream.** It is adapted from the MIT-licensed
  `dsh-fetch-timeouts` project (© 2026 Dev Mehra); attribution and provenance are in the repository root
  `THIRD-PARTY-NOTICES.md`. It is not a DSH-native setting, and its resolution depends on the running
  Host/profile providing `undici`; when it does not, the plugin warns once and applies no timer.
- **The live timing cannot be proven offline.** `verify.mjs` pins the wrapper's install, fill, re-read,
  restore, and dispose shape against a recording fake dispatcher plus the Host's real `undici` globals,
  and covers the missing-`undici` no-op in a child process. It cannot prove that a real HTTP request
  actually times out after the configured milliseconds; that remains a deployment check.
- **Not published to any npm registry**, and `verify.mjs` is a hermetic offline suite: it starts no
  Host and no browser, so it cannot confirm a live GUI save, the detail page's real rendering in the
  shell, the next-request latency, or live dispatcher timing.

## Client contract

### Registration (immediate)

`apply(ctx)` registers the dictionary, the manual-retry dock, and the bundle-config entry synchronously;
there is no `whileServed` gate and no deferred registration. The dock is registered **before** the
settings-form guard (it is a Conversation-page contribution that must work on a Host that serves no
settings form for this row). `configForms` is a **declared** client inject, so a composition without the settings service
parks this fiber before `apply` runs: neither the dictionaries nor the bundle-config entry are
registered and the page simply does not activate. The `forms === undefined` guard in `client.js:2951` is belt-and-braces
for a direct harness/composition that calls `apply` regardless; in a real composition it is never
reached.

The bundle-config registration is:

```js
ctx.slots.register({
  name: 'plugins.bundle.config',
  key: 'dsh-llm-api-call-tuning',
  locale: 'llm-api-call-tuning',
  inject: () => ({ form, t, getForm, readProviders }),
}, TuningSection)
```

The entry carries no `id`, no `order`, and no `label`: `plugins.bundle.config` is a keyed cell the page
dispatches by the exact package name, so it renders only on this bundle's page and the page renders
its own heading. No subject gate is needed.

A slot component receives more than the injected face. `TuningSection` gets the renderer **kit**
(standard hooks and the framework `t` seat), the injected face `{ form, t, getForm, readProviders }`,
and the owner `{ view: 'page' }` props (`plugins.bundle.config` passes no `form` and no `close`); it
destructures the four injected members and ignores `view`. The injected `t` overrides the kit's seat
and is the same bound function as the declared `locale` seat, so the duplication is harmless. Route
cards are a separate `RouteCard` child component rendered with `{ row, t, form, defaultsValues,
globalRetryValues, bodyTimeoutMs, onSettled }`, so a bare root render shows the global card and the
section notes only — a card's controls exist after the child mounts.

### Manual-retry dock

`ManualRetryDock` is the `conversation.input.dock` row (id `manual-retry`, order 20). It receives the
session kit (`sessionId`, `useSession`, `t`) plus the injected `{ call }` and renders `null` unless the
session reports `running` **and** the last `state` reply for that same session carried `pending`. The
row is `role="alert"`: `manualRetry.title`, the failure `code` in a `<code>`, the `provider`, the
failure `message`, an `Attempt n/5` indicator derived from `attemptsLeft` (the Host's remaining manual
retries, `n = 5 - attemptsLeft + 1`, so the first offer is `1/5`), and **Retry** / **Dismiss**. A local
expiry check (`expiresAt <= <reply time>`) replaces both buttons with a single **Dismiss** and renders
`manualRetry.expired`.

Polling: one `state` call immediately and then every 2 000 ms while the session is running; an
`AbortController` cancels the in-flight call on unmount, session change, or stop, and a transient
transport failure keeps the last offer instead of flickering the bar away. A click posts exactly one
`decide` and disables both buttons while it is in flight; `ok` hides the bar,
`manual-retry/stale` / `manual-retry/bad-request` drop the offer silently, and any other error leaves
the bar to the next poll. The dock carries its own styles (`DOCK_STYLE_TEXT` in `client.js`) because the
Conversation page does not inject the settings page's stylesheet.

### Provider directory read

`readProviders()` resolves the Remote LLM namespace via `ctx.get('remote:llm')` and falls back to
`ctx.remote.llm`; it never rejects. `listProviders()` and `listConfigurableProviders()` may each answer
with a bare array or with an `{ ok: true, value }` envelope (a bare array is accepted too); the join
keeps the declared order, appends undeclared live routes, and marks a row active only when its provider
id appears in `listProviders()`. The read runs **once per mount** with no directory refresh
subscription (see *Known limitations*). Outcomes:

| Situation | Rendered note |
| --- | --- |
| no Remote service or no `listProviders` | `providers.unavailable` |
| an envelope reports `ok: false`, or a read throws/rejects | `providers.error` |
| ready but no rows | `providers.empty` |
| ready with rows | the candidate routes are the rows that are active, carry a non-empty `settingsNs`, and hold a live shared form (`withForms`) |

The page **owns no copy** of a route's state: it paints the effective value out of the provider form's
snapshot and writes leaf-path operations back through the same form. Provider **form** snapshots are
subscribed, so a change made anywhere (another page included) re-seeds the drafts and recomputes the
deviating list and the picker.

### Route card state (merged)

- **Listing rule (deviation).** A route is listed iff **(a)** its effective stored retry policy differs
  in at least one leaf from the plugin's global effective retry values (`normalizePolicy` of
  `snapshot.value` of this plugin's own section; `retryableCodes` compared as an ordered list), **or**
  **(b)** one of the timeout leaves that route owns is explicitly present in the user layer. The two
  halves are deliberately asymmetric: retry deviation is value-based, timeout deviation is
  presence-based, because the global fetch timers are undici **transport** timers with no counterpart to
  the route's application-layer watchdogs.
- **Stored-but-equal entries are hidden but remain pickable.** A stored `retryPolicy` identical to the
  global values produces no card; because the picker offers every candidate route that is not currently
  listed, the route can still be added, but adding it writes nothing.
- `snapshot.value` is the **effective** value; the retry policy is read at
  `[...settingsPath, 'retryPolicy']` and seeded into the retry draft. The timeout draft is seeded from
  `snapshot.user` only (blank = package/SDK default), so an untouched route never looks overridden.
- The card's *override* / *default* badge is driven by **retry `user` presence** only: it reflects
  whether the user layer stores its own `retryPolicy` at `settingsPath`, not whether the route is
  listed (a timeout-only deviation still shows *default*).
- **Picking.** `pickedRoutes` is local state: **Add** materializes one card prefilled from the
  effective values and writes nothing. Reset on such a card closes it locally, with no write.
- **Per-write gate.** A card is written only when the route is active, carries a non-empty `settingsNs`,
  holds a live form, and its freshest snapshot is `ready`, `writable !== false`, and carries a
  **numeric** revision; that same read is the revision fence. A route that fails the gate renders one of
  the read-only notes (`provider.status.dormant`, `provider.status.noSettings`,
  `provider.status.unavailable`, `status.loading`, `status.readOnly`) and its actions stay disabled. In
  practice the candidate filter already excludes dormant, namespace-less, and unserved routes, so such a
  route is never listed in the first place.
- `ConfigForms.get()` never throws for an unserved namespace; it returns a controller whose snapshot
  reports `unavailable`, which a card renders as its own note
  (`ui-settings/src/client/config-form.ts:181-186`).
- The page's own card renders `status.loading`, `status.unavailable` (the deployment does not serve
  `llm-api-call-tuning`), or `status.readOnly` instead of pretending to write.

### Page copy

The en and zh dictionaries are inline in `client.js` and carry the **same 134 keys**. English copy never
contains CJK text; every key has a non-empty Chinese value. The host detail page already draws the
bundle title and description, so the section renders no page header of its own: `title` and `intro` stay
dictionary-only orientation copy (the two tiers — the global card, then the deviating-only per-route
cards). The merged layout introduced `global.*` (card heading, description,
`retries` sub-group title, Save copy, note), `routes.*` (picker label/placeholder/Add, empty and
all-listed notes, the two sub-group titles, and the picked-card hint), `status.routeReset`,
`status.resetToGlobal`, `provider.resetToGlobal` / `provider.resettingToGlobal`,
`apply.outcome.*` (including `apply.outcome.skipped`), the per-field `field.*` copy shared by the global
retry sub-group and every route card, and one `code.*` label per offered code — the six defaults
(including `code.INVALID_TOOL_ARGUMENTS`) plus the five opt-in extras (`code.STREAM_CLOSED`,
`code.MALFORMED_RESPONSE`, `code.PI_AI_ERROR`, `code.HTTP_408`, `code.HTTP_409`).
`field.retryableCodes.description` states the opt-in behaviour, and `provider.alwaysNote` /
`mode.always` carry the corrected always-mode wording. The six `manualRetry.*` keys are the dock's
copy: `aria`, `title`, `retry`, `dismiss`, `attempt`, and `expired`. The previous layout's separate `defaults.heading`/`defaults.note`, `fetch.save`/`fetch.saving`/
`fetch.status.*`, and `timeouts.heading`/`timeouts.description`/`timeouts.note`/`timeouts.save*`/
`timeouts.reset*` copy is gone; the remaining `timeouts.*` keys are the shared unit/hint/Unlimited/
protocol/advisory copy.

### Global card (retries + fetch timeouts), rendered first

The first card carries `global.heading` / `global.description` and two labeled sub-groups:

- **Retries** (`global.retriesHeading`, description `defaults.description`): the six retry controls from
  `renderRetryFields` — `mode`, `maxRetries`, `initialDelayMs`, `maxDelayMs`, `jitterRatio`, and the
  eleven-checkbox `retryableCodes` fieldset, of which exactly the six upstream codes start checked. They
  are seeded from this plugin's own `snapshot.value` and are a preset: saving them changes no provider.
  The global card always renders the checklist, even in `always` mode, because it owns the preset rather
  than a live policy.
- **Fetch timeouts** (`fetch.heading`, description `fetch.description`): one text input per
  `FETCH_KEYS` field, built from the two **flat top-level** leaves of this plugin's own namespace. An
  absent/`null` leaf is painted **empty** (system default), `0` is painted as `0` (disabled), and a
  positive integer is painted as its digits. Local validation refuses negative, fractional, overflow,
  and non-integer text with `error.headersTimeoutMs` / `error.bodyTimeoutMs`; empty, `0`, and
  `1..2147483647` are accepted. **Reset to system defaults** (`fetch.reset`) submits the two flat
  unsets and paints `status.fetchReset`.

One **Save global settings** (`global.save`) validates both drafts and submits the combined op list
documented in *Write operation shapes* at one revision fence; it is disabled while either draft is
invalid, the form is not ready/writable, or this card's own save/Reset/apply is in flight. It always
writes all six retry leaves, so the stored `retryableCodes` is the card's draft: the six defaults on a
fresh or untouched card, and an extra only after the user explicitly ticks it here. **Apply defaults to
all active providers** (`defaults.applyAll`) copies the validated retry values into every target row
(active, non-empty `settingsNs`, live form) with the classic six-leaf `retryPolicyOps` write, re-gating
each row immediately before its own write, and records `apply.outcome.saved` / `refused` / `managed` /
`skipped` in a section-level summary. The card also renders `global.note` (retry values are a preset;
the fetch halves are never projected) and `defaults.applyAllNote`.

### Per-route section and merged card

The second card carries `providers.heading` / `providers.description`. Above the list is the native
**route picker**: a `<select>` whose options are the candidate routes that are not already listed and
not picked, labelled `${displayName} (${provider})`, with `routes.pickerLabel`, the
`routes.pickerPlaceholder` first option, and the `routes.add` button. The picker is disabled when no
route is pickable and says `routes.allListed` when no candidate is left to offer; when nothing deviates
the list shows `routes.empty`. Picking is local state only: nothing is written until an edit
plus Save.

Each deviating (or picked) route renders one merged `RouteCard`:

- Header: display name plus the retry-presence badge (`provider.source.override` /
  `provider.source.default`), the provider id, the namespace (`provider.namespace`), and the protocol
  (`timeouts.protocol`; pi-ai reads `snapshot.value.providers.<route>.api` and falls back to
  `timeouts.protocol.catalog`, DeepSeek always renders `anthropic-messages`).
- **Retry policy** sub-group (`routes.retryHeading`): the same six retry controls seeded from
  `[...settingsPath, 'retryPolicy']`. In `normal` mode the code fieldset renders the **eleven** offered
  checkboxes with the stored codes ticked (six on an untouched route); in an `always` draft the
  checklist is hidden, the maximum-retries input stays visible but is ignored and not validated, and
  `provider.alwaysNote` warns that always retries every failure including permanent ones with no limit.
  Retry saves write only the leaves the user touched, so an untouched code list writes nothing.
- **Timeouts** sub-group (`routes.timeoutsHeading`): the family's fields — a pi-ai card (dict route at
  `providers.<route>`, or provider-row route at the row root) shows `streamIdleTimeoutMs` and
  `timeoutMs`; a DeepSeek card shows `streamIdleTimeoutMs` and `filesApiTimeoutMs`. Each is a text
  input seeded from the user layer, carries a per-field
  override marker and an **Unlimited** preset, and validates locally (`error.<key>`) exactly as
  described in *Provider timeout fields*. The non-blocking SDK/transport advisories
  (`timeouts.advisory.sdkFirst`, `timeouts.advisory.transportFirst`) render per card.
- Actions: **Save** (`provider.save`) writes the retry diff plus the changed timeout leaves in one
  `mutate(ops, revision)`; it is disabled when either draft is invalid or the op list is empty.
  **Reset** (`provider.reset`) writes the whole-`retryPolicy` unset plus the family's timeout unsets, or,
  on a picked card that stores nothing yet, just closes the card locally with no write. **Use defaults**
  (`provider.useDefaults`) copies the validated global retry values into the retry draft and persists
  nothing. A picked card that stores no override renders `routes.pickedHint`.
- Outcome copy: `status.saved` / `error.refused` / `error.managed`, and `status.routeReset` for Reset.

## Verify

```sh
DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node dsh-llm-api-call-tuning/verify.mjs
```

The suite is hermetic (`node:assert/strict`, fake Context/form/React doubles in `node:vm`, no network,
no server, no filesystem writes) and resolves the **real** `@deepseek-ai/schemastery`, the upstream
`retry-policy.ts`, and the Host's `undici` through `$DSH_HARNESS_CHECKOUT`, so schema and constant drift
fail loudly. It covers the manifest and bundle patch, the host `Config` accept/reject matrix (including
the fetch tri-state: unset/absent/null, `0` disabled, boundaries, and the refused shapes),
`validateTune()`, the `apply()` wiring, the fetch-timeout dispatcher against a recording fake dispatcher
(no install when unset; install and nullish-fill when numeric; `0` pass-through; live re-read on
`loader/volatile-update`/`app-boot/config-reload`; restore-on-clear; restore-on-dispose only while still
current; `NODE_USE_ENV_PROXY`; missing-`undici` warn-once no-op in a child process), the en/zh copy
parity (134 keys), the offered eleven retryable codes vs the six defaults (the `OFFERED_RETRYABLE_CODES`
order and export, `Config`'s union/default split, and `validateTune`'s membership check), the
provider-timeout metadata and the upstream schema/defaults it mirrors (including the row-root
`llm-pi-ai/provider` directory shape and the two DeepSeek provider ids the family classifier keys on),
the client registration and the
merged page contract (one global card first with both sub-groups; the old separate retry and timeout
sections absent; the deviating-only listing rule including the stored-but-equal case; the picker's
exclusion set and local-only Add; an empty state; revert to a DEFAULT global value emitting `unset` and
the all-unset collapse while a NON-default match stays a `set`; the client `CODE_RETRY_DEFAULTS` /
host `DEFAULT_TUNE` parity; `Reset to global` writing all six saved retry leaves plus the timeout
unsets on pi-ai and DeepSeek paths, including a table that stores nothing; the hidden `always`
checklist; whole-list op shapes for global Save, route Save, route Reset, and Reset to global), the manual same-turn retry (the
listener passing non-error finish reasons straight through `next()`, awaiting it first on a failed
attempt and passing an automatic action through, never parking a successful `stop` even with a live
watcher, the desk's watcher window,
timeout, per-turn cap and nonce/stale handling, the authenticated route's guard order, envelopes and
error codes, and the dock's render/poll/decide behavior), the validation,
refusal, per-write gate/skip, and revision-retry paths, the provider-directory join and its degradation,
the route card (family visibility, user-layer seeding, protocol display, advisories, active-only gate,
Unlimited preset, zero rejection), a row-served pi-ai route rendered with the pi-ai field set and
saving its timeout leaves at the row namespace root, and the docs' field tables in both languages.
The "managed
elsewhere" classification is exercised as a **defensive unit test** of `submitOps`/`refusalKind` with a
rejecting fake form, not as real `ConfigForm` behaviour. It does **not** boot a Host or a browser: live
GUI behaviour, the real detail-page rendering, next-request latency, whether a real HTTP request actually times out,
and whether a live provider route aborts a slow first token remain deployment checks.
