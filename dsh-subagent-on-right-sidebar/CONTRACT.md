# CONTRACT — `dsh-subagent-on-right-sidebar`

The wire contract between the two halves of `dsh-subagent-on-right-sidebar`,
the Client facts it reads, and the slots/services it registers with. Everything
here is frozen: the offline suite (`verify.mjs`) parses the identifiers below
from the real artifacts.

The bundle owns no Session state, route, tool, command, or plugin-owned data
file. Its Host half declares one shared Config and suppresses the generic
auto-generated settings form; its Client half contributes the tab, the keyed
title cells and settings cell, the native composer blocks, and the event-driven
auto-show watcher, and reads existing Session snapshots for every progress fact
it shows.

## 1. Identity and mount

| Fact | Value |
| --- | --- |
| Package name | `dsh-subagent-on-right-sidebar` |
| Version | `0.4.0-alpha.1` |
| `engines.dsh` | `^0.4.0-alpha.1` |
| Bundle patch row id | `subagent-on-right-sidebar` |
| Bundle patch row name | `dsh-subagent-on-right-sidebar` (bare package name, so the client half attaches) |
| Host half | `export const name = 'subagent-on-right-sidebar'`; `resolveSchemaLibrary()`; `Config`; guarded `child.settings.configure({ auto: false }, ctx.fiber)` |
| Host `Config` | `{ allowSubagentChat: z.boolean().default(false).volatile() }`; `undefined` when schemastery did not resolve |
| Client module loader id | `dsh-subagent-on-right-sidebar` |
| Client plugin object name | `dsh-subagent-on-right-sidebar` |
| Client `apply(ctx, config)` | `config.allowSubagentChat` is the live `SyncedConfigRef<boolean \| undefined>`; absent/undefined means default false |
| Client runtime `inject` | `['conversation', 'sessions', 'uiSession', 'uiSession:sessionStatus', 'slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'configForms']` |
| Manifest `dsh.client.platform` | `web` |
| Manifest `dsh.client.immediately` | `true` (stage-one prefetch; not DI) |
| Manifest `dsh.client.inject` | informational package edges only (see §2) |
| Tab type definition `id` | `dsh-subagent-on-right-sidebar` — also the key of the body/title slots |
| Tab type `kind` | `dsh-subagent-on-right-sidebar` — unique, package-prefixed |
| Guide entry | `{ id: 'progress', order: 70, icon: own 16px glyph }` |
| Tab body slot | `sidebar.right.pane.tab`, `key: 'dsh-subagent-on-right-sidebar'`, `locale: 'subagent-on-right-sidebar'`, `inject: () => ({ chatPolicy, chatSource, chatAvailability })` |
| Tab title slot | `sidebar.right.pane.tab.title`, `key: 'dsh-subagent-on-right-sidebar'`, `locale: 'subagent-on-right-sidebar'` |
| Shipped chat tab title slot | `sidebar.right.pane.tab.title`, `key: '@deepseek-ai/dsh-client-ui-subagent'` (the shipped ui-subagent definition id, not its `subagentchat` kind and not this package id), `locale: 'subagent-on-right-sidebar'` (for the Active/Inactive status label); names every tab of that shipped chat definition |
| Settings cell | `plugins.bundle.config`, `key: 'dsh-subagent-on-right-sidebar'`, `locale: 'subagent-on-right-sidebar'`, `inject: () => ({ form })` |
| Settings form namespace | `ctx.configForms.get('subagent-on-right-sidebar')` — the row id, **not** the package name |
| Composer block API | `ctx.conversation.blocks.set(sessionId, { reason })` and `storeFor(sessionId)`; no conversation visual slot is registered |
| Blocked Sessions | only `ctx.sessions.list.byId` rows with `origin === 'subagent'` or a non-null `projectionValues.subagent`, excluding `origin === 'side'` |
| Conversation slots touched | none — no `conversation.composer`, history, content, input dock, or footer slot; native `InputBar` and footer composition remain DSH's |
| Auto-show sources | `ctx.sidebarRight.mounted` and `ctx.sessions.list`; at most one one-shot `ctx.sessions.refreshProjections(sessionId)` read per on-screen main Session visit while the list's projection state is not `ready`; no new runtime `inject` |
| Auto-show authority | catalog values count only while `projectionsBySession[sessionId].state === 'ready'`, which DSH sets after an explicit `ctx.sessions.refreshProjections(sessionId)` read seeds a sequenced baseline; a cached list hint leaves the state `idle` (or loading) and is ignored; a read settling `error` or `migration-required` leaves auto-show disarmed for that visit |
| Auto-show baseline | the first `subagentCatalog` array observation while the on-screen main Session's projection state is `ready`, including initial mount and every Session switch; provisional/pre-ready observations never seed the baseline; a launch that lands before the first authoritative observation is part of that baseline and is not opened; the baseline opens nothing, and an absent catalog waits |
| Auto-show trigger | one or more direct child ids new since the authoritative baseline in the on-screen Session's own `projectionsBySession[sessionId].values.subagentCatalog`; child/teammate catalogs and off-screen Sessions are ignored; all new ids in one emission open once |
| Auto-show main Session | the on-screen Session has a `byId` row, `origin` is neither `subagent` nor `side`, and `projectionValues.subagent` is null/absent |
| Auto-show open API | `ctx.sidebarRight.openTab('dsh-subagent-on-right-sidebar')` (`TAB_KIND`), once per eligible emission, in a contained try/catch; it never calls `openResource` |
| Auto-show already shown | `ctx.sidebarRight.isExpanded() === true && ctx.sidebarRight.active()?.kind === 'dsh-subagent-on-right-sidebar'`; true is a no-op, false opens/reveals, so a collapsed or hidden page surfaces |
| Dictionary namespace | `subagent-on-right-sidebar` (the bundle row id) |
| Dictionary keys | 33, en/zh parity |
| Icon | `icon.svg`, declared as top-level `"icon"` and `./icon` |

`dsh.client.inject` is **ordering/prefetch metadata only** — it is not Cordis
dependency injection and never sequences `apply()`. The tab type, body, both
title cells, and settings cell sit inside the plugin's own effects/slot
injections, so each registration lives exactly as long as the plugin. The
auto-show watcher and the composer-block effect own no slot: the watcher
follows `sidebarRight.mounted`, the Session list, and one-shot authoritative
projection reads, while the block effect follows the config, Session list,
and locale; both are disposed with the plugin.

The bundle registers the keyed `plugins.bundle.config` cell because the Host
suppresses its generic settings form with `settings.configure({ auto: false },
ctx.fiber)`. It does **not** register a `settings.section`. The chat switch is
the shared row Config field `allowSubagentChat`, not an internal-only seam.

## 2. Consumed Client facts

Data arrives as framework standard props, never as imports (`client.js`
requests only `react` from the module table):

| Prop | Type | Fields used |
| --- | --- | --- |
| `useSessions` | `SnapshotSelectorHook<SessionListState>` | `phase`, `byId[id]`, `projectionsBySession[id]`; the shipped chat title cell also reads `byId[childId]?.parentId` as its no-query fallback, the parent's `subagentCatalog` entry `name`, and `byId[childId]?.running` as its status fallback |
| `useSessionStatus` | `SnapshotSelectorHook<SessionStatusSnapshot>` | `statuses.get(id)?.running` — the progress panel's running leaves and the shipped chat title cell's child running leaf |
| `useTabInfo` | standard slot hook | `tab.visible` — pauses the elapsed interval when the progress tab is hidden; the shipped chat title cell also reads `tab.title` (captured fallback) and `tab.contentId` |
| `sessionId` | `SessionId` | the bound Session and walk root |
| `t` | `PropsLocale<'subagent-on-right-sidebar'>` | the page dictionary (33 keys, en/zh parity); the shipped chat title cell uses `group.active` / `group.idle` for its Active/Inactive status label |
| injected `chatPolicy` | `createChatPolicy(...)` result | `canOpen(address)`, `open(address)` — independent of the chat setting |
| injected `chatSource` | `ObservableSnapshot<boolean>` | `getSnapshot()`, `subscribe(listener)` — the panel notice's live hook; the same source drives the composer-block effect |
| injected `chatAvailability` | address-keyed availability cache | `isAvailable(address)`, `getSnapshot()` (revision), `subscribe(listener)` — backs `chatPolicy.canOpen`, and the panel re-renders when the tab registry invalidates it |
| injected `form` (settings cell) | `ConfigForm<{ allowSubagentChat?: boolean }>` | `getSnapshot()`, `subscribe(listener)`, `set(field, value)` |

Apply-time Client services (read through `ctx`, never package imports):

| Service | Fields used |
| --- | --- |
| `ctx.sessions.list` | `getSnapshot()`, `subscribe(listener)`, and `byId[id]` (which includes catalog-only and retained sub-agent rows beyond `ids`) |
| `ctx.sessions` | `refreshProjections(sessionId)` — the auto-show watcher's one-shot authoritative projections read, including `projectionsBySession[id].state` |
| `ctx.conversation.blocks` | `set(sessionId, block \| undefined)`, `storeFor(sessionId)` with its `getSnapshot()`/`subscribe(listener)`; `forget` is never called |
| `ctx.locale` | `bind(ns)` for the localized block reason and `subscribe(listener)` to refresh it |
| `ctx.sidebarRightTabs` | `claim(address, 'subagentchat')` for availability, `subscribe(listener)` to invalidate the availability cache when tab types change, and `register(...)` for the tab type |

Manifest `dsh.client.inject` (informational) names the packages whose client
halves provide those surfaces:

```
@deepseek-ai/dsh-api-session-controller
@deepseek-ai/dsh-client-locale
@deepseek-ai/dsh-client-ui-conversation
@deepseek-ai/dsh-client-ui-session
@deepseek-ai/dsh-client-ui-session-status
@deepseek-ai/dsh-client-ui-settings
@deepseek-ai/dsh-client-ui-sidebar-right
```

Native facts the bundle relies on (verified in the DSH checkout):

- `packages/api/session-controller/src/client/sessions/service.ts` —
  `SessionListState { ids, byId, phase, projectionsBySession }`; `SessionSummary`
  carries `id`, `title?`, `displayTitle`, `running`, `origin?`, and
  `projectionValues`. The service adds catalog child rows and retained sub-agent
  fallbacks to `byId` with `origin: 'subagent'` even when they are absent from
  `ids`, so the block controller iterates `byId`. Each
  `projectionsBySession[id]` entry is `{ values, state, error }`: a cached list
  hint leaves `state: 'idle'`, while an explicit
  `ctx.sessions.refreshProjections(sessionId)` call performs a sequenced read
  (Host `session.projections`, `packages/api/session-controller/src/history/controller.ts`)
  that seeds the projection store and sets `state: 'ready'` (migration-deferred
  and failed reads are `migration-required`/`error`). Auto-show keys its
  baseline to that ready state. `origin` is
  `'subagent' | 'side' | 'rewind'`; side chats are excluded by the identity
  rule.
- `packages/subagent/subagent/src/projection-types.ts` — `subagentCatalog`
  entries `{ id, createdAt, mode: 'one-shot' | 'continuable' | 'external' |
  'unknown', label?, name? }`; catalog payload v3 adds `name` only to
  `continuable` and `external` entries (one-shot/unknown and historical entries
  have no name); `subagentTiming { settledMs, active?: { since,
  through }, lastTurnCompleted?, lastTurnEndedAt? }`; and the nullable
  descriptor-backed `subagent` identity (`{ mode: 'one-shot' | 'continuable',
  label?, seq } | null`) used as the second sub-agent identity signal.
- `packages/client/ui-subagent/src/client/SubagentCatalog.tsx` —
  `isRunning` uses `(statuses.get(id)?.running ?? summaries[id]?.running) ===
  true`; token total is the sum of the four `tokenUsage` buckets; descendants
  walk in pre-order, stopping at external leaves, `error`/`migration-required`
  child projections, and summaries whose `formatStatus` is
  `migration-required` (the shipped walk checks both the summary format status
  and the child catalog state). `entryName` falls back to the entry id for
  unnamed rows; `describeCatalogEntry` puts the description (label or Session
  title) first with the name secondary. This bundle recognizes only a real
  nonblank name and formats rows name-first (`name · description`, §3).
- `packages/client/ui-session-status/src/client/status.ts` — `SessionStatusSnapshot`
  is `ReadonlyMap<SessionId, SessionStatus>` and `useSessionStatus` is a
  selector hook (`state => state` reads the map).
- `packages/client/ui-sidebar-right/README.md` — extension seats: register with
  `ctx.sidebarRightTabs.register({ id, kind, title, guide? })`, then the body
  and title into the keyed slots under `definition.id`; a page type names no
  `patterns`; an `id` is unique and a second registration throws.
- `packages/client/ui-sidebar-right/src/client/tab-registry.ts` — `claim(address,
  'subagentchat')` returns the claim only when that kind is registered and
  accepts the address; it throws when the type is absent or refuses.
- `packages/client/ui-sidebar-right/src/client/service.ts`,
  `src/client/contract/slots.ts`, and `src/client/stores.ts` — the injected
  `ctx.sidebarRight.openResource(address, options)` claims the named kind. A
  resource tab already showing the same `(kind, contentId)` is focused wherever
  it sits unless `revealIfOpened: false`; `replaceTab` is the only
  tab-closing placement. A truthy `preferNewPane` asks to split the target pane
  and put the new content alone in a new pane; `preferNewPane: false` (or
  omitted) skips the split and appends a new tab via `planOpenContent` in the
  target or active docked pane. The bundle passes only
  `{ kind: 'subagentchat', preferNewPane: false }`, so no pane is split and the
  progress tab remains open.
- `packages/client/ui-subagent/src/client/sidebar-chat/index.tsx` — the shipped
  `subagentchat` kind owns `dsh-resource://subagentchat/session/` addresses,
  with `?parent=<parent>&mode=<mode>` and `mode` in `one-shot`, `continuable`,
  `unknown`; external entries have no local child to open. `SUBAGENT_CHAT_ID =
  '@deepseek-ai/dsh-client-ui-subagent'` is the shipped tab definition id, and
  the title captured at open time is `subagent.label ?? displayTitle ?? id`
  and never reads `name`.
- `packages/client/ui-sidebar-right/src/client/shell/SidebarRight.tsx` and
  `src/client/contract/slots.ts` — both keyed seats dispatch by
  `definition?.id ?? tab.kind`; the title seat falls back to `tab.title`, the
  title captured at open time. A keyed title registration therefore affects
  every tab of the matching definition without replacing its body.
- `packages/client/modules/src/client/synced-config.ts` — `SyncedConfigRef`
  exposes `get()`, `getSnapshot()`, and `subscribe(listener)`; `undefined` means
  the Host supplied no value. A volatile field commits in place without
  remounting the row.
- `packages/client/ui-settings/lib/types/client/config-form-types.d.ts` —
  `ConfigForm<T>` exposes `getSnapshot()`, `subscribe(listener)`, and
  `set(field, value)`; `config-form.d.ts` declares the client `configForms`
  service, where `configForms.get(entryId)` resolves a form by Host entry id.
  The keyed slot is `plugins.bundle.config` (`view: 'summary' | 'page'`, keyed
  by package name).
- `packages/client/ui-conversation/src/client/contract/composer-blocks.ts` —
  exposes `ComposerBlock { reason }` and `ComposerBlocks { set(sessionId,
  block | undefined), storeFor(sessionId), forget(sessionId) }` as
  `ctx.conversation.blocks`. The registry stores one block per Session and has
  no owner token.
- `packages/client/ui-conversation/src/client/input/blocks.ts` —
  `ComposerBlockRegistry.set` returns without notifying when the current and
  next block have the same `reason`; otherwise it replaces the current block
  (last writer wins). `storeFor` returns the same per-Session observable store.
  This is why this bundle records the exact block objects it owns and only
  clears when the current object is still its own.
- `packages/client/ui-conversation/src/client/apply.ts` and `src/client/service.ts`
  — one `ComposerBlockRegistry` is constructed and exposed on the
  `conversation` service as `blocks`; the input hub and conversation content
  read that registry. The bundle injects `conversation` and uses the registry
  directly, registering no conversation slot.
- `packages/client/ui-conversation/src/client/skeleton/ConversationContent.tsx`
  — the native fallback for `conversation.composer` is the composer stack
  (input dock, `InputBar`, footer). A chain entry at lower priority can claim
  the slot; when no entry claims it, the native fallback stays mounted. The
  registry block becomes the `blocked`/`placeholder` owner props of that
  `InputBar`.
- `packages/client/ui-conversation/src/client/skeleton/InputBar.tsx` — a block
  sets `disabled`/`locked` for the native editor and controls while the bar
  itself remains mounted. The model seat excludes the block
  (`modelSeatLocked = removed || inert || !live`), so the model picker remains
  interactive; Stop remains available when running; queue/steer controls are
  rendered around the card but gated by the locked state. The localized block
  reason is the disabled composer's placeholder (when empty). The footer is
  native: the composer dock (`conversation.composer.dock`) plus `ContextMeter`
  are composed inside this same `InputBar`, so the bundle injects no footer.
- `packages/client/ui-chat/src/client/apply.ts` — the native footer's activity
  and usage pills register in `conversation.composer.dock` (`sessionStats`,
  `tokenUsage`); a separately installed `dsh-cost-meter` can contribute its own
  dock entry. This bundle registers neither.
- `packages/client/ui-subagent/src/client/index.ts` — the shipped read-only
  composer selector registers at `priority: -10` for one-shot/unknown child
  Sessions; `ui-approval` registers at `priority: 1` and `ui-user-questions`
  uses the default `0`. Lower numeric priority runs first, and the
  approval/question entries select on `pendingInteraction` while the read-only
  entry selects on child mode. These entries still win over the native
  fallback, so approvals/questions remain answerable and one-shot/unknown chats
  keep DSH's read-only composer (and hence its hidden footer). The bundle
  registers no `conversation.composer` entry, so it does not alter that chain.
- `packages/client/ui-subagent/src/client/sidebar-chat/index.tsx` —
  `SidebarChatTab` wraps the child Session in a `SessionProvider` and renders
  `ConversationSlotPanel`, which renders `conversation.content`; the
  right-Sidebar child chat and the main-view child Session both render the same
  native `InputBar`, so a Session-list block covers both.
- `packages/client/ui-agent-team/src/client/TeamModeToggle.tsx` and
  `packages/team/agent-team/src/index.ts` — agent-team teammates are sub-agents
  (continuable entries in the Lead's subagent catalog); their Sessions appear
  in `sessions.list` with sub-agent origin/identity and therefore receive the
  block. Main-agent Sessions and side chats are not selected by the identity
  rule.
- `packages/client/ui-conversation/src/client/apply.ts` — the fixed `response.stop`
  shortcut is `Esc` twice and runs independently of the composer, so it remains
  the stop shortcut even while the block is active.
- `packages/settings/src` / the settings service — the Host row's `Config`
  namespace is persisted into the active profile and a settings write reaches
  the browser's synced config reference; a failed or refused write leaves the
  accepted value unchanged.

## 3. Data derivation

The panel reads the durable Session list through
`useSessions(selector, equality)` with `createSessionViewSelector(rootId)` and
`sameSessionView`, and reads live running leaves through
`useSessionStatus(selector, equality)` with `createStatusViewSelector` and
`sameStatusValues`. The walker is pure: it never writes to snapshots. It walks
`projectionsBySession[parent].values.subagentCatalog` in pre-order:

- A `visited` set starts with the root id and skips repeat ids, so cycles and
  inherited duplicate facts cannot loop.
- `external` entries become read-only rows and are not descended into.
- Local entries are descended into unless their child projection state is
  `error` or `migration-required`, or the child summary's `formatStatus` is
  `migration-required`; a missing child projection is still listed but not
  descended into.
- State is `running` when `(statusRunning ?? summary.running) === true`, where
  `statusRunning` is the selected `statuses.get(id)?.running` leaf (status
  first, Session-row fallback); else `done` when
  `subagentTiming.lastTurnCompleted === true`, else `idle`; `external` is its
  own state and never reports running.
- Every row leads with a `dsors-dot dsors-dot-<state>` span in the same style as
  the chat tab title dot: `role="img"`, a localized `title` tooltip and
  `aria-label` reading the row state label (`state.running` / `state.done` /
  `state.idle` / `state.external`, i.e. Running/Done/Idle/External),
  `data-dsors-state="<state>"`, `data-dsors-dot`, no text children, and no
  `aria-hidden`. The visible `dsors-state` label, the Active/Finished/Inactive
  grouping, and the Done/Idle/External distinctions are unchanged. Running rows
  use the business token, Done rows the success token, and Idle/External rows
  the tertiary token (`.dsors-dot-running`, `.dsors-dot-done`, `.dsors-dot-idle`,
  `.dsors-dot-external` in the panel stylesheet). Row names remain raw text.
- Elapsed ms is `settledMs + max(0, end - active.since)` where `end` is `now`
  for a running child and `active.through` for a settled child; with no
  `active` interval it is `settledMs`. If the value depends on `now` (a
  running child, a missing/invalid `active.since`, or a non-running child with
  a missing/invalid `active.through`), the compact row is `usesClock` and its
  `ClockRow` subscribes to the panel's isolated clock; every other row
  precomputes static elapsed milliseconds and has no clock subscription.
  Formatting is language-neutral `m:ss` or `h:mm:ss`.
- Tokens sum `uncachedInputTokens`, `outputTokens`, `cacheReadTokens`, and
  `cacheWriteTokens` when any is finite.
- Rows are displayed Active, then Finished, then Inactive (external rows are
  Inactive); order within a group is the pre-order walk. Merged rows and all
  three groups are built in one pass.
- The single-line row label is `name · description` when a real agent name is
  available: the name comes from `entry.name` only for continuable/external
  entries with a nonblank value; the description is nonblank `entry.label`, else
  nonblank `summary.title`, else nonblank `summary.displayTitle`. A missing part
  is omitted; equal name/description is shown once; unnamed/historical rows use
  the description, else the entry id. The row label is rendered as React text
  children, never as HTML, and names are never localized. The open button's
  `aria-label` includes the full combined label, state, elapsed time, and token
  total.
- Nested rows indent with `padding-left` (`8 + depth * 14`px) while retaining
  `width: 100%` with `box-sizing: border-box`, so the trailing meta and open
  glyph stay inside the panel. An openable row's `aria-label` includes the
  label, state, elapsed time, and token total.

The durable selector caches one compact row per reachable id keyed by the
entry reference and its `label`, `name`, and `mode` leaves, parent/depth, and
summary `title`, `displayTitle`, `running`, `projectionValues`, and
`formatStatus`; it returns the previous view object
when `phase`, `hasAddress`, and the selected row leaves are equal. Unrelated
list emissions therefore do not reach the panel component. The status selector
returns only running leaves for non-external rows in row order, so
unread/failed/pending-interaction changes never reach it. `mergePanelRows`
computes each row's `openable` flag once from the cached
`chatPolicy.canOpen(address)` result.

The panel renders the localized empty message when no row exists and the
localized loading message while `sessions.phase` is not `ready` with no row.
While chat is off and at least one local row exists, it also renders a localized
notice explaining that chatting is disabled and that, when the shipped sub-agent
chat view is available, a local row can open the child conversation to read
history. Rows, grouping, elapsed time, and token data are unchanged; local rows
are open buttons only when `canOpen` is true (the shipped view is available),
otherwise they stay plain content.

### Shipped chat tab title

The extra `sidebar.right.pane.tab.title` cell is keyed by the shipped
ui-subagent definition id `@deepseek-ai/dsh-client-ui-subagent` — the definition
id, not the `subagentchat` kind and not this package id. This string-only
cross-plugin key names every tab of that shipped chat definition while leaving
the guide, plan, and this bundle's progress tab alone; the bundle imports no DSH
package and replaces no body, tab type, or open call.

It receives the standard `useTabInfo`, `useSessions`, and `useSessionStatus`
hooks, and its registration shares this bundle's `subagent-on-right-sidebar`
dictionary for the localized status label (`group.active` / `group.idle`,
Active / Inactive). It parses `tab.contentId` (prefix
`dsh-resource://subagentchat/session/`) into the decoded
child id and the optional decoded `parent` query. Malformed addresses and
parent values are guarded; with no usable parent query it falls back to
`byId[childId]?.parentId`. It then reads the actual name from the direct
parent's `projectionsBySession[parent].values.subagentCatalog` entry whose `id`
is the child id (the child's own `subagent` projection has no name). A
progress-panel name and title name use the same real-name rule
(continuable/external, nonblank). It returns `name · tab.title` when both exist
and differ, `name` when there is no captured title, and the captured
`tab.title` otherwise (never null). Root/no-query tabs with no parent,
malformed addresses, missing parents or entries, one-shot/unknown entries, and
blank names all keep the captured title; a late-arriving name updates.

It also leads with a status dot before the name. The child is Active when
`(statuses.get(childId)?.running ?? sessions.byId[childId]?.running) === true`
and Inactive otherwise — a two-state indicator: finished and idle children both
read Inactive. The dot is rendered as a `role="img"` element whose `title`
tooltip and `aria-label` read the localized Active/Inactive label, carries
`data-dsors-state="running"` or `"idle"` and the progress panel's running/idle
tokens, and precedes the name; the text format stays `name · tab.title`. A
malformed address has no child id and renders no status dot. The name selector
returns only one name string and the status selectors return only the child's
running boolean (live status first, Session-list fallback), all with primitive
equality, so unrelated Session-list or status updates do not rerender the
title, while a late-arriving name or running-state change does.

## 4. Chat action policy

All row-open behavior is behind `createChatPolicy({ isKindAvailable,
openResource, beforeOpen? })`. Opening is independent of `allowSubagentChat`:
the policy never reads the config and has no `enabled` or `isEnabled` surface.

- `isKindAvailable(address)` is backed by `createChatAvailability`: it calls
  `ctx.sidebarRightTabs.claim(address, 'subagentchat')` at most once per
  address, treats a thrown error as unavailable, invalidates the address cache
  when `ctx.sidebarRightTabs.subscribe` reports a tab-registry change, and
  exposes a revision source to the panel. `canOpen` also rejects empty
  addresses and catches the check's exceptions.
- `open(address)` re-checks `canOpen`, then calls the injected
  `ctx.sidebarRight.openResource(address, { kind: 'subagentchat',
  preferNewPane: false })` and catches a throw; it returns whether the call was
  issued. The right-Sidebar service therefore focuses an already-open child-chat
  tab for the same `(kind, contentId)` or appends a new tab to the existing
  active docked pane. No `replaceTab`, `paneId`, `destination`, or
  `revealIfOpened: false` is passed: the progress tab remains open, no new pane
  is requested, and the same child resource is not duplicated.
- `beforeOpen?` is an optional best-effort hook wired by `apply` to the
  composer-block controller. It runs after `canOpen` and before `openResource`;
  its exceptions are swallowed, and it never changes the policy's booleans or
  gates opening. It pre-blocks the decoded child's native composer for the first
  frame when chat is off, declines a known main/side Session, and preserves a
  pre-existing foreign block. It is not part of `allowSubagentChat` gating.
- A row is a `<button>` only when its local address exists and `canOpen` is
  true; otherwise it is a plain `<div>` with the same progress content. External
  entries never have an address. The chat setting is not consulted, so opening
  for reading remains available while chat is off whenever `canOpen` is true
  (the shipped view is available).

The Client receives `config.allowSubagentChat` from the shared Host Config; the
panel notice subscribes with
`React.useSyncExternalStore(chatSource.subscribe, chatSource.getSnapshot)` so a
live toggle updates it without remounting the panel; the same live config
source drives the native composer-block effect. The row-open policy is not part
of that lock and does not block or alter any other chat. The Web-UI-wide lock is
the native composer-block controller in §6, not a Host/API enforcement
mechanism.

## 5. Host config and settings cell

- Host `Config` declares exactly one field, `allowSubagentChat`, as
  `z.boolean().default(false).volatile()`. The Host does not read the value; it
  only makes the namespace and field describable to the settings service.
- `apply(ctx)` injects `settings` and registers
  `child.settings.configure({ auto: false }, ctx.fiber)` inside a guarded
  effect, so this row's generic settings form is suppressed. On a policy
  conflict the catch logs a warning and returns a no-op disposer instead of
  failing boot.
- Client `apply(ctx, config)` reads `config.allowSubagentChat` (absent, undefined,
  or not `true` means false). It obtains the form with
  `ctx.configForms.get('subagent-on-right-sidebar')` and registers the keyed
  `plugins.bundle.config` cell at the package-name key.
- The cell runs every hook before the `view !== 'page'` gate. It renders the
  heading, description, and a switch with `role="switch"`, `aria-checked`, the
  default-off note, and localized copy. On the summary pass it returns null.
- A toggle computes `next = !allow` and calls
  `form.set('allowSubagentChat', next)`. The cell shows `Saving…` while the
  write is pending; an accepted `true` shows the saved note; a refused `false`
  or a rejected promise shows the localized failure alert and leaves the
  accepted value (and switch state) unchanged. It never uses a timeout or
  optimistic value.
- The cell shows a localized note and no switch while the form is loading or
  unavailable. When the form is ready but read-only, it renders a disabled
  switch plus an explanatory note; during a save the switch is disabled with
  `Saving…`. A disabled toggle makes no write. A hook guards the async
  completion after unmount.
- The row is persisted by the settings service into the active profile's Host
  row. The Client's live view comes from the volatile config reference, so the
  panel notice and native composer blocks update without a reload. The cell's
  form snapshot can also update live from an accepted external write.

## 6. Web-UI-wide native composer block

While `allowSubagentChat !== true`, the plugin makes the native composer inert
for every Session the shared Session list identifies as a sub-agent by calling
`ctx.conversation.blocks.set(sessionId, { reason })`. It registers no
`conversation.composer` entry and no conversation, visual, input-dock, or
footer slot; the native `InputBar` fallback and its footer remain DSH's. The
block applies in every sub-agent chat window wherever that Session's native
`InputBar` is rendered — the main-view child Session, a right-Sidebar
`subagentchat` tab, and an agent-team Session all render `ConversationContent`,
so this is not panel-only gating.

- **Work budget.** Every list emission scans `byId` to maintain the ordered
  sub-agent target set (the identity check is unavoidable). Per-target store
  lookups, subscriptions, and reconciliation run only when that target set,
  off/on state, localized reason, or a selected target block store changes.
  A pre-opened unknown child is tracked as an extra owned id and released on
  the next reconciliation or unload. This dedupe never skips target
  add/remove/identity changes, locale reason updates, or the foreign-block
  observation and reassertion path.
- **Identity.** The candidate set is every key of
  `ctx.sessions.list.getSnapshot().byId` for which `origin === 'subagent'` or
  `projectionValues.subagent` is non-null. `byId` includes catalog-only and
  retained sub-agent rows that `ids` omits. An `origin === 'side'` row is
  excluded even if a sub-agent projection were present; main-agent Sessions and
  side chats are never targeted. Agent-team member Sessions and one-shot/unknown
  child Sessions satisfy the identity rule and are included. A one-shot/unknown
  row still ends up under DSH's shipped read-only composer because that chain
  entry overlays the native fallback (see §2).
- **Reason and localization.** Each block is `{ reason:
  t('composer.blocked.reason') }` (`Sub-agent chat is off in this Web UI.` in
  English). The reason is the native disabled-composer placeholder when the
  draft is empty. A locale change replaces the reason on the plugin's owned
  blocks. The plugin adds no replacement composer, in-chat banner, or footer
  component, and no extra history/content/message behavior.
- **Ownership and foreign blocks.** `ComposerBlocks` stores one
  `{ reason }` block per Session with no owner token and replaces on a differing
  reason (last writer wins). The effect keeps a map of the exact block objects
  it currently owns and subscribes to each target Session's block store. It
  sets its block only when the store is empty; if another owner already holds a
  block, the plugin leaves that block and observes the store. If a foreign block
  replaces an owned one, the plugin drops its ownership claim; when the foreign
  block clears while chat is still off, the subscription re-applies the plugin's
  block. A reason change due to locale replaces the owned object.
- **Clearing.** On chat-on, a Session leaving the list or ceasing to satisfy the
  identity rule, and plugin unload/disposal, the plugin reads the current block
  and calls `set(sessionId, undefined)` only when the current object is still
  the exact object it set. Foreign blocks and shared block stores are never
  cleared or forgotten (`forget` is never called). The config, Session-list,
  locale, and block-store subscriptions are all dropped on unload; a disposed
  plugin stays inert.
- **Native behavior and precedence.** The block reaches the native fallback
  `InputBar`: its editor and input controls become inert, the model seat stays
  live, the disabled composer uses the localized reason as placeholder, and the
  native footer (activity/usage, `ContextMeter`, installed cost meter) remains
  composed. Stop remains usable while running and queue/steer controls above the
  card may remain usable. Shipped approval (priority `1`), question (default
  `0`), and one-shot/unknown read-only (priority `-10`) chain entries still claim
  their Sessions and overlay the fallback; approvals and questions remain
  answerable, and one-shot/unknown chats keep their read-only composer (and
  therefore their footer remains unavailable). The fixed Esc-Esc stop shortcut
  runs independently of the composer.
- **Limits.** A plugin-only change cannot make every native control inert or
  change the native footer composition; that needs upstream DSH support.
  `dsh-cost-meter` contributes cost only when it is installed and active. The
  composer-block registry has no owner identity, so a foreign owner can replace
  the displayed reason while active; the plugin only guarantees it clears the
  exact objects it set and reasserts after a foreign block clears.
- **Startup/race note.** Blocks are installed synchronously from the Session
  list during `apply` and on every list change. Compositions rendered before
  this plugin's effect or before the Session enters `byId` can be briefly
  interactive; the plugin adds no DOM input interception and claims no stronger
  guarantee. Opening a child from this bundle's row action additionally invokes
  the best-effort `beforeOpen` hook, which pre-blocks the decoded child Session
  before the sidebar tab opens when chat is off; a known main/side Session and a
  pre-existing foreign block decline. A preblocked Session that never enters
  `byId` remains owned until the next reconciliation (or unload); once it enters
  the list, normal identity and ownership rules keep it.
- **Scope.** This is a **UI-level lock only**: it does not enforce anything in
  the Host, the Session manager, or the API. Other clients and direct API calls
  can still message sub-agents, approvals/questions remain answerable, and
  model/tool delegation is unchanged. It is not a security boundary. Turning the
  setting on clears the owned blocks and restores the native composer in every
  sub-agent chat window; turning it off reinstalls them. Progress-row opening is
  available whether the setting is on or off, subject only to the shipped
  `subagentchat` tab type and row-open policy in §4.

## 7. Lifecycle and teardown

- Dictionaries: one `ctx.effect(() => ctx.locale.register(NS, { en, zh }), ...)`.
- Tab type: one `ctx.effect(() => ctx.sidebarRightTabs.register({...}), ...)`.
- Availability: one `ctx.effect` owns `createChatAvailability`, including its
  `ctx.sidebarRightTabs.subscribe` invalidation listener; disposal drops the
  listener, clears cached answers, and makes later notifications inert.
- Body and title: `ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab' ...))`
  and `ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title' ...))`,
  keyed by this type's id, like the shipped sidebar extensions.
- Shipped chat title: another
  `ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title' ...))`
  registers the extra title cell under the shipped ui-subagent definition id
  `@deepseek-ai/dsh-client-ui-subagent`, with `locale: 'subagent-on-right-sidebar'`
  for its localized status label. Disposal removes only that contribution; the
  shipped tab type and body are never replaced.
- Settings cell: `ctx.effect(() => ctx.slots.inject('plugins.bundle.config' ...))`
  with the form resolved once from the row namespace.
- Auto-show: one `ctx.effect` owns `createSubagentPageAutoShow`, subscribing to
  `ctx.sidebarRight.mounted` and `ctx.sessions.list`. For each on-screen main
  Session visit it reads `projectionsBySession[sessionId].state`; while that
  state is not `ready` it requests at most one
  `ctx.sessions.refreshProjections` read, ignores every emission, and never
  compares or opens. Once `ready` it compares only the on-screen Session's
  direct catalog ids against the authoritative baseline and calls
  `ctx.sidebarRight.openTab(TAB_KIND)` at most once, inside a contained
  try/catch. A Session switch resets the baseline, armed flag, and read
  request; the next catalog observation seeds the baseline. Disposal
  unsubscribes both sources and makes later notifications and pending read
  settlements inert. Every snapshot read, subscription, readiness check,
  refresh call, visibility check, and open call is guarded, so a missing or
  failing source never fails plugin boot or an unrelated list emission.
- Composer blocks: one `ctx.effect` subscribes to `chatSource`,
  `ctx.sessions.list`, `ctx.locale`, and each target Session's block store.
  List emissions scan the ordered target set; per-target reconciliation runs
  only when that set, off/on state, reason, or a target block store changes.
  Reconciliation releases only objects still present in those stores; chat-on,
  identity loss, Session removal, and cleanup release only owned objects;
  foreign blocks remain and their stores are never forgotten.
  The effect installs the best-effort pre-open hook and clears it on cleanup.
  Toggling on/off clears and reinstalls as needed; disposal unsubscribes every
  listener and makes later notifications inert.
- The body's one-second timer is created in a `useEffect` only while a running
  row exists, `useTabInfo().tab.visible` is true, and the browser document is
  not hidden; its cleanup calls `clearInterval`, and React unmount runs the
  cleanup. The interval writes an isolated clock store observed only by
  rows whose elapsed value depends on `now`; the panel root and static rows
  are not subscribed. Revealing the tab or page refreshes the clock when the
  tab or page is visible again.
- The settings cell's `form.subscribe`, the body's `chatSource.subscribe`, and
  its `chatAvailability.subscribe` are React external-store subscriptions;
  their cleanup runs on unmount.
- The auto-show watcher is the bundle's only `openTab` caller, its only
  `sidebarRight.mounted` consumer, and its only `refreshProjections` caller;
  there is no storage or polling loop. The only DOM listener is the
  guarded, headless-safe
  `visibilitychange` subscription used solely to pause/resume the elapsed
  clock; it performs no DOM queries, click interception, or scroll/focus
  writes and is removed on cleanup. The Host's settings interaction is limited
  to the guarded `settings.configure` policy; it adds no tool, command, route,
  or Session state.

## 8. Performance and event budget

The event-budget rules are normative; the timings below are illustrative, not
a bound.

- There is no polling loop, route, or plugin-owned Session store. The only
  interval is the progress body's single one-second timer. It exists only
  while running rows exist, the progress tab is visible
  (`useTabInfo().tab.visible`), and the browser document is not hidden. Its
  callback writes the isolated clock store; only `ClockRow` leaves whose
  elapsed value reads `now` subscribe to that store. The panel root and static
  rows do not rerender on a tick. Revealing the tab or document refreshes the
  clock when visible again; hiding either clears the interval without
  unmounting the panel. The visibility listener is headless-safe and removed
  with the body.
- The auto-show watcher adds one `mounted` and one Session-list subscription,
  with no timer, render, or DOM access. While the on-screen main Session's
  explicit-read state is not `ready`, it requests at most one one-shot
  `ctx.sessions.refreshProjections` read per visit and performs no compare or
  open; once `ready`, each list emission reads the on-screen row identity, builds
  the set of the on-screen Session's direct catalog ids, and compares it with
  the authoritative baseline (O(direct children)); it never traverses child
  catalogs.
  `ctx.sidebarRight.openTab` runs only for new direct ids while the expanded
  active tab is not this page.
- List and status consumption uses stable selectors with leaf equality. The
  durable selector reuses compact rows and returns the previous view when
  display leaves are unchanged; the status selector selects only `.running`
  leaves for non-external rows. Unrelated list/status emissions do not
  rerender the panel. Chat-tab availability is cached per address and
  invalidated by `ctx.sidebarRightTabs.subscribe`; `canOpen` does not re-claim
  on each row render. The shipped chat title cell selects only the direct
  parent catalog's agent-name string and the child's running boolean leaves
  (live status and Session-list fallback) with primitive equality; unrelated
  Session or status updates do not rerender that title, while a late-arriving
  name or running-state change does.
- The composer-block effect scans `byId` on each list emission (the target
  identity check), but per-target store lookup, subscription, and
  reconciliation run only when the ordered target set, off/on state,
  localized reason, or a selected target block store changes. Target stores
  remain subscribed so foreign overwrites are observed and kept and the owned
  block is reasserted after a foreign clear. It performs no debounce and never
  skips target add/remove/identity changes or the observation path.
- Costs outside the plugin remain: native Session-list/status rebuilds that
  trigger emissions, React reconciliation, DOM/paint, and browser GC. The
  unavoidable plugin-side cost is the `byId` identity scan per list emission
  plus one elapsed-leaf update per row whose elapsed value depends on `now`
  per visible tick.

Independent same-harness before/after medians are shown below (plugin-side
only; timer rows are ms/tick). A live browser profile was not available in
this environment; they do not include native Session-list/status rebuilds,
real React reconciliation, DOM/paint, or GC and are not a whole-page CPU
claim:

| Path | Before | After |
| --- | --- | --- |
| Root block effect, 2,104 Sessions / 1,375 sub-agents, unrelated list update | 0.283 ms/update; 1,375 target store lookups per emission | 0.134 ms/update; 0 target store lookups |
| Panel, 1,000 Sessions / 100 rows, unrelated list update | 0.652 ms/update; 1 panel render; 100 claims | 0.073 ms/update; 0 panel renders; 0 claims |
| Panel, same, unrelated status update | 0.575 ms/update; 1 panel render | 0.030 ms/update; 0 panel renders |
| Panel, same, relevant child-token update | 0.627 ms/update; 1 panel render; 100 claims | 0.565 ms/update; 1 panel render; 0 claims |
| Panel, same, timer tick, 10 running of 100 | 0.572 ms/tick | 0.049 ms/tick |
| Panel, same, timer tick, 100 running | 0.600 ms/tick; 1 panel-root render per tick | 0.529 ms/tick; 0 panel-root renders; necessary running elapsed updates remain |
