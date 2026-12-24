# `dsh-global-tps`

English | [中文](README.zh.md)

A DSH **Web-GUI** plugin that adds one compact block at the sidebar foot showing global
token throughput across **every running Session in the Host process**, including
delegated subagent child Sessions.

```text
             Output Uncached input Cached input
     3 s         12              3            1
    10 s         12              3            1
   1 min       34.5           12.0          4.0
  10 min        210             64           21
     1 h       1200            320          105
     8 h       3000            700          210
   1 day       4800            160           80
 7 days      12000            400          200
 30 days      18000            500          250
   1 year      24000            700          300
```

The block is read-only and the plugin owns no agent tool and no slash command. Its
settings — where the block sits in the sidebar footer and which periods it displays —
live on the plugin's own **Plugins** detail page. The wire format shared by the two
halves is frozen in [CONTRACT.md](CONTRACT.md).

This bundle is Web-GUI only. It registers one `sidebar.footer.action` entry, one
anonymous read-only JSON route, and two locale dictionaries. Turning the bundle off
removes the block and the route; nothing else changes.

## Where it appears

At the sidebar foot, above the Settings row, in the `sidebar.footer.action` list
(`global-tps`, default order `-10`). The shipped sidebar and Settings action are
untouched.

- **Wide sidebar:** a block carrying the three-by-ten matrix — three metric columns
  (output, uncached input, and cached input tokens per second) by ten period rows
  (3 s, 10 s, 1 min, 10 min, 1 h, 8 h, 1 day, 7 days, 30 days, and 1 year). Rows for
  periods switched off on the plugin page are omitted. The block measures its own
  width, not the viewport: at 210 px and wider it draws the full matrix with full
  column labels, wrapping when a column is narrow; between 130 and 209 px it keeps the
  header and all visible period rows, switching the column labels to `out` / `in` /
  `cache` and the long period labels to `1d` / `7d` / `30d` / `1y`; below 130 px it
  collapses to one line, `⚡ {tps} tok/s · {sessions} sessions`, using the output rate
  of the first visible period (3 s by default) and the live Session count. With every
  period hidden the block renders nothing.
- **Rail:** while the sidebar is collapsed to its 56 px rail, the same entry becomes a
  36 px chip showing `⚡`.
- **Card:** clicking the block or the chip opens a fixed-position card with the full
  matrix of visible periods, the title, and the visible windows' second legend
  (`3 / 10 / 60 / 600 / 3600 / 28800 / 86400 / 604800 / 2592000 / 31536000 s` by
  default). Focus moves into the card when it opens; `Escape` or the visible **×**
  button closes it and returns focus to the trigger; a click outside or collapsing
  the sidebar also closes it.

By default the block takes its own full-width line at the top of the footer action
area, which makes the shared footer row wrap it above other plugins' cards (for
example the cost meter, whose first row is Balance). Turn **Own row above the footer**
off to drop the forced own row: the block then registers at its configured **Footer
order** in the shared row (lower values come first), though that row may still wrap
following entries — the cost meter's own stack included — onto a later line. With
**Own row** on, the block always registers first at a fixed order and **Footer order**
is ignored.

The block renders nothing until the first snapshot arrives, and it keeps the last
reading while the sidebar collapses or the Host restarts transiently.

## Settings

The bundle's own page (Plugins → **Global token speed**) carries a **Sidebar placement**
section with two controls and a **Displayed periods** section with ten switches, saved
together by one **Save** action and stored in this bundle's row config:

- **Own row above the footer** — boolean, **default on**. On: the block is a
  full-width first line of the footer action area, so the shared foot row wraps and
  the block sits above the cost meter's card (whose first row is Balance). The
  registration uses a fixed first slot order (`-9999`), so the configured footer
  order cannot move it below another entry. Off: the previous behavior with no
  forced own row; the shared row may still wrap later entries onto a following line.
- **Footer order** — integer, **default `-10`**, range `-9999`…`9999`, step 1. This is
  the slot order used only while **Own row** is off: lower values come first, the cost
  meter registers `0`, and `-10` already precedes it. While **Own row** is on, the
  order input is disabled (above mode always registers first) and its stored value is
  kept for when the block goes inline; **Save** still writes both fields. Slot order
  alone cannot split another plugin's card, which is why the own-row control is
  separate.

**Displayed periods** — ten switches, **all default on**, one each for 3 s, 10 s, 1 min,
10 min, 1 h, 8 h, 1 day, 7 days, 30 days, and 1 year. They control only what this
browser draws: the Host always computes, stores, and serves every one of the ten
periods, so switching a row off hides it without changing any measurement or
persisted history. A row switched back on reappears with the next snapshot. The
one-line compact summary uses the first visible period (3 s while it is on), and with
every period switched off the footer block renders nothing. Turning a switch off and
saving repaints the block live without re-registering the footer entry, so an open
card stays open.

All twelve values are `volatile` on the Host, so a save is applied live: the Host commits
the new values into the running row, the browser's synced config notifies, and the
plugin disposes and re-registers its footer entry with the effective order (`-9999`
above, the rounded **Footer order** inline). No Host restart is needed. The trade-off
is that re-registering remounts the block, so an **open card closes** when a placement
change is applied; the reading and the 3 s poll survive because both live at
module scope. A display-period change does not re-register the footer entry, so it
keeps the card open. A browser Peer that connects before the config arrives sees the
defaults until the config lands.

## How it works

- The Host half wraps the process-wide `llm/stream` waterfall, so it observes every
  model call of every in-process Session, subagent children included. Output is shaped
  live from `text-delta`, `reasoning-delta`, and `tool-call-delta` argument characters
  (`chars / 4`), then rescaled at settlement to the exact provider-reported
  `TokenUsage.outputTokens`, so the curve moves smoothly while its total stays exact.
- `inputTokens` (already the uncached prompt count) and `cacheReadTokens` are
  request-side lumps reported only at settlement; they are booked at the moment the
  request was **dispatched**, which is when those prompt tokens were consumed.
  `cacheWriteTokens` is not reported.
- Five in-memory rings at increasing resolutions hold the buckets; each serves the two
  periods nearest its span, so the ten periods fit in about 85 KiB (three Float64
  arrays of 24 bytes per slot in total) rather than growing a single fine-grained
  ring:

  | Ring | Slots | Span | Periods | Memory |
  | --- | --- | --- | --- | --- |
  | fine | 80 × 125 ms | 10 s | `s3`, `s10` | 1,920 B |
  | second | 600 × 1 s | 10 min | `m1`, `m10` | 14,400 B |
  | minute | 480 × 1 min | 8 h | `h1`, `h8` | 11,520 B |
  | tenMinute | 1008 × 10 min | 7 days | `d1`, `d7` | 24,192 B |
  | sixHour | 1460 × 6 h | 365 days | `d30`, `y1` | 35,040 B |

  A single backward pass over a ring captures both of its periods (`sumTrailing` marks:
  24/80 fine slots, 60/600 second slots, 60/480 minute slots, 144/1008 ten-minute
  slots, 120/1460 six-hour slots). Every window includes the current partial bucket.
  A rate divides by `min(window, uptime)`, so a freshly loaded module reports the whole
  history it has observed rather than zero. With persistence, "uptime" is the
  observation age measured from the earliest persisted start, so downtime inside a
  window counts as zero rate. One year is 365 days.
- A read-only JSON snapshot is served on the loopback Web listener at
  `GET /dsh-global-tps/state.json` with `auth: 'anonymous'`:

  ```json
  {
    "output": { "s3": 33.33, "s10": 10, "m1": 1.67, "m10": 0.33, "h1": 0.06, "h8": 0.03, "d1": 0.03, "d7": 0.03, "d30": 0.03, "y1": 0.03 },
    "input": { "s3": 0, "s10": 0, "m1": 1.25, "m10": 1.25, "h1": 1.25, "h8": 1.25, "d1": 0.02, "d7": 0.02, "d30": 0.02, "y1": 0.02 },
    "cacheRead": { "s3": 0, "s10": 0, "m1": 0.5, "m10": 0.5, "h1": 0.5, "h8": 0.5, "d1": 0.01, "d7": 0.01, "d30": 0.01, "y1": 0.01 },
    "inflight": 1,
    "sessions": 2,
    "updatedAt": 1760000000000,
    "coverage": {
      "usageStreams": 12, "abortedWithoutUsage": 1, "uptimeMs": 600000,
      "observationStartedAt": 1760000000000, "restoredFromDisk": true,
      "savedAt": 1760000060000, "persistence": "ok"
    }
  }
  ```

  `GET` and `HEAD` answer `200` with `cache-control: no-store`; every other method
  answers `405` with `Allow: GET, HEAD`. All rates are tokens per second rounded to two
  decimals; the three series are disjoint provider buckets; `sessions` is a count, not
  a list; `coverage.usageStreams` counts streams that settled with provider usage,
  `coverage.abortedWithoutUsage` those that ended without it, and `coverage.uptimeMs`
  is the observation age used by the denominators — time since the earlier of this
  process's start and the persisted start, not the Host process's own age.
  `coverage.observationStartedAt` carries that start instant, `restoredFromDisk` says
  whether the rings were seeded from the rate file, `savedAt` is the last successful
  save (or the restored file's stamp), and `persistence` is `ok`, `unavailable`, or
  `error` with an optional `persistenceError` message.
- The Client half reads the route immediately and then polls it once every 3 s
  (3,000 ms) through one module-level store, aborts any still-pending request before
  starting the next, skips while `document.hidden`, and keeps the last reading through
  failures. The store is module-level so collapsing the sidebar (which unmounts the
  wide content) does not reset the reading.
- All five rings persist, so all ten periods (`s3` through `y1`) survive a restart
  within their ring span. The rate file lives in the active profile's data directory at
  `<profile dir>/data/dsh-global-tps/rates.json.gz` (created `0700`, file `0600`); a
  sparse gzip-compressed JSON document holds only non-zero buckets:

  ```json
  {
    "v": 2,
    "savedAt": 1760000060000,
    "observationStartedAt": 1760000000000,
    "rings": {
      "fine": [[14080000000, 10, 7, 3]],
      "seconds": [[1760000000, 10, 7, 3]],
      "minutes": [[29333333, 10, 7, 3]],
      "tenMinutes": [[2933333, 10, 7, 3]],
      "sixHours": [[81481, 10, 7, 3]]
    }
  }
  ```

  It is atomic (`rates.json.gz.tmp` then rename) and keeps the previous good file as
  `rates.json.gz.bak` for one-generation recovery; the loader tries the main file, then
  the backup, then starts empty, and never fails the boot. Saves happen at most every
  60 s and only when a persisted bucket changed, plus one synchronous save on dispose,
  so a crash loses at most about a minute of history. Entries are pruned to each
  ring's retention on load and save (at most 3,628 non-zero buckets in all five rings
  combined); future slots from clock skew are dropped. A v1 file (the old 1 s/1 min
  format) is still accepted on load and its buckets are mapped onto the new rings;
  every save writes v2. Only token counts are stored — no message content, no Session
  ids, no prompts. The file is typically tens of kilobytes and stays under about 1 MB
  including the backup because the retention bounds it. Set
  `DSH_GLOBAL_TPS_DATA_DIR` to override the directory (used by the offline suite);
  with no resolved directory or an unwritable one, the plugin keeps running in memory
  and reports it in `coverage.persistence`. Resetting the history is just deleting
  that file while the Host is stopped.

## Caveats

- **Input and cache rates are lumpy per request.** Providers report prompt-side usage
  only when a request settles, so a large prompt moves `input`/`cacheRead` in one step
  at dispatch time rather than smoothly.
- **Cache reporting is provider-dependent.** A route that does not report
  `cacheReadTokens` contributes nothing to the cached series; the figures are only as
  good as the provider's usage accounting.
- **Aborted streams lose usage.** A stream that ends or is abandoned without a usage
  chunk keeps its shaped output estimate but contributes no exact input/cache figure.
  The `coverage.abortedWithoutUsage` counter exposes how often that happened;
  `usageStreams` counts the settled ones.
- **External subagent backends are not counted.** claude-code, codex, and ACP run
  outside the Host model stream, so their tokens never reach `llm/stream`.
- **The figures are global, not per Session.** Every in-process Session writes into the
  same rings; the snapshot has no per-Session breakdown.
- **Footer order is inline-only.** With **Own row** on, the entry registers at the
  fixed first order (`-9999`); the stored footer order is kept and its control is
  disabled until the own row is turned off.
- **Each longer period is quantized at its ring's resolution.** The rows move in
  125 ms (`s3`/`s10`), 1 s (`m1`/`m10`), 1 min (`h1`/`h8`), 10 min (`d1`/`d7`), or 6 h
  (`d30`/`y1`) steps, always including the current partial bucket. All rings persist
  across restarts, but a period reads "since start" until enough observation
  accumulates — `1 day` needs a day of observed uptime, `7 days` a week, `30 days` a
  month, and `1 year` a full year before it is a true trailing window (downtime counts
  toward the denominator, as zero rate).
- The route is anonymous but read-only and carries no message content. The Web listener
  binds to loopback by default; exposing the profile beyond loopback makes the snapshot
  readable by any admitted client.
- There is no CLI or headless display and no per-Session configuration; the only
  settings are this bundle's sidebar placement and its display-only period toggles.

## Install

The plugin is a profile bundle, not a workspace package. Install it from this repository's
root with the DSH Plugin Manager, which links the directory into the active profile and
records the bundle row:

```sh
dsh plugin --profile web add link:"$PWD/dsh-global-tps"
```

In a running GUI session the same step is the `plugin_manager` tool with
`action: install_bundle` and `target: <absolute path to dsh-global-tps>`;
`application: "applied"` means the profile changed. The CLI/install step only
registers the bundle in the profile: on the Web **Plugins** page the bundle still needs
its extra **Enable now** action before its row is switched on. The Host half registers
a route and observes `llm/stream`, so a **Host restart** is needed to load it;
hard-refresh the browser (Cmd/Ctrl+Shift+R) afterwards so the page picks up the new
Client module.

Beyond a local checkout, the bundle is distributable without a registry: `npm pack` in
this directory produces a local tarball that installs by absolute path (or an `https:`
URL). Nothing here is published to an npm registry.

```sh
npm pack    # -> dsh-global-tps-0.5.0-rc.4.tgz (local only; nothing is published)
```

```js
plugin_manager({ action: "install_bundle", target: "/abs/path/dsh-global-tps-0.5.0-rc.4.tgz" })
```

## Verify

```sh
DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness node dsh-global-tps/verify.mjs
```

The suite is hermetic: it parses the manifest and the bundle patch (with the checkout's
js-yaml, skipped loudly when unavailable), mounts the real `index.js` `apply()` against
a fake Host context and controlled clock (fake Session store, waterfall, and Web
server), and mounts the real `client.js` in a VM with a fake `window.__ModuleLoader__`,
React (including `useSyncExternalStore` and effects), fetch, timers, and `document`. It
drives the waterfall with fake chunks to assert the output curve, the exact usage
rescale, dispatch-time input/cache booking, all ten periods across the five rings
(including the ring-span denominators, the partial-bucket behavior, and the
past-seven-days dispatch fallback), uptime denominators, window aging,
inflight/live-Session counts, abandonment coverage, the real schemastery
`Config` with the ten volatile display fields, and the guarded settings policy; then
it asserts the sidebar registration, the placement/display cells'
render/save/reset/read-only states, the live dispose-and-re-inject path for placement,
the display-toggle path that repaints without re-registering, dictionaries, style pins,
and a render smoke test (3×10 matrix, rail chip, click-open card, Escape and outside
close). Persistence checks save, restore, corrupt, prune, migrate v1, and restart
against a throwaway directory under the repository's `tmp/`, which is removed
afterwards; nothing outside it is written. It never starts a Host.
`DSH_HARNESS_CHECKOUT` is optional: without it the patch and `Config` checks skip
loudly and every other check still runs.

## Files

| File | Role |
| --- | --- |
| `index.js` | Host half: the `llm/stream` observer, the token-rate rings, the JSON route. |
| `client.js` | Browser half: the sidebar block/chip, the placement settings cell, the shared poll store, the matrix card. |
| `locale/en.json`, `locale/zh.json` | Plugin metadata and the forty-four UI dictionary keys. |
| `icon.svg` | Plugin artwork, declared as the manifest `icon`. |
| `cordis.patch.yml` | Bundle patch that inserts the `global-tps` Host row. |
| `verify.mjs` | Hermetic self-check for both halves, the manifest, and the patch. |

## Limitations

- Display toggles are browser-side only and are stored in the row config; they do not
  change the Host's computation or persistence.
- Rates are per second, not per request or per Session.
- A provider that reports no cached-token count leaves `cacheRead` at zero.
- `input` and `cacheRead` rely on the provider reporting usage at all; when it does not,
  only the shaped output estimate survives.
- The card is a fixed-position popover, not a modal: focus moves into it when it opens
  and back to the trigger when it closes, but it does not trap focus and is not rendered
  through a portal.

## License

The bundles in this repository are licensed under **GPL-3.0-or-later**. The canonical GNU
GPL v3 text ships with the package as [LICENSE](LICENSE); the "or later" grant lives in
the `license` field of `package.json` and in this notice, not in the unchanged license
text.

Copyright (c) 2026 Luchang Jin.

Nothing here is published to an npm registry: installing a bundle means a local
checkout, a local `npm pack` tarball, or a Git URL pointing at this repository.
