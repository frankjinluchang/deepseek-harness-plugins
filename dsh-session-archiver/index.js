/**
 * Host half of dsh-session-archiver.
 *
 * The bundle exists for its Web-GUI page, so this module owns no service, tool,
 * command, route, or config. The archive flag it edits is already durable in the
 * workspace registry: `workspace.json` -> `global.archivedSessionIds`, written by
 * `ctx.workspaceRegistry.archiveSession` / `unarchiveSession`
 * (`packages/workspace/workspace/src/index.ts`). The client half calls the stock
 * `uiWorkspace` service, which reaches those same endpoints, so there is no
 * plugin-owned archive store to seed, migrate, or reconcile: uninstalling the
 * bundle removes the page and leaves every archived session archived.
 *
 * @module dsh-session-archiver
 */

/** Stable Cordis plugin name, matching the bundle patch row id `session-archiver`. */
export const name = 'session-archiver'

/**
 * Keep the row loadable. The Host half contributes nothing on purpose: adding a
 * `Config`, a tool, or a route here would duplicate state the registry already
 * owns.
 * @returns {void}
 */
export function apply() {}
