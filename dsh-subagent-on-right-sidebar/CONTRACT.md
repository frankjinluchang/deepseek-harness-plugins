# CONTRACT — `dsh-subagent-on-right-sidebar`

The wire contract between the two halves of `dsh-subagent-on-right-sidebar`,
the Client facts it reads, and the slots/services it registers with. Everything
here is frozen: the offline suite (`verify.mjs`) parses the identifiers below
from the real artifacts.

The bundle owns no Session state, route, tool, command, or plugin-owned data
file. Its Host half declares one shared Config and suppresses the generic
auto-generated settings form; its Client half contributes the tab, the keyed
settings cell, and the composer lock, and reads existing Session snapshots for
every progress fact it shows.

## 1. Identity and mount

| Fact | Value |
| --- | --- |
| Package name | `dsh-subagent-on-right-sidebar` |
| Version | `0.3.0-rc.4` |
| `engines.dsh` | `^0.3.0-rc.4` |
| Bundle patch row id | `subagent-on-right-sidebar` |
| Bundle patch row name | `dsh-subagent-on-right-sidebar` (bare package name, so the client half attaches) |
| Host half | `export const name = 'subagent-on-right-sidebar'`; `resolveSchemaLibrary()`; `Config`; guarded `child.settings.configure({ auto: false }, ctx.fiber)` |
| Host `Config` | `{ allowSubagentChat: z.boolean().default(false).volatile() }`; `undefined` when schemastery did not resolve |
| Client module loader id | `dsh-subagent-on-right-sidebar` |
| Client plugin object name | `dsh-subagent-on-right-sidebar` |
| Client `apply(ctx, config)` | `config.allowSubagentChat` is the live `SyncedConfigRef<boolean \| undefined>`; absent/undefined means default false |
| Client runtime `inject` | `['sessions', 'uiSession', 'uiSession.sessionStatus', 'slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'configForms']` |
| Manifest `dsh.client.platform` | `web` |
| Manifest `dsh.client.immediately` | `true` (stage-one prefetch; not DI) |
| Manifest `dsh.client.inject` | informational package edges only (see §2) |
| Tab type definition `id` | `dsh-subagent-on-right-sidebar` — also the key of the body/title slots |
| Tab type `kind` | `dsh-subagent-on-right-sidebar` — unique, package-prefixed |
| Guide entry | `{ id: 'progress', order: 70, icon: own 16px glyph }` |
| Tab body slot | `sidebar.right.pane.tab`, `key: 'dsh-subagent-on-right-sidebar'`, `locale: 'subagent-on-right-sidebar'`, `inject: () => ({ chatPolicy, chatSource })` |
| Tab title slot | `sidebar.right.pane.tab.title`, same `key` and `locale` |
| Settings cell | `plugins.bundle.config`, `key: 'dsh-subagent-on-right-sidebar'`, `locale: 'subagent-on-right-sidebar'`, `inject: () => ({ form })` |
| Settings form namespace | `ctx.configForms.get('subagent-on-right-sidebar')` — the row id, **not** the package name |
| Composer lock entry | `conversation.composer`, `priority: 10`, `locale: 'subagent-on-right-sidebar'`, `select: selectLockedSubagentComposer`, `ChatLockedComposer` |
| Conversation slots touched | only `conversation.composer`; no history, content, or message slot is registered or overridden |
| Dictionary namespace | `subagent-on-right-sidebar` (the bundle row id) |
| Dictionary keys | 34, en/zh parity |
| Icon | `icon.svg`, declared as top-level `"icon"` and `./icon` |

`dsh.client.inject` is **ordering/prefetch metadata only** — it is not Cordis
dependency injection and never sequences `apply()`. The tab type, body, title,
settings cell, and composer entry sit inside the plugin's own effects/slot
injections, so each registration lives exactly as long as the plugin (the
composer entry can also be disposed and re-registered as the live setting
changes).

The bundle registers the keyed `plugins.bundle.config` cell because the Host
suppresses its generic settings form with `settings.configure({ auto: false },
ctx.fiber)`. It does **not** register a `settings.section`. The chat switch is
the shared row Config field `allowSubagentChat`, not an internal-only seam.

## 2. Consumed Client facts

Data arrives as framework standard props, never as imports (`client.js`
requests only `react` from the module table):

| Prop | Type | Fields used |
| --- | --- | --- |
| `useSessions` | `SnapshotSelectorHook<SessionListState>` | `phase`, `byId[id]`, `projectionsBySession[id]` |
| `useSessionStatus` | `SnapshotSelectorHook<SessionStatusSnapshot>` | `statuses.get(id)?.running` |
| `sessionId` | `SessionId` | the bound Session and walk root |
| `t` | `PropsLocale<'subagent-on-right-sidebar'>` | the page dictionary (34 keys, en/zh parity) |
| injected `chatPolicy` | `createChatPolicy(...)` result | `canOpen(address)`, `open(address)` — independent of the chat setting |
| injected `chatSource` | `ObservableSnapshot<boolean>` | `getSnapshot()`, `subscribe(listener)` — the composer lock's and panel notice's live hook |
| injected `form` (settings cell) | `ConfigForm<{ allowSubagentChat?: boolean }>` | `getSnapshot()`, `subscribe(listener)`, `set(field, value)` |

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
  carries `id`, `title?`, `displayTitle`, `running`, and `projectionValues`.
- `packages/subagent/subagent/src/projection-types.ts` — `subagentCatalog`
  entries `{ id, createdAt, mode: 'one-shot' | 'continuable' | 'external' |
  'unknown', label?, name? }`; `subagentTiming { settledMs, active?: { since,
  through }, lastTurnCompleted?, lastTurnEndedAt? }`.
- `packages/client/ui-subagent/src/client/SubagentCatalog.tsx` —
  `isRunning` uses `(statuses.get(id)?.running ?? summaries[id]?.running) ===
  true`; token total is the sum of the four `tokenUsage` buckets; descendants
  walk in pre-order, stopping at external leaves, `error`/`migration-required`
  child projections, and summaries whose `formatStatus` is
  `migration-required` (the shipped walk checks both the summary format status
  and the child catalog state).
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
  `unknown`; external entries have no local child to open.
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
- `packages/client/ui-conversation/src/client/contract/slots.ts` —
  `conversation.composer` is a chain with `ComposerChainProps { sessionId,
  session, pendingInteraction }`; `ConversationContent` renders it with the
  composer bar as fallback. Lower numeric `priority` values run first (default
  `0`), a selector returning `null` declines, and the first non-null owner wins.
- `packages/client/ui-conversation/src/client/skeleton/ConversationContent.tsx`
  — every conversation surface renders that chain with
  `renderSlotChain('conversation.composer', { sessionId, session,
  pendingInteraction }, { fallback: composerBar, overlay: true })`; an elected
  chain entry hides the fallback composer (`display:none`) and renders only its
  component. The composer is therefore replaced wherever a conversation is
  rendered, not just in this bundle's progress tab.
- `packages/client/ui-subagent/src/client/sidebar-chat/index.tsx` —
  `SidebarChatTab` wraps the child Session in a `SessionProvider` and renders
  `ConversationSlotPanel`, which renders `conversation.content`; right-Sidebar
  `subagentchat` tabs therefore use the same composer chain with the child
  Session object. The main-view child Session uses the same conversation view,
  so the selector covers both.
- `packages/client/ui-agent-team/src/client/TeamModeToggle.tsx` and
  `packages/team/agent-team/src/index.ts` — agent-team teammates are sub-agents
  (continuable entries in the Lead's subagent catalog); their Sessions carry
  `session.subagent`, so the selector covers them too. Main-agent Sessions, side
  chats, and root Sessions dragged into the right Sidebar are not claimed.
- `packages/client/ui-subagent/src/client/index.ts` — the shipped read-only
  composer selector checks `owner.session?.subagent`, registers at `priority:
  -10`, and handles `one-shot`/`unknown`; `ui-approval` registers at `priority:
  1`; `ui-user-questions` uses the default `0`. The chain contract requires
  selectors to be pure functions of the owner props.
- `packages/client/ui-conversation/src/client/apply.ts` — the fixed `response.stop`
  shortcut is `Esc` twice and runs independently of the composer, so it remains
  the stop fallback.
- `packages/settings/src` / the settings service — the Host row's `Config`
  namespace is persisted into the active profile and a settings write reaches
  the browser's synced config reference; a failed or refused write leaves the
  accepted value unchanged.

## 3. Data derivation

`collectRows(sessions, statuses, rootId, now)` is pure: it never writes to the
snapshots. It walks `projectionsBySession[parent].values.subagentCatalog` in
pre-order:

- A `visited` set starts with the root id and skips repeat ids, so cycles and
  inherited duplicate facts cannot loop.
- `external` entries become read-only rows and are not descended into.
- Local entries are descended into unless their child projection state is
  `error` or `migration-required`, or the child summary's `formatStatus` is
  `migration-required`; a missing child projection is still listed but not
  descended into.
- State is `running` when `isRunning(summary, status)` is true (status first,
  Session row fallback), else `done` when `lastTurnCompleted === true`, else
  `idle`; `external` is its own state. External never reports running.
- Elapsed ms is `settledMs + max(0, end - active.since)` where `end` is `now`
  for a running child and `active.through` for a settled child; with no
  `active` interval it is `settledMs`. Formatting is language-neutral `m:ss`
  or `h:mm:ss`.
- Tokens sum `uncachedInputTokens`, `outputTokens`, `cacheReadTokens`, and
  `cacheWriteTokens` when any is finite.
- Rows are displayed Active, then Finished, then Inactive (external rows are
  Inactive); order within a group is the pre-order walk.
- The displayed label prefers `label`, then `name`, then `title`, then
  `displayTitle`, then the Session id; it is rendered as React text children,
  never as HTML.
- Nested rows indent with `padding-left` (`8 + depth * 14`px) while retaining
  `width: 100%` with `box-sizing: border-box`, so the trailing meta and open
  glyph stay inside the panel. An openable row's `aria-label` includes the
  label, state, elapsed time, and token total.

The panel renders the localized empty message when no row exists and the
localized loading message while `sessions.phase` is not `ready` with no row.
While chat is off and at least one local row exists, it also renders a localized
notice explaining that chatting is disabled and that, when the shipped sub-agent
chat view is available, a local row can open the child conversation to read
history. Rows, grouping, elapsed time, and token data are unchanged; local rows
are open buttons only when `canOpen` is true (the shipped view is available),
otherwise they stay plain content.

## 4. Chat action policy

All row-open behavior is behind `createChatPolicy({ isKindAvailable,
openResource })`. Opening is independent of `allowSubagentChat`: the policy
never reads the config and has no `enabled` or `isEnabled` surface.

- `isKindAvailable(address)` calls `ctx.sidebarRightTabs.claim(address,
  'subagentchat')` and treats a thrown error as unavailable. `canOpen` also
  rejects empty addresses and catches the check's exceptions.
- `open(address)` re-checks `canOpen`, then calls the injected
  `ctx.sidebarRight.openResource(address, { kind: 'subagentchat',
  preferNewPane: false })` and catches a throw; it returns whether the call was
  issued. The right-Sidebar service therefore focuses an already-open child-chat
  tab for the same `(kind, contentId)` or appends a new tab to the existing
  active docked pane. No `replaceTab`, `paneId`, `destination`, or
  `revealIfOpened: false` is passed: the progress tab remains open, no new pane
  is requested, and the same child resource is not duplicated.
- A row is a `<button>` only when its local address exists and `canOpen` is
  true; otherwise it is a plain `<div>` with the same progress content. External
  entries never have an address. The chat setting is not consulted, so opening
  for reading remains available while chat is off whenever `canOpen` is true
  (the shipped view is available).

The Client receives `config.allowSubagentChat` from the shared Host Config; the
panel notice and composer lock subscribe with
`React.useSyncExternalStore(chatSource.subscribe, chatSource.getSnapshot)` so a
live toggle updates them without remounting the panel. The row-open policy is
not part of that lock and does not block or alter any other chat. The
Web-UI-wide lock is the composer-chain entry in §6, not a Host/API enforcement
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
  panel and composer chain update without a reload. The cell's form snapshot can
  also update live from an accepted external write.

## 6. Web-UI-wide composer lock

While `allowSubagentChat !== true`, one `conversation.composer` chain entry is
registered at `priority: 10`; when the value becomes `true`, that entry is
disposed and not re-registered. It is never registered merely because the
plugin loaded. The lock is Web-UI-wide for every sub-agent chat window: the
main view showing a child Session, a right-Sidebar `subagentchat` tab, and an
agent-team Session all render the same `conversation.composer` chain described
in §2; none of them is panel-only gating.

- `selectLockedSubagentComposer(owner)` is pure and reads only the owner props.
  It returns `null` whenever `owner.pendingInteraction !== undefined`, when
  `sessionId` is not a non-empty string, when `session` is
  missing or not an object, when `session.sessionId` is present and differs,
  or when `session.subagent` is null/undefined. Otherwise it returns
  `{ locked: true }`.
- This claims addressed sub-agent Sessions (including continuable children and
  team members) and declines main-agent Sessions, side chats, unaddressed or
  missing Sessions, and pending interactions. A one-shot/unknown child still
  matches here in principle, but the shipped read-only entry at `priority: -10`
  has already claimed it. Approval (`priority: 1`) and question (default `0`)
  entries run before this entry, and this selector also declines whenever a
  pending interaction is present, so those composers must still win.
- `ChatLockedComposer` renders a small localized notice with `role="status"` and
  no send, queue/steer, model/permission, or mouse stop/retry controls. It is
  not a reduced composer. The chain is rendered with `overlay: true`, so an
  elected entry hides the fallback composer (`display:none`); the whole visible
  normal composer is replaced while the entry is active. Its body states that
  conversation history remains readable. The notice is informational only; the
  progress rows remain openable when the shipped sub-agent chat view is available.
  No Stop control is added; the existing Esc-Esc stop shortcut remains.
- The only conversation slot the bundle injects or registers is
  `conversation.composer`. It does not touch, replace, or override any history,
  content, or message slot; history and message rendering remain DSH's.
- This is a **UI-level lock only**: it does not enforce anything in the Host,
  the Session manager, or the API. Other clients and direct API calls can still
  message sub-agents, approvals/questions remain answerable, and model/tool
  delegation is unchanged. It is not a security boundary.
- Turning the setting on removes the entry and restores the normal composer in
  every sub-agent chat window. Progress-row opening is available whether the
  setting is on or off (subject only to the shipped `subagentchat` tab type
  being available). Turning it off reinstates the notice. Both transitions
  happen live through the config subscription, with no reload or panel remount.

## 7. Lifecycle and teardown

- Dictionaries: one `ctx.effect(() => ctx.locale.register(NS, { en, zh }), ...)`.
- Tab type: one `ctx.effect(() => ctx.sidebarRightTabs.register({...}), ...)`.
- Body and title: `ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab' ...))`
  and `ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title' ...))`,
  keyed by the type id, like the shipped sidebar extensions.
- Settings cell: `ctx.effect(() => ctx.slots.inject('plugins.bundle.config' ...))`
  with the form resolved once from the row namespace.
- Composer lock: one `ctx.effect` subscribes to the config source, installs the
  chain entry only while chat is off, and its cleanup unsubscribes and disposes
  the current entry. Toggling off/on disposes and re-registers as needed; at
  most one entry exists. Disposal after unload makes later config notifications
  inert.
- The body's one-second timer is created in a `useEffect` only while a running
  row exists; its cleanup calls `clearInterval`, and React unmount runs the
  cleanup.
- The settings cell's `form.subscribe` and the body's `chatSource.subscribe`
  are React external-store subscriptions; their cleanup runs on unmount.
- No `openTab`, `mounted` subscription, DOM listener, storage, or polling loop
  exists in the bundle. The Host's settings interaction is limited to the
  guarded `settings.configure` policy; it adds no tool, command, route, or
  Session state.
