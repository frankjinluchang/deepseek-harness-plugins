# CONTRACT — `dsh-global-tps`

The wire contract between the two halves of `dsh-global-tps`, the Host/Client facts
it relies on, the one sidebar entry, the one placement settings cell, and the one
route it owns. Everything here is frozen: the offline suite (`verify.mjs`) parses the
identifiers below from the real artifacts.

The bundle's only durable state is its row `config` (two volatile placement values,
persisted by the settings service into the active profile's `cordis.patch.yml` under
the `global-tps` row). Its live state is the in-memory token-rate rings in the Host
half, and its surfaces are one sidebar footer action, one keyed `plugins.bundle.config`
cell, and one read-only JSON route.

## 1. Identity and mount

| Fact | Value |
| --- | --- |
| Package name | `dsh-global-tps` |
| Package version | `0.4.0-rc.1` |
| Bundle patch row id | `global-tps` |
| Bundle patch row name | `'dsh-global-tps'` (bare package name, so the client half attaches) |
| Host half | `export const name = 'global-tps'`; `export const inject = ['sessions', 'webServer']`; `apply(ctx)` |
| Host `Config` | real schemastery `object({ ownRow, footerOrder })`; both `.volatile()` (see §3) |
| Settings namespace | `global-tps` — the patch insert row id (the Host `name`), **not** the package name |
| Client module loader id | `dsh-global-tps` |
| Client plugin object name | `dsh-global-tps` |
| Client runtime `inject` | `['slots', 'locale', 'configForms']` |
| Manifest `dsh.client.platform` | `web` |
| Manifest `dsh.client.immediately` | `true` (deliberate: preserves the working boot timing of the hand-written client module) |
| Manifest `dsh.client.inject` | `['@deepseek-ai/dsh-client-ui-sidebar', '@deepseek-ai/dsh-client-ui-settings']` — informational package edges only (see §2, §3) |
| Dictionary namespace | `dsh-global-tps` (the package name, also the loader id) |
| Icon | `icon.svg`, declared as the top-level `"icon"` |

The patch inserts one unscoped root-context row. An unscoped row sees the process-wide
`llm/stream` waterfall, so the snapshot covers every Session in the Host process,
including subagent children. The patch seeds no `config`.

`dsh.client.inject` is **ordering/prefetch metadata only** — it is not Cordis dependency
injection and never sequences `apply()`. The registrations therefore use
`ctx.slots.inject(slot, …)` so they land whenever the slot declaration exists.

## 2. Sidebar footer contract

| Fact | Value |
| --- | --- |
| Slot | `sidebar.footer.action` |
| Entry id | `global-tps` |
| Order | fixed `-9999` while `ownRow` is on; otherwise rounded `footerOrder`, default `-10` (lower = earlier) |
| Locale | `dsh-global-tps` |
| Slot kind / scope | `list` / `root` |
| Owner prop | `{ wide: boolean }` — `false` while the sidebar is the 56px rail |
| Injected props | none beyond the locale `t` seat |
| Rendered markers | `data-dsh-global-tps="block"` (wide) / `"chip"` (rail) |
| Root marker | `data-dgt-placement="above"` or `"inline"` |
| Registration | one `ctx.slots.inject('sidebar.footer.action', …)`, disposed and re-injected on a config change (§3) |

The sidebar renders this slot in its foot, above the `sidebar.settings` seat. The entry
renders `null` until the first successful snapshot, then:

- **Wide block** (`wide: true`): a button with `className="dgt-block"` and
  `container-type: inline-size`, carrying the 3×4 matrix (columns: Output, Uncached
  input, Cached input; rows: 3s, 1m, 10m, 1h). The block answers its own inline size,
  not the viewport: at `>= 210px` it draws the full matrix with full column labels
  (wrapping allowed), at `130–209px` it keeps the header and all four window rows with
  abbreviated column labels (`出/入/缓存`, `out/in/cache`), and below `130px` it hides
  the matrix and draws the one-line summary
  `⚡ {tps} tok/s · {sessions} sessions`. All three forms are always rendered; the
  container queries choose the visible one.
- **Rail chip** (`wide: false`): a 36px `className="dgt-chip"` button showing `⚡`.

Clicking either trigger opens — or closes — a fixed-position card with
`className="dgt-card"`, `id="dsh-global-tps-card"`, `role="dialog"`, `tabIndex={-1}`,
`data-dgt-card`, and the full matrix plus the title and the `3 / 60 / 600 / 3600 s`
window legend. The trigger carries `aria-controls="dsh-global-tps-card"`. Opening moves
focus into the card; the card also carries a visible `×` close button with the `close`
accessible label. `Escape`, the close button, or clicking the trigger closes it and
returns focus to the trigger; a `pointerdown` outside the card and trigger also closes
it; a `wide` change closes it. The card is positioned above the clicked trigger from
its `getBoundingClientRect()` and clamped to the viewport. It is deliberately non-modal
(no `aria-modal`, no focus trap) and is the only positioned element.

### Placement

The footer action list is one flex row shared with other plugins. Two independent
controls (§3) decide this bundle's place in it:

- `ownRow: true` (default): the root carries `data-dgt-placement="above"`, and
  `STYLE_TEXT` gives the block its own full-width line and lets that one shared row
  wrap it:
  `.dgt-root[data-dgt-placement="above"] .dgt-block { flex: 0 0 100%; order: -1; }` and
  `:where(:has(> [data-slot="sidebar.footer.action"] .dgt-root[data-dgt-placement="above"])) { flex-wrap: wrap; align-content: flex-start; }`.
  The block therefore sits above the cost meter's card (whose first row is Balance),
  as a first line of the footer action area. The registration uses a fixed first slot
  order, `-9999`, and ignores `footerOrder`; otherwise a configured `0` or positive
  order could place the block after the cost meter (which registers `0`) and defeat
  the own row.
- `ownRow: false`: the root carries `data-dgt-placement="inline"`, no wrap rule
  applies, and the registration uses the rounded `footerOrder` (bounded
  `-9999`–`9999`). "Inline" means **no forced own row**, not necessarily the same
  visual line: the shared row may still wrap later entries — the cost meter's own
  stack included — onto a following line.
- `footerOrder` only orders whole registrations and cannot split another plugin's
  card. While `ownRow` is on it has no effect: the settings cell disables its input
  (with an inline-only hint) and keeps the stored value; **Save** still writes both
  fields. The cost meter registers `0`, so the default order `-10` already precedes it
  inline.

The module-level poll store is shared by every mounted instance, so collapsing the
sidebar (which unmounts the wide content) does not reset the reading. The component
subscribes through `useSyncExternalStore` and re-renders only when a rendered value
changes; `updatedAt` alone does not re-render.

## 3. Settings contract

The Host half declares a real schemastery `Config` (resolved through the same
`createRequire` anchors as `dsh-compaction-tuner`: `import.meta.url`, `process.argv[1]`,
then `$DSH_HARNESS_CHECKOUT`). Both fields are `.volatile()` — non-negotiable, because a
non-volatile commit makes the loader remount the Host row and the remount resets the
in-memory TPS rings.

| Field | Schema | Default | Meaning |
| --- | --- | --- | --- |
| `ownRow` | `z.boolean().default(true).volatile()` | `true` | Own full-width row above the footer cards, registered first at `-9999` (on) or no forced own row at the configured order (off) |
| `footerOrder` | `z.number().step(1).min(-9999).max(9999).default(-10).volatile()` | `-10` | Slot order used only while `ownRow` is off; lower = earlier. Ignored and disabled on; stored value kept. |

`apply()` also registers the guarded instance page policy
`ctx.inject(['settings'], child => child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)))`,
so the Plugins page does not draw a second, generic form for this row.

| Fact | Value |
| --- | --- |
| Settings namespace | `global-tps` (row id) |
| Client form | `ctx.configForms.get('global-tps')` |
| Cell slot | `plugins.bundle.config` (keyed, root scope) |
| Cell key | `dsh-global-tps` (the package name the page dispatches) |
| Cell locale | `dsh-global-tps` |
| Cell gating | renders the form only for `view: 'page'` |
| Controls | heading, own-row switch, footer-order number input (disabled while own row is on, with an inline-only hint), Save/Reset, status notes |
| Writes | one atomic `form.mutate([{ op: 'set', path: ['ownRow'], value }, { op: 'set', path: ['footerOrder'], value }], revision)` |
| Persistence | settings service writes the volatile values into the active profile's `cordis.patch.yml`, under the `global-tps` row |

**Live path:** an accepted write commits the volatile values in place (no Host
remount) → the Host pushes the updated row config to the browser → the client's synced
config references (`apply(ctx, config)`) notify → the effect disposes the old footer
registration and re-injects `sidebar.footer.action` with the effective order (`-9999`
above, the rounded `footerOrder` inline) → the remounted block reads the module-level
placement and renders `data-dgt-placement`.
Both fields arrive before either subscriber runs, so a two-field save re-registers once.

Caveats:

- Re-injecting the slot remounts the block, so an open matrix card closes when a
  placement change is applied. The reading survives: `startPolling` and the reading
  store are module-level, not per-instance.
- `ownRow` wraps the SHARED footer action row while it is on; other plugins' foot
  actions move to the wrapped second line.
- `footerOrder` is inline-only: above mode always registers at `-9999`, its input is
  disabled on that mode, and an order edit cannot move the block below another entry.
- A browser Peer sees the Host defaults when it connects before the config reaches it,
  so placement can settle one frame after load.

Dictionary keys (the cell shares the sidebar dictionary): `title`, `output`, `input`,
`cache`, `outputShort`, `inputShort`, `cacheShort`, `expand`, `collapse`, `close`,
`reading.one`, `reading.other`, `config.heading`, `config.description`,
`config.ownRow.label`, `config.ownRow.description`, `config.ownRow.default`,
`config.order.label`, `config.order.description`, `config.order.unit`,
`config.order.inlineOnly`, `config.order.default`, `status.loading`,
`status.unavailable`, `status.readOnly`,
`status.saved`, `status.refused`, `error.invalidOrder`, `action.save`,
`action.saving`, `action.reset`. The Client dictionaries are exactly `locale/en.json`
and `locale/zh.json` minus `meta`.

## 4. Route contract

| Fact | Value |
| --- | --- |
| Path | `/dsh-global-tps/state.json` |
| Match kind | `exact` |
| Auth | `'anonymous'` |
| Methods | `GET`, `HEAD` → `200`; every other method → `405` with `allow: GET, HEAD` |
| Registration | `ctx.effect(() => ctx.webServer.register({…}), 'dsh-global-tps: state route')` |

`200` headers: `cache-control: no-store, max-age=0`,
`content-type: application/json; charset=utf-8`,
`content-length: String(Buffer.byteLength(body))`, `x-content-type-options: nosniff`.
`HEAD` carries the same headers and no body. The `405` body is `method not allowed`
with `content-type: text/plain; charset=utf-8`.

Snapshot schema:

```json
{
  "output": { "s3": 33.33, "m1": 1.67, "m10": 0.33, "h1": 0.06 },
  "input": { "s3": 0, "m1": 1.25, "m10": 1.25, "h1": 1.25 },
  "cacheRead": { "s3": 0, "m1": 0.5, "m10": 0.5, "h1": 0.5 },
  "inflight": 1,
  "sessions": 2,
  "updatedAt": 1760000000000,
  "coverage": { "usageStreams": 12, "abortedWithoutUsage": 1, "uptimeMs": 600000 }
}
```

- `output`, `input`, and `cacheRead` are **disjoint provider buckets**: generated
  output tokens; prompt tokens the provider reported as uncached input; prompt tokens
  the provider reported as cache reads. Every rate is tokens per second rounded to two
  decimals.
- `s3` is a 3 second window; `m1`, `m10`, and `h1` are 60 s, 600 s, and 3600 s. The
  minute-and-longer windows include the current partial second. A rate divides by
  `min(window, uptime)` so a freshly loaded module reports the whole history it has
  observed instead of zero.
- `inflight` is the number of open model streams; `sessions` is the number of live
  Sessions (a number, not a list); `updatedAt` is the Host wall clock in epoch
  milliseconds.
- `coverage.usageStreams` counts streams that settled with a provider usage chunk.
  `coverage.abortedWithoutUsage` counts streams that ended (or were abandoned) without
  one — those keep their shaped output estimate but have no exact input/cache figures.
  `coverage.uptimeMs` is the module observation age used by the window denominators:
  time since the plugin module was evaluated, not the Host process's own age.

The route reads no message content, prompt, or tool argument. It is an aggregate of
local rates and the Web listener binds to loopback by default.

## 5. Host facts it relies on

Verified in the DSH checkout (`packages/...` paths are relative to the checkout root):

- `packages/llm/llm/src/index.ts` — the `llm/stream` waterfall event
  `(options: GenerateOptions, next: () => AsyncIterable<StreamChunk>)`. Every adapter
  dispatch passes through it, so one listener observes all in-process model calls.
- `packages/llm/llm/src/types.ts` — `StreamChunk` carries `text-delta`,
  `reasoning-delta`, `tool-call-delta` (`argumentsDelta`; `name` is protocol and is not
  counted), and `usage`; `TokenUsage` carries `inputTokens`, `outputTokens`,
  `cacheReadTokens`, and `cacheWriteTokens`. `inputTokens` is already the uncached
  prompt count.
- `packages/core/session-store/src/index.ts` — the `sessions` service and its
  `list()`; `packages/core/session/src/index.ts` — `session/created` and
  `session/disposed`, used only to keep the `sessions` count current.
- `packages/host/webserver/src/index.ts` — `WebRoute` (`kind`, `path`, `handler`,
  optional `auth`), `WebAuthPolicy` (`'anonymous' | 'required' | 'deny'`), and
  `WebServer.register(route)`. `auth` defaults to `'required'`; `'anonymous'` admits
  the request without a Peer.
- `packages/settings/settings/src/index.ts` — `settings.configure({ auto: false }, fiber)`
  suppresses the auto-generated page for one row, and the settings service writes
  volatile values into the profile patch.
- `packages/client/ui-sidebar/src/client/contract/slots.ts` — declares
  `'sidebar.footer.action': { kind: 'list'; scope: 'root'; owner: SidebarFooterActionOwnerProps }`
  with `owner.wide: boolean`.
- `packages/client/ui-sidebar/src/client/SidebarRoot.tsx` — renders the slot as
  `renderSlot('sidebar.footer.action', { wide })` inside `footArea.footerActions`,
  above the `sidebar.settings` seat.
- `packages/client/ui-plugin-manager/src/client/slot-contract.ts` — declares
  `'plugins.bundle.config': { kind: 'keyed'; scope: 'root'; owner: PluginConfigViewProps }`,
  keyed by the bundle's package name and rendered with `view: 'page'`.
- `packages/client/ui-settings/src/client/config-form.ts` — `ConfigFormController`
  (`getSnapshot`, `subscribe`, `mutate`) and `ConfigForms.get(namespace)`.
- `packages/client/modules/src/client/synced-config.ts` — the `SyncedConfigRef` handed
  to `apply(ctx, config)` with `get()`/`subscribe()`.
- `packages/extensions/ui-cordis/src/client/index.ts` and its `package.json` — the
  in-tree precedent for a `sidebar.footer.action` registration and for listing
  `@deepseek-ai/dsh-client-ui-sidebar` in `dsh.client.inject`.

The Host half shapes output live from the three delta types (`chars / 4`) into a fine
ring (125 ms × 24, exactly 3 s) and a coarse ring (1 s × 3600, exactly 1 h), then
rescales each touched slot at settlement so the stream's shaped estimates sum to the
exact `TokenUsage.outputTokens`. A stream with no deltas books its exact output at the
current slot, and any delta after the usage chunk is ignored rather than double-counted.
`inputTokens` and `cacheReadTokens` are booked at the dispatch slot: the fine ring drops
a lump that already left its 3 second window, while the coarse ring falls back to the
current slot so a stream that outlives the hour window cannot lose its input.
`cacheWriteTokens` is not reported. Rings are memory-only and reset on Host restart.

## 6. Non-goals

- No `settings.section`, no per-Session configuration, and no settings write path
  beyond this row's own volatile placement values.
- No agent tool, slash command, or prompt section.
- No second route, channel, or write path.
- No message, prompt, or tool-argument content is read, logged, or stored.
- No counting of external subagent backends (claude-code, codex, ACP): they bypass the
  Host model stream.

## 7. Verify contract

`verify.mjs` asserts, among others:

- the manifest identity, version, engines, exports, `files` versus disk, icon, and the
  `@deepseek-ai/dsh-client-ui-sidebar` + `@deepseek-ai/dsh-client-ui-settings` edges;
- the deep-parsed bundle patch (one insert with `id: global-tps`,
  `name: 'dsh-global-tps'`, no `config`), skipped loudly when js-yaml is unavailable;
- the Host half against a fake Context and controlled clock: the real schemastery
  `Config` (dict exactly `['ownRow', 'footerOrder']`, both volatile, defaults `true` /
  `-10`, valid values accepted, `1.5` and out-of-range rejected), the guarded
  `settings.configure({ auto: false }, ctx.fiber)` call, exact route registration,
  `anonymous` auth, `kind: 'exact'`, `GET`/`HEAD`/`405` responses, the full schema,
  delta-based output shaping, exact `outputTokens` rescale, dispatch-time
  `inputTokens`/`cacheReadTokens`, the three output delta types, all four windows,
  `min(window, uptime)` denominators, window aging, inflight, live-Session count,
  abandonment coverage, the post-usage delta guard, and the module observation age;
- the Client half in a VM with a fake loader: the loader id, the `configForms` service,
  exactly one `sidebar.footer.action` registration (`global-tps`; fixed order `-9999`
  above, configured order inline, locale `dsh-global-tps`), the keyed
  `plugins.bundle.config` cell
  (`dsh-global-tps`, `global-tps` form namespace, page-only gating, heading, switch,
  bounded order input disabled while own row is on, Save disabled until dirty, atomic
  mutate write, local rejection, Reset staging, loading/unavailable/read-only notes),
  the
  dispose-and-re-inject path for a live order or own-row change, the poll surviving
  that re-registration, no `conversation.composer.dock`, dictionaries matching the
  locale JSON, `meta.detail` documents, the 300 ms poll/abort/cleanup, malformed-payload
  retention, same-display tick suppression, and a render smoke test (wide matrix,
  rail chip, click-open card, focus/close button, Escape/outside close);
- the stylesheet pins: only `--dsw-*` tokens, no hex/rgb/hsl/em/rem literals, the
  container-query tiers, the above-mode full-width and shared-row wrap rules, every
  rendered `className` defined in `STYLE_TEXT`, and the 34px field / 13px-label /
  0.5px-hairline / inverted-Save recipe.
