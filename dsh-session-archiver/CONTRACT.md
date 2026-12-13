# CONTRACT — `dsh-session-archiver`

The wire contract between the two halves of `dsh-session-archiver`, the Host/registry facts
it relies on, and the stock Client services it edits. Everything here is frozen: the offline
suite (`verify.mjs`) parses the identifiers below from the real artifacts.

The bundle owns **no** archive state, no Host route, and no settings page. The archive set
is a workspace-registry concept persisted by DSH itself as `workspace.json` →
`global.archivedSessionIds`; the page reaches it through the stock `uiWorkspace` client
service.

## 1. Identity and mount

| Fact | Value |
| --- | --- |
| Package name | `dsh-session-archiver` |
| Bundle patch row id | `session-archiver` |
| Bundle patch row name | `dsh-session-archiver` (bare package name, so the client half attaches) |
| Host half | `export const name = 'session-archiver'`; `apply()` is a no-op |
| Client module loader id | `dsh-session-archiver` |
| Client plugin object name | `dsh-session-archiver` |
| Client runtime `inject` | `['slots', 'locale', 'uiWorkspace']` |
| Manifest `dsh.client.platform` | `web` |
| Manifest `dsh.client.inject` | informational package edges only (see §2) |
| Page/panel id | `session-archive` — BOTH the `main` keyed-slot key and the `sidebar.panellist` id |
| Dictionary namespace | `session-archiver` (the bundle row id; distinct from the page id) |
| Icon | `icon.svg`, declared as top-level `"icon"` and inside the `dsh` block |

The two page ids MUST remain identical: `ui-layout` selects a `main` keyed entry by the
active panel id, and `ui-sidebar` builds the panel row from `sidebar.panellist`'s `id`. The
sidebar order is `25`, after Plugins (`0`), Schedules (`10`), and the out-of-tree
dsh-context page (`20`).

`dsh.client.inject` is **ordering/prefetch metadata only** — it is not Cordis dependency
injection and never sequences `apply()`. Both registrations therefore use
`ctx.slots.inject(slot, …)` so they land whenever the owning slot declarations exist:

```
main             { name: 'main', key: PANEL_ID, locale: NS, inject: () => ({ archiveSession, unarchiveSession }) }
sidebar.panellist { name: 'sidebar.panellist', id: PANEL_ID, order: 25, locale: NS, label: () => t('panel') }
```

The client plugin object's runtime `inject` is `['slots', 'locale', 'uiWorkspace']`:
`uiWorkspace` makes the native archive commands waitable, so a composition without the
stock Workspace UI never mounts an inert page.

## 2. Consumed Client/Host facts

Data arrives as framework standard props, never as imports (`client.js` imports only
`react` from the module table):

| Prop | Type | Rows/fields used |
| --- | --- | --- |
| `useSessions` | `SnapshotSelectorHook<SessionListState>` | `ids: SessionId[]`, `byId: Record<SessionId, SessionSummary>`, `phase: 'pending' \| 'ready'`. Per row: `id`, `title?`, `displayTitle`, `cwd?`, `updatedAt` (epoch ms, 0 rendered as no activity), `origin?`, `parentId?` (delegation classification, see §2.1). |
| `useWorkspaces` | `SnapshotSelectorHook<WorkspaceSnapshot>` | `archivedSessionIds: SessionId[]`, `pinnedSessionIds: SessionId[]`, `phase: 'pending' \| 'ready'`, `state: 'idle' \| 'loading' \| 'error'`. |
| `t` | framework `PropsLocale<'session-archiver'>` seat | the page dictionary (61 keys, en/zh parity). |

Manifest `dsh.client.inject` (informational) names the packages whose client halves provide
those services:

```
@deepseek-ai/dsh-client-locale
@deepseek-ai/dsh-client-ui-renderer
@deepseek-ai/dsh-client-ui-layout
@deepseek-ai/dsh-client-ui-sidebar
@deepseek-ai/dsh-client-ui-session
@deepseek-ai/dsh-client-ui-workspace
@deepseek-ai/dsh-api-workspace-controller
```

Native facts the page relies on (verified in the DSH checkout):

- `packages/workspace/workspace/src/index.ts` — `archiveSession(id, { stopActivity? })`,
  `unarchiveSession(id)`, and the durable `archivedSessionIds` getter. Archiving clears the
  pin; unarchiving is reversible; restore does not resume stopped activity.
- `packages/api/workspace-controller/src/client/model.ts` — `WorkspaceSnapshot`:
  `items`, `archivedSessionIds`, `pinnedSessionIds`, `state`, `phase`, `error`.
- `packages/api/session-controller/src/client/sessions/service.ts` — `SessionListState` and
  `SessionSummary` (the row fields above); `client/contract/sessions.ts` is the `ctx.sessions`
  face that exposes `list: ObservableSnapshot<SessionListState>`.
- `packages/api/session-controller/src/list.ts` — `updatedAt = max(createdAt, lastPromptAt)`;
  the Host list projects `parentSession`/`origin` into `parentSessionId`/`origin`.
- `packages/api/session-controller/src/client/sessions/service.ts` — the client
  `SessionSummary` keeps those fields as `parentId`/`origin`, so delegation is a
  client-side fact and the page needs no Host route.
- `packages/client/ui-workspace/src/client/navigation.ts` — the `uiWorkspace` service; its
  `archiveSession(id, { stopActivity? })` also clears the main selection when the archived
  Session is the current one, which is why this page uses the service instead of the bare
  Workspace Controller. Stock notices and the Undo toast belong to ui-workspace's own
  actions, not to this service, so this page leaves them untouched.

### 2.1 Conversation data set

The page lists the same **top-level conversations** as the stock sidebar. The stock
Workspace browser's `sessionVisible()` hides `origin === 'subagent'` and
`origin === 'side'` rows (`packages/client/ui-workspace/src/client/tree.ts:249-262`):
a subagent child is shown under its parent's subagent catalog, and a side conversation
opens from its source Session's Sidebar, so neither is a sidebar row.

The page reproduces exactly that classification from the `sessions` snapshot:

```
delegated = row.origin === 'subagent' || row.origin === 'side'
```

Delegation is classified by `origin`, **never** by `parentId` alone. An ordinary fork may
retain its source id but has no delegated origin, and the stock list keeps it as its own
top-level row (`packages/api/session-controller/src/client/sessions/lineage.ts:60-70`).
The client summary carries both fields (`origin`, `parentId`), so no Host addition is
needed.

**Include subagent sessions** is off by default and adds the delegated rows to the page's
data set. The toggle governs the entire page, not just the visible tab:

- **Total** counts the current data set (top-level rows, or all rows when the toggle is
  on); **Matching** narrows it by tab + search; **Archived** counts archived members of
  the same data set; **Selected** counts selected members of it.
- Search, pagination, **Select old sessions**, and bulk actions all read that same data
  set. A hidden delegated id cannot stay selected or be acted on: turning the toggle off
  prunes it.
- The hint beside the toggle names how many delegated rows the data set hides (or
  includes), so the user can tell why the figure differs from the raw session catalog.

Provisional blank Sessions and historical ordinary forks are top-level rows and stay in
the data set; the stock list additionally shows only the current blank Session. That
difference affects only empty placeholder records, not archived conversations.

## 3. Action API

| Page action | Call | Notes |
| --- | --- | --- |
| Row Archive / Archive selected | `ctx.get('uiWorkspace').archiveSession(sessionId, options)` | `options` is `undefined` on the first attempt. |
| Stop activity and archive | `ctx.get('uiWorkspace').archiveSession(sessionId, { stopActivity: true })` | Only after a `workspace/session-active` refusal and a confirmation dialog. |
| Row Restore / Restore selected | `ctx.get('uiWorkspace').unarchiveSession(sessionId)` | Never resumes stopped activity. |
| Bulk operations | one sequential call per selected id | Aggregate `{ succeeded, failed }`; accepted ids are pruned from the selection, refused ids stay selected. |

The age rule behind **Select old sessions** is data-set-wide: it filters every row the
subagent toggle admits (top-level conversations by default) by `updatedAt < now - N days`
and unarchived membership, never by the active tab, search phrase, or rendered window. The
action then resets the tab to Active and clears the search so every selected row is
visible.

Both commands resolve after the durable registry write; state changes arrive through the
snapshots above. The page performs no refresh call and no local state write.

## 4. Error semantics

`uiWorkspace.archiveSession` throws `WorkspaceArchiveError` with an `rpcError`
`{ code, message, details }`. Plugin bundles do not share error-class identity, so the page
duck-types the shape (`error.rpcError.code`, else a bare `error.code`).

| Condition | `rpcError.code` | Page behaviour |
| --- | --- | --- |
| Session has running work and no `stopActivity` | `workspace/session-active` | Localized copy names the session (`{title} is running, so it was not archived.`); no diagnostic text is shown; **Stop activity and archive** appears. Confirming retries with `{ stopActivity: true }`; cancelling makes no second call. |
| Mixed batch (some active, some other failures) | `workspace/session-active` among others | Mixed localized copy; only the active ids are retried by the stop action. |
| Unknown/missing session, carrier fault, absent `uiWorkspace` | anything else | Generic localized failure copy plus the aggregate "nothing was archived/restored" notice. The page never reports success it did not observe. |

`workspace/sessions-active` is the Workspace-wide command's refusal; this page never calls
`archiveAllSessions`, so it does not surface that code.

## 5. Non-goals

- No `settings.section` registration and no settings store.
- No agent tool, slash command, Host route, channel, or `Config`.
- No plugin-owned archive file, cache, migration, or reconciliation.
- No session deletion — DSH has no session deletion capability, so the page offers none.
- No reference to, or dependency on, another out-of-tree page (`dsh-llm-api-call-tuning`
  or any Models page).
- The stock session list's "Archived only" filter, row actions, and Undo toast remain the
  native UX; this page only adds batch/age selection.

## 6. Verify contract

`verify.mjs` asserts, among others:

- the manifest identity, exports, `files`, icon, and `dsh.client.inject` edges;
- the deep-parsed bundle patch (one insert with `id: session-archiver`,
  `name: 'dsh-session-archiver'`, no `config`);
- en/zh locale key parity and the client dictionaries mirroring the locale files;
- the client artifact requires only `react` and imports no Harness package;
- exactly two registrations (`main` + `sidebar.panellist`) sharing `session-archive`;
- filter/search/age selection, pagination, empty/loading states, counts, title fallback;
- the default data set hides `origin: 'subagent'` / `'side'` rows exactly like the stock
  conversation list, the **Include subagent sessions** toggle adds them to every count and
  the archived tab, and hidden delegated selections are pruned;
- per-row and bulk `archiveSession` / `unarchiveSession` calls, the busy lock, the
  `workspace/session-active` refusal, and the confirmed `{ stopActivity: true }` retry;
- the absence of deletion, a settings section, and plugin-owned archive state.
