# `dsh-subagent-on-right-sidebar`

English | [中文](README.zh.md)

A DSH **Web-GUI** bundle that adds a session-scoped **Sub-agent progress** tab to
the right Sidebar and a **default-off, Web-UI-wide sub-agent chat lock**. The
lock disables only the native composer (chatbox) in every sub-agent chat window
(the main view, a right-Sidebar child-chat tab, and an agent-team Session)
through DSH's native composer-block registry. Where the native composer is
shown, it leaves the native `InputBar`, its dock, its footer, and message
history mounted; the footer is the same native footer the main agent gets
(native activity/usage, `ContextMeter`, and an installed `dsh-cost-meter`).
One-shot/unknown child chats keep DSH's shipped read-only composer, so their
footer remains unavailable. Local rows can open child conversations to read history
when the sub-agent chat view is available. The tab
recursively lists the current Session's sub-agents from the snapshots DSH
already holds and keeps running, finished, and inactive descendants visible after
they stop. Each row shows its state, elapsed time, token usage, and — when the
catalog carries one — the agent name first, then the task description, joined
by ` · `. Sub-agent chat tab titles lead with an Active/Inactive status dot
(tooltip and accessible label localized), then the agent name, then the
captured title.

The bundle owns no route, tool, command, polling loop, or plugin-owned Session
store. Its Host half declares one shared volatile Config field
(`allowSubagentChat`, default `false`) so the settings service can persist and
sync the user's choice, and suppresses the generic auto-generated settings form.
Its Client half renders the keyed `plugins.bundle.config` settings cell, reads the Client's existing
`sessions` snapshot (`projectionsBySession[parent].values.subagentCatalog` and
`subagentTiming`, `byId[id].projectionValues.tokenUsage`) and the live Session
status through `useSessionStatus`; the extra chat tab title cell also reads
`useTabInfo`'s `tab.contentId`/`tab.title` and the parent catalog's names
through `useSessions`. It owns the native composer blocks for sub-agent
Sessions, and its client-only auto-show watcher opens or surfaces the progress
page when the main agent launches a direct sub-agent in the on-screen main
Session, after an explicit authoritative projections read establishes the
baseline; see [Automatic opening](#automatic-opening). Uninstalling the bundle
removes the tab type, both title cells, the settings cell, its composer blocks,
and the auto-show watcher, and leaves every Session and sub-agent untouched.
The lock is a **UI-level lock only**, not a security boundary: see
[Limitations](#limitations).

The shipped upper-right sub-agents list is not changed: this bundle does not
intercept its row clicks or register a Session-panel activity.

## Where it appears

- **Progress tab:** open the right Sidebar's guide and choose **Sub-agent
  progress**. The entry is session-scoped: the tab lists the sub-agents of the
  Session on screen, in the same right Sidebar the Files, Terminal, and
  sub-agent chat tabs use. The page also opens or surfaces itself when the main
  agent launches a direct sub-agent in the on-screen main Session; see
  [Automatic opening](#automatic-opening).
- **Chat setting:** open the Plugins page, choose **Sub-agent progress and
  chat**, then use the **Sub-agent chat** section's **Allow sub-agent chat**
  switch. It is off by default and applies to every sub-agent chat window in this
  Web UI; it disables only the native composer, not message history or the
  native footer. The setting is row-scoped to `subagent-on-right-sidebar`, saved
  by the settings service through `form.set('allowSubagentChat', next)`, and
  applied live without a reload or a remount.
- **Child-chat tab title:** right-Sidebar tabs of DSH's shipped sub-agent chat
  type lead with a status dot before the agent name: Active while that child
  Session runs and Inactive otherwise, with a localized tooltip and accessible
  label. The text stays the agent name first and the captured title second
  (`name · captured title`), or the captured title when no name resolves.
  The bundle contributes only this title cell; see
  [Child-chat tab title](#child-chat-tab-title).

## Automatic opening

The auto-show watcher is client-only and event-driven; it owns no route,
polling loop, or Session state.

- **Authoritative catalog only.** A catalog is launch evidence only while the
  Session's projection snapshot reports `state: 'ready'`. DSH sets that state
  after an explicit `ctx.sessions.refreshProjections(sessionId)` read seeds a
  sequenced baseline; a cached list hint leaves the state `idle` (or loading),
  so a stale cached catalog can neither become the baseline nor look like a
  launch. On each on-screen main Session visit, the watcher requests that
  one-shot read once when the state is not ready, ignores every emission until
  it settles `ready`, and never polls.
- **Baseline first.** For each on-screen main Session, the first authoritative
  `subagentCatalog` (an array, including an empty one) is recorded as the
  baseline and opens nothing; until an authoritative array is observed the
  watcher waits. Initial mount and every Session switch do the same, so
  stale/cached catalogs, history hydration, page reload, and plugin reload
  never look like launches.
- **Launch trigger.** A direct child id in the on-screen Session's own catalog
  that is new since the baseline is a main-agent launch. Several new ids in one
  list emission open once. Catalog additions inside a child (nested launches or
  teammates' launches) and additions in Sessions that are not on screen are
  ignored.
- **Only for a main Session.** The on-screen Session must have a list row
  whose `origin` is neither `subagent` nor `side` and whose
  `projectionValues.subagent` identity is null/absent. A sub-agent, side-chat,
  or descriptor-identified Session on screen never auto-opens.
- **Already active is a no-op.** The page counts as shown only while the right
  Sidebar is expanded and `ctx.sidebarRight.active()` names this tab's kind
  (`dsh-subagent-on-right-sidebar`). Otherwise the watcher calls
  `ctx.sidebarRight.openTab('dsh-subagent-on-right-sidebar')` once for the
  emission: a collapsed column expands, and the page becomes the active tab
  (revealed if it is already open in the target pane, or added otherwise), so
  an open-but-hidden page surfaces. An `openTab` failure is contained and is
  not retried for that emission. No DOM focus, storage, or layout internals are
  read or written.

## What it shows

- **Recursive list.** It starts from the bound Session's `subagentCatalog`,
  descends into every local child's own catalog in pre-order, skips cycles, and
  stops at `external` leaves, at branches whose child projection state is
  `error` or `migration-required`, and at branches whose child summary carries
  `formatStatus === 'migration-required'`.
- **Agent names and descriptions.** A real agent name comes only from a
  continuable or external parent-catalog `entry.name`; one-shot/unknown and
  historical entries have none. A named row uses the `name · description`
  order: the name first, then the description (`entry.label`, else the Session
  `title`, else `displayTitle`), joined by ` · ` (for example
  `researcher · Build the widget`). Either part may be absent; when both
  resolve to the same text it is shown once, and unnamed/historical rows fall
  back to the description or the Session id. Names are rendered as raw text and
  are never localized or interpreted as HTML.
- **Running state.** A child is running when its live `useSessionStatus` entry
  says so, falling back to its Session-list row (`running`), matching the
  shipped sub-agent catalog. A finished child is one whose
  `subagentTiming.lastTurnCompleted === true`. Everything else is inactive, and
  an external sub-agent is a separate read-only row.
- **Row state dots.** Each row leads with the same 8px status dot style used by
  sub-agent chat tab titles: running rows use the business token, Done rows the
  success token, and Idle/External rows the tertiary token. The dot is a
  `role="img"` element whose `title` tooltip and `aria-label` read the row's
  localized state (`Running`, `Done`, `Idle`, or `External`), carries
  `data-dsors-state`, and has no text children. The existing visible state
  label, Active/Finished/Inactive grouping, names, and Done/Idle/External
  distinctions are unchanged.
- **Elapsed time.** The row shows `subagentTiming.settledMs` plus the open-turn
  time (`active.since` to `now` while running; `active.through` otherwise), or
  `settledMs` alone when no turn is active. Values are computed from the
  snapshot without mutating it. While the progress tab is visible and a running
  row exists, the panel refreshes live elapsed leaves once per second; the
  interval also pauses while the browser document is hidden, is cleared on
  unmount, and only rows whose elapsed display depends on the current time
  rerender on a tick.
- **Tokens.** The row sums the four durable provider-usage buckets
  (`uncachedInputTokens`, `outputTokens`, `cacheReadTokens`,
  `cacheWriteTokens`) when the child's summary carries `tokenUsage`.
- **Grouping and finished rows.** Rows are grouped Active, then Finished, then
  Inactive (external rows are Inactive). A completed sub-agent stays listed
  with a clear Done state, so the panel remains useful after work stops. Active
  rows come first.
- **Empty and loading states.** With no reachable sub-agent the panel shows a
  localized empty message; while the Session list phase is not ready and no row
  exists yet it shows a localized loading message.
- **Text safety.** Labels and agent names are model- or user-written strings
  rendered as React text children, never as HTML. An openable row's
  `aria-label` includes the combined name/description label, state, elapsed
  time, and token total; the chat tab title text is likewise text only. The
  chat tab title's leading status dot and each row's leading state dot carry
  only a localized `title` tooltip and an accessible `aria-label` (no name or
  user text).

## Child-chat tab title

Besides its own progress-tab title, the bundle contributes one extra keyed
`sidebar.right.pane.tab.title` cell. Its key is the shipped sub-agent chat
definition id `@deepseek-ai/dsh-client-ui-subagent` (not the `subagentchat`
kind and not this package's id), so it names every right-Sidebar tab of that
shipped chat type, including tabs opened outside this bundle, while leaving the
guide, plan, and progress tabs alone. This is a deliberate string-only
cross-plugin key; the bundle imports no DSH package and does not replace the
chat body, tab type, or open behavior.

The cell reads the tab's captured `title` and `contentId`, receives the
standard `useTabInfo`, `useSessions`, and `useSessionStatus` hooks, and shares
this bundle's dictionary for the status label. It parses the child id and
optional `parent` query from the
`dsh-resource://subagentchat/session/` address (URL-decoding and tolerating
malformed input), falling back to the child summary's `parentId` when the
query has no parent. It then reads the actual name from that parent's
`subagentCatalog` entry for the child. The chip shows:

- `name · captured title` when the name resolves and differs from the captured
  title (name first, so the narrow DockKit chip's tail masking cannot hide it);
- the name when there is no captured title;
- the captured title when no real name resolves (root tabs, no-query tabs with
  no parent, malformed addresses, missing parent/catalog entries,
  one-shot/unknown entries, and blank names).

A leading status dot precedes the name. The cell reads the child Session's
live running leaf from `useSessionStatus`, falling back to the Session-list
row's `running` leaf; a running child is Active and everything else (finished
or idle) is Inactive. The dot uses the progress panel's running/idle tokens
and the same `data-dsors-state="running"` / `"idle"` hooks, with a localized
`title` tooltip and a `role="img"` `aria-label` reading Active or Inactive in
the active language (the dictionary's Active/Inactive labels). A malformed
address has no child id and shows no status dot. The text format stays
`name · captured title`.

The name selection is one string from the parent catalog, and the status
selection is the child's running leaf from the status table and from the
Session list, all with primitive equality; unrelated Session-list or status
updates do not rerender the chip, while a late-arriving name or a
running-state change updates it. Agent names are raw model/user text and are
not localized; the status label is localized.

## Performance

The bundle owns no polling loop, route, or plugin-owned Session store. Its work
is event-driven:

- **Selective subscriptions.** The panel consumes `useSessions` through a stable
  selector and leaf equality. It selects only display-relevant row fields and
  `.running` status leaves, reuses compact row objects when their inputs are
  unchanged, and ignores unrelated list/status emissions. Chat-tab availability
  is cached per address and invalidated by `ctx.sidebarRightTabs.subscribe`, so
  row renders do not re-`claim` each address. The shipped chat tab title cell
  selects only the parent catalog's agent-name string and the child's running
  leaf (live status, else the Session-list fallback), so unrelated Session and
  status updates do not rerender the chip. Row state dots derive from the
  already-selected compact row state, so they add no subscriptions.
- **Clock isolation and visibility.** The single one-second interval exists only
  while the progress tab is visible (`useTabInfo().tab.visible`), the browser
  document is not hidden, and a running row exists. It writes an isolated clock
  store; only rows whose elapsed value depends on `now` subscribe to it. Static
  rows and the panel root do not rerender on ticks. Revealing the tab or page
  refreshes elapsed when visible again; hiding either clears the interval without
  unmounting the panel, so scroll and focus are preserved. The only DOM listener
  is the guarded, headless-safe `visibilitychange` subscription used for this.
- **Block-effect dedupe.** The composer-block effect still scans
  `ctx.sessions.list.byId` on each list emission (the target identity check),
  but reconciles per-target block stores only when the ordered target set,
  off/on state, localized reason, or a target block store changes. Target
  block stores stay subscribed so foreign overwrites are observed and kept,
  and the plugin's block is reasserted after a foreign clear.
- **Auto-show budget.** The watcher adds two event subscriptions,
  `ctx.sidebarRight.mounted` and `ctx.sessions.list`, plus at most one one-shot
  `ctx.sessions.refreshProjections` read per on-screen main Session visit while
  the list's projection state is not `ready`. On each list emission it reads
  only that state, the on-screen Session's row identity, and its direct catalog ids
  (O(direct children)); it never reads child catalogs, renders, or starts a
  timer, and it calls `ctx.sidebarRight.openTab` only when new direct ids
  appear while this page is not already active in the expanded column.
- **Outside the bundle.** Native Session-list/status rebuilds that trigger
  emissions, React reconciliation, DOM/paint, and browser GC remain outside the
  plugin's control. The figures below are plugin-side only from a hermetic Node
  VM with a React double; a live browser profile was not available in this
  environment, so they are not a whole-page CPU claim.

Independent same-harness before/after medians are shown below (plugin-side
only; timer rows are ms/tick). They do not include a live browser profile,
native Session-list/status rebuilds, real React reconciliation, DOM/paint, or
browser GC, and are not a whole-page CPU claim.

| Path | Before | After |
| --- | --- | --- |
| Root block effect, 2,104 Sessions / 1,375 sub-agents, unrelated list update | 0.283 ms/update; 1,375 target store lookups per emission | 0.134 ms/update; 0 target store lookups |
| Panel, 1,000 Sessions / 100 rows, unrelated list update | 0.652 ms/update; 1 panel render; 100 claims | 0.073 ms/update; 0 panel renders; 0 claims |
| Panel, same, unrelated status update | 0.575 ms/update; 1 panel render | 0.030 ms/update; 0 panel renders |
| Panel, same, relevant child-token update | 0.627 ms/update; 1 panel render; 100 claims | 0.565 ms/update; 1 panel render; 0 claims |
| Panel, same, timer tick, 10 running of 100 | 0.572 ms/tick | 0.049 ms/tick |
| Panel, same, timer tick, 100 running | 0.600 ms/tick; 1 panel-root render per tick | 0.529 ms/tick; 0 panel-root renders; necessary running elapsed updates remain |

## Sub-agent chat lock (default off)

`allowSubagentChat` defaults to `false`. While it is not `true`, the plugin
blocks the native composer for every Session that the shared Session list
identifies as a sub-agent by calling `ctx.conversation.blocks.set(sessionId,
{ reason })`. It registers no `conversation.composer` entry, replaces no
composer, and injects no custom footer. The native `InputBar`, its dock, its
footer, and message history stay mounted, exactly as DSH composes them
(one-shot/unknown children keep their shipped read-only composer; see below).

- **Only the chatbox is disabled.** The block makes the native composer's
  editor inert and locks its native submit/input controls while keeping the
  native `InputBar` shell, its dock, and its footer. The footer is DSH's own:
  session activity/usage, `ContextMeter`, and a cost readout when the separate
  `dsh-cost-meter` bundle is installed and active. Message history above the
  composer is never hidden or rewritten. The localized block reason appears as
  the disabled composer's native placeholder when the draft is empty; the
  bundle adds no replacement composer, in-chat banner, or footer widget.
- **Identity and scope.** The block set follows `ctx.sessions.list` and reads
  `byId` (including catalog-only and retained sub-agent rows, not just `ids`). A
  Session is treated as a sub-agent when its durable list `origin` is
  `subagent` or its `projectionValues.subagent` identity is non-null; side chats
  (`origin: 'side'`) are excluded, as are main-agent Sessions. Agent-team
  teammate Sessions are sub-agents and are included; one-shot/unknown child
  Sessions are included too (their shipped read-only composer still overlays the
  native bar, see below). The block is not panel-only: the main view, a
  right-Sidebar `subagentchat` tab, and an agent-team Session all render the
  same native `InputBar` and receive the block. The effect re-evaluates on
  config changes, Session-list additions/removals, and locale changes.
- **Ownership and foreign blocks.** `ctx.conversation.blocks` stores one block
  per Session (`{ reason }`) with no owner token. The plugin tracks the exact
  block objects it sets and follows each target Session's block store. It does
  not overwrite a foreign block; when that foreign block clears while chat is
  still off, the plugin applies its own block. Chat-on, a Session leaving the
  list or ceasing to be a sub-agent, and plugin unload clear only blocks whose
  current object is still the one this plugin set. Foreign blocks and shared
  store registrations are left alone; the plugin never calls `forget`.
- **Opening from this panel.** While chat is off, a local row's open action
  pre-blocks the decoded child Session before the sidebar tab mounts, then opens
  the chat as usual. A Session already known to be a main or side chat
  declines, and a pre-existing foreign block is kept. A child that came from the
  shared list was already blocked; this hook is a best-effort bridge for the
  first frame. Opening is never gated by the chat setting.
- **Native controls that remain.** Because the native `InputBar` is still
  mounted, its model picker remains interactive and Stop remains usable while a
  sub-agent is running; the queue/steer controls above the card may remain
  usable. Approvals and questions still appear through their own shipped
  conversation entries, and the existing Esc-Esc stop shortcut is unchanged.
  Making those native controls fully inert, or changing the composer's
  composition, needs upstream DSH support.
- **One-shot/unknown children.** DSH's shipped read-only composer at priority
  `-10` still claims one-shot/unknown child Sessions and overlays the native
  fallback, so those chats remain read-only as before but their footer remains
  unavailable. This plugin cannot restore that footer without an upstream
  `ui-subagent` change.
- **Turning the setting on** clears the plugin's blocks live and restores the
  normal native composer in every sub-agent chat window; progress rows can
  still open child chats when the shipped sub-agent chat view is available.
  Turning it off reinstalls the blocks live. Both directions come from the
  volatile config subscription; no reload or panel remount is needed.
- **Save and availability feedback.** The setting cell writes through the
  settings form and reports `Saving…`, `Saved. The change applies live.`, or a
  localized failure alert when the write is refused or fails. While the form is
  loading or unavailable, the cell shows a localized note and no switch. When
  the form is ready but read-only, the switch is disabled with an explanatory
  note; while a save is in progress, the switch is disabled and `Saving…` is
  shown.

### How to allow chat again

Open **Plugins → Sub-agent progress and chat → Sub-agent chat**, switch **Allow
sub-agent chat** on, and wait for **Saved. The change applies live.** The normal
native composer returns in every sub-agent chat window immediately. When the
shipped `subagentchat` tab type is available, the **Sub-agent progress** tab's
local rows are buttons and open child history whether chat is on or off. To
disable chat again, switch it off; the native composer becomes inert live and
shows the localized reason.

### Scope of the lock

This is a **UI-level lock only**. It sets native composer blocks for sub-agent
Sessions in this Web UI and does not unmount or replace the native composer, its
dock, its footer, or message history; it also does not disable an available
row-open action. It does **not** enforce anything in the Host, the Session
manager, or the API; other clients and direct API calls can still message
sub-agents, and model/tool delegation is unchanged. Approvals and questions
remain answerable. Treat it as a convenience guard against accidental typing,
not as a permission or security control; it is not Host/API enforcement.

## Opening a local child chat

This is an optional action on a local row, not a requirement for using the
progress list. Every row-open behavior lives behind one small policy object
(`createChatPolicy`): the row renderer only asks whether an address can be
opened and otherwise shows the same progress row in plain read-only content.
The policy does not read **Allow sub-agent chat**; opening history is available
when the sub-agent chat view is available, whether chat is on or off.

- A local child's address is
  `dsh-resource://subagentchat/session/<encoded child>?parent=<parent>&mode=<mode>`.
  The action opens it through the right Sidebar's `openResource` as the shipped
  `subagentchat` tab kind with
  `{ kind: 'subagentchat', preferNewPane: false }`. DSH's right-Sidebar service
  semantics are: an already-open tab for the same `(kind, contentId)` is
  focused, with no duplicate; otherwise a new tab is appended to the existing
  active docked right-Sidebar pane. The progress tab stays open, and no new pane
  or column is requested. The bundle does not pass `replaceTab`, `paneId`,
  `destination`, or `revealIfOpened: false`.
- Availability is checked through
  `ctx.sidebarRightTabs.claim(address, 'subagentchat')` before a row can become
  a button, cached per address, and invalidated when
  `ctx.sidebarRightTabs.subscribe` reports a tab-registry change. A row
  rerender for token/status data therefore reuses the cached answer; when the
  shipped sub-agent chat type is unavailable, local rows stay plain read-only
  rows and no open call is made; when it is available they are buttons
  regardless of the **Allow sub-agent chat** setting.
- External sub-agents have no local Session and no address: they are always
  listed read-only.
- The policy is isolated from the progress data and the renderer, so the live
  chat setting does not change the row action or remount the panel.

## Install

The plugin is a profile bundle, not a workspace package. Install it from this
repository's root with the DSH Plugin Manager:

```sh
dsh plugin --profile web add link:"$PWD/dsh-subagent-on-right-sidebar"
```

From a DSH source checkout use its own script with the absolute package path:
`pnpm dsh plugin --profile web add link:/abs/path/to/deepseek-harness-plugins/dsh-subagent-on-right-sidebar`.
In a running GUI session the same step is the `plugin_manager` tool with
`action: install_bundle` and `target: <absolute path to dsh-subagent-on-right-sidebar>`;
`application: "applied"` means the profile changed. The bundle then loads on
the next full page load. Nothing is published to a registry; `npm pack` in this
directory produces a local tarball that can be installed by absolute path.

## Verify

```sh
DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node dsh-subagent-on-right-sidebar/verify.mjs
```

The suite is hermetic: it parses the manifest, the bundle patch (with the
checkout's js-yaml), the locale files, the Host/Client identity pair, the
schemastery Config, and the contract; it mounts the real `client.js` in a VM
with a fake `window.__ModuleLoader__`, a React stub, fake live Session-list and
status stores, a fake native composer-block registry with per-Session stores and
subscriptions, locale subscription, config reference,
and a settings-form double. It drives the recursive active/finished/inactive
data, name-first row text with description fallbacks and dedupe, the shipped
chat-title cell (definition-id key, parent-query/summary fallback, malformed/
root/no-query/missing handling, late name, unrelated-update isolation, the
leading Active/Inactive status dot with its tooltip, accessible label,
Session-list running fallback, and live status transition), the progress-list
row state dots (Running/Done/Idle/External tooltip, accessible label, state
class, token, Chinese labels, and visible label preservation),
elapsed computation, selector equality for unrelated list/status facts,
the one-second timer, its tab/document visibility pause/resume and cleanup,
clock-isolated ticks, cached availability invalidation, the exact
child-chat address and tab-opening options (`preferNewPane: false`, no new
pane), row opening while chat is off plus the unavailable-sub-agent-chat-view
notice guard, the best-effort pre-open child block (including a foreign block
and a chat-on decline), the live notice/panel toggle, the Host Config's volatile default
and guarded settings-page suppression, the settings cell's page gating and
accepted/refused/failed saves, and the native composer blocks: identity from
list origin and descriptor projection (including team members, one-shot
children, main/side Sessions, and null identities), chat-on clearing, foreign
blocks preserved across overwrite, Session removal and unload, Session-list
additions/removals/identity changes, the no-op path for unrelated list
emissions while foreign blocks still reassert, live config and locale updates,
the auto-show watcher (cached empty/subset catalogs kept provisional until the
authoritative `refreshProjections` read is `ready`, authoritative hydration
baseline, new direct main-child open, one open for parallel ids,
background-Session and nested/teammate isolation, subagent/side/descriptor
on-screen suppression, active-page no-op, collapsed and other-tab surfacing,
teardown, and contained `openTab`/mounted-source/projection-read failures), and
the
structural check that the bundle registers no composer, history, content, input
dock, or footer slot and no custom composer/footer component. A live Host,
profile installation, and browser rendering are the installer's checks, not
this file's.

## Files

| File | Role |
| --- | --- |
| `package.json` | Bundle manifest (`dsh.bundle.patch`, `dsh.client`) and exports |
| `cordis.patch.yml` | One inserted Host row named after the package; seeds no config |
| `index.js` | Shared volatile Host `Config` (`allowSubagentChat`, default `false`) and guarded automatic settings-page suppression |
| `client.js` | Tab type, guide entry, keyed body/title/settings slots plus the shipped chat tab title cell, data derivation, row-open policy, auto-show watcher, native composer-block controller, styles |
| `locale/en.json`, `locale/zh.json` | Plugin Manager metadata and dictionary source of truth |
| `docs/DETAIL.md`, `docs/DETAIL.zh.md`, `docs/preview.svg` | Single-image detail documents |
| `icon.svg` | Plugin icon |
| `verify.mjs` | Hermetic self-check |
| `CONTRACT.md` | Frozen wire/identity contract |

## Limitations

- **Not a security boundary.** The lock is UI-level only and covers sub-agent
  native composers in this Web UI (main view, right-Sidebar child chats, and
  agent-team Sessions), whichever conversation surface shows them. It does not
  hide message history, disable available progress-row opening, or prevent the
  Host, other clients, direct API calls, or another profile/browser from
  messaging sub-agents, and it does not change model/tool delegation. Other
  clients can still message sub-agents while this Web UI shows the block.
- **Native controls outside the chatbox remain.** The model picker stays
  interactive, Stop stays usable while a sub-agent is running, and queue/steer
  controls above the card may stay usable. Making the whole native composer
  inert and keeping the footer geometry exact requires upstream DSH changes.
- **One-shot/unknown children keep DSH's read-only composer.** Their shipped
  chain entry overlays the native `InputBar`, so their footer remains
  unavailable without an upstream `ui-subagent` change.
- **Cost needs the separate bundle.** The footer shows cost only when
  `dsh-cost-meter` is installed and active; activity/usage and `ContextMeter`
  are DSH's native footer content.
- The setting is persisted by the settings service per profile under the
  `subagent-on-right-sidebar` row. If the Host cannot resolve its config schema
  or a deployment does not serve the namespace, the cell explains that the
  value cannot be changed and chat stays off (the default).
- **Blocking follows the shared Session list.** Blocks are installed when this
  client plugin applies and on list changes. A conversation mounted before that
  first sync can be briefly interactive; opening a child from this panel
  pre-blocks it through the row-open hook. The bundle adds no DOM input
  interception and claims no stronger guarantee.
- **Automatic opening is conservative and client-observed.** The watcher acts
  only on a catalog whose projection state is `ready`. Until the one-shot
  explicit projections read settles ready, cached/provisional catalogs neither
  seed the baseline nor open. The first authoritative catalog for each
  on-screen main Session is only a baseline, so a launch whose catalog lands
  before that read completes is treated as baseline and not opened. A read
  that settles `error` or `migration-required` leaves auto-show off for that
  on-screen visit. Launches in off-screen Sessions are ignored; a failed
  `openTab` is not retried for that emission. The watcher opens only when the
  on-screen Session has a list row and is a main Session. It finds launches
  from the Session list's catalog projection, not from the Host's
  `subagent/start` event, which is not forwarded to the browser.
- **Auto-show uses the sidebar's page placement.** When the page is not the
  active tab of the expanded right Sidebar, a launch calls `openTab`, which
  expands the column and makes this page the active tab of the target docked
  pane, swapping away another active sidebar tab; there is no background-open
  operation. A page open in another pane of a split layout, or in a floating
  pane while the column is collapsed, is not recognised as the active/visible
  page and can be opened again in the target pane; DSH dedupes pages per pane.
- The panel only sees catalogs, timing, token usage, and status that the Client
  already holds. A branch whose child projection state is `error` or
  `migration-required`, or whose child summary has
  `formatStatus === 'migration-required'`, is listed without descending into
  its children.
- External sub-agents have no local Session: no elapsed time, tokens, or open
  action is shown for them.
- **Sub-agent names come from the parent catalog.** Only continuable/external
  `subagentCatalog` entries with a nonblank `name` contribute a name;
  one-shot/unknown and historical entries keep the description and
  captured-title fallbacks described above. Names are never localized.
- **The chat tab title cell is keyed to a shipped definition id.** If DSH
  renames `@deepseek-ai/dsh-client-ui-subagent`, this extra cell stops matching
  and the chat tabs keep their captured titles. The guide, plan, and this
  bundle's progress tab are unaffected.
- **The chat tab status dot is two-state.** It marks Active while the child
  Session runs and Inactive otherwise (including finished and idle children);
  it does not distinguish Done from Idle, and a malformed title address shows
  no dot. The dot's tooltip and accessible label are localized from the
  bundle's Active/Inactive dictionary labels; agent names remain raw text.
  Progress-list rows keep their four state dots (`Running`, `Done`, `Idle`,
  `External`) with the same tooltip and accessible-label treatment.
- The clock labels are language-neutral `m:ss` / `h:mm:ss`; elapsed precision is
  one second and only advances while a panel with a running row is mounted and
  both the progress tab and the page are visible.
- There is no persisted expansion, filtering, or search; DSH owns saved
  right-Sidebar layout per Session.
- Opening a child chat depends only on the shipped `subagentchat` tab type being
  available; **Allow sub-agent chat** does not gate viewing and history. The
  progress list itself needs no Host route and works read-only without the chat
  type.
- Opening uses the sidebar service's default placement: it focuses an
  already-open child-chat tab, or adds a tab to the active docked right-Sidebar
  pane without splitting it. With multiple panes, the tab lands in the active
  docked pane rather than necessarily the one holding the progress tab; no new
  pane is created.
- Stop remains available in the native input bar while a sub-agent is running;
  **Esc-Esc** remains the stop shortcut.

## License

This bundle is licensed under **GPL-3.0-or-later**; see [LICENSE](LICENSE).
