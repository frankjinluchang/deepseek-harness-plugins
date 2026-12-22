/**
 * Client half of dsh-subagent-on-right-sidebar: a session-scoped
 * "Sub-agent progress" page in the right Sidebar, a default-off Web-UI-wide
 * sub-agent chat lock, and the lock's settings cell.
 *
 * WHY a tab and not a host store
 * Every fact the page shows is already in the Client's existing `sessions`
 * snapshot: `projectionsBySession[parent].values.subagentCatalog` names each
 * direct child (and their own catalogs recurse), `subagentTiming` carries the
 * durable active/settled turn duration, and `projectionValues.tokenUsage`
 * carries the child's token buckets. Live running state comes from the
 * `useSessionStatus` root hook, with the Session-list row as fallback. The
 * bundle owns no route, file, migration, or polling loop.
 *
 * WHAT it shows
 * Every reachable local descendant of the current Session, recursively, plus
 * external sub-agents as read-only rows. Active rows come first, then finished
 * rows, then inactive/external rows; each row shows its state, elapsed time,
 * and token total. A completed sub-agent stays visible so the list remains
 * useful after it stops. Rows are derived from the snapshots without mutating
 * them.
 *
 * CHAT LOCK AND OPEN ACTION
 * `apply(ctx, config)` receives the row's shared volatile Config as
 * `config.allowSubagentChat`, a live `SyncedConfigRef<boolean | undefined>`;
 * undefined means the default false. While it is not true, the plugin uses
 * `ctx.conversation.blocks` to make the native composer inert for every
 * sub-agent Session (main view, right-Sidebar `subagentchat` tab, or agent-team
 * Session) without taking over any conversation slot. The native InputBar,
 * its dock, its footer, and message history stay mounted; the block reason is
 * the native disabled-composer placeholder. Sessions come from
 * `ctx.sessions.list.byId`, identified by `origin === 'subagent'` or a non-null
 * `projectionValues.subagent`; main-agent and side Sessions are untouched. The
 * plugin only clears blocks it set itself, so foreign composer blocks survive
 * chat-on, Session removal, and unload. The native model picker, Stop, and
 * possibly queue/steer controls remain usable, and one-shot/unknown children
 * keep DSH's shipped read-only composer. This is a UI-level lock only: the
 * Host, other clients, and the API are untouched, and model/tool delegation is
 * unchanged.
 *
 * All row-open behavior stays isolated behind `createChatPolicy`: the row
 * renderer asks `canOpen(address)` and calls `open(address)`; it never builds
 * the address or touches the sidebars itself. Opening is independent of the
 * chat setting: the policy opens the shipped `subagentchat` resource
 * (`dsh-resource://subagentchat/session/...`) through the injected right-Sidebar
 * service with `{ kind: 'subagentchat', preferNewPane: false }`, whenever that
 * tab type is registered. That adds a tab in the existing right-Sidebar pane
 * (or focuses an already-open child tab), never a new pane; rows render
 * read-only only when the shipped type is unavailable or the address is local
 * to no Session.
 *
 * SETTINGS CELL
 * The keyed `plugins.bundle.config` cell (form namespace = row id
 * `subagent-on-right-sidebar`) writes `allowSubagentChat` through
 * `form.set(...)`. The volatile row Config then updates the browser's synced
 * config reference live, with no reload or remount.
 *
 * @module dsh-subagent-on-right-sidebar/client
 */
window.__ModuleLoader__.load({
  id: 'dsh-subagent-on-right-sidebar',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React;

    /** Dictionary namespace: the bundle row id. */
    const NS = 'subagent-on-right-sidebar';
    /**
     * The npm package name is also the loader entry id and this tab type's
     * definition id, which is the key for both keyed right-Sidebar slots.
     */
    const MODULE_ID = 'dsh-subagent-on-right-sidebar';
    /** Unique tab kind; deliberately package-prefixed so no shipped kind collides. */
    const TAB_KIND = 'dsh-subagent-on-right-sidebar';
    /** Shipped ui-subagent resource kind and address; this bundle opens it, never registers it. */
    const CHAT_KIND = 'subagentchat';
    const CHAT_ADDRESS_PREFIX = 'dsh-resource://subagentchat/session/';

    /** English dictionary; locale/en.json carries the same keys. */
    const en = {
      'tab.title': 'Sub-agent progress',
      'guide.title': 'Sub-agent progress',
      'guide.description': "Show each sub-agent's live progress for this Session in the right sidebar.",
      'panel.aria': 'Sub-agent progress',
      'summary': '{active} active · {total} total',
      'group.active': 'Active',
      'group.finished': 'Finished',
      'group.idle': 'Inactive',
      'state.running': 'Running',
      'state.done': 'Done',
      'state.idle': 'Idle',
      'state.external': 'External',
      'mode.one-shot': 'One-shot',
      'mode.continuable': 'Continuable',
      'mode.unknown': 'Unknown',
      'mode.external': 'External',
      'row.open': 'Open {label} in the right sidebar: {details}',
      'row.tokens': '{n} tokens',
      'empty': 'No sub-agents in this Session.',
      'loading': 'Loading sub-agents…',
      'chat.disabled.notice': "Sub-agent chat is off in this Web UI. When the sub-agent chat view is available, you can open a local row to read the child conversation in the right sidebar; enable chat in this plugin's settings to send messages.",
      'composer.blocked.reason': 'Sub-agent chat is off in this Web UI.',
      'config.heading': 'Sub-agent chat',
      'config.description': 'Control whether this Web UI allows messaging sub-agents. This is a UI-level lock only: when off, it disables the native composer in every sub-agent chat window in this Web UI (main view, right-sidebar child chats, and agent-team Sessions), keeping the native footer mounted wherever the native composer is used; it does not hide message history and does not block the Host, other clients, or the API. The model picker remains interactive, Stop remains usable while running, and queue/steer controls above the card may remain; one-shot/unknown child chats still use the shipped read-only composer. It does not change model or tool delegation.',
      'config.allow.label': 'Allow sub-agent chat',
      'config.allow.description': 'On: sub-agent Sessions keep their normal composer. Off: this Web UI blocks the native composer in every sub-agent chat window with a localized reason; wherever the native composer is shown, message history and the native footer remain. When the sub-agent chat view is available, progress rows open child conversations as a tab in the existing right-sidebar pane, not a new pane. The model picker remains interactive, Stop remains usable while running, and queue/steer controls above the card may remain; approvals and questions still appear, and one-shot/unknown children still use the shipped read-only composer.',
      'config.allow.default': 'Default: off',
      'status.loading': 'Loading settings…',
      'status.unavailable': "This deployment does not serve this bundle's settings, so sub-agent chat cannot be changed here.",
      'status.readOnly': "This profile's settings are read-only.",
      'status.saving': 'Saving…',
      'status.saved': 'Saved. The change applies live.',
      'status.failed': 'Could not save the setting. Sub-agent chat was not changed.',
    };

    /** Simplified Chinese dictionary; locale/zh.json carries the same keys. */
    const zh = {
      'tab.title': '子代理进度',
      'guide.title': '子代理进度',
      'guide.description': '在右侧栏显示当前会话中各子代理的实时进度。',
      'panel.aria': '子代理进度',
      'summary': '{active} 个运行中 · 共 {total} 个',
      'group.active': '运行中',
      'group.finished': '已完成',
      'group.idle': '未运行',
      'state.running': '运行中',
      'state.done': '已完成',
      'state.idle': '空闲',
      'state.external': '外部',
      'mode.one-shot': '一次性',
      'mode.continuable': '可继续',
      'mode.unknown': '未知',
      'mode.external': '外部',
      'row.open': '在右侧栏打开 {label}：{details}',
      'row.tokens': '{n} 个 Token',
      'empty': '当前会话没有子代理。',
      'loading': '正在加载子代理…',
      'chat.disabled.notice': '本 Web 界面已关闭子代理聊天。当子代理聊天视图可用时，可打开本地行以在右侧栏阅读子会话；如需发送消息，请在本插件设置中开启聊天。',
      'composer.blocked.reason': '本 Web 界面已关闭子代理聊天。',
      'config.heading': '子代理聊天',
      'config.description': '控制本 Web 界面是否允许向子代理发送消息。这只是界面层级的锁定：关闭时会禁用本 Web 界面中每个子代理聊天窗口（主视图、右侧栏子会话以及 agent-team 会话）的原生输入框，并在使用原生输入框的窗口中保留原生页脚；不会隐藏消息历史，也不会阻止宿主、其他客户端或 API。模型选择器仍可交互，运行中 Stop 仍可用，输入框上方可能仍有排队/引导控件；one-shot/unknown 子会话仍使用自带的只读输入框。不会改变模型或工具的委派行为。',
      'config.allow.label': '允许子代理聊天',
      'config.allow.description': '开启：子代理会话保留正常输入框。关闭：本 Web 界面禁用每个子代理聊天窗口的原生输入框，并显示本地化原因；在显示原生输入框的窗口中，消息历史与原生页脚保留。当子代理聊天视图可用时，进度行在右侧栏现有窗格中以标签页打开子会话，而非新建窗格。模型选择器仍可交互，运行中 Stop 仍可用，输入框上方可能仍有排队/引导控件；审批与提问仍会出现，one-shot/unknown 子会话仍使用自带的只读输入框。',
      'config.allow.default': '默认：关闭',
      'status.loading': '正在加载设置…',
      'status.unavailable': '当前部署未提供本插件包的设置，因此无法在此更改子代理聊天。',
      'status.readOnly': '当前 profile 的设置是只读的。',
      'status.saving': '正在保存…',
      'status.saved': '已保存。更改即时生效。',
      'status.failed': '无法保存该设置。子代理聊天未更改。',
    };

    /**
     * Panel and settings-cell stylesheet, rendered beside each surface so the
     * bundle injects nothing into `<head>`. Every color/radius is
     * a host design-platform token, so light and dark themes both follow the
     * host.
     */
    const STYLE_TEXT = `
.dsors-panel { box-sizing: border-box; display: flex; flex-direction: column; gap: 10px; width: 100%; min-width: 0; padding: 12px; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 20px; }
.dsors-summary { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
.dsors-empty { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.dsors-notice { margin: 0; padding: 8px 10px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm); color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.dsors-group { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dsors-group-title { margin: 0 0 2px; color: var(--dsw-alias-label-tertiary); font-size: 11px; font-weight: 500; line-height: 16px; }
.dsors-row { box-sizing: border-box; display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; min-height: 30px; padding: 4px 8px; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; text-align: left; }
button.dsors-row { cursor: pointer; }
button.dsors-row:hover { background: var(--dsw-alias-bg-layer-2); }
button.dsors-row:focus-visible { outline: none; box-shadow: inset 0 0 0 1px var(--dsw-alias-state-business-primary); }
.dsors-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-label-tertiary); }
.dsors-dot-running { background: var(--dsw-alias-state-business-primary); }
.dsors-dot-done { background: var(--dsw-alias-state-success-primary); }
.dsors-dot-idle, .dsors-dot-external { background: var(--dsw-alias-label-tertiary); }
.dsors-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsors-state { flex: none; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; }
.dsors-row-running .dsors-state { color: var(--dsw-alias-state-business-primary); font-weight: 500; }
.dsors-row-done .dsors-state { color: var(--dsw-alias-state-success-primary); }
.dsors-meta { flex: 0 1 auto; min-width: 0; max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; font-variant-numeric: tabular-nums; }
.dsors-open { flex: none; color: var(--dsw-alias-label-tertiary); font-size: 14px; line-height: 1; }
.dsors-cell { box-sizing: border-box; display: flex; flex-direction: column; gap: 10px; color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 20px; }
.dsors-cell-title { margin: 0; font-size: 14px; font-weight: 600; line-height: 20px; }
.dsors-note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dsors-field { display: flex; flex-direction: column; gap: 6px; padding: 12px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); }
.dsors-field-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.dsors-field-label { font-weight: 500; }
.dsors-description { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dsors-default { color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
.dsors-switch { box-sizing: border-box; position: relative; flex: 0 0 auto; width: 36px; height: 20px; padding: 2px; border: 0; border-radius: 999px; background: var(--dsw-alias-border-l3); cursor: pointer; }
.dsors-switch[aria-checked="true"] { background: var(--dsw-alias-brand-primary); }
.dsors-switch:disabled { cursor: default; opacity: 0.5; }
.dsors-switch:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }
.dsors-switch-thumb { display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-switch-thumb); }
.dsors-switch[aria-checked="true"] .dsors-switch-thumb { background: var(--dsw-alias-label-primary-foreground); transform: translateX(16px); }
.dsors-alert { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 1.5; }
.dsors-title-chip { color: inherit; }
`;

    /** Locale key per row state. */
    const STATE_KEYS = {
      running: 'state.running',
      done: 'state.done',
      idle: 'state.idle',
      external: 'state.external',
    };

    /** Locale key per catalog mode. */
    const MODE_KEYS = {
      'one-shot': 'mode.one-shot',
      'continuable': 'mode.continuable',
      'unknown': 'mode.unknown',
      'external': 'mode.external',
    };

    /**
     * Elapsed milliseconds of one child from its durable timing projection.
     * Running children add the open-turn time since `active.since` up to `now`;
     * settled children stop at `active.through` or use `settledMs` alone. Reads
     * the object without mutating it.
     * @param {object | undefined} timing - the child's `subagentTiming` value.
     * @param {boolean} running - whether the child is running now.
     * @param {number} now - epoch ms used for a running child.
     * @returns {number | undefined} elapsed ms, or undefined without a timing value.
     */
    function elapsedOf(timing, running, now) {
      if (timing === undefined || timing === null) return undefined;
      const settled = Number.isFinite(timing.settledMs) ? timing.settledMs : 0;
      if (timing.active === undefined || timing.active === null) return settled;
      const since = Number.isFinite(timing.active.since) ? timing.active.since : now;
      const end = running
        ? now
        : (Number.isFinite(timing.active.through) ? timing.active.through : now);
      return settled + Math.max(0, end - since);
    }

    /**
     * Format elapsed milliseconds as `m:ss` or `h:mm:ss` (language-neutral).
     * @param {number} ms - elapsed milliseconds.
     * @returns {string} the clock label.
     */
    function formatElapsed(ms) {
      const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
      const hours = Math.floor(total / 3600);
      const minutes = Math.floor((total % 3600) / 60);
      const seconds = total % 60;
      return hours > 0
        ? `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
        : `${minutes}:${String(seconds).padStart(2, '0')}`;
    }

    /**
     * Sum the four disjoint durable provider-usage buckets.
     * @param {object | undefined} usage - the child's `tokenUsage` value.
     * @returns {number | undefined} total tokens, or undefined without usage.
     */
    function tokenTotal(usage) {
      if (usage === undefined || usage === null) return undefined;
      const buckets = [usage.uncachedInputTokens, usage.outputTokens, usage.cacheReadTokens, usage.cacheWriteTokens];
      if (!buckets.some(value => Number.isFinite(value))) return undefined;
      return buckets.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0);
    }

    /**
     * Live running state: the status table first, then the Session-list row,
     * matching the shipped subagent catalog's rule.
     * @param {object | undefined} summary - the child's Session summary.
     * @param {object | undefined} status - the child's live status entry.
     * @returns {boolean} whether the child runs now.
     */
    function isRunning(summary, status) {
      return (status?.running ?? summary?.running) === true;
    }

    /**
     * Choose a row label without interpreting its text. Labels are model- or
     * user-written strings rendered as React text children, never as HTML.
     * @param {object} entry - the catalog entry.
     * @param {object | undefined} summary - the child's Session summary.
     * @returns {string} the display label.
     */
    function labelOf(entry, summary) {
      for (const candidate of [entry.label, entry.name, summary?.title, summary?.displayTitle]) {
        if (typeof candidate === 'string' && candidate.trim() !== '') return candidate;
      }
      return entry.id;
    }

    /**
     * Build the shipped subagent chat resource address for one local child.
     * External entries have no local Session and no address.
     * @param {string} parentSessionId - the immediate parent Session.
     * @param {object} entry - the catalog entry.
     * @returns {string | undefined} the resource address, or undefined for external entries.
     */
    function addressOf(parentSessionId, entry) {
      if (typeof entry.id !== 'string' || entry.id === '' || entry.mode === 'external') return undefined;
      const mode = entry.mode === 'one-shot' || entry.mode === 'continuable' ? entry.mode : 'unknown';
      return `${CHAT_ADDRESS_PREFIX}${encodeURIComponent(entry.id)}?parent=${encodeURIComponent(parentSessionId)}&mode=${mode}`;
    }

    /**
     * Read the child Session id back out of this plugin's chat resource address.
     * Used only for a best-effort pre-open block; malformed addresses decline.
     * @param {string} address - candidate chat resource address.
     * @returns {string | undefined} the decoded child Session id, or undefined.
     */
    function sessionIdOfChatAddress(address) {
      if (typeof address !== 'string' || !address.startsWith(CHAT_ADDRESS_PREFIX)) return undefined;
      const query = address.indexOf('?', CHAT_ADDRESS_PREFIX.length);
      const encoded = address.slice(CHAT_ADDRESS_PREFIX.length, query === -1 ? undefined : query);
      if (encoded === '') return undefined;
      try {
        const id = decodeURIComponent(encoded);
        return id === '' ? undefined : id;
      } catch (_malformed) {
        return undefined;
      }
    }

    /**
     * Read the live allow flag out of the row's shared Config. The Client
     * receives `SyncedConfig<{ allowSubagentChat: Volatile<boolean> }>`; an
     * absent config or absent value means the default false. A direct ref or
     * boolean is tolerated so the policy helpers can be exercised alone.
     * @param {object | boolean | undefined} config - apply's second argument.
     * @returns {object | boolean | undefined} the allow reference or value.
     */
    function allowRefOf(config) {
      if (config === true || config === false) return config;
      if (config === null || config === undefined || typeof config !== 'object') return undefined;
      const field = config.allowSubagentChat;
      if (field !== undefined) return field;
      if (typeof config.get === 'function' || typeof config.getSnapshot === 'function' || typeof config.subscribe === 'function') return config;
      return undefined;
    }

    /**
     * Turn one live allow reference (a SyncedConfigRef, a boolean, or absent)
     * into an ObservableSnapshot<boolean> source. `undefined` is the default
     * false; a missing reference still yields a stable source that never
     * notifies and can be handed to React.useSyncExternalStore.
     * @param {object | boolean | undefined} ref - the live config value.
     * @returns {{ getSnapshot: () => boolean, subscribe: (listener: () => void) => () => void }} the source.
     */
    function createBooleanSource(ref) {
      /** @returns {boolean} the effective allow value; undefined means false. */
      function getSnapshot() {
        if (ref === true) return true;
        if (ref === null || ref === undefined || typeof ref !== 'object') return false;
        if (typeof ref.get === 'function') return ref.get() === true;
        if (typeof ref.getSnapshot === 'function') return ref.getSnapshot() === true;
        return false;
      }
      /**
       * @param {() => void} listener - invalidation callback.
       * @returns {() => void} disposer.
       */
      function subscribe(listener) {
        if (ref !== null && typeof ref === 'object' && typeof ref.subscribe === 'function') {
          try {
            const off = ref.subscribe(listener);
            return typeof off === 'function' ? off : () => {};
          } catch (_unavailable) {
            return () => {};
          }
        }
        return () => {};
      }
      return { getSnapshot, subscribe };
    }

    /**
     * Isolated row-open policy. Every row-click behavior goes through this
     * object. Opening is independent of the chat setting: it depends only on a
     * local address and the shipped `subagentchat` tab type being available. The
     * policy asks the sidebar service for a tab in the existing right-Sidebar
     * pane (`preferNewPane: false`); the sidebar service focuses an already-open
     * child tab or adds a tab without splitting off a new pane.
     * @param {{ isKindAvailable?: (address: string) => boolean, openResource?: (address: string, options: object) => void, beforeOpen?: (address: string) => void }} [options]
     *   `isKindAvailable` checks the shipped chat tab type without opening
     *   anything; `openResource` is the sidebar service's open call;
     *   `beforeOpen` is an optional best-effort pre-open hook (the native
     *   composer block controller uses it to bridge the first frame); a thrown
     *   hook never prevents opening.
     * @returns {{ canOpen: (address: string) => boolean, open: (address: string) => boolean }}
     *   the policy.
     */
    function createChatPolicy(options = {}) {
      const isKindAvailable = typeof options.isKindAvailable === 'function' ? options.isKindAvailable : () => true;
      const openResource = typeof options.openResource === 'function' ? options.openResource : undefined;
      const beforeOpen = typeof options.beforeOpen === 'function' ? options.beforeOpen : undefined;
      /** @param {string} address - candidate resource address. @returns {boolean} whether a row should open. */
      function canOpen(address) {
        if (typeof address !== 'string' || address === '') return false;
        try {
          return isKindAvailable(address) === true;
        } catch (_unavailable) {
          return false;
        }
      }
      /**
       * Ask the right-Sidebar service to open the child chat as the shipped
       * `subagentchat` kind; a failed call leaves the panel open and returns false.
       * @param {string} address - resource address.
       * @returns {boolean} whether the open call was issued.
       */
      function open(address) {
        if (!canOpen(address) || openResource === undefined) return false;
        if (beforeOpen !== undefined) {
          try { beforeOpen(address); } catch (_unavailable) {}
        }
        try {
          openResource(address, { kind: CHAT_KIND, preferNewPane: false });
          return true;
        } catch (_unavailable) {
          return false;
        }
      }
      return { canOpen, open };
    }

    /**
     * Whether one Session list row identifies a sub-agent Session. The list's
     * durable `origin` and the descriptor-backed `projectionValues.subagent`
     * identity both count; side chats are explicitly excluded so they remain
     * editable. A sub-agent Session shown as the main view still counts.
     * @param {object | undefined} summary - a `SessionSummary` list row.
     * @returns {boolean} whether this plugin may block its native composer.
     */
    function isSubagentSummary(summary) {
      if (summary === null || summary === undefined || typeof summary !== 'object') return false;
      if (summary.origin === 'side') return false;
      if (summary.origin === 'subagent') return true;
      const identity = summary.projectionValues?.subagent;
      return identity !== null && identity !== undefined;
    }

    /**
     * Pre-order walk over the held subagent catalogs, stopping at external
     * leaves, `error`/`migration-required` child projections, summaries whose
     * `formatStatus` is `migration-required`, and cycles. Pure: reads snapshots
     * only.
     * @param {object} sessions - `SessionListState` snapshot.
     * @param {Map | undefined} statuses - `SessionStatusSnapshot` by Session id.
     * @param {string} rootId - the panel's bound Session.
     * @param {number} now - epoch ms for running elapsed time.
     * @returns {object[]} flat rows in pre-order.
     */
    function collectRows(sessions, statuses, rootId, now) {
      const rows = [];
      const projections = sessions?.projectionsBySession ?? {};
      const summaries = sessions?.byId ?? {};
      const visited = new Set([rootId]);
      /** @param {string} parentId - catalog owner. @param {number} depth - nesting depth. */
      const visit = (parentId, depth) => {
        const snapshot = projections[parentId];
        if (snapshot === undefined || snapshot === null) return;
        const entries = snapshot.values?.subagentCatalog;
        if (!Array.isArray(entries)) return;
        for (const entry of entries) {
          if (entry === undefined || entry === null || typeof entry.id !== 'string' || entry.id === '') continue;
          if (visited.has(entry.id)) continue;
          visited.add(entry.id);
          const summary = summaries[entry.id];
          const status = typeof statuses?.get === 'function' ? statuses.get(entry.id) : undefined;
          const external = entry.mode === 'external';
          const running = external ? false : isRunning(summary, status);
          const timing = external ? undefined : summary?.projectionValues?.subagentTiming;
          const done = external ? false : timing?.lastTurnCompleted === true;
          const elapsed = external || timing === undefined || timing === null
            ? undefined
            : elapsedOf(timing, running, now);
          const tokens = external ? undefined : tokenTotal(summary?.projectionValues?.tokenUsage);
          rows.push({
            id: entry.id,
            parentId,
            depth,
            label: labelOf(entry, summary),
            mode: typeof entry.mode === 'string' ? entry.mode : 'unknown',
            external,
            running,
            done,
            state: external ? 'external' : running ? 'running' : done ? 'done' : 'idle',
            elapsed,
            tokens,
            address: addressOf(parentId, entry),
          });
          if (external) continue;
          if (summary?.formatStatus === 'migration-required') continue;
          const childSnapshot = projections[entry.id];
          if (childSnapshot === undefined || childSnapshot === null) continue;
          if (childSnapshot.state === 'error' || childSnapshot.state === 'migration-required') continue;
          visit(entry.id, depth + 1);
        }
      };
      visit(rootId, 0);
      return rows;
    }

    /** Own 16px glyph for the right-Sidebar guide entry; follows currentColor. */
    function SidebarIcon({ size = 16, className }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.3,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        className,
        'aria-hidden': true,
      },
      h('rect', { x: 1.8, y: 2.4, width: 12.4, height: 11.2, rx: 2 }),
      h('path', { d: 'M10.2 2.4v11.2' }),
      h('path', { d: 'M4 5.4h4.3M4 8h4.3M4 10.6h2.6' }),
      h('circle', { cx: 12.5, cy: 6.2, r: 1, fill: 'currentColor', stroke: 'none' }),
      h('path', { d: 'M11.7 9.6h1.7M11.7 11.4h1.2' }));
    }

    /**
     * Render one progress row. A local child with an available chat type is a
     * button regardless of the chat setting; otherwise (external child or chat
     * type unavailable) the same row renders as plain read-only content.
     * @param {object} row - collected row.
     * @param {object} chatPolicy - row-open policy.
     * @param {Function} t - namespace translator.
     * @returns {object} a React element.
     */
    function renderRow(row, chatPolicy, t) {
      const openable = row.address !== undefined
        && chatPolicy !== undefined
        && typeof chatPolicy.canOpen === 'function'
        && chatPolicy.canOpen(row.address) === true;
      const stateLabel = t(STATE_KEYS[row.state] ?? 'state.idle');
      const elapsedLabel = row.elapsed === undefined ? undefined : formatElapsed(row.elapsed);
      const tokensLabel = row.tokens === undefined ? undefined : t('row.tokens', { n: row.tokens });
      const metaParts = [t(MODE_KEYS[row.mode] ?? 'mode.unknown')];
      if (elapsedLabel !== undefined) metaParts.push(elapsedLabel);
      if (tokensLabel !== undefined) metaParts.push(tokensLabel);
      const meta = metaParts.join(' · ');
      const detailParts = [stateLabel];
      if (elapsedLabel !== undefined) detailParts.push(elapsedLabel);
      if (tokensLabel !== undefined) detailParts.push(tokensLabel);
      const ariaDetails = detailParts.join(', ');
      const rowProps = {
        key: row.id,
        className: `dsors-row dsors-row-${row.state}`,
        'data-dsors-row': '',
        'data-dsors-id': row.id,
        'data-dsors-state': row.state,
        'data-dsors-depth': String(row.depth),
        ...(row.external ? { 'data-dsors-external': 'true' } : {}),
        ...(row.depth > 0 ? { style: { paddingLeft: `${8 + row.depth * 14}px` } } : {}),
      };
      const children = [
        h('span', { key: 'dot', className: `dsors-dot dsors-dot-${row.state}`, 'aria-hidden': true }),
        h('span', { key: 'label', className: 'dsors-label' }, row.label),
        h('span', { key: 'state', className: 'dsors-state' }, stateLabel),
        h('span', { key: 'meta', className: 'dsors-meta' }, meta),
      ];
      if (!openable) return h('div', rowProps, children);
      return h('button', {
        ...rowProps,
        type: 'button',
        'aria-label': t('row.open', { label: row.label, details: ariaDetails }),
        onClick: () => { chatPolicy.open(row.address); },
      }, children, h('span', { key: 'open', className: 'dsors-open', 'aria-hidden': true }, '›'));
    }

    /**
     * The progress page body. Standard props come from the slot framework; the
     * injected `chatPolicy` is the only action face and is not gated by the chat
     * setting; `chatSource` keeps the panel notice live without a remount.
     * @param {object} props - composed `sidebar.right.pane.tab` props.
     * @returns {object} the page element tree.
     */
    function SubagentPanel({ useSessions, useSessionStatus, sessionId, chatPolicy, chatSource, t }) {
      const sessions = useSessions(state => state);
      const statuses = useSessionStatus(state => state);
      const [now, setNow] = useState(() => Date.now());
      const chatEnabled = useSyncExternalStore(chatSource.subscribe, chatSource.getSnapshot);
      const rows = collectRows(sessions, statuses, sessionId, now);
      const active = rows.filter(row => row.state === 'running');
      const finished = rows.filter(row => row.state === 'done');
      const idle = rows.filter(row => row.state === 'idle' || row.state === 'external');
      const hasRunning = active.length > 0;

      useEffect(() => {
        if (!hasRunning) return undefined;
        const timer = setInterval(() => { setNow(Date.now()); }, 1000);
        return () => { clearInterval(timer); };
      }, [hasRunning]);

      const groups = [];
      if (active.length > 0) groups.push({ key: 'active', title: t('group.active'), rows: active });
      if (finished.length > 0) groups.push({ key: 'finished', title: t('group.finished'), rows: finished });
      if (idle.length > 0) groups.push({ key: 'idle', title: t('group.idle'), rows: idle });
      const pending = sessions?.phase !== undefined && sessions.phase !== 'ready';
      const notice = !chatEnabled && rows.some(row => row.address !== undefined)
        ? h('p', { className: 'dsors-notice', role: 'note', 'data-dsors-chat-off': '' }, t('chat.disabled.notice'))
        : null;

      return h('div', { className: 'dsors-panel', 'aria-label': t('panel.aria'), 'data-dsors-panel': '' },
        h('style', null, STYLE_TEXT),
        h('p', { className: 'dsors-summary', role: 'status' }, t('summary', { active: active.length, total: rows.length })),
        notice,
        rows.length === 0
          ? h('p', { className: 'dsors-empty', role: 'status' }, pending ? t('loading') : t('empty'))
          : groups.map(group => h('section', { key: group.key, className: 'dsors-group', 'aria-label': group.title },
            h('h3', { className: 'dsors-group-title' }, group.title),
            group.rows.map(row => renderRow(row, chatPolicy, t)))),
      );
    }

    /**
     * The keyed `plugins.bundle.config` cell on this bundle's own detail page.
     * The form is over the `subagent-on-right-sidebar` row (the row id, not the
     * package id); `form.set('allowSubagentChat', next)` writes through the
     * settings service, and the volatile row Config reaches the Client live.
     * Every hook runs before the summary/page gate so hook order stays stable.
     * @param {object} props - slot props.
     * @param {'summary' | 'page'} props.view - only the page pass renders the cell.
     * @param {Function} props.t - localized copy for this namespace.
     * @param {object} props.form - shared form over the row's Host namespace.
     * @returns {object | null} the settings cell, or null on the summary pass.
     */
    function ChatSettingsCell({ view, t, form }) {
      const subscribe = useCallback(listener => form.subscribe(listener), [form]);
      const getSnapshot = useCallback(() => form.getSnapshot(), [form]);
      const rawSnapshot = useSyncExternalStore(subscribe, getSnapshot);
      const [saving, setSaving] = useState(false);
      const [outcome, setOutcome] = useState(null);
      const alive = useRef(true);
      useEffect(() => () => { alive.current = false; }, []);

      if (view !== 'page') return null;

      const snapshot = rawSnapshot !== null && typeof rawSnapshot === 'object' ? rawSnapshot : { status: 'loading', writable: false };
      const status = typeof snapshot.status === 'string' ? snapshot.status : 'loading';
      const ready = status === 'ready';
      const writable = ready && snapshot.writable !== false;
      const disabled = !ready || !writable || saving;
      const value = snapshot.value !== null && typeof snapshot.value === 'object' ? snapshot.value : undefined;
      const allow = value !== undefined && value.allowSubagentChat === true;

      /** Queue the one-field write and surface an accepted, refused, or failed result. */
      function toggle() {
        if (!ready || !writable || saving) return;
        const next = !allow;
        setSaving(true);
        setOutcome(null);
        Promise.resolve()
          .then(() => form.set('allowSubagentChat', next))
          .then((accepted) => {
            if (!alive.current) return;
            setSaving(false);
            setOutcome(accepted === true ? 'saved' : 'failed');
          }, () => {
            if (!alive.current) return;
            setSaving(false);
            setOutcome('failed');
          });
      }

      return h('div', { className: 'dsors-cell', 'data-dsors-config': '', 'data-dsors-allow-chat': allow ? 'true' : 'false' },
        h('style', { key: 'style' }, STYLE_TEXT),
        h('h3', { className: 'dsors-cell-title' }, t('config.heading')),
        h('p', { className: 'dsors-note' }, t('config.description')),
        status === 'loading' ? h('p', { className: 'dsors-note', role: 'status' }, t('status.loading')) : null,
        status === 'unavailable' ? h('p', { className: 'dsors-note', role: 'status' }, t('status.unavailable')) : null,
        ready && !writable ? h('p', { className: 'dsors-note', role: 'status' }, t('status.readOnly')) : null,
        ready ? h('div', { className: 'dsors-field' },
          h('div', { className: 'dsors-field-head' },
            h('span', { className: 'dsors-field-label', id: 'dsors-allow-chat-label' }, t('config.allow.label')),
            h('button', {
              type: 'button',
              className: 'dsors-switch',
              role: 'switch',
              'aria-checked': allow ? 'true' : 'false',
              'aria-label': t('config.allow.label'),
              'aria-describedby': 'dsors-allow-chat-description',
              disabled,
              'data-dsors-allow-chat-switch': '',
              onClick: toggle,
            }, h('span', { className: 'dsors-switch-thumb' }))),
          h('p', { className: 'dsors-description', id: 'dsors-allow-chat-description' }, t('config.allow.description')),
          h('span', { className: 'dsors-default' }, t('config.allow.default'))) : null,
        saving ? h('p', { className: 'dsors-note', role: 'status' }, t('status.saving')) : null,
        outcome === 'failed' ? h('p', { className: 'dsors-alert', role: 'alert' }, t('status.failed')) : null,
        outcome === 'saved' ? h('p', { className: 'dsors-note', role: 'status' }, t('status.saved')) : null,
      );
    }

    /** Live tab-chip title; localized through the same namespace as the body. */
    function SubagentTitle({ t }) {
      return h('span', { className: 'dsors-title-chip' }, t('tab.title'));
    }

    /** The client plugin object the module loader mounts. */
    const plugin = {
      name: 'dsh-subagent-on-right-sidebar',
      /**
       * Runtime services: the conversation block registry, the right-Sidebar tab
       * registry and service, the slot/locale/config-form seams, and the Session
       * list/status services whose standard hooks the body calls. The manifest's
       * `dsh.client.inject` list is informational ordering only.
       */
      inject: ['conversation', 'sessions', 'uiSession', 'uiSession.sessionStatus', 'slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'configForms'],
      /**
       * Register dictionaries, the unique tab type with its guide entry, the
       * native-composer block effect, and the keyed body/title/settings slots.
       * No auto-open, no polling, no DOM listener.
       * @param {object} ctx - the client root context.
       * @param {object} [config] - the row's shared Config refs; `allowSubagentChat`
       *   is a live SyncedConfigRef<boolean | undefined>, absent/undefined meaning
       *   the default false.
       * @returns {void}
       */
      apply(ctx, config) {
        const t = ctx.locale.bind(NS);
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-subagent-on-right-sidebar: dictionaries');

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: MODULE_ID,
          kind: TAB_KIND,
          title: () => t('tab.title'),
          guide: [{
            id: 'progress',
            order: 70,
            title: () => t('guide.title'),
            description: () => t('guide.description'),
            icon: SidebarIcon,
          }],
        }), 'dsh-subagent-on-right-sidebar: tab type');

        const allowChatRef = allowRefOf(config);
        const chatSource = createBooleanSource(allowChatRef);
        /** @type {((address: string) => void) | null} pre-open block hook; installed by the block effect. */
        let preblockChild = null;
        const chatPolicy = createChatPolicy({
          isKindAvailable: (address) => {
            const claim = ctx.sidebarRightTabs.claim(address, CHAT_KIND);
            return claim !== undefined && claim !== null;
          },
          openResource: (address, options) => { ctx.sidebarRight.openResource(address, options); },
          beforeOpen: (address) => {
            if (preblockChild !== null) preblockChild(address);
          },
        });

        // The lock is a native composer block, not a slot takeover. It follows
        // the shared Session list (including catalog-only and retained sub-agent
        // rows), the live config, and the locale, and never overwrites a foreign
        // composer block. Every owned block is cleared when chat is enabled, the
        // Session leaves the list or stops being a sub-agent, or the plugin unloads.
        ctx.effect(() => {
          const blocks = ctx.conversation.blocks;
          /** @type {Map<string, object>} exact block objects this plugin currently owns. */
          const owned = new Map();
          /** @type {Map<string, () => void>} per-Session block-store subscriptions. */
          const followed = new Map();
          let active = true;
          let syncing = false;
          let dirty = false;

          /** @returns {string} localized reason shown by the native disabled composer. */
          function reasonText() { return t('composer.blocked.reason'); }

          /** @returns {Set<string>} sub-agent Session ids that need a block right now. */
          function targetIds() {
            if (chatSource.getSnapshot()) return new Set();
            const list = ctx.sessions.list.getSnapshot();
            const byId = list?.byId ?? {};
            const target = new Set();
            for (const id of Object.keys(byId)) {
              if (isSubagentSummary(byId[id])) target.add(id);
            }
            return target;
          }

          /** Drop one block-store subscription. @param {string} id - Session id. */
          function unfollow(id) {
            const off = followed.get(id);
            if (off === undefined) return;
            followed.delete(id);
            try { off(); } catch (_unavailable) {}
          }

          /**
           * Clear one block only when the current block is still the exact
           * object this plugin set; a foreign last-writer block is left alone.
           * @param {string} id - Session id.
           */
          function release(id) {
            const block = owned.get(id);
            if (block === undefined) return;
            const store = blocks.storeFor(id);
            if (store.getSnapshot() === block) blocks.set(id, undefined);
            owned.delete(id);
          }

          /** Align every block this plugin owns with the current setting and Session list. */
          function reconcile() {
            const target = targetIds();
            for (const id of [...owned.keys()]) {
              if (!target.has(id)) release(id);
            }
            for (const id of [...followed.keys()]) {
              if (!target.has(id)) unfollow(id);
            }
            const reason = reasonText();
            for (const id of target) {
              const store = blocks.storeFor(id);
              if (!followed.has(id)) {
                followed.set(id, store.subscribe(() => { if (active) schedule(); }));
              }
              const current = store.getSnapshot();
              const block = owned.get(id);
              if (block !== undefined && current === block) {
                if (block.reason !== reason) {
                  const next = { reason };
                  owned.set(id, next);
                  blocks.set(id, next);
                }
                continue;
              }
              if (block !== undefined) owned.delete(id);
              if (current !== undefined) continue;
              const next = { reason };
              owned.set(id, next);
              blocks.set(id, next);
            }
          }

          /** Run reconcile, collapsing the store notifications our own writes trigger. */
          function schedule() {
            if (!active) return;
            if (syncing) {
              dirty = true;
              return;
            }
            syncing = true;
            try {
              do {
                dirty = false;
                reconcile();
              } while (dirty);
            } finally {
              syncing = false;
            }
          }

          /**
           * Best-effort pre-open block: when this plugin's panel opens a child
           * chat while chat is off, block the native composer before the
           * sidebar tab mounts. A Session already known to be a main/side chat
           * declines; a known sub-agent is normally already reconciled, and an
           * unknown child is owned here until the Session list catches up. A
           * foreign block is never overwritten.
           * @param {string} address - chat resource address about to open.
           */
          function preblock(address) {
            if (!active || chatSource.getSnapshot()) return;
            const id = sessionIdOfChatAddress(address);
            if (id === undefined) return;
            const summary = ctx.sessions.list.getSnapshot()?.byId?.[id];
            if (summary !== undefined && !isSubagentSummary(summary)) return;
            const store = blocks.storeFor(id);
            const current = store.getSnapshot();
            const block = owned.get(id);
            if (block !== undefined && current === block) return;
            if (block !== undefined) owned.delete(id);
            if (current !== undefined) return;
            const next = { reason: reasonText() };
            owned.set(id, next);
            blocks.set(id, next);
          }

          preblockChild = preblock;
          const stops = [
            chatSource.subscribe(schedule),
            ctx.sessions.list.subscribe(schedule),
            ctx.locale.subscribe(schedule),
          ];
          schedule();
          return () => {
            active = false;
            preblockChild = null;
            for (const stop of stops) {
              if (typeof stop !== 'function') continue;
              try { stop(); } catch (_unavailable) {}
            }
            for (const id of [...followed.keys()]) unfollow(id);
            for (const id of [...owned.keys()]) release(id);
          };
        }, 'dsh-subagent-on-right-sidebar: composer blocks');

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: MODULE_ID,
          locale: NS,
          inject: () => ({ chatPolicy, chatSource }),
        }, SubagentPanel)), 'dsh-subagent-on-right-sidebar: body');

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: MODULE_ID,
          locale: NS,
        }, SubagentTitle)), 'dsh-subagent-on-right-sidebar: title');

        // The settings cell edits the `subagent-on-right-sidebar` row's
        // namespace, while the cell itself is keyed by the package name the
        // Plugins page dispatches.
        const form = ctx.configForms.get('subagent-on-right-sidebar');
        ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: MODULE_ID,
          locale: NS,
          inject: () => ({ form }),
        }, ChatSettingsCell)), 'dsh-subagent-on-right-sidebar: settings cell');
      },
    };

    return plugin;
  },
});
