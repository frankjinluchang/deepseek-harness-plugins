/**
 * Client half of dsh-subagent-on-right-sidebar: a session-scoped
 * "Sub-agent progress" page in the right Sidebar that also opens or surfaces
 * itself when the main agent launches a direct sub-agent in the on-screen main
 * Session, a default-off Web-UI-wide sub-agent chat lock, and the lock's
 * settings cell.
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
 * rows, then inactive/external rows; each row leads with a status dot whose
 * tooltip and accessible label localize the row state, shows its state, elapsed
 * time, and token total, and — when the parent catalog carries one — the agent
 * name first, then the creation description (`name · description`). A completed
 * sub-agent stays visible so the list remains useful after it stops. Rows are
 * derived from the snapshots without mutating them.
 *
 * CHAT TAB TITLE
 * Besides the progress tab's own title, the bundle contributes one extra title
 * cell keyed by the shipped ui-subagent tab definition id. This is a deliberate
 * string-only coupling to that shipped definition, not an import or a tab-type
 * takeover: all tabs of that shipped definition show a leading status dot
 * (Active while the child Session runs, Inactive otherwise; tooltip and
 * accessible label localized), then the agent name first and the captured
 * title second (because the chip masks its tail), falling back to the captured
 * title whenever no name resolves. The shipped tab type, chat body, and open
 * path remain DSH's.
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
 * AUTOMATIC OPENING
 * A client-only, event-driven watcher follows `ctx.sidebarRight.mounted` and
 * `ctx.sessions.list`. It arms only after the on-screen main Session's
 * projection snapshot is `state: 'ready'`, which DSH sets after an explicit
 * `ctx.sessions.refreshProjections(sessionId)` read seeds a sequenced
 * (authoritative) baseline; cached list hints leave the state `idle` and are
 * ignored. The watcher requests that one-shot read once per on-screen main
 * Session visit when needed, baselines the first authoritative direct
 * `subagentCatalog` observation, and opens or surfaces this page through
 * `ctx.sidebarRight.openTab` once for later new direct ids. It never reads
 * child catalogs, never opens for provisional/historical catalogs, and never
 * polls.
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
    const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React;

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
    /**
     * Shipped ui-subagent tab definition id, used only as the key of our extra
     * chat title cell. It is a string key, not an import or a replaced body.
     */
    const CHAT_TAB_ID = '@deepseek-ai/dsh-client-ui-subagent';

    /** Shared empty status selection so a rowless panel never allocates a new one. */
    const EMPTY_STATUS_VALUES = [];
    /** No-op availability source for a bare mount that omits the injected face. */
    const NO_AVAILABILITY_SOURCE = {
      subscribe: () => () => {},
      getSnapshot: () => 0,
    };
    /** Fallback reader when a bare mount omits the slot framework's tab-info hook. */
    function readNoTabInfo() { return undefined; }
    /** Fallback reader when a bare title mount omits the slot framework's status hook. */
    function readNoStatus(selector) { return selector(undefined); }
    /** Empty Sessions snapshot for a bare title mount that omits the standard hook. */
    const NO_SESSIONS_SNAPSHOT = { byId: {}, projectionsBySession: {} };
    /** Fallback reader when a bare title mount omits the standard Sessions hook. */
    function readNoSessions(selector) { return selector(NO_SESSIONS_SNAPSHOT); }

    /**
     * Browser visibility source. Headless/VM contexts have no document, so the
     * source is always visible and its subscribe is a no-op. A single guarded
     * visibilitychange listener keeps the 1s clock paused while the page is
     * hidden; there are no DOM queries, click handlers, or scroll/focus writes.
     * @param {() => void} listener - invalidation callback.
     * @returns {() => void} unsubscribe callback.
     */
    function subscribeDocumentVisibility(listener) {
      if (typeof document === 'undefined') return () => {};
      const doc = document;
      if (typeof doc.addEventListener !== 'function') return () => {};
      doc.addEventListener('visibilitychange', listener);
      return () => {
        if (typeof doc.removeEventListener === 'function') doc.removeEventListener('visibilitychange', listener);
      };
    }

    /** @returns {boolean} whether the browser document is not hidden. */
    function getDocumentVisibility() {
      if (typeof document === 'undefined') return true;
      const doc = document;
      return doc.visibilityState !== 'hidden';
    }

    /**
     * Tiny isolated clock store: the panel interval writes it, only rows that
     * need live elapsed time subscribe, and static rows never re-render.
     * @param {number} initial - initial epoch ms.
     * @returns {{ getSnapshot: () => number, subscribe: (listener: () => void) => () => void, setNow: (next: number) => void }} the clock store.
     */
    function createClockStore(initial) {
      let now = initial;
      const listeners = new Set();
      return {
        getSnapshot: () => now,
        subscribe(listener) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
        setNow(next) {
          if (next === now) return;
          now = next;
          for (const listener of [...listeners]) listener();
        },
      };
    }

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
     * Elapsed milliseconds of one compact row. Rows with a closed timing
     * window and non-running rows with a bounded active window never read
     * `now`; only live rows marked `usesClock` are recomputed by the clock.
     * @param {object} row - compact static row with timing leaf fields.
     * @param {boolean} running - whether the child runs now.
     * @param {number} now - epoch ms used only for live elapsed rows.
     * @returns {number | undefined} elapsed ms, or undefined without timing.
     */
    function elapsedFromRow(row, running, now) {
      if (!row.hasTiming) return undefined;
      if (!row.hasActive) return row.settledMs;
      const since = row.activeSince !== undefined ? row.activeSince : now;
      const end = running
        ? now
        : (row.activeThrough !== undefined ? row.activeThrough : now);
      return row.settledMs + Math.max(0, end - since);
    }

    /**
     * Whether a row's elapsed value depends on the current time. Both live
     * open-turn rows and malformed windows that fall back to `now` subscribe
     * to the isolated clock; every other row stays static.
     * @param {object} row - compact static row.
     * @param {boolean} running - whether the child runs now.
     * @returns {boolean} whether the row needs clock ticks.
     */
    function rowUsesClock(row, running) {
      if (!row.hasTiming || !row.hasActive) return false;
      return row.activeSince === undefined || running || row.activeThrough === undefined;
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
      let total = 0;
      let present = false;
      if (Number.isFinite(usage.uncachedInputTokens)) { total += usage.uncachedInputTokens; present = true; }
      if (Number.isFinite(usage.outputTokens)) { total += usage.outputTokens; present = true; }
      if (Number.isFinite(usage.cacheReadTokens)) { total += usage.cacheReadTokens; present = true; }
      if (Number.isFinite(usage.cacheWriteTokens)) { total += usage.cacheWriteTokens; present = true; }
      return present ? total : undefined;
    }

    /**
     * Keep a nonblank string as-is without trimming the stored value. Text is
     * model- or user-written and is rendered as React text children, never HTML.
     * @param {unknown} value - candidate text.
     * @returns {string | undefined} the original text, or undefined when absent/blank.
     */
    function nonblankText(value) {
      return typeof value === 'string' && value.trim() !== '' ? value : undefined;
    }

    /**
     * Resolve the real agent name without inventing one. Only continuable and
     * external catalog entries carry names; one-shot/unknown and historical
     * entries have none, and a blank name is treated as absent. This mirrors the
     * shipped catalog's name availability, not its id fallback for unnamed rows.
     * @param {object} entry - the catalog entry.
     * @returns {string | undefined} the actual agent name, or undefined.
     */
    function agentNameOf(entry) {
      if (entry.mode !== 'continuable' && entry.mode !== 'external') return undefined;
      return nonblankText(entry.name);
    }

    /**
     * Resolve the single-line row text and actual agent name. A real name leads,
     * then the description (catalog label, then Session title, then
     * displayTitle), joined by " · "; a missing part is omitted and equal parts
     * are not repeated. Unnamed/historical rows fall back to their description,
     * then the entry id. Text stays raw.
     * @param {object} entry - the catalog entry.
     * @param {object | undefined} summary - the child's Session summary.
     * @returns {{ label: string, name: string | undefined }} row text.
     */
    function rowTextOf(entry, summary) {
      const name = agentNameOf(entry);
      const description = nonblankText(entry.label)
        ?? nonblankText(summary?.title)
        ?? nonblankText(summary?.displayTitle);
      const label = name !== undefined
        ? (description === undefined || description === name ? name : `${name} · ${description}`)
        : (description ?? entry.id);
      return { label, name };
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
     * Extract the optional `parent` query parameter from a chat tab content id.
     * URL-decodes keys/values; malformed encoding yields undefined so the title
     * can fall back to the child summary's parentId. A missing, blank, or
     * non-chat/root address without one also yields undefined.
     * @param {string} query - raw query text without `?`.
     * @returns {string | undefined} decoded parent Session id, or undefined.
     */
    function parentIdFromChatQuery(query) {
      if (typeof query !== 'string' || query === '') return undefined;
      for (const field of query.split('&')) {
        if (field === '') continue;
        const separator = field.indexOf('=');
        const rawKey = separator === -1 ? field : field.slice(0, separator);
        const rawValue = separator === -1 ? '' : field.slice(separator + 1);
        let key;
        try { key = decodeURIComponent(rawKey.replace(/\+/g, ' ')); } catch (_malformed) { continue; }
        if (key !== 'parent') continue;
        try {
          return nonblankText(decodeURIComponent(rawValue.replace(/\+/g, ' ')));
        } catch (_malformed) {
          return undefined;
        }
      }
      return undefined;
    }

    /**
     * Parse the child id and optional parent query from a shipped chat tab
     * content id. This small local parser imports no DSH package: it accepts
     * only the shipped address prefix and guards malformed encoding, root
     * addresses without a query, and malformed or blank parent values.
     * @param {string} contentId - the tab's captured content id.
     * @returns {{ childId: string, parentId?: string } | undefined} parsed target, or undefined.
     */
    function chatTabTargetOf(contentId) {
      if (typeof contentId !== 'string' || !contentId.startsWith(CHAT_ADDRESS_PREFIX)) return undefined;
      const queryIndex = contentId.indexOf('?', CHAT_ADDRESS_PREFIX.length);
      const encoded = contentId.slice(CHAT_ADDRESS_PREFIX.length, queryIndex === -1 ? undefined : queryIndex);
      if (encoded === '') return undefined;
      let childId;
      try {
        childId = decodeURIComponent(encoded);
      } catch (_malformed) {
        return undefined;
      }
      if (childId === '') return undefined;
      const parentId = queryIndex === -1
        ? undefined
        : parentIdFromChatQuery(contentId.slice(queryIndex + 1));
      return { childId, parentId };
    }

    /**
     * Select only the agent name for one shipped chat tab. A parent query wins;
     * without one the child's Session summary supplies parentId. Only the direct
     * parent's catalog entry with this child id can supply a real name, and the
     * selector returns a string so unrelated Session-list updates keep the same
     * selection and do not rerender the title.
     * @param {{ childId: string, parentId?: string } | undefined} target - parsed tab content.
     * @returns {(sessions: object) => string | undefined} selector.
     */
    function createChatTitleNameSelector(target) {
      return function selector(sessions) {
        if (target === undefined || target === null) return undefined;
        const summaries = sessions?.byId ?? {};
        const parentId = target.parentId ?? nonblankText(summaries[target.childId]?.parentId);
        if (parentId === undefined) return undefined;
        const catalog = sessions?.projectionsBySession?.[parentId]?.values?.subagentCatalog;
        if (!Array.isArray(catalog)) return undefined;
        for (const entry of catalog) {
          if (entry !== undefined && entry !== null && entry.id === target.childId) return agentNameOf(entry);
        }
        return undefined;
      };
    }

    /**
     * @param {string | undefined} a - previous selected name.
     * @param {string | undefined} b - next selected name.
     * @returns {boolean} whether the selected title name is unchanged.
     */
    function sameTitleName(a, b) {
      return a === b;
    }

    /**
     * Select only the child's Session-list running leaf for one shipped chat
     * tab. It is the fallback when no live status entry exists, matching the
     * progress panel's `statusRunning ?? summaryRunning` rule.
     * @param {{ childId: string, parentId?: string } | undefined} target - parsed tab content.
     * @returns {(sessions: object) => boolean | undefined} selector.
     */
    function createChatTitleRunningSelector(target) {
      return function selector(sessions) {
        if (target === undefined || target === null) return undefined;
        const row = sessions?.byId?.[target.childId];
        return row !== undefined && row !== null && typeof row.running === 'boolean' ? row.running : undefined;
      };
    }

    /**
     * Select only the child's live running leaf from the Session status table.
     * A primitive selection keeps unrelated status updates from rerendering the
     * title chip; the caller falls back to the Session-list running leaf.
     * @param {{ childId: string, parentId?: string } | undefined} target - parsed tab content.
     * @returns {(statuses: object) => boolean | undefined} selector.
     */
    function createChatTitleStatusSelector(target) {
      return function selector(statuses) {
        if (target === undefined || target === null) return undefined;
        if (statuses === null || statuses === undefined || typeof statuses.get !== 'function') return undefined;
        return statuses.get(target.childId)?.running;
      };
    }

    /**
     * @param {boolean | undefined} a - previous selected running leaf.
     * @param {boolean | undefined} b - next selected running leaf.
     * @returns {boolean} whether the selected running leaf is unchanged.
     */
    function sameTitleFlag(a, b) {
      return Object.is(a, b);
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
     * Open the progress page when the main agent launches a direct sub-agent
     * in the Session on screen. The watcher is event-driven: it follows
     * `sidebarRight.mounted` and `sessions.list` and never polls.
     *
     * Authority: a catalog drives the watcher only while the Session's
     * projection snapshot is `state: 'ready'`. DSH sets that state after an
     * explicit `sessions.refreshProjections(sessionId)` read seeds a sequenced
     * baseline; a cached list hint leaves the state `idle` (or loading), so a
     * stale cached catalog can neither establish the baseline nor look like a
     * launch. For each on-screen main Session visit the watcher requests that
     * one-shot read once when the state is not ready, ignores every emission
     * until it settles `ready`, and opens nothing for a read that settles
     * `error` or `migration-required`.
     *
     * Baseline: for each on-screen main Session, the first authoritative
     * `subagentCatalog` observation (an array, including an empty one) serves
     * only as the baseline and opens nothing. This applies at initial mount
     * and at every Session switch, so history hydration, page reload, and
     * plugin reload never look like launches. A launch that lands before the
     * first authoritative observation is part of that baseline and is not
     * opened. Until an authoritative catalog array is observed the watcher
     * waits.
     *
     * Launch: one or more direct child ids in the on-screen Session's own
     * catalog that were not in the baseline. Children's catalogs (nested
     * launches and teammates' launches) never trigger. The on-screen Session
     * itself must be a main Session: its list row exists, its `origin` is
     * neither `'subagent'` nor `'side'`, and its `projectionValues.subagent`
     * identity is null/absent.
     *
     * Visibility: this page counts as already active/visible only while the
     * right Sidebar is expanded and `sidebarRight.active()` names this tab's
     * kind. Otherwise one launch emission calls `sidebarRight.openTab(TAB_KIND)`
     * once, which expands the column and reveals or creates the page. A page
     * that is open but hidden therefore surfaces. A page open only in another
     * pane of a split layout is not visible to this check and may be opened
     * again in the target pane, because DSH dedupes pages per pane.
     *
     * @param {{ mounted?: object, list?: object, sidebar?: object, refreshProjections?: (sessionId: string) => Promise<unknown> }} [options] - the on-screen Session observable, the Session-list snapshot store, the right-Sidebar service, and the Session service's one-shot authoritative projections read.
     * @returns {() => void} disposer that unsubscribes both observations and makes later notifications inert.
     */
    function createSubagentPageAutoShow(options = {}) {
      const mounted = options.mounted;
      const list = options.list;
      const sidebar = options.sidebar;
      const refreshProjections = typeof options.refreshProjections === 'function' ? options.refreshProjections : undefined;
      let disposed = false;
      let screenId;
      let baseline = null;
      let armed = false;
      let refreshRequested = false;
      let stopMounted = null;
      let stopList = null;

      /**
       * Read one source snapshot without letting a source failure escape.
       * @param {object | undefined} source - observable snapshot source.
       * @returns {*} the snapshot, or undefined when unavailable.
       */
      function snapshotOf(source) {
        if (source === null || source === undefined || typeof source.getSnapshot !== 'function') return undefined;
        try { return source.getSnapshot(); } catch (_unavailable) { return undefined; }
      }

      /**
       * Direct catalog child ids of one Session, or null until a catalog array
       * has been observed. Entries need a nonblank string id.
       * @param {object} sessions - `SessionListState` snapshot.
       * @param {string} sessionId - catalog owner.
       * @returns {Set<string> | null} direct child ids, or null before observation.
       */
      function directChildIds(sessions, sessionId) {
        const entries = sessions?.projectionsBySession?.[sessionId]?.values?.subagentCatalog;
        if (!Array.isArray(entries)) return null;
        const ids = new Set();
        for (const entry of entries) {
          if (entry !== null && entry !== undefined && typeof entry.id === 'string' && entry.id !== '') ids.add(entry.id);
        }
        return ids;
      }

      /**
       * Whether the on-screen Session row identifies a main Session.
       * @param {object} sessions - `SessionListState` snapshot.
       * @param {string} sessionId - on-screen Session.
       * @returns {boolean} whether it is a main Session.
       */
      function isMainSession(sessions, sessionId) {
        const summary = sessions?.byId?.[sessionId];
        if (summary === null || summary === undefined || typeof summary !== 'object') return false;
        if (summary.origin === 'subagent' || summary.origin === 'side') return false;
        const identity = summary.projectionValues?.subagent;
        return identity === null || identity === undefined;
      }

      /**
       * Whether the list's explicit-read state marks this Session's projection
       * values as authoritative. DSH only sets `ready` after an explicit
       * projections read seeds a sequenced baseline; cached list hints leave
       * the state `idle` (or loading), so they can never establish the launch
       * baseline.
       * @param {object} sessions - `SessionListState` snapshot.
       * @param {string} sessionId - catalog owner.
       * @returns {boolean} whether the authoritative read has settled ready.
       */
      function projectionsReady(sessions, sessionId) {
        return sessions?.projectionsBySession?.[sessionId]?.state === 'ready';
      }

      /**
       * Request the one-shot authoritative projections read for one on-screen
       * main Session visit. Errors and rejections are contained; the watcher
       * stays disarmed (never opens) until a read settles `ready`.
       * @param {string} sessionId - on-screen main Session.
       */
      function requestProjections(sessionId) {
        if (refreshProjections === undefined) return;
        try {
          const pending = refreshProjections(sessionId);
          if (pending !== null && pending !== undefined && typeof pending.then === 'function') {
            pending.then(() => {
              if (!disposed) observe();
            }, () => {
              if (!disposed) observe();
            });
          }
        } catch (_unavailable) {}
      }

      /**
       * Whether this page is already the expanded column's active tab.
       * @returns {boolean} whether no open call is needed.
       */
      function isPageShown() {
        if (sidebar === null || sidebar === undefined) return false;
        if (typeof sidebar.isExpanded !== 'function' || typeof sidebar.active !== 'function') return false;
        try {
          if (sidebar.isExpanded() !== true) return false;
          const active = sidebar.active();
          return active !== null && active !== undefined && active.kind === TAB_KIND;
        } catch (_unavailable) {
          return false;
        }
      }

      /** Observe both sources; every failure is contained so boot and UI survive. */
      function observe() {
        try {
          if (disposed) return;
          const sessions = snapshotOf(list);
          const mountedId = snapshotOf(mounted);
          if (mountedId !== screenId) {
            screenId = mountedId;
            baseline = null;
            armed = false;
            refreshRequested = false;
          }
          if (screenId === undefined || screenId === null || sessions === undefined || sessions === null) return;
          if (!isMainSession(sessions, screenId)) return;
          if (!projectionsReady(sessions, screenId)) {
            if (!refreshRequested) {
              refreshRequested = true;
              requestProjections(screenId);
            }
            return;
          }
          const ids = directChildIds(sessions, screenId);
          if (ids === null) return;
          if (!armed) {
            armed = true;
            baseline = ids;
            return;
          }
          let launched = false;
          for (const id of ids) {
            if (!baseline.has(id)) {
              launched = true;
              break;
            }
          }
          baseline = ids;
          if (!launched || isPageShown()) return;
          try { sidebar.openTab(TAB_KIND); } catch (_unavailable) {}
        } catch (_unavailable) {}
      }

      /**
       * Subscribe where available; a missing or failing source leaves a no-op
       * disposer.
       * @param {object | undefined} source - observable snapshot source.
       * @returns {() => void} unsubscribe callback.
       */
      function follow(source) {
        if (source === null || source === undefined || typeof source.subscribe !== 'function') return () => {};
        try {
          const stop = source.subscribe(observe);
          return typeof stop === 'function' ? stop : () => {};
        } catch (_unavailable) {
          return () => {};
        }
      }

      observe();
      stopMounted = follow(mounted);
      stopList = follow(list);
      return function dispose() {
        if (disposed) return;
        disposed = true;
        const stops = [stopMounted, stopList];
        stopMounted = null;
        stopList = null;
        for (const stop of stops) {
          if (typeof stop !== 'function') continue;
          try { stop(); } catch (_unavailable) {}
        }
        baseline = null;
        armed = false;
        refreshRequested = false;
      };
    }

    /**
     * Address-keyed availability cache for the shipped chat tab type. The tab
     * registry changes rarely; subscribing to it invalidates negative/positive
     * answers so rows become openable (or read-only) without per-row claims.
     * The returned revision source lets the panel re-render when availability
     * changes. A failed registry subscribe degrades to unchecked cache entries
     * rather than breaking row rendering.
     * @param {{ check?: (address: string) => boolean, subscribeRegistry?: (listener: () => void) => (() => void) | void }} [options]
     * @returns {{ isAvailable: (address: string) => boolean, getSnapshot: () => number, subscribe: (listener: () => void) => () => void, dispose: () => void }} availability source.
     */
    function createChatAvailability(options = {}) {
      const check = typeof options.check === 'function' ? options.check : undefined;
      const subscribeRegistry = typeof options.subscribeRegistry === 'function' ? options.subscribeRegistry : undefined;
      const cache = new Map();
      const listeners = new Set();
      let revision = 0;
      let disposed = false;
      let stopRegistry = null;

      /** Notify panel subscribers without letting one failure break the rest. */
      function notify() {
        for (const listener of [...listeners]) {
          try { listener(); } catch (_unavailable) {}
        }
      }

      /** Tab types changed: drop cached claims and signal a re-render. */
      function invalidate() {
        if (disposed) return;
        cache.clear();
        revision += 1;
        notify();
      }

      if (subscribeRegistry !== undefined) {
        try {
          const stop = subscribeRegistry(invalidate);
          stopRegistry = typeof stop === 'function' ? stop : null;
        } catch (_unavailable) {
          stopRegistry = null;
        }
      }

      return {
        /**
         * @param {string} address - chat resource address.
         * @returns {boolean} whether the shipped chat type can be claimed.
         */
        isAvailable(address) {
          if (typeof address !== 'string' || address === '') return false;
          if (cache.has(address)) return cache.get(address);
          let available = false;
          if (check !== undefined) {
            try { available = check(address) === true; } catch (_unavailable) { available = false; }
          }
          cache.set(address, available);
          return available;
        },
        /** @returns {number} monotonic revision for useSyncExternalStore. */
        getSnapshot: () => revision,
        /**
         * @param {() => void} listener - invalidation callback.
         * @returns {() => void} unsubscribe callback.
         */
        subscribe(listener) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
        /** Drop the tab-registry subscription, cache, and panel listeners. */
        dispose() {
          if (disposed) return;
          disposed = true;
          if (stopRegistry !== null) {
            try { stopRegistry(); } catch (_unavailable) {}
          }
          stopRegistry = null;
          cache.clear();
          listeners.clear();
        },
      };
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
     * Build the compact static row for one catalog entry. Timing leaves,
     * tokens, label, and address are primitive/string fields so unrelated
     * list updates can reuse an unchanged row object and equality can compare
     * cheap leaves instead of whole projection objects.
     * @param {object} entry - catalog entry.
     * @param {string} parentId - immediate parent Session id.
     * @param {number} depth - row nesting depth.
     * @param {object | undefined} summary - child Session summary.
     * @returns {object} compact row without live status.
     */
    function staticRowOf(entry, parentId, depth, summary) {
      const external = entry.mode === 'external';
      const projectionValues = summary?.projectionValues;
      const timing = external ? undefined : projectionValues?.subagentTiming;
      const hasTiming = timing !== undefined && timing !== null;
      const active = hasTiming ? timing.active : undefined;
      const hasActive = active !== undefined && active !== null;
      const text = rowTextOf(entry, summary);
      return {
        id: entry.id,
        parentId,
        depth,
        label: text.label,
        name: text.name,
        mode: typeof entry.mode === 'string' ? entry.mode : 'unknown',
        external,
        done: hasTiming && timing.lastTurnCompleted === true,
        summaryRunning: external ? false : summary?.running,
        tokens: external ? undefined : tokenTotal(projectionValues?.tokenUsage),
        hasTiming,
        settledMs: hasTiming && Number.isFinite(timing.settledMs) ? timing.settledMs : 0,
        hasActive,
        activeSince: hasActive && Number.isFinite(active.since) ? active.since : undefined,
        activeThrough: hasActive && Number.isFinite(active.through) ? active.through : undefined,
        address: addressOf(parentId, entry),
      };
    }

    /**
     * Whether a cached compact row still matches the entry, position, and
     * summary inputs it was derived from. The summary wrapper itself may be
     * rebuilt on every emission, so compare the fields the row reads.
     * @param {object | undefined} cached - cached row input record.
     * @param {object} entry - current catalog entry.
     * @param {string} parentId - current parent id.
     * @param {number} depth - current depth.
     * @param {object | undefined} summary - current summary.
     * @returns {boolean} true when the cached row can be reused.
     */
    function staticRowInputsMatch(cached, entry, parentId, depth, summary) {
      return cached !== undefined
        && cached.entry === entry
        && cached.entryLabel === entry.label
        && cached.entryName === entry.name
        && cached.entryMode === entry.mode
        && cached.parentId === parentId
        && cached.depth === depth
        && cached.title === summary?.title
        && cached.displayTitle === summary?.displayTitle
        && cached.summaryRunning === summary?.running
        && cached.projectionValues === summary?.projectionValues
        && cached.formatStatus === summary?.formatStatus;
    }

    /**
     * Leaf equality for two compact static rows.
     * @param {object} a - first row.
     * @param {object} b - second row.
     * @returns {boolean} whether the rows display the same durable state.
     */
    function sameStaticRow(a, b) {
      if (a === b) return true;
      if (a === null || a === undefined || b === null || b === undefined) return false;
      return a.id === b.id
        && a.parentId === b.parentId
        && a.depth === b.depth
        && a.label === b.label
        && a.name === b.name
        && a.mode === b.mode
        && a.external === b.external
        && a.done === b.done
        && a.summaryRunning === b.summaryRunning
        && a.tokens === b.tokens
        && a.hasTiming === b.hasTiming
        && a.settledMs === b.settledMs
        && a.hasActive === b.hasActive
        && a.activeSince === b.activeSince
        && a.activeThrough === b.activeThrough
        && a.address === b.address;
    }

    /**
     * Equality for a selected live view. `statusIds` and `hasAddress` are
     * derived from rows; phase is the only non-row display input.
     * @param {object | null} a - previous selected view.
     * @param {object} b - next selected view.
     * @returns {boolean} whether the panel needs no re-render.
     */
    function sameSessionView(a, b) {
      if (a === b) return true;
      if (a === null || a === undefined) return false;
      if (a.rootId !== b.rootId || a.phase !== b.phase || a.hasAddress !== b.hasAddress) return false;
      if (a.rows.length !== b.rows.length) return false;
      for (let index = 0; index < a.rows.length; index += 1) {
        if (!sameStaticRow(a.rows[index], b.rows[index])) return false;
      }
      return true;
    }

    /**
     * Create a cached selector for one panel root. It walks held catalogs
     * pre-order with the same boundaries as before, reuses unchanged compact
     * rows, and returns the previous view object when leaf equality holds.
     * @param {string} rootId - the panel's bound Session.
     * @returns {{ selector: (sessions: object) => object, equality: (a: object, b: object) => boolean }} selector pair.
     */
    function createSessionViewSelector(rootId) {
      let cachedView = null;
      /** @type {Map<string, object>} */
      const rowCache = new Map();

      /**
       * @param {object} sessions - `SessionListState` snapshot.
       * @returns {object} selected compact view.
       */
      function selector(sessions) {
        const projections = sessions?.projectionsBySession ?? {};
        const summaries = sessions?.byId ?? {};
        const rows = [];
        const statusIds = [];
        const visited = new Set([rootId]);
        let hasAddress = false;

        /**
         * @param {string} parentId - catalog owner.
         * @param {number} depth - nesting depth.
         */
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
            const cached = rowCache.get(entry.id);
            let row;
            if (staticRowInputsMatch(cached, entry, parentId, depth, summary)) {
              row = cached.row;
            } else {
              row = staticRowOf(entry, parentId, depth, summary);
              rowCache.set(entry.id, {
                entry,
                entryLabel: entry.label,
                entryName: entry.name,
                entryMode: entry.mode,
                parentId,
                depth,
                title: summary?.title,
                displayTitle: summary?.displayTitle,
                summaryRunning: summary?.running,
                projectionValues: summary?.projectionValues,
                formatStatus: summary?.formatStatus,
                row,
              });
            }
            rows.push(row);
            if (row.address !== undefined) hasAddress = true;
            if (!row.external) statusIds.push(row.id);
            if (row.external) continue;
            if (summary?.formatStatus === 'migration-required') continue;
            const childSnapshot = projections[entry.id];
            if (childSnapshot === undefined || childSnapshot === null) continue;
            if (childSnapshot.state === 'error' || childSnapshot.state === 'migration-required') continue;
            visit(entry.id, depth + 1);
          }
        };
        visit(rootId, 0);

        const nextView = {
          rootId,
          phase: sessions?.phase,
          rows,
          statusIds,
          hasAddress,
        };
        if (cachedView !== null && sameSessionView(cachedView, nextView)) return cachedView;
        cachedView = nextView;
        for (const id of rowCache.keys()) {
          if (!visited.has(id)) rowCache.delete(id);
        }
        return nextView;
      }

      return { selector, equality: sameSessionView };
    }

    /**
     * Compare selected status values element by element.
     * @param {Array} a - previous values.
     * @param {Array} b - next values.
     * @returns {boolean} whether both arrays carry the same running leaves.
     */
    function sameStatusValues(a, b) {
      if (a === b) return true;
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
      for (let index = 0; index < a.length; index += 1) {
        if (!Object.is(a[index], b[index])) return false;
      }
      return true;
    }

    /**
     * Create a selector for only the `.running` leaf of non-external rows, in
     * row order. Unrelated status fields (unread/failed/interaction) never
     * reach the panel.
     * @param {string[]} statusIds - non-external row ids in row order.
     * @returns {{ selector: (statuses: Map | undefined) => Array, equality: (a: Array, b: Array) => boolean }} selector pair.
     */
    function createStatusViewSelector(statusIds) {
      if (statusIds.length === 0) {
        return { selector: () => EMPTY_STATUS_VALUES, equality: sameStatusValues };
      }
      let cached = null;
      /**
       * @param {Map | undefined} statuses - `SessionStatusSnapshot`.
       * @returns {Array} running leaves.
       */
      function selector(statuses) {
        const values = new Array(statusIds.length);
        const canGet = statuses !== null && statuses !== undefined && typeof statuses.get === 'function';
        for (let index = 0; index < statusIds.length; index += 1) {
          const status = canGet ? statuses.get(statusIds[index]) : undefined;
          values[index] = status?.running;
        }
        if (cached !== null && sameStatusValues(cached, values)) return cached;
        cached = values;
        return values;
      }
      return { selector, equality: sameStatusValues };
    }

    /**
     * Combine one selected durable view with live running leaves into merged
     * rows and one-pass groups. Each openability check uses the availability
     * cache behind `chatPolicy.canOpen`, so no row render re-claims.
     * @param {object} sessionView - selected durable view.
     * @param {Array} statusView - selected running leaves in statusIds order.
     * @param {object} chatPolicy - row-open policy.
     * @returns {{ rows: object[], active: object[], finished: object[], idle: object[] }} merged rows and groups.
     */
    function mergePanelRows(sessionView, statusView, chatPolicy) {
      const rows = new Array(sessionView.rows.length);
      const active = [];
      const finished = [];
      const idle = [];
      let statusIndex = 0;
      for (let index = 0; index < sessionView.rows.length; index += 1) {
        const base = sessionView.rows[index];
        const statusRunning = base.external ? undefined : statusView[statusIndex++];
        const running = base.external ? false : (statusRunning ?? base.summaryRunning) === true;
        const usesClock = !base.external && rowUsesClock(base, running);
        const elapsed = usesClock ? undefined : elapsedFromRow(base, running, 0);
        const state = base.external ? 'external' : running ? 'running' : base.done ? 'done' : 'idle';
        const openable = base.address !== undefined
          && chatPolicy !== undefined
          && typeof chatPolicy.canOpen === 'function'
          && chatPolicy.canOpen(base.address) === true;
        const row = { ...base, running, usesClock, elapsed, state, openable };
        rows[index] = row;
        if (state === 'running') active.push(row);
        else if (state === 'done') finished.push(row);
        else if (state === 'idle' || state === 'external') idle.push(row);
      }
      return { rows, active, finished, idle };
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
     * The leading status dot matches the chat tab title dot: an 8px state-colored
     * circle with a localized `title` tooltip and a `role="img"` `aria-label`
     * carrying the row's state (Running/Done/Idle/External), and no text children.
     * @param {object} row - merged row with cached openability.
     * @param {object} chatPolicy - row-open policy.
     * @param {Function} t - namespace translator.
     * @param {number} [now] - current epoch ms for rows that subscribe to the clock.
     * @returns {object} a React element.
     */
    function renderRow(row, chatPolicy, t, now) {
      const openable = row.openable === true;
      const stateLabel = t(STATE_KEYS[row.state] ?? 'state.idle');
      const elapsedValue = row.usesClock
        ? elapsedFromRow(row, row.running, typeof now === 'number' ? now : Date.now())
        : row.elapsed;
      const elapsedLabel = elapsedValue === undefined ? undefined : formatElapsed(elapsedValue);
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
        h('span', {
          key: 'dot',
          className: `dsors-dot dsors-dot-${row.state}`,
          role: 'img',
          'aria-label': stateLabel,
          title: stateLabel,
          'data-dsors-dot': '',
          'data-dsors-state': row.state,
        }),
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
     * Live elapsed leaf. Only this component subscribes to the panel clock;
     * ticks re-render running rows' elapsed labels/aria and never rerender the
     * parent panel or static rows.
     * @param {{ row: object, chatPolicy: object, t: Function, clock: object }} props - row, policy, translator, and clock source.
     * @returns {object} the row element at the clock's current time.
     */
    function ClockRow({ row, chatPolicy, t, clock }) {
      const now = useSyncExternalStore(clock.subscribe, clock.getSnapshot);
      return renderRow(row, chatPolicy, t, now);
    }

    /**
     * The progress page body. Standard props come from the slot framework; the
     * injected `chatPolicy` is the only action face and is not gated by the chat
     * setting; `chatSource` keeps the panel notice live without a remount.
     * `useSessions`/`useSessionStatus` receive stable selectors and leaf
     * equality, so only relevant list/status changes reach this component.
     * `useTabInfo().tab.visible` and browser visibility pause the 1s interval;
     * the panel stays mounted and only clock-subscribed rows update on ticks.
     * @param {object} props - composed `sidebar.right.pane.tab` props.
     * @returns {object} the page element tree.
     */
    function SubagentPanel({
      useSessions,
      useSessionStatus,
      useTabInfo,
      sessionId,
      chatPolicy,
      chatSource,
      chatAvailability,
      t,
    }) {
      const sessionSelection = useMemo(() => createSessionViewSelector(sessionId), [sessionId]);
      const sessionView = useSessions(sessionSelection.selector, sessionSelection.equality);
      const statusSelection = useMemo(() => createStatusViewSelector(sessionView.statusIds), [sessionView]);
      const statusView = useSessionStatus(statusSelection.selector, statusSelection.equality);
      const chatEnabled = useSyncExternalStore(chatSource.subscribe, chatSource.getSnapshot);
      const availability = chatAvailability ?? NO_AVAILABILITY_SOURCE;
      const availabilityRevision = useSyncExternalStore(availability.subscribe, availability.getSnapshot);
      const readTabInfo = typeof useTabInfo === 'function' ? useTabInfo : readNoTabInfo;
      const tabInfo = readTabInfo();
      const tabVisible = tabInfo?.tab?.visible !== false;
      const documentVisible = useSyncExternalStore(subscribeDocumentVisibility, getDocumentVisibility);
      const clock = useMemo(() => createClockStore(Date.now()), []);
      const merged = useMemo(
        () => mergePanelRows(sessionView, statusView, chatPolicy),
        [sessionView, statusView, chatPolicy, availabilityRevision],
      );
      const { rows, active, finished, idle } = merged;
      const hasRunning = active.length > 0;

      useEffect(() => {
        if (!hasRunning || !tabVisible || !documentVisible) return undefined;
        clock.setNow(Date.now());
        const timer = setInterval(() => { clock.setNow(Date.now()); }, 1000);
        return () => { clearInterval(timer); };
      }, [hasRunning, tabVisible, documentVisible, clock]);

      const groups = [];
      if (active.length > 0) groups.push({ key: 'active', title: t('group.active'), rows: active });
      if (finished.length > 0) groups.push({ key: 'finished', title: t('group.finished'), rows: finished });
      if (idle.length > 0) groups.push({ key: 'idle', title: t('group.idle'), rows: idle });
      const pending = sessionView.phase !== undefined && sessionView.phase !== 'ready';
      const notice = !chatEnabled && sessionView.hasAddress
        ? h('p', { className: 'dsors-notice', role: 'note', 'data-dsors-chat-off': '' }, t('chat.disabled.notice'))
        : null;
      /** @param {object} row - merged row. @returns {object} a static host row or clock-isolated running row. */
      function rowElement(row) {
        if (row.usesClock) return h(ClockRow, { key: row.id, row, chatPolicy, t, clock });
        return renderRow(row, chatPolicy, t);
      }

      return h('div', { className: 'dsors-panel', 'aria-label': t('panel.aria'), 'data-dsors-panel': '' },
        h('style', null, STYLE_TEXT),
        h('p', { className: 'dsors-summary', role: 'status' }, t('summary', { active: active.length, total: rows.length })),
        notice,
        rows.length === 0
          ? h('p', { className: 'dsors-empty', role: 'status' }, pending ? t('loading') : t('empty'))
          : groups.map(group => h('section', { key: group.key, className: 'dsors-group', 'aria-label': group.title },
            h('h3', { className: 'dsors-group-title' }, group.title),
            group.rows.map(rowElement))),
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

    /**
     * Live chip title for every tab of the shipped ui-subagent chat definition.
     * The cell is keyed by that definition's id (not its kind, and not this
     * package's id), so it names all tabs of the shipped chat type without
     * replacing its body or open path. It leads with a status dot before the
     * name: the live status running leaf (else the Session-list running leaf)
     * marks Active while the child Session runs and Inactive otherwise; the dot
     * carries the localized tooltip and accessible label. It then shows the
     * catalog name first and the captured title second because the DockKit chip
     * masks the tail, falling back to the captured title whenever the name does
     * not resolve. Malformed addresses carry no status dot, and the text format
     * stays `name · captured title` (never null).
     * @param {object} props - standard title-slot props.
     * @param {Function} [props.useTabInfo] - tab-info hook.
     * @param {Function} [props.useSessions] - Sessions selector hook.
     * @param {Function} [props.useSessionStatus] - live Session status selector hook.
     * @param {Function} [props.t] - localized copy for this namespace.
     * @returns {Array | string} the status dot and chip text, or the text alone.
     */
    function SubagentChatTitle({ useTabInfo, useSessions, useSessionStatus, t }) {
      const readTabInfo = typeof useTabInfo === 'function' ? useTabInfo : readNoTabInfo;
      const tabInfo = readTabInfo();
      const tab = tabInfo?.tab;
      const target = chatTabTargetOf(tab?.contentId);
      const nameSelector = useMemo(
        () => createChatTitleNameSelector(target),
        [target?.childId, target?.parentId],
      );
      const readSessions = typeof useSessions === 'function' ? useSessions : readNoSessions;
      const name = readSessions(nameSelector, sameTitleName);
      const runningSelector = useMemo(
        () => createChatTitleRunningSelector(target),
        [target?.childId],
      );
      const summaryRunning = readSessions(runningSelector, sameTitleFlag);
      const statusSelector = useMemo(
        () => createChatTitleStatusSelector(target),
        [target?.childId],
      );
      const readStatus = typeof useSessionStatus === 'function' ? useSessionStatus : readNoStatus;
      const liveRunning = readStatus(statusSelector, sameTitleFlag);
      const running = (liveRunning ?? summaryRunning) === true;
      const captured = typeof tab?.title === 'string' ? tab.title : '';
      let text;
      if (name !== undefined) {
        if (captured === '') text = name;
        else if (name !== captured) text = `${name} · ${captured}`;
        else text = captured;
      } else {
        text = captured;
      }
      if (target === undefined) return text;
      const stateLabel = typeof t === 'function'
        ? t(running ? 'group.active' : 'group.idle')
        : (running ? 'Active' : 'Inactive');
      return [
        h('span', {
          key: 'status',
          className: `dsors-tab-status dsors-dot ${running ? 'dsors-dot-running' : 'dsors-dot-idle'}`,
          role: 'img',
          'aria-label': stateLabel,
          title: stateLabel,
          'data-dsors-tab-status': '',
          'data-dsors-state': running ? 'running' : 'idle',
          'data-dsors-active': running ? 'true' : 'false',
          style: {
            flex: 'none',
            width: '8px',
            height: '8px',
            borderRadius: '50%',
            backgroundColor: running
              ? 'var(--dsw-alias-state-business-primary)'
              : 'var(--dsw-alias-label-tertiary)',
          },
        }),
        h('span', { key: 'text', style: { minWidth: 0 } }, text),
      ];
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
      inject: ['conversation', 'sessions', 'uiSession', 'uiSession:sessionStatus', 'slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'configForms'],
      /**
       * Register dictionaries, the unique tab type with its guide entry, the
       * auto-show effect, the native-composer block effect, the keyed
       * body/title/settings slots, and the extra title cell for the shipped
       * chat definition. The auto-show watcher follows the on-screen Session
       * and its authoritative projection catalog, then opens or surfaces this
       * page for a new direct sub-agent launch; it adds no polling loop or DOM
       * input interception, and the body adds one guarded visibilitychange
       * listener solely to pause its elapsed clock.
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
        const chatAvailability = createChatAvailability({
          check: (address) => {
            const claim = ctx.sidebarRightTabs.claim(address, CHAT_KIND);
            return claim !== undefined && claim !== null;
          },
          subscribeRegistry: typeof ctx.sidebarRightTabs.subscribe === 'function'
            ? (listener) => ctx.sidebarRightTabs.subscribe(listener)
            : undefined,
        });
        ctx.effect(() => () => chatAvailability.dispose(), 'dsh-subagent-on-right-sidebar: chat availability');
        const chatPolicy = createChatPolicy({
          isKindAvailable: (address) => chatAvailability.isAvailable(address),
          openResource: (address, options) => { ctx.sidebarRight.openResource(address, options); },
          beforeOpen: (address) => {
            if (preblockChild !== null) preblockChild(address);
          },
        });

        // Auto-show: open or reveal this page when the main agent launches a
        // direct sub-agent in the on-screen Session. The watcher owns no slot
        // and no Session state; it only follows the on-screen Session and its
        // durable catalog, requests one authoritative projections read per
        // on-screen main Session visit when the list has no ready state yet,
        // and its setup errors never fail boot.
        ctx.effect(() => {
          try {
            const sessionsService = ctx.sessions;
            const refreshProjections = sessionsService !== null && sessionsService !== undefined
              && typeof sessionsService.refreshProjections === 'function'
              ? (sessionId) => sessionsService.refreshProjections(sessionId)
              : undefined;
            return createSubagentPageAutoShow({
              mounted: ctx.sidebarRight.mounted,
              list: ctx.sessions.list,
              sidebar: ctx.sidebarRight,
              refreshProjections,
            });
          } catch (_unavailable) {
            return () => {};
          }
        }, 'dsh-subagent-on-right-sidebar: auto-show');

        // The lock is a native composer block, not a slot takeover. It follows
        // the shared Session list (including catalog-only and retained sub-agent
        // rows), the live config, and the locale, and never overwrites a foreign
        // composer block. The target list is scanned on list emissions, but the
        // per-target store reconciliation only runs when the target set, off/on
        // state, reason, or a target block store actually changes.
        ctx.effect(() => {
          const blocks = ctx.conversation.blocks;
          /** @type {Map<string, object>} exact block objects this plugin currently owns. */
          const owned = new Map();
          /** @type {Map<string, () => void>} per-Session block-store subscriptions. */
          const followed = new Map();
          /** @type {Set<string>} pre-opened owned ids not yet in the scanned target set. */
          const extraOwned = new Set();
          let targetList = [];
          let scratchTargets = [];
          let targetSet = new Set();
          let active = true;
          let syncing = false;
          let dirty = false;
          let listDirty = false;
          let blockDirty = false;
          let lastOff = null;
          let lastReason = null;

          /** @returns {string} localized reason shown by the native disabled composer. */
          function reasonText() { return t('composer.blocked.reason'); }

          /** Mark a list emission and schedule one coalesced reconciliation. */
          function scheduleList() {
            listDirty = true;
            schedule();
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

          /** A followed target block store changed; recheck ownership on the next pass. */
          function onBlockStoreChange() {
            if (!active) return;
            blockDirty = true;
            schedule();
          }

          /**
           * Scan the current list for sub-agent summaries. Reuse the previous
           * array when the ordered target set is unchanged, so the ordinary
           * unrelated emission performs no per-target store work.
           * @returns {boolean} whether the ordered target list changed.
           */
          function scanTargets() {
            const list = ctx.sessions.list.getSnapshot();
            const byId = list?.byId ?? {};
            scratchTargets.length = 0;
            for (const id of Object.keys(byId)) {
              if (isSubagentSummary(byId[id])) scratchTargets.push(id);
            }
            const previous = targetList;
            const changed = scratchTargets.length !== previous.length
              || scratchTargets.some((id, index) => id !== previous[index]);
            if (changed) {
              targetList = scratchTargets;
              scratchTargets = previous;
              targetSet = new Set(targetList);
            }
            return changed;
          }

          /** Release any owned block for an id outside the current target set. */
          function releaseExtras() {
            if (extraOwned.size === 0) return;
            for (const id of [...extraOwned]) {
              if (!targetSet.has(id)) release(id);
            }
            extraOwned.clear();
          }

          /** Unfollow every target and clear every block this plugin owns. */
          function clearOwned() {
            for (const id of [...followed.keys()]) unfollow(id);
            for (const id of [...owned.keys()]) release(id);
            extraOwned.clear();
          }

          /**
           * Align all target blocks when the target set, setting, reason, or a
           * target store actually changed. Foreign blocks are never overwritten.
           * @param {string} reason - current localized reason.
           */
          function reconcileTargets(reason) {
            releaseExtras();
            for (const id of [...owned.keys()]) {
              if (!targetSet.has(id)) release(id);
            }
            for (const id of [...followed.keys()]) {
              if (!targetSet.has(id)) unfollow(id);
            }
            for (const id of targetList) {
              const store = blocks.storeFor(id);
              if (!followed.has(id)) {
                followed.set(id, store.subscribe(onBlockStoreChange));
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

          /** One coalesced pass; all flags are cleared at the start. */
          function process() {
            const listChanged = listDirty;
            listDirty = false;
            const storeChanged = blockDirty;
            blockDirty = false;
            const off = !chatSource.getSnapshot();
            if (!off) {
              if (lastOff !== false || owned.size > 0 || followed.size > 0 || extraOwned.size > 0) clearOwned();
              lastOff = false;
              return;
            }
            const reason = reasonText();
            const wasOn = lastOff !== true;
            let full = wasOn || lastReason !== reason;
            if (wasOn || listChanged) {
              if (scanTargets()) full = true;
            }
            if (full || storeChanged) reconcileTargets(reason);
            else releaseExtras();
            lastOff = true;
            lastReason = reason;
          }

          /** Run process, collapsing notifications that arrive while we write. */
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
                process();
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
            if (!targetSet.has(id)) extraOwned.add(id);
          }

          preblockChild = preblock;
          const stops = [
            chatSource.subscribe(schedule),
            ctx.sessions.list.subscribe(scheduleList),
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
            extraOwned.clear();
            targetList = [];
            scratchTargets = [];
            targetSet = new Set();
          };
        }, 'dsh-subagent-on-right-sidebar: composer blocks');

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: MODULE_ID,
          locale: NS,
          inject: () => ({ chatPolicy, chatSource, chatAvailability }),
        }, SubagentPanel)), 'dsh-subagent-on-right-sidebar: body');

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: MODULE_ID,
          locale: NS,
        }, SubagentTitle)), 'dsh-subagent-on-right-sidebar: title');

        // Cross-plugin title cell for the shipped ui-subagent chat definition.
        // Keyed by its definition id (not its kind), it affects every tab of
        // that shipped type and nothing else; no import, body, or open change.
        // It shares this bundle's dictionary for the Active/Inactive label.
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: CHAT_TAB_ID,
          locale: NS,
        }, SubagentChatTitle)), 'dsh-subagent-on-right-sidebar: chat tab title');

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
