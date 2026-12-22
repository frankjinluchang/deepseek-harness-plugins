# `dsh-subagent-on-right-sidebar`

English | [中文](README.zh.md)

A DSH **Web-GUI** bundle that adds a session-scoped **Sub-agent progress** tab to
the right Sidebar and a **default-off, Web-UI-wide sub-agent chat lock**. The
lock replaces only the composer in every sub-agent chat window (the main view, a
right-Sidebar child-chat tab, and an agent-team Session); it does not hide
message history, and local rows can open child conversations to read history
when the sub-agent chat view is available. The tab
recursively lists the current Session's sub-agents from the snapshots DSH
already holds and keeps running, finished, and inactive descendants visible after
they stop. Each row shows its state, elapsed time, and token usage.

The bundle owns no route, tool, command, polling loop, or plugin-owned Session
store. Its Host half declares one shared volatile Config field
(`allowSubagentChat`, default `false`) so the settings service can persist and
sync the user's choice, and suppresses the generic auto-generated settings form.
Its Client half renders the keyed `plugins.bundle.config` settings cell, reads the Client's existing
`sessions` snapshot (`projectionsBySession[parent].values.subagentCatalog` and
`subagentTiming`, `byId[id].projectionValues.tokenUsage`) and the live Session
status through `useSessionStatus`, and maintains the composer lock. Uninstalling
the bundle removes the tab type, the settings cell, and the lock, and leaves
every Session and sub-agent untouched. The lock is a **UI-level lock only**, not
a security boundary: see [Limitations](#limitations).

The shipped upper-right sub-agents list is not changed: this bundle does not
intercept its row clicks or register a Session-panel activity.

## Where it appears

- **Progress tab:** open the right Sidebar's guide and choose **Sub-agent
  progress**. The entry is session-scoped: the tab lists the sub-agents of the
  Session on screen, in the same right Sidebar the Files, Terminal, and
  sub-agent chat tabs use. Adding the tab is always explicit; the bundle never
  opens a tab on its own.
- **Chat setting:** open the Plugins page, choose **Sub-agent progress and
  chat**, then use the **Sub-agent chat** section's **Allow sub-agent chat**
  switch. It is off by default and applies to every sub-agent chat window in this
  Web UI; it does not change what can be read. The setting is row-scoped to
  `subagent-on-right-sidebar`, saved by the settings service through
  `form.set('allowSubagentChat', next)`, and applied live without a reload or a
  remount.

## What it shows

- **Recursive list.** It starts from the bound Session's `subagentCatalog`,
  descends into every local child's own catalog in pre-order, skips cycles, and
  stops at `external` leaves, at branches whose child projection state is
  `error` or `migration-required`, and at branches whose child summary carries
  `formatStatus === 'migration-required'`.
- **Running state.** A child is running when its live `useSessionStatus` entry
  says so, falling back to its Session-list row (`running`), matching the
  shipped sub-agent catalog. A finished child is one whose
  `subagentTiming.lastTurnCompleted === true`. Everything else is inactive, and
  an external sub-agent is a separate read-only row.
- **Elapsed time.** The row shows `subagentTiming.settledMs` plus the open-turn
  time (`active.since` to `now` while running; `active.through` otherwise), or
  `settledMs` alone when no turn is active. Values are computed from the
  snapshot without mutating it. While a running row exists, the panel refreshes
  its clock once per second; the interval is cleared when the tab unmounts and
  when no running row remains.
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
- **Text safety.** Labels are model- or user-written strings rendered as React
  text children, never as HTML. An openable row's `aria-label` includes the
  label, state, elapsed time, and token total.

## Sub-agent chat lock (default off)

`allowSubagentChat` defaults to `false`. While it is not `true`, every sub-agent
chat window in this Web UI is locked at the composer; it does not hide message
history. The progress list and the composer behave as follows.

- **Progress rows stay visible and message history is not hidden.** Every
  progress row still shows its state, elapsed time, token total, and grouping.
  When the sub-agent chat view is available, local rows remain buttons and open
  the child conversation in the right Sidebar. When local rows exist, the panel
  shows a localized notice explaining that chat is off and that, when the
  sub-agent chat view is available, a local row can open the conversation to
  read history. Only the composer is locked.
- **Every sub-agent composer is replaced.** While the lock is active, the bundle
  contributes one entry to the supported `conversation.composer` chain at
  priority `10`. The selector claims an addressed sub-agent Session
  (`owner.session.subagent != null`) with no pending interaction, whichever
  conversation surface renders it: the main view showing a child Session, a
  right-Sidebar `subagentchat` tab, or an agent-team Session. It declines
  main-agent Sessions, side chats, unaddressed or missing Sessions, and any
  pending interaction. The replacement is a small localized read-only notice,
  not a reduced composer: send, queue/steer, model/permission controls, and
  mouse stop/retry controls are all absent. The existing **Esc-Esc** stop
  shortcut still works while a sub-agent is running.
- **Only the composer slot is touched.** The bundle registers no history,
  content, or message slot; the sole `conversation.*` slot it contributes is
  `conversation.composer`. Conversation history and message rendering remain
  DSH's.
- **Higher-precedence entries still win.** The bundle never claims a pending
  approval or question, so those composers still appear and remain answerable.
  DSH's shipped read-only entry for one-shot/unknown children (priority `-10`)
  and the approval/question entries (priorities `1` and `0`) keep their place
  ahead of this entry; a one-shot/unknown child therefore keeps the shipped
  read-only composer instead of this notice. No Stop control is added.
- **Turning the setting on** removes the chain entry and restores the normal
  composer in every sub-agent chat window. When the sub-agent chat view is
  available, progress rows can open child chats whether chat is on or off; this
  toggle never disables viewing.
- **Turning it off again** installs the composer notice again. Both directions
  are live: the Client subscribes to the row's volatile config reference, and
  the composer chain entry is registered and disposed from that subscription. No
  page reload is needed.
- **Save and availability feedback.** The setting cell writes through the
  settings form and reports `Saving…`, `Saved. The change applies live.`, or a
  localized failure alert when the write is refused or fails. While the form is
  loading or unavailable, the cell shows a localized note and no switch. When
  the form is ready but read-only, the switch is disabled with an explanatory
  note; while a save is in progress, the switch is disabled and `Saving…` is
  shown.

### How to turn chat back on

Open **Plugins → Sub-agent progress and chat → Sub-agent chat**, switch **Allow
sub-agent chat** on, and wait for **Saved. The change applies live.** The normal
composer returns in every sub-agent chat window immediately. When the shipped
`subagentchat` tab type is available, the **Sub-agent progress** tab's local
rows are buttons and open child history whether chat is on or off.
To lock chat again, switch it off; the read-only composer notice returns live.

### Scope of the lock

This is a **UI-level lock only**. It replaces only the composer region in this
Web UI's sub-agent chat windows, whichever surface shows them; it does not hide
message history or disable an available row-open action. It does **not** enforce
anything in the Host, the Session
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
  active docked right-Sidebar pane. The progress tab stays open, and no new
  pane/column is requested. The bundle does not pass `replaceTab`, `paneId`,
  `destination`, or `revealIfOpened: false`.
- Availability is checked before a row becomes a button, through
  `ctx.sidebarRightTabs.claim(address, 'subagentchat')`. When the shipped
  sub-agent chat type is unavailable, local rows stay plain read-only rows and no
  open call is made; when it is available they are buttons regardless of the
  **Allow sub-agent chat** setting.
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
with a fake `window.__ModuleLoader__`, a React stub, fake Session/status
snapshots, a live config reference, and a settings-form double. It drives the
recursive active/finished/inactive data, elapsed computation, the one-second
timer and its cleanup, the exact child-chat address and tab-opening options
(`preferNewPane: false`, no new pane), row opening while chat is off plus the
unavailable-sub-agent-chat-view notice guard, the live notice/panel toggle, the
Host Config's volatile default and guarded
settings-page suppression, the settings cell's page gating and
accepted/refused/failed saves, the composer chain's registration-only-while-off
lifecycle, selector claims and declines (main, side, pending interaction,
missing/unaddressed/mismatched Session, and main-view/sidebar/team sub-agent
surfaces), its priority and read-only replacement, the check that only
`conversation.composer` is touched and no history/content/message slot is
overridden, and registration/unload cleanup. A live Host, profile installation,
and browser rendering are the installer's checks, not this file's.

## Files

| File | Role |
| --- | --- |
| `package.json` | Bundle manifest (`dsh.bundle.patch`, `dsh.client`) and exports |
| `cordis.patch.yml` | One inserted Host row named after the package; seeds no config |
| `index.js` | Shared volatile Host `Config` (`allowSubagentChat`, default `false`) and guarded automatic settings-page suppression |
| `client.js` | Tab type, guide entry, keyed body/title slots, keyed settings cell, data derivation, row-open policy, composer lock, styles |
| `locale/en.json`, `locale/zh.json` | Plugin Manager metadata and dictionary source of truth |
| `docs/DETAIL.md`, `docs/DETAIL.zh.md`, `docs/preview.svg` | Single-image detail documents |
| `icon.svg` | Plugin icon |
| `verify.mjs` | Hermetic self-check |
| `CONTRACT.md` | Frozen wire/identity contract |

## Limitations

- **Not a security boundary.** The lock is UI-level only and covers sub-agent
  chat composers in this Web UI (main view, right-Sidebar child chats, and
  agent-team Sessions), whichever conversation surface shows them. It does not
  hide message history, disable available progress-row opening, or prevent the Host, other
  clients, direct API calls, or another profile/browser from messaging
  sub-agents, and it does not change model/tool delegation. Other clients can
  still message sub-agents while this Web UI shows the notice.
- The setting is persisted by the settings service per profile under the
  `subagent-on-right-sidebar` row. If the Host cannot resolve its config schema
  or a deployment does not serve the namespace, the cell explains that the
  value cannot be changed and chat stays off (the default).
- The panel only sees catalogs, timing, token usage, and status that the Client
  already holds. A branch whose child projection state is `error` or
  `migration-required`, or whose child summary has
  `formatStatus === 'migration-required'`, is listed without descending into
  its children.
- External sub-agents have no local Session: no elapsed time, tokens, or open
  action is shown for them.
- The clock labels are language-neutral `m:ss` / `h:mm:ss`; elapsed precision is
  one second and only advances while a panel with a running row is mounted.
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
- There is no Stop button in the locked composer. **Esc-Esc** remains the public
  stop shortcut for a running sub-agent.

## License

This bundle is licensed under **GPL-3.0-or-later**; see [LICENSE](LICENSE).
