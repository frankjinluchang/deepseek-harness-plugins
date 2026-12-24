# `dsh-session-archiver`

English | [中文](README.zh.md)

A DSH **Web-GUI** page that manages DSH's **native** session archive flag. It archives
selected sessions, bulk-archives every session older than a configurable age (30 days by
default), searches and filters the same top-level conversations the stock sidebar lists,
and restores archived sessions. The page lives on this plugin's own Plugins detail page.

The page owns **no archive store**. The archive set is a workspace-registry concept that
DSH already persists globally in `workspace.json` as `global.archivedSessionIds`, written
by `ctx.workspaceRegistry.archiveSession()` / `unarchiveSession()`
(`packages/workspace/workspace/src/index.ts`). The page reads the stock `sessions` and
`workspaces` client snapshots and writes through the stock `uiWorkspace` client service,
so the flag it toggles is exactly the one the stock session list toggles. Uninstalling the
bundle removes the page and leaves every archived session archived.

This bundle is Web-GUI only: no agent tool, no slash command, no `settings.section` page,
no Host route, and no plugin-owned file.

## Semantics (read before archiving)

- **Durable and profile-wide.** Archiving writes the registry's durable archive set; it
  survives a restart and applies to every window sharing the profile.
- **It clears the session's pin.** Pinning and archival are mutually exclusive in the
  registry, so an archived session loses its pin. Unarchiving restores the session to its
  recorded workspace position but does **not** restore the pin.
- **Reversible.** Restore (unarchive) is one write and returns the session to every
  grouping surface. The archive set never deletes Session data.
- **Active sessions refuse.** A session with running work rejects an archive
  (`workspace/session-active`). The page surfaces the refusal with the localized copy and
  offers the explicit retry **Stop activity and archive**, which asks for confirmation and
  then calls `archiveSession(id, { stopActivity: true })`. Restoring such a session later
  does not resume the stopped work.
- **No deletion exists.** DSH has no session deletion, so this page never offers one.
- **The stock UX stays.** The shipped session list keeps its own "Archived only" filter,
  per-row archive/restore actions, and Undo toast. This page only adds batch selection,
  a text filter, and age-based selection.
- **Same conversations as the sidebar.** Delegated **subagent** and **side** sessions are
  not top-level conversations: the stock list shows a child under its parent's subagent
  catalog instead of as a row. The page hides them by default (and says how many it hid);
  enable **Include subagent sessions** to archive or restore them too. Ordinary forks are
  not delegated and stay listed.

## Install

The plugin is a profile bundle, not a workspace package. Install it from this repository's
root with the DSH Plugin Manager:

```sh
dsh plugin --profile web add link:"$PWD/dsh-session-archiver"
```

In a running GUI session the same step is the `plugin_manager` tool with
`action: install_bundle` and `target: <absolute path to dsh-session-archiver>`;
`application: "applied"` means the profile changed. The bundle then loads on the next full
page load (`dsh web`). Nothing is published to a registry: `npm pack` in this directory
produces a local tarball that can be installed by absolute path.

```sh
npm pack    # -> dsh-session-archiver-0.4.0-alpha.1.tgz (local only; nothing is published)
```

```js
plugin_manager({ action: "install_bundle", target: "/abs/path/dsh-session-archiver-0.4.0-alpha.1.tgz" })
```

## Use

Open **Plugins**, select the **Session archive** plugin, and open its detail page. The page has:

| Control | Behaviour |
| --- | --- |
| Tabs **Active / Archived / All** | Filter the current data set by membership in `archivedSessionIds`. |
| **Include subagent sessions** | Off by default, matching the stock conversation list. On: adds delegated subagent/side sessions to the page's data set, so counts, search, age selection, and bulk actions include them. |
| **Search** | Case-insensitive substring over the session title and working directory. |
| **Older than (days)** | Age threshold, persisted in localStorage (`dsh-session-archiver:age-days`), default 30, minimum 1. |
| **Select old sessions** | Selects every unarchived conversation in the current data set whose `updatedAt` is older than the threshold, independent of the current tab or search, then resets the view to **Active** so the accepted rows are visible. Archived sessions are never selected by age. |
| Row checkboxes | Multi-select; the selection survives a tab switch and is pruned after each action. |
| **Archive selected / Restore selected** | Runs the native command once per selected id, sequentially, and reports `{succeeded, failed}`. |
| Row **Archive / Restore** | The same native commands for one row. |
| **Stop activity and archive** | Appears only after a `workspace/session-active` refusal; opens a confirmation dialog and retries with `{ stopActivity: true }`. |

Live counts show the data-set total (top-level conversations unless the subagent toggle is
on), the current filter+search match count, the archived count, and the selection count.
The list renders 100 rows at a time with **Show more**; the stock catalog can hold
thousands of sessions, so the page never mounts the whole list.
The page re-reads the snapshots continuously: rows move between tabs as the Host echoes
the registry writes, and the busy state disables every action while a batch is in flight.

## Data and actions

| Fact | Source |
| --- | --- |
| Session rows | `sessions` snapshot: `{ ids, byId, phase, projectionsBySession }`; rows carry `id`, `title?`, `displayTitle`, `cwd?`, `updatedAt` (epoch ms = `max(createdAt, lastPromptAt)`, 0 renders as "No activity"), `origin?` (delegation classification), and `parentId?`. |
| Archive membership | `workspaces` snapshot: `archivedSessionIds` (also `pinnedSessionIds`). |
| Archive | `ctx.get('uiWorkspace').archiveSession(sessionId, { stopActivity? })`. |
| Restore | `ctx.get('uiWorkspace').unarchiveSession(sessionId)`. |
| Ready gate | Actions stay disabled until `sessions.phase === 'ready'` and `workspaces.phase === 'ready'`. |

The page is one `plugins.bundle.config` cell keyed by the exact package name
`dsh-session-archiver`, so it renders only on this plugin's own detail page; the dictionary namespace is the bundle row id
`session-archiver`. The wire contract is frozen in [CONTRACT.md](CONTRACT.md).

## Failure behaviour

- A refused archive is never silent: the row's localized error copy appears, the accepted
  ids leave the selection, and the refused ids stay selectable.
- A `workspace/session-active` refusal additionally shows the stop-activity retry;
  confirming it passes `{ stopActivity: true }`, cancelling makes no further Host call.
- An unexpected transport/business failure shows generic localized copy (no diagnostic
  text) plus the aggregate "nothing was archived" notice.
- A missing `uiWorkspace` service is an error, not a silent success.
- Invalid age input shows a localized hint and disables **Select old sessions**; it is
  never persisted.

## Verify

```sh
DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node verify.mjs
```

The suite is hermetic: it deep-parses the bundle patch with the checkout's js-yaml, mounts
the real `client.js` in a VM with fake `window.__ModuleLoader__`, fake `sessions` /
`workspaces` snapshots, and fake native archive commands, and asserts the page's whole
behaviour, the i18n dictionaries, the manifest, and the host/client identity pair.

## Limitations

- The page cannot observe a refusal reason beyond the error code; it distinguishes
  `workspace/session-active` from everything else. `workspace/sessions-active` belongs to
  the Workspace-wide command, which this page does not call.
- Age-based selection is evaluated in the browser against `updatedAt`; clock skew between
  browser and Host is not corrected.
- Restoring does not undo stopped activity, by design of the native flag.
- Delegation classification depends on the client `SessionSummary.origin` field. This DSH
  checkout projects it (`packages/api/session-controller/src/client/sessions/service.ts`),
  so no Host data is added; an older client that omitted it would leave the toggle empty.
