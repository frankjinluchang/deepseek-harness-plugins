/**
 * Client half of dsh-session-archiver: one "Session archive" page on this plugin's
 * own Plugins detail page over DSH's NATIVE archive flag.
 *
 * WHY a page and not a store
 * The archive set is already durable and global: `workspace.json` ->
 * `global.archivedSessionIds`, written by `ctx.workspaceRegistry.archiveSession()`
 * / `unarchiveSession()` (`packages/workspace/workspace/src/index.ts:447,468,543`).
 * This bundle owns no archive state, no file, and no migration. It reads the
 * stock `sessions` and `workspaces` snapshots and writes through the stock
 * `uiWorkspace` client service (`packages/client/ui-workspace/src/client/navigation.ts:418-425`),
 * so the stock session list, the "Archived only" filter, the row actions, and
 * the Undo toast keep working exactly as before, and uninstalling the bundle
 * leaves every archived session archived.
 *
 * WHAT the page adds
 * Multi-select over the archive flag: filter tabs (Active / Archived / All), a
 * text search over title + cwd, an age threshold persisted in localStorage,
 * "Select old sessions" (visible unarchived sessions whose last activity is
 * older than N days), per-row and bulk Archive/Restore, live counts, and a
 * busy-locked action surface. A session refused because it is running
 * (`workspace/session-active`) is surfaced with the explicit retry "Stop
 * activity and archive", which asks for confirmation and then calls
 * `archiveSession(id, { stopActivity: true })`. Restoring never resumes stopped
 * activity, and DSH has no session deletion, so the page never offers one.
 *
 * WHAT rows it lists
 * The page lists the same conversations as the stock sidebar: Sessions whose
 * `origin` is neither `subagent` nor `side` (`packages/client/ui-workspace/src/
 * client/tree.ts:255`). The `sessions` catalog also carries delegated child
 * Sessions, which the stock list attaches under their parent instead of
 * showing as rows, so they are hidden here by default; "Include subagent
 * sessions" reveals them for archive management. Ordinary forks stay listed:
 * they may carry a `parentId` but no delegated `origin`
 * (`packages/api/session-controller/src/client/sessions/lineage.ts:64`).
 *
 * Plain browser bundle (no build step): it self-registers with the page's
 * module loader and requests React, the only module-table entry it needs. Data
 * arrives through the framework's global `useSessions` / `useWorkspaces`
 * standard props; no Harness client package is imported from this artifact.
 *
 * @module dsh-session-archiver/client
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-archiver',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState } = React;

    /** Dictionary namespace: the profile row id. */
    const NS = 'session-archiver';
    /**
     * The npm package name is also the loader entry id and this bundle's
     * `plugins.bundle.config` cell key: the page dispatches the cell by this
     * exact package name and renders it only on this bundle's own page.
     */
    const MODULE_ID = 'dsh-session-archiver';

    /** localStorage key of the persisted age threshold; the component owns no other storage. */
    const AGE_STORAGE_KEY = 'dsh-session-archiver:age-days';
    /** Default "older than" threshold in days; the page seeds the field with it. */
    const DEFAULT_AGE_DAYS = 30;
    /** Smallest accepted age threshold: "older than 0 days" would select everything. */
    const MIN_AGE_DAYS = 1;
    /** Rows rendered at once; the rest arrive through "Show more". */
    const PAGE_SIZE = 100;
    /** One day in epoch milliseconds, matching `updatedAt`. */
    const DAY_MS = 24 * 60 * 60 * 1000;
    /** Filter tabs in display order. */
    const FILTERS = ['active', 'archived', 'all'];
    /**
     * Session origins the stock conversation list never renders as rows: a
     * subagent child appears under its parent's catalog and a side
     * conversation opens from its source Session's Sidebar.
     */
    const DELEGATED_ORIGINS = new Set(['subagent', 'side']);

    /** English dictionary; the locale files carry the matching page keys. */
    const en = {
      'title': 'Session archive',
      'intro': 'Archive sessions you no longer need. Archiving uses the native DSH registry flag: archived sessions stay on disk, stay restorable, and leave every session list that shares this profile.',
      'note.native': 'Archiving is durable and profile-wide, and it clears the session pin. The stock session list keeps its "Archived only" filter, per-row actions, and Undo toast; this page only adds batch and age-based selection.',
      'controls.aria': 'Archive page controls',
      'filter.aria': 'Session filter',
      'filter.active': 'Active',
      'filter.archived': 'Archived',
      'filter.all': 'All',
      'subagents.label': 'Include subagent sessions',
      'subagents.hidden': 'Hiding {n} subagent/side sessions from this page to match the stock conversation list.',
      'subagents.shown': 'Including {n} subagent/side sessions.',
      'search.label': 'Search',
      'search.placeholder': 'Title or working directory',
      'age.label': 'Older than (days)',
      'age.hint': '"Select old sessions" uses {days} days as the threshold.',
      'age.invalid': 'Enter a whole number of days, 1 or more.',
      'selectOld': 'Select old sessions',
      'selection.clear': 'Clear selection',
      'counts.total': 'Total',
      'counts.matching': 'Matching',
      'counts.archived': 'Archived',
      'counts.selected': 'Selected',
      'bulk.archive': 'Archive selected ({n})',
      'bulk.restore': 'Restore selected ({n})',
      'bulk.archiving': 'Archiving…',
      'bulk.restoring': 'Restoring…',
      'row.archive': 'Archive',
      'row.restore': 'Restore',
      'row.archived': 'Archived',
      'row.untitled': 'Untitled session',
      'row.never': 'No activity',
      'row.select': 'Select {title}',
      'list.aria': 'Sessions',
      'empty.catalog': 'This profile has no sessions yet.',
      'empty.subagents': 'Only subagent and side sessions are listed for this profile. Include them to archive or restore them.',
      'empty.archived': 'No archived sessions match the current filters.',
      'empty.filters': 'No sessions match the current filters.',
      'phase.loading': 'Loading sessions…',
      'phase.workspaces': 'Loading the profile archive state…',
      'showing': 'Showing {shown} of {total}.',
      'showMore': 'Show {n} more',
      'notice.archived': 'Archived {n}.',
      'notice.restored': 'Restored {n}.',
      'notice.selectedOld': 'Selected {n} sessions older than the threshold.',
      'notice.noneArchive': 'Nothing was archived: {failed} failed.',
      'notice.noneRestore': 'Nothing was restored: {failed} failed.',
      'notice.partialArchive': 'Archived {succeeded} of {total}; {failed} failed.',
      'notice.partialRestore': 'Restored {succeeded} of {total}; {failed} failed.',
      'error.activeOne': '{title} is running, so it was not archived.',
      'error.activeMany': '{n} sessions are running, so they were not archived.',
      'error.archiveMixed': 'Archiving failed for {failed} sessions; {active} of them are running. Stop their activity to archive them.',
      'error.archiveFailed': 'Archiving failed for {failed} sessions.',
      'error.restoreFailed': 'Restoring failed for {failed} sessions.',
      'stop.action': 'Stop activity and archive',
      'stop.confirmTitle': 'Stop running activity and archive?',
      'stop.confirmBody': 'Archiving {title} stops its running work now. Restoring the session later does not resume that work.',
      'stop.confirmBodyBulk': 'Archiving these {n} sessions stops their running work now. Restoring them later does not resume that work.',
      'stop.confirm': 'Stop activity and archive',
      'stop.cancel': 'Cancel',
      'action.dismiss': 'Dismiss',
    };

    /** Chinese dictionary; key-for-key the same as {@link en}. */
    const zh = {
      'title': '会话归档',
      'intro': '在这里归档不再需要的会话。归档使用 DSH 原生的注册表标记：归档的会话仍保存在磁盘上、随时可以恢复，并会从共享同一配置的会话列表中隐藏。',
      'note.native': '归档是持久且配置全局的，同时会清除会话的置顶。原生的“仅归档”筛选、行内归档操作与撤销提示仍然保留；此页面只增加批量选择与按时间选择。',
      'controls.aria': '归档页面控件',
      'filter.aria': '会话筛选',
      'filter.active': '未归档',
      'filter.archived': '已归档',
      'filter.all': '全部',
      'subagents.label': '包含子代理会话',
      'subagents.hidden': '已从本页隐藏 {n} 个子代理/侧边会话，与原生会话列表一致。',
      'subagents.shown': '正在包含 {n} 个子代理/侧边会话。',
      'search.label': '搜索',
      'search.placeholder': '标题或工作目录',
      'age.label': '早于（天）',
      'age.hint': '“选择旧会话”使用 {days} 天作为阈值。',
      'age.invalid': '请输入 1 或更大的整数天数。',
      'selectOld': '选择旧会话',
      'selection.clear': '清除选择',
      'counts.total': '总数',
      'counts.matching': '匹配',
      'counts.archived': '已归档',
      'counts.selected': '已选择',
      'bulk.archive': '归档所选（{n}）',
      'bulk.restore': '恢复所选（{n}）',
      'bulk.archiving': '正在归档…',
      'bulk.restoring': '正在恢复…',
      'row.archive': '归档',
      'row.restore': '恢复',
      'row.archived': '已归档',
      'row.untitled': '未命名会话',
      'row.never': '无活动',
      'row.select': '选择 {title}',
      'list.aria': '会话列表',
      'empty.catalog': '此配置还没有任何会话。',
      'empty.subagents': '此配置只有子代理和侧边会话。包含它们后即可归档或恢复。',
      'empty.archived': '没有符合当前筛选条件的已归档会话。',
      'empty.filters': '没有符合当前筛选条件的会话。',
      'phase.loading': '正在加载会话…',
      'phase.workspaces': '正在加载配置的归档状态…',
      'showing': '显示 {shown} / {total}。',
      'showMore': '再显示 {n} 个',
      'notice.archived': '已归档 {n} 个。',
      'notice.restored': '已恢复 {n} 个。',
      'notice.selectedOld': '已选择 {n} 个超过阈值的会话。',
      'notice.noneArchive': '没有归档任何会话：{failed} 个失败。',
      'notice.noneRestore': '没有恢复任何会话：{failed} 个失败。',
      'notice.partialArchive': '已归档 {succeeded} / {total} 个，{failed} 个失败。',
      'notice.partialRestore': '已恢复 {succeeded} / {total} 个，{failed} 个失败。',
      'error.activeOne': '{title} 正在运行，因此未归档。',
      'error.activeMany': '{n} 个会话正在运行，因此未归档。',
      'error.archiveMixed': '{failed} 个会话归档失败，其中 {active} 个正在运行；可停止其活动后归档。',
      'error.archiveFailed': '{failed} 个会话归档失败。',
      'error.restoreFailed': '{failed} 个会话恢复失败。',
      'stop.action': '停止活动并归档',
      'stop.confirmTitle': '停止正在运行的活动并归档？',
      'stop.confirmBody': '归档 {title} 会立即停止其正在运行的工作。之后恢复该会话不会恢复这些工作。',
      'stop.confirmBodyBulk': '归档这 {n} 个会话会立即停止它们正在运行的工作。之后恢复这些会话不会恢复这些工作。',
      'stop.confirm': '停止活动并归档',
      'stop.cancel': '取消',
      'action.dismiss': '关闭',
    };

    /**
     * Page stylesheet, rendered beside the page so the bundle injects nothing
     * into `<head>`. Every value is a host design-platform token: the plugin
     * page is inside the `plugins.bundle.config` detail column, so it inherits
     * the host surface instead of drawing its own page chrome.
     */
    const STYLE_TEXT = `
.dsa-page { box-sizing: border-box; display: flex; flex-direction: column; gap: 16px; width: 100%; min-width: 0; color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px; }
.dsa-note { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.dsa-hint { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 1.5; }
.dsa-controls { box-sizing: border-box; display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px 16px; border: 0.5px solid var(--dsw-alias-settings-card-stroke); border-radius: var(--dsw-radius-xl); background: var(--dsw-alias-settings-card-fill); padding: 16px; }
.dsa-tabs { display: inline-flex; gap: 2px; border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-2); padding: 2px; }
.dsa-tab { border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; font: inherit; font-size: 12px; line-height: 18px; padding: 4px 12px; }
.dsa-tab-on { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-weight: 500; }
.dsa-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.dsa-field-label { color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 500; line-height: 1.5; }
.dsa-input { box-sizing: border-box; height: 34px; padding: 0 12px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 1.5; }
.dsa-input:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); }
.dsa-field .dsa-input { width: 200px; }
.dsa-field-age .dsa-input { width: 84px; }
.dsa-field-toggle { gap: 2px; }
.dsa-toggle { display: inline-flex; align-items: center; gap: 6px; }
.dsa-check input, .dsa-toggle input { width: 16px; height: 16px; margin: 0; accent-color: var(--dsw-alias-button-primary-fill); }
.dsa-actions, .dsa-bulk { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dsa-button { height: 28px; padding: 0 12px; border: 0; border-radius: var(--dsw-radius-sm); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
.dsa-outline { border: 0.5px solid var(--dsw-alias-border-l3); background: transparent; color: var(--dsw-alias-label-primary); }
.dsa-danger { background: var(--dsw-alias-state-error-primary); }
.dsa-button:disabled { opacity: 0.4; cursor: default; }
.dsa-counts { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; font-variant-numeric: tabular-nums; }
.dsa-counts b { color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }
.dsa-alert { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent); border-radius: var(--dsw-radius-md); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 18px; padding: 8px 10px; }
.dsa-notice { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dsa-list { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; }
.dsa-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto auto; align-items: center; gap: 12px; border-bottom: 0.5px solid var(--dsw-alias-border-l2); padding: 10px 4px; font-size: 13px; line-height: 20px; }
.dsa-row:last-child { border-bottom: none; }
.dsa-row-archived { background: color-mix(in srgb, var(--dsw-alias-label-secondary) 4%, transparent); }
.dsa-check { display: inline-flex; align-items: center; }
.dsa-row-copy { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.dsa-row-title { overflow-wrap: anywhere; font-weight: 500; }
.dsa-row-cwd { overflow: hidden; color: var(--dsw-alias-label-secondary); font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.dsa-row-when { color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; white-space: nowrap; font-size: 12px; line-height: 18px; }
.dsa-badge { box-sizing: border-box; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 999px; color: var(--dsw-alias-label-secondary); padding: 0 8px; font-size: 11px; line-height: 16px; white-space: nowrap; }
.dsa-empty { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; padding: 24px 4px; text-align: center; }
.dsa-more { display: flex; align-items: center; gap: 12px; }
.dsa-overlay { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 24px; }
.dsa-mask { position: absolute; inset: 0; background: var(--dsw-alias-bg-mask-1); backdrop-filter: var(--dsw-mask-blur); }
.dsa-dialog { box-sizing: border-box; position: relative; z-index: 1; display: flex; flex-direction: column; gap: 12px; width: min(420px, 100%); border-radius: var(--dsw-radius-panel); background: var(--dsw-alias-bg-layer-2); box-shadow: var(--dsw-elevation-prominent); padding: 20px; }
.dsa-dialog-title { margin: 0; color: var(--dsw-alias-label-primary); font-size: 16px; line-height: 24px; font-weight: 500; }
.dsa-dialog-body { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 14px; line-height: 22px; }
.dsa-dialog .dsa-actions { justify-content: flex-end; padding-top: 4px; }
@media (hover: hover) {
.dsa-tab:hover:not(.dsa-tab-on) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dsa-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dsa-button:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.dsa-button.dsa-danger:hover:not(:disabled) { background: var(--dsw-alias-state-error-primary); }
.dsa-outline:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
}
:is(.dsa-button, .dsa-outline):focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 1px; }
.dsa-tab:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 1px; }
.dsa-check input:focus-visible, .dsa-toggle input:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }
`;

    /**
     * Parse the age-threshold input. The field is text (not a number input) so
     * an empty or half-typed value stays visible and simply disables the
     * age-based selection instead of coercing to 0.
     * @param {unknown} text - the raw input value.
     * @returns {number | null} a safe integer >= MIN_AGE_DAYS, or null when invalid.
     */
    function parseAgeDays(text) {
      const trimmed = typeof text === 'string' ? text.trim() : '';
      if (!/^[0-9]+$/.test(trimmed)) return null;
      const days = Number(trimmed);
      return Number.isSafeInteger(days) && days >= MIN_AGE_DAYS ? days : null;
    }

    /**
     * Read the persisted age threshold.
     * @returns {string} the value to seed the field with; a stored value that is
     *   no longer valid (or unreadable storage) falls back to the default.
     */
    function readStoredAge() {
      try {
        const stored = window.localStorage?.getItem(AGE_STORAGE_KEY);
        if (typeof stored === 'string' && parseAgeDays(stored) !== null) return String(parseAgeDays(stored));
      } catch (_storageUnavailable) {
        // A read-only or absent localStorage keeps the default.
      }
      return String(DEFAULT_AGE_DAYS);
    }

    /**
     * Persist an accepted age threshold. Only valid values are written, so a
     * half-typed input never clobbers the stored preference.
     * @param {string} text - the accepted input text.
     * @returns {void}
     */
    function storeAge(text) {
      try {
        window.localStorage?.setItem(AGE_STORAGE_KEY, text);
      } catch (_storageUnavailable) {
        // Persistence is a convenience; the page still works without it.
      }
    }

    /**
     * The title to render for one session row; a missing durable title falls
     * back to the derived display title and then to localized copy, never to a
     * raw id.
     * @param {object | undefined} row - a `SessionSummary` from the sessions snapshot.
     * @param {string} untitled - localized placeholder.
     * @returns {string} the display title.
     */
    function sessionTitle(row, untitled) {
      const durable = row !== undefined && row !== null && typeof row.title === 'string' ? row.title.trim() : '';
      if (durable !== '') return durable;
      const display = row !== undefined && row !== null && typeof row.displayTitle === 'string' ? row.displayTitle.trim() : '';
      return display !== '' ? display : untitled;
    }

    /**
     * One session's working directory, or '' when the host projected none.
     * @param {object | undefined} row - a `SessionSummary`.
     * @returns {string} the cwd.
     */
    function cwdOf(row) {
      return row !== undefined && row !== null && typeof row.cwd === 'string' ? row.cwd : '';
    }

    /**
     * Whether the stock conversation list hides this Session. Delegation is
     * classified by `origin`, never by `parentId`: an ordinary fork may retain
     * its source id but is still a top-level row
     * (`packages/api/session-controller/src/client/sessions/lineage.ts:64`).
     * @param {object | undefined} row - a `SessionSummary`.
     * @returns {boolean} true for subagent and side Sessions.
     */
    function delegatedOf(row) {
      return row !== undefined && row !== null && DELEGATED_ORIGINS.has(row.origin);
    }

    /**
     * `updatedAt` is `max(createdAt, lastPromptAt)` in epoch milliseconds
     * (`packages/api/session-controller/src/list.ts:339-341`). A malformed row
     * reads as "no activity" rather than sorting as 1970.
     * @param {object | undefined} row - a `SessionSummary`.
     * @returns {number} epoch milliseconds, or 0 when unknown.
     */
    function activityOf(row) {
      const value = row !== undefined && row !== null ? row.updatedAt : undefined;
      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
    }

    /**
     * Format one activity timestamp in local time. Deterministic on purpose: no
     * locale-dependent date formatter, so the rendered row and its test double
     * agree.
     * @param {number} value - epoch milliseconds.
     * @returns {string} `YYYY-MM-DD HH:mm`.
     */
    function formatTimestamp(value) {
      const date = new Date(value);
      const pad = number => String(number).padStart(2, '0');
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    /**
     * The Host refusal code behind one thrown archive/restore failure.
     *
     * The client service throws `WorkspaceArchiveError` with `rpcError`;
     * plugin bundles do not share error-class identity, so this duck-types the
     * shape instead of using `instanceof`, and additionally accepts a bare
     * `code` for a Remote-style rejection.
     * @param {unknown} error - the rejection value.
     * @returns {string | undefined} the failure code, when one is present.
     */
    function refusalCode(error) {
      if (error === null || typeof error !== 'object') return undefined;
      const rpcError = error.rpcError;
      if (rpcError !== null && typeof rpcError === 'object' && typeof rpcError.code === 'string') return rpcError.code;
      if (typeof error.code === 'string') return error.code;
      return undefined;
    }

    /**
     * The success/failure summary line after one batch.
     * @param {'archive' | 'restore'} kind - the action the batch ran.
     * @param {number} succeeded - rows the Host accepted.
     * @param {number} failed - rows the Host refused or the transport dropped.
     * @returns {{ key: string, params: object }} localized copy reference.
     */
    function summaryNotice(kind, succeeded, failed) {
      if (failed === 0) return { key: kind === 'archive' ? 'notice.archived' : 'notice.restored', params: { n: succeeded } };
      if (succeeded === 0) return { key: kind === 'archive' ? 'notice.noneArchive' : 'notice.noneRestore', params: { failed } };
      return {
        key: kind === 'archive' ? 'notice.partialArchive' : 'notice.partialRestore',
        params: { succeeded, failed, total: succeeded + failed },
      };
    }

    /**
     * Union two id lists without reordering the first.
     * @param {readonly string[]} current - the current selection.
     * @param {readonly string[]} added - ids to add.
     * @returns {string[]} the union in first-seen order.
     */
    function unionIds(current, added) {
      const seen = new Set(current);
      const next = [...current];
      for (const id of added) {
        if (seen.has(id)) continue;
        seen.add(id);
        next.push(id);
      }
      return next;
    }

    /**
     * One selectable session row projected from the two snapshots.
     * @typedef {object} ArchiveRow
     * @property {string} id - session id.
     * @property {string} title - display title.
     * @property {string} cwd - working directory, or ''.
     * @property {number} updatedAt - last activity in epoch ms, or 0.
     * @property {boolean} archived - membership in the registry archive set.
     * @property {boolean} delegated - a subagent or side Session the stock
     *   conversation list keeps out of its top-level rows.
     */

    /**
     * Project and sort the catalog: newest activity first, id as the stable
     * tiebreak. Kept outside the component so the rule is testable in one place.
     * @param {object} sessions - the `sessions` list snapshot.
     * @param {readonly string[]} archivedSessionIds - the registry archive set.
     * @param {string} untitled - localized placeholder title.
     * @returns {ArchiveRow[]} rows in display order.
     */
    function projectRows(sessions, archivedSessionIds, untitled) {
      const archived = new Set(Array.isArray(archivedSessionIds) ? archivedSessionIds : []);
      const ids = sessions !== null && typeof sessions === 'object' && Array.isArray(sessions.ids) ? sessions.ids : [];
      const byId = sessions !== null && typeof sessions === 'object' && sessions.byId !== null && typeof sessions.byId === 'object' ? sessions.byId : {};
      const rows = [];
      for (const id of ids) {
        const row = byId[id];
        if (row === undefined || row === null) continue;
        rows.push({
          id,
          title: sessionTitle(row, untitled),
          cwd: cwdOf(row),
          updatedAt: activityOf(row),
          archived: archived.has(id),
          delegated: delegatedOf(row),
        });
      }
      rows.sort((left, right) => right.updatedAt - left.updatedAt
        || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
      return rows;
    }

    /**
     * The "Session archive" page on this plugin's own Plugins detail page.
     *
     * Standard props (framework-injected, never imported):
     * `useSessions` / `useWorkspaces` selector hooks, and `t` from the declared
     * `locale` namespace. The applied `inject` face supplies the two native
     * archive commands, which stay lazy on the client service.
     *
     * The `plugins.bundle.config` cell is keyed by the package name and the
     * owner passes only `{ view: 'page' }`, so no subject gate is needed.
     *
     * @param {object} props - composed `plugins.bundle.config` slot props.
     * @returns {object} the page element tree.
     */
    function SessionArchivePage({ useSessions, useWorkspaces, archiveSession, unarchiveSession, t }) {
      const sessions = useSessions(state => state);
      const workspaces = useWorkspaces(state => state);

      const [filter, setFilter] = useState('active');
      const [query, setQuery] = useState('');
      const [ageText, setAgeText] = useState(readStoredAge);
      const [selection, setSelection] = useState([]);
      const [limit, setLimit] = useState(PAGE_SIZE);
      const [busy, setBusy] = useState(null);
      const [notice, setNotice] = useState(null);
      const [refusal, setRefusal] = useState(null);
      const [stopPrompt, setStopPrompt] = useState(null);
      /**
       * Off by default so the page lists the same top-level conversations as
       * the stock sidebar. Turning it on adds delegated subagent/side rows to
       * the page's data set; counts, search, age selection, and bulk actions
       * all follow that set.
       */
      const [includeSubagents, setIncludeSubagents] = useState(false);

      const catalog = projectRows(sessions, workspaces.archivedSessionIds, t('row.untitled'));
      const delegatedCount = catalog.filter(row => row.delegated).length;
      const rows = includeSubagents ? catalog : catalog.filter(row => !row.delegated);
      const rowIds = new Set(rows.map(row => row.id));
      const archivedSet = new Set(Array.isArray(workspaces.archivedSessionIds) ? workspaces.archivedSessionIds : []);
      const needle = query.trim().toLowerCase();
      const matches = row => needle === ''
        || row.title.toLowerCase().includes(needle)
        || row.cwd.toLowerCase().includes(needle);
      const passesFilter = row => filter === 'all' || (filter === 'archived') === row.archived;
      const visible = rows.filter(row => passesFilter(row) && matches(row));
      const rendered = visible.slice(0, limit);
      // A selection outside the current data set is never actionable: hiding
      // delegated rows must not let a bulk action archive what is not shown.
      const selected = selection.filter(id => rowIds.has(id));
      const selectedSet = new Set(selected);
      const selectedArchivable = selected.filter(id => !archivedSet.has(id));
      const selectedArchived = selected.filter(id => archivedSet.has(id));
      const archivedCount = rows.filter(row => row.archived).length;
      const ready = sessions.phase === 'ready' && workspaces.phase === 'ready';
      const busyNow = busy !== null;
      const ageDays = parseAgeDays(ageText);
      // The age rule is data-set-wide, not view-scoped: "old sessions" must not
      // depend on the tab, search phrase, or "Show more" window on screen. It
      // does follow the subagent toggle, because hidden rows are not archiveable
      // from this page. The action resets the view below so accepted rows show.
      const oldIds = ageDays === null || !ready
        ? []
        : rows.filter(row => !row.archived && row.updatedAt > 0 && row.updatedAt < Date.now() - ageDays * DAY_MS).map(row => row.id);

      /** @param {string} id - row to toggle. */
      const toggleOne = id => {
        if (busyNow) return;
        setSelection(previous => previous.includes(id) ? previous.filter(candidate => candidate !== id) : [...previous, id]);
      };

      /** Select every unarchived session older than the threshold, and show them. */
      const selectOld = () => {
        if (busyNow || oldIds.length === 0) return;
        setSelection(previous => unionIds(previous, oldIds));
        setNotice({ key: 'notice.selectedOld', params: { n: oldIds.length } });
        // The rule is data-set-wide, so bring the accepted rows into view.
        setFilter('active');
        setQuery('');
        setLimit(PAGE_SIZE);
      };

      /**
       * Toggle the delegated rows the stock conversation list never shows.
       * Turning the toggle off prunes any selected delegated id so the
       * selection can never act on a hidden row.
       * @param {object} event - the checkbox change event.
       * @returns {void}
       */
      const toggleSubagents = event => {
        const next = event.target.checked === true;
        setIncludeSubagents(next);
        setLimit(PAGE_SIZE);
        if (next) return;
        const ordinary = new Set(catalog.filter(row => !row.delegated).map(row => row.id));
        setSelection(previous => previous.filter(id => ordinary.has(id)));
      };

      /**
       * The refusal copy for one failed archive batch: active-session refusals
       * carry the explicit stop-activity retry, other failures do not.
       * @param {{ id: string, code?: string }[]} failed - failed attempts.
       * @returns {{ ids: string[], key: string, params: object }} the banner state.
       */
      const archiveRefusal = failed => {
        const active = failed.filter(entry => entry.code === 'workspace/session-active').map(entry => entry.id);
        if (active.length > 0 && active.length === failed.length) {
          if (active.length === 1) {
            const row = rows.find(candidate => candidate.id === active[0]);
            return { ids: active, key: 'error.activeOne', params: { title: row === undefined ? active[0] : row.title } };
          }
          return { ids: active, key: 'error.activeMany', params: { n: active.length } };
        }
        if (active.length > 0) {
          return { ids: active, key: 'error.archiveMixed', params: { failed: failed.length, active: active.length } };
        }
        return { ids: [], key: 'error.archiveFailed', params: { failed: failed.length } };
      };

      /**
       * Run one archive batch: strictly sequential per id, aggregate the
       * outcome, prune the accepted ids from the selection, and keep the
       * refused ids actionable.
       * @param {readonly string[]} ids - sessions to archive.
       * @param {boolean} stopActivity - ask the Host to stop running work instead of refusing.
       * @returns {Promise<void>} completion after every attempt settled.
       */
      const runArchive = async (ids, stopActivity) => {
        if (ids.length === 0 || busyNow) return;
        setBusy({ kind: 'archive', count: ids.length });
        setRefusal(null);
        setStopPrompt(null);
        setNotice(null);
        const succeeded = [];
        const failed = [];
        for (const id of ids) {
          try {
            await archiveSession(id, stopActivity ? { stopActivity: true } : undefined);
            succeeded.push(id);
          } catch (error) {
            failed.push({ id, code: refusalCode(error) });
          }
        }
        const accepted = new Set(succeeded);
        setSelection(previous => previous.filter(id => !accepted.has(id)));
        setBusy(null);
        setNotice(summaryNotice('archive', succeeded.length, failed.length));
        if (failed.length > 0) setRefusal(archiveRefusal(failed));
      };

      /**
       * Run one restore batch; restore has no activity gate and never resumes
       * stopped work.
       * @param {readonly string[]} ids - archived sessions to restore.
       * @returns {Promise<void>} completion after every attempt settled.
       */
      const runRestore = async ids => {
        if (ids.length === 0 || busyNow) return;
        setBusy({ kind: 'restore', count: ids.length });
        setRefusal(null);
        setNotice(null);
        const succeeded = [];
        const failed = [];
        for (const id of ids) {
          try {
            await unarchiveSession(id);
            succeeded.push(id);
          } catch (error) {
            failed.push({ id, code: refusalCode(error) });
          }
        }
        const accepted = new Set(succeeded);
        setSelection(previous => previous.filter(id => !accepted.has(id)));
        setBusy(null);
        setNotice(summaryNotice('restore', succeeded.length, failed.length));
        if (failed.length > 0) setRefusal({ ids: [], key: 'error.restoreFailed', params: { failed: failed.length } });
      };

      /**
       * Count copy, rendered as one row of labeled figures. Every figure is
       * scoped to the current data set: "Total" counts the rows the subagent
       * toggle admits, and "Matching"/"Archived" narrow that same set.
       */
      const countsNode = h('p', { className: 'dsa-counts' },
        h('span', null, t('counts.total'), ' ', h('b', { 'data-count': 'total' }, String(rows.length))),
        h('span', null, t('counts.matching'), ' ', h('b', { 'data-count': 'matching' }, String(visible.length))),
        h('span', null, t('counts.archived'), ' ', h('b', { 'data-count': 'archived' }, String(archivedCount))),
        h('span', null, t('counts.selected'), ' ', h('b', { 'data-count': 'selected' }, String(selected.length))),
      );

      const emptyKey = catalog.length === 0
        ? 'empty.catalog'
        : rows.length === 0 ? 'empty.subagents'
          : filter === 'archived' ? 'empty.archived' : 'empty.filters';

      return h('div', { className: 'dsa-page' },
        h('style', null, STYLE_TEXT),
        h('p', { className: 'dsa-note' }, t('note.native')),
        !ready
          ? h('p', { className: 'dsa-hint', role: 'status' }, sessions.phase === 'ready' ? t('phase.workspaces') : t('phase.loading'))
          : null,
        h('section', { className: 'dsa-controls', 'aria-label': t('controls.aria') },
          h('div', { className: 'dsa-tabs', role: 'group', 'aria-label': t('filter.aria') },
            FILTERS.map(value => h('button', {
              key: value,
              type: 'button',
              className: value === filter ? 'dsa-tab dsa-tab-on' : 'dsa-tab',
              'data-filter': value,
              'aria-pressed': value === filter ? 'true' : 'false',
              onClick: () => {
                setFilter(value);
                setLimit(PAGE_SIZE);
              },
              }, t(`filter.${value}`))),
          ),
          h('label', { className: 'dsa-field dsa-field-toggle' },
            h('span', { className: 'dsa-toggle' },
              h('input', {
                type: 'checkbox',
                checked: includeSubagents,
                disabled: busyNow,
                'data-toggle': 'include-subagents',
                onChange: toggleSubagents,
              }),
              h('span', { className: 'dsa-field-label' }, t('subagents.label')),
            ),
            delegatedCount === 0
              ? null
              : h('span', { className: 'dsa-hint', 'data-count': 'subagents' },
                t(includeSubagents ? 'subagents.shown' : 'subagents.hidden', { n: delegatedCount })),
          ),
          h('label', { className: 'dsa-field' },
            h('span', { className: 'dsa-field-label' }, t('search.label')),
            h('input', {
              type: 'search',
              className: 'dsa-input',
              value: query,
              placeholder: t('search.placeholder'),
              'aria-label': t('search.placeholder'),
              onChange: event => {
                setQuery(event.target.value);
                setLimit(PAGE_SIZE);
              },
            }),
          ),
          h('label', { className: 'dsa-field dsa-field-age' },
            h('span', { className: 'dsa-field-label' }, t('age.label')),
            h('input', {
              type: 'number',
              inputMode: 'numeric',
              className: 'dsa-input',
              value: ageText,
              step: '1',
              min: String(MIN_AGE_DAYS),
              'aria-label': t('age.label'),
              onChange: event => {
                setAgeText(event.target.value);
                setLimit(PAGE_SIZE);
                if (parseAgeDays(event.target.value) !== null) storeAge(String(parseAgeDays(event.target.value)));
              },
            }),
          ),
          h('div', { className: 'dsa-actions' },
            h('button', {
              type: 'button',
              className: 'dsa-button',
              'data-action': 'select-old',
              disabled: ageDays === null || oldIds.length === 0 || busyNow,
              onClick: selectOld,
            }, t('selectOld')),
            h('button', {
              type: 'button',
              className: 'dsa-button dsa-outline',
              'data-action': 'clear-selection',
              disabled: selected.length === 0 || busyNow,
              onClick: () => { setSelection([]); },
            }, t('selection.clear')),
          ),
        ),
        ageDays === null
          ? h('p', { className: 'dsa-alert', role: 'alert' }, t('age.invalid'))
          : h('p', { className: 'dsa-hint' }, t('age.hint', { days: ageDays })),
        countsNode,
        h('div', { className: 'dsa-bulk' },
          h('button', {
            type: 'button',
            className: 'dsa-button',
            'data-action': 'bulk-archive',
            'aria-busy': busy !== null && busy.kind === 'archive' ? 'true' : undefined,
            disabled: !ready || busyNow || selectedArchivable.length === 0,
            onClick: () => { void runArchive(selectedArchivable, false); },
          }, busy !== null && busy.kind === 'archive' ? t('bulk.archiving') : t('bulk.archive', { n: selectedArchivable.length })),
          h('button', {
            type: 'button',
            className: 'dsa-button dsa-outline',
            'data-action': 'bulk-restore',
            'aria-busy': busy !== null && busy.kind === 'restore' ? 'true' : undefined,
            disabled: !ready || busyNow || selectedArchived.length === 0,
            onClick: () => { void runRestore(selectedArchived); },
          }, busy !== null && busy.kind === 'restore' ? t('bulk.restoring') : t('bulk.restore', { n: selectedArchived.length })),
        ),
        notice === null ? null : h('p', { className: 'dsa-notice', role: 'status' }, t(notice.key, notice.params)),
        refusal === null ? null : h('div', { className: 'dsa-alert', role: 'alert' },
          h('span', null, t(refusal.key, refusal.params)),
          refusal.ids.length === 0 ? null : h('button', {
            type: 'button',
            className: 'dsa-button dsa-danger',
            'data-action': 'stop-activity',
            disabled: busyNow || !ready,
            onClick: () => { setStopPrompt({ ids: refusal.ids }); },
          }, t('stop.action')),
          h('button', {
            type: 'button',
            className: 'dsa-button dsa-outline',
            'data-action': 'dismiss-error',
            onClick: () => { setRefusal(null); },
          }, t('action.dismiss')),
        ),
        stopPrompt === null ? null : h('div', { className: 'dsa-overlay', role: 'presentation' },
          h('div', { className: 'dsa-mask', 'aria-hidden': 'true' }),
          h('div', {
            className: 'dsa-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('stop.confirmTitle'),
          },
            h('p', { className: 'dsa-dialog-title' }, t('stop.confirmTitle')),
            h('p', { className: 'dsa-dialog-body' }, stopPrompt.ids.length === 1
              ? t('stop.confirmBody', { title: (rows.find(candidate => candidate.id === stopPrompt.ids[0]) ?? { title: stopPrompt.ids[0] }).title })
              : t('stop.confirmBodyBulk', { n: stopPrompt.ids.length })),
            h('div', { className: 'dsa-actions' },
              h('button', {
                type: 'button',
                className: 'dsa-button dsa-danger',
                'data-action': 'stop-confirm',
                disabled: busyNow,
                onClick: () => { void runArchive(stopPrompt.ids, true); },
              }, busy !== null && busy.kind === 'archive' ? t('bulk.archiving') : t('stop.confirm')),
              h('button', {
                type: 'button',
                className: 'dsa-button dsa-outline',
                'data-action': 'stop-cancel',
                disabled: busyNow,
                onClick: () => { setStopPrompt(null); },
              }, t('stop.cancel')),
            ),
          ),
        ),
        h('ul', { className: 'dsa-list', 'aria-label': t('list.aria') },
          rendered.map(row => h('li', {
            key: row.id,
            className: row.archived ? 'dsa-row dsa-row-archived' : 'dsa-row',
            'data-session-id': row.id,
            'data-archived': row.archived ? 'true' : 'false',
          },
            h('label', { className: 'dsa-check' },
              h('input', {
                type: 'checkbox',
                checked: selectedSet.has(row.id),
                disabled: busyNow,
                'aria-label': t('row.select', { title: row.title }),
                onChange: () => { toggleOne(row.id); },
              }),
            ),
            h('div', { className: 'dsa-row-copy' },
              h('span', { className: 'dsa-row-title' }, row.title),
              row.cwd === '' ? null : h('span', { className: 'dsa-row-cwd', title: row.cwd }, row.cwd),
            ),
            h('span', { className: 'dsa-row-when' }, row.updatedAt > 0 ? formatTimestamp(row.updatedAt) : t('row.never')),
            row.archived ? h('span', { className: 'dsa-badge' }, t('row.archived')) : null,
            h('button', {
              type: 'button',
              className: row.archived ? 'dsa-button dsa-outline' : 'dsa-button',
              'data-action': row.archived ? 'restore' : 'archive',
              disabled: !ready || busyNow,
              onClick: () => {
                if (busyNow) return;
                void (row.archived ? runRestore([row.id]) : runArchive([row.id], false));
              },
            }, row.archived ? t('row.restore') : t('row.archive')),
          )),
        ),
        ready && visible.length === 0 ? h('p', { className: 'dsa-empty' }, t(emptyKey)) : null,
        ready && visible.length > 0 ? h('div', { className: 'dsa-more' },
          h('span', { className: 'dsa-hint' }, t('showing', { shown: rendered.length, total: visible.length })),
          visible.length > rendered.length ? h('button', {
            type: 'button',
            className: 'dsa-button dsa-outline',
            'data-action': 'show-more',
            onClick: () => { setLimit(previous => previous + PAGE_SIZE); },
          }, t('showMore', { n: PAGE_SIZE })) : null,
        ) : null,
      );
    }

    /** The client plugin object the module loader mounts. */
    const plugin = {
      name: 'dsh-session-archiver',
      /**
       * The `uiWorkspace` entry makes the native archive commands waitable: the
       * page must not register a no-op archive action in a composition that has
       * no archive capability. `slots` and `locale` are the registration and
       * dictionary seams.
       */
      inject: ['slots', 'locale', 'uiWorkspace'],
      /**
       * Register the dictionary and the detail-page entry. The registration is
       * a slot injection, so the page lands whenever the owning Plugins-page
       * declarations are on the ledger, in any activation order.
       * @param {object} ctx - the client root context.
       * @returns {void}
       */
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'dsh-session-archiver: dictionaries');

        /**
         * Archive one session through the stock UI service, resolved lazily so
         * an unload/remount cannot hold a stale service. The UI service (not
         * the bare controller) is used deliberately: it also clears the main
         * selection and the stock notice when the archived session is current.
         * @param {string} sessionId - session to archive.
         * @param {{ stopActivity?: boolean } | undefined} options - stop running work instead of refusing.
         * @returns {Promise<void>} completion of the durable write.
         */
        const archiveSession = (sessionId, options) => {
          const service = ctx.get('uiWorkspace');
          if (service === undefined || service === null || typeof service.archiveSession !== 'function') {
            return Promise.reject(new Error('session-archiver: uiWorkspace.archiveSession is unavailable'));
          }
          return service.archiveSession(sessionId, options);
        };

        /**
         * Restore one archived session through the stock UI service.
         * @param {string} sessionId - archived session to restore.
         * @returns {Promise<void>} completion of the durable write.
         */
        const unarchiveSession = sessionId => {
          const service = ctx.get('uiWorkspace');
          if (service === undefined || service === null || typeof service.unarchiveSession !== 'function') {
            return Promise.reject(new Error('session-archiver: uiWorkspace.unarchiveSession is unavailable'));
          }
          return service.unarchiveSession(sessionId);
        };

        // The page lives in this bundle's own Plugins config cell: the page
        // dispatches `plugins.bundle.config` by package name, so no detail-page
        // subject gate and no list id/order are involved.
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: MODULE_ID,
          locale: NS,
          inject: () => ({ archiveSession, unarchiveSession }),
        }, SessionArchivePage));
      },
    };

    return plugin;
  },
});
