# deepseek-harness-plugins

English | [中文](README.zh.md)

Eight standalone DeepSeek Harness (DSH) plugin bundles.
Each one installs into a DSH host as a profile bundle, carries its own English and Simplified Chinese
README, and ships a hermetic verification suite that runs without a live Host.

| Bundle | What it does | Where it appears | Documentation |
| --- | --- | --- | --- |
| `dsh-backend-restart` | Adds a **Restart backend** action: asks the Host to replace itself over the `/backend-restart` RPC channel, then reloads the page once the successor answers. | Plugins → **DSH backend restart** detail page (keyed `plugins.bundle.config` cell) | [English](dsh-backend-restart/README.md) · [中文](dsh-backend-restart/README.zh.md) |
| `dsh-compaction-tuner` | One page that owns the full nineteen-key `compaction-basic` policy and applies the tune in memory to every mounted agent preset in the active profile. | Plugins → **Compaction tuner** detail page (keyed `plugins.bundle.config` cell) | [English](dsh-compaction-tuner/README.md) · [中文](dsh-compaction-tuner/README.zh.md) |
| `dsh-global-tps` | Adds a compact sidebar-foot block with global output, uncached-input, and cached-input token rates over 3 s, 10 s, 1 min, 10 min, 1 h, 8 h, 1 day, 7 days, 30 days, and 1 year, shaped live from the model stream, corrected to exact provider usage, and persisted per profile so the long windows survive a restart, plus a page setting for its footer placement (own row above the footer, default on and always registered first; footer order, inline only, default -10). | Sidebar footer, above Settings (wide block; 36 px rail chip; click-open matrix card; placement tunable on its detail page) | [English](dsh-global-tps/README.md) · [中文](dsh-global-tps/README.zh.md) |
| `dsh-lead-agent-only-leads` | Adds the **Lead agent only leads** preset — a Team Lead that delegates every job and never waits on a teammate — plus the host plugin that enforces the tool restrictions. | Session preset picker for the preset; Plugins → **Lead agent only leads** detail page for the tool toggles | [English](dsh-lead-agent-only-leads/README.md) · [中文](dsh-lead-agent-only-leads/README.zh.md) |
| `dsh-llm-api-call-tuning` | One page on its own plugin detail page that tunes the model-request retry policy of every active provider route — retry mode, max retries, backoff delays, jitter, and retryable failure codes — plus the per-route provider timeouts (stream idle, SDK request, Files API) and the two process-wide HTTP fetch timeouts shared by every provider, web search, and HTTP MCP server. | Plugins → **LLM API call tuning** detail page (keyed `plugins.bundle.config` cell) | [English](dsh-llm-api-call-tuning/README.md) · [中文](dsh-llm-api-call-tuning/README.zh.md) |
| `dsh-session-archiver` | Adds a Web-GUI **Session archive** page over DSH's native archive flag: multi-select and bulk archive, age-based selection (30-day default), search, and restore. | Plugins → **Session archive** detail page (keyed `plugins.bundle.config` cell) | [English](dsh-session-archiver/README.md) · [中文](dsh-session-archiver/README.zh.md) |
| `dsh-subagent-on-right-sidebar` | Adds a session-scoped right-Sidebar **Sub-agent progress** tab that recursively lists the current Session's sub-agents with each row led by the agent name and task description, live running state, elapsed time, and token usage, and shows the agent name first in sub-agent chat tab titles; the page also opens or surfaces itself when the main agent launches a direct sub-agent in the on-screen main Session (authoritative-baseline-first: cached or hydrated historical catalogs and launches before the first authoritative projections read do not open it; background Sessions and nested/teammate launches are ignored), plus a **default-off, Web-UI-wide sub-agent chat lock**: while **Allow sub-agent chat** is off, this Web UI disables the native composer (chatbox) in every sub-agent chat window (main view, right-Sidebar child chats, agent-team Sessions) through DSH's native composer-block registry, leaving the native InputBar, its dock, its footer, and message history mounted; message history is not hidden and, when the sub-agent chat view is available, progress rows still open child conversations as tabs in the existing right-Sidebar pane. The model picker, Stop, and possibly queue/steer controls remain; approvals/questions and Esc-Esc stop still work, and one-shot/unknown children keep DSH's read-only composer. Turning the setting on clears the blocks live. UI-level only, not Host/API enforcement. | Right Sidebar guide → **Sub-agent progress** tab (also auto-opens on a direct main-agent sub-agent launch after the authoritative baseline); Plugins → **Sub-agent progress and chat** detail page → **Sub-agent chat** setting | [English](dsh-subagent-on-right-sidebar/README.md) · [中文](dsh-subagent-on-right-sidebar/README.zh.md) |
| `dsh-use-repo-tmp` | Prompt-only guidance that sends scratch files to `<workspace>/tmp` instead of `/tmp`, as one static system-prompt section plus a runtime-context line. | No UI | [English](dsh-use-repo-tmp/README.md) · [中文](dsh-use-repo-tmp/README.zh.md) |

## Requirements

- **DSH `^0.4.1-alpha.1`** — declared as `engines.dsh` in every manifest, so a DSH host outside that range
  refuses the install.
- These packages declare no separate Node.js version. Their verification scripts are plain ESM and run
  with the `node` binary you already use for DSH.

## Installation

A bundle is an npm package whose `package.json` declares `dsh.bundle.patch`; installing it adds that patch
layer to the active DSH profile. Three routes work today. Only the path/`link:` route is registry-free: a
tarball or Git install of `dsh-lead-agent-only-leads` also resolves its one declared dependency,
`@deepseek-ai/schemastery@3.20.1`, from the registry, so that route needs a reachable registry, or that
dependency already present on the host.

### From a local checkout (absolute path)

From this repository's root, with the installed DSH CLI on `PATH`:

```sh
dsh plugin --profile web add link:"$PWD/dsh-backend-restart"
```

From a DSH source checkout instead, run its own script with an absolute bundle path:
`pnpm dsh plugin --profile web add link:/abs/path/to/deepseek-harness-plugins/dsh-backend-restart`.

Or from a running GUI session, with the `plugin_manager` tool:

```js
plugin_manager({ action: "install_bundle", target: "/abs/path/to/deepseek-harness-plugins/dsh-backend-restart" })
```

The installer links the package into the profile and records the bundle row; the plugin loads on the next
full page load.

### From a tarball

`npm pack` inside a bundle directory produces a local tarball that installs by absolute path (or by an
`https:` URL):

```sh
cd dsh-backend-restart
npm pack    # -> dsh-backend-restart-0.4.1-alpha.1.tgz
```

```js
plugin_manager({ action: "install_bundle", target: "/abs/path/dsh-backend-restart-0.4.1-alpha.1.tgz" })
```

### From Git (subdirectory selector)

There is no root `package.json`, so a bare `github:jinluchang/deepseek-harness-plugins` install cannot
resolve a package. Address one bundle with a `path:` selector instead:

```js
plugin_manager({ action: "install_bundle", target: "git+https://github.com/jinluchang/deepseek-harness-plugins.git#<commit>&path:/dsh-backend-restart" })
```

Pin a commit for `<commit>`; the same spec form works for the other seven bundles with their own
`path:/dsh-<name>`.

## Nothing is published to npm

These bundles are **not published**: no version of these packages exists on npm. Their manifests set
`"private": false` and carry publish metadata, so a release is possible later, but nothing has been
published to any registry.

## Notes

- `dsh-compaction-tuner` applies explicit overrides in memory to every mounted agent preset and removes
  a managed key from the child when its tuner field is blank; it writes no preset row, so uninstalling
  it restores each preset's declared values on the next boot. Known obsolete keys (`retainAs`,
  `quotePosition`, `compactionRetries`) are cleaned from discovered tuned children (including repaired
  FAILED children) and the saved tuner row. See *Install behaviour change* in its
  [README](dsh-compaction-tuner/README.md).
- The preset added by `dsh-lead-agent-only-leads` is identified from the preset a session currently runs,
  not from its creation header: a session switched or resumed under **Lead agent only leads** is
  constrained without a restart. Installing the bundle itself still needs one Host restart to load its
  patch.
- `dsh-subagent-on-right-sidebar` locks sub-agent chat in the Web UI by default. While off, the native
  composer (chatbox) in each sub-agent chat window is blocked through DSH's native composer-block
  registry; the native InputBar, its dock, its footer, and message history stay mounted. The model
  picker, Stop, and possibly queue/steer controls remain, approvals/questions still appear, and when the
  sub-agent chat view is available progress rows still open child conversations as tabs in the existing
  right-Sidebar pane (no new pane). One-shot/unknown children keep DSH's read-only composer. The
  **Allow sub-agent chat** switch on its plugin detail page clears and restores the blocks live.
  This is a UI-level lock only, not Host/API enforcement; see its
  [README](dsh-subagent-on-right-sidebar/README.md).

## Verification

Each bundle ships a self-contained `verify.mjs`; no network, no server, and no live Host. Set
`DSH_HARNESS_CHECKOUT` to a DSH source checkout — it is required for a green run: the compaction tuner
fails loudly without it (it resolves schemastery and the built vendor Cordis/Loader libraries through
it), and the other suites resolve the checkout's libraries through it.

```sh
export DSH_HARNESS_CHECKOUT=/path/to/deepseek-harness

node dsh-backend-restart/verify.mjs            # 18 checks passed
node dsh-compaction-tuner/verify.mjs           # 99 passed, 0 failed, 0 skipped (99 checks)
node dsh-global-tps/verify.mjs                 # 64 checks passed
node dsh-lead-agent-only-leads/verify.mjs      # 86/86 checks passed
node dsh-llm-api-call-tuning/verify.mjs        # 170 passed, 0 failed, 0 skipped (170 checks)
node dsh-session-archiver/verify.mjs           # 55 checks passed
node dsh-subagent-on-right-sidebar/verify.mjs  # 71 checks passed
node dsh-use-repo-tmp/verify.mjs               # 14 checks passed
```

## Repository layout

```text
.
├── LICENSE                     GPL-3.0-or-later
├── THIRD-PARTY-NOTICES.md      upstream MIT text + provenance
├── dsh-backend-restart/           README.md README.zh.md CONTRACT.md LICENSE verify.mjs package.json …
├── dsh-compaction-tuner/          README.md README.zh.md CONTRACT.md LICENSE verify.mjs package.json …
├── dsh-global-tps/                README.md README.zh.md CONTRACT.md LICENSE verify.mjs package.json …
├── dsh-lead-agent-only-leads/     README.md README.zh.md CONTRACT.md LICENSE verify.mjs package.json …
├── dsh-llm-api-call-tuning/       README.md README.zh.md CONTRACT.md LICENSE verify.mjs package.json …
├── dsh-session-archiver/          README.md README.zh.md CONTRACT.md LICENSE verify.mjs package.json …
├── dsh-subagent-on-right-sidebar/ README.md README.zh.md CONTRACT.md LICENSE verify.mjs package.json …
└── dsh-use-repo-tmp/              README.md README.zh.md CONTRACT.md LICENSE verify.mjs package.json …
```

## License

This repository is licensed under **GPL-3.0-or-later**; the canonical GNU GPL v3 text is in
[LICENSE](LICENSE).

Copyright (c) 2026 Luchang Jin.

[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) records the MIT-licensed DeepSeek Harness plan-mode
prompt text embedded unchanged in `dsh-lead-agent-only-leads/cordis.patch.yml`; that text stays under the
MIT License, and the notice carries its provenance and hashes.
