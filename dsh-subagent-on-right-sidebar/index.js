/**
 * Host half of dsh-subagent-on-right-sidebar.
 *
 * Declares the bundle's one shared Config field — `allowSubagentChat`, volatile
 * and defaulting to false — so the settings service can persist the user's
 * choice into this row and sync it live to the Client half. This module owns no
 * service, tool, command, route, or Session state. It also suppresses the
 * auto-generated generic settings form, because the Client half contributes a
 * dedicated `plugins.bundle.config` cell on this bundle's own detail page.
 *
 * @module dsh-subagent-on-right-sidebar
 */

import { createRequire } from 'node:module'
import { join } from 'node:path'

/** Stable Cordis plugin name, matching the bundle patch row id `subagent-on-right-sidebar`. */
export const name = 'subagent-on-right-sidebar'

/**
 * Resolve the config-schema library (`@deepseek-ai/schemastery`) without a
 * bundle-local `node_modules`, using the Host's own resolution graph:
 *
 * 1. the plugin's own location, for an install that did fetch dependencies;
 * 2. the running process entry (`process.argv[1]`), which is inside the Harness;
 * 3. `$DSH_HARNESS_CHECKOUT` (the offline suite) through the pnpm workspace's
 *    hoisted store.
 *
 * A bare standard-schema object would not do: the loader only treats a config
 * change as volatile-only when `schema['~standard'].vendor === 'schemastery'`
 * and it can read `meta`/`type`/`dict`, and the settings service needs
 * `toJSON()` plus those fields to describe the namespace. The Host that loads
 * the bundle always has the library in its own resolution graph, so resolve
 * from the Host — offline, and stable across restarts.
 *
 * @returns {object|undefined} the library, or `undefined` when no anchor
 *   resolves it. `Config` is then undefined: the loader skips validation and
 *   the Client half treats chat as off by default.
 */
function resolveSchemaLibrary() {
  const anchors = [import.meta.url, process.argv[1]]
  const checkout = process.env.DSH_HARNESS_CHECKOUT
  if (typeof checkout === 'string' && checkout.length > 0) {
    anchors.push(join(checkout, 'node_modules', '.pnpm', 'node_modules', '__dsh_plugin_anchor__.js'))
  }
  for (const anchor of anchors) {
    if (typeof anchor !== 'string' || anchor.length === 0) continue
    try {
      const loaded = createRequire(anchor)('@deepseek-ai/schemastery')
      if (typeof loaded?.object === 'function') return loaded
      if (typeof loaded?.default?.object === 'function') return loaded.default
    } catch {
      // The next anchor may be the one inside the Host installation.
    }
  }
  return undefined
}

/** Schema library `Config` is built from; `undefined` when unresolved. */
export const schemaLibrary = resolveSchemaLibrary()

/** The resolved library, or `undefined`: the Client half keeps its default-off behavior. */
const z = schemaLibrary

/**
 * Shared config for this row. The field is volatile, so a settings edit
 * commits in place and reaches the browser's synced config reference without
 * remounting the row. `allowSubagentChat` defaults to false: sub-agent chat is
 * locked in the Web UI until the user enables it on the plugin detail page.
 */
export const Config = z === undefined ? undefined : z.object({
  allowSubagentChat: z.boolean().default(false).volatile(),
})

/**
 * Log a warning without assuming the context carries a logger.
 * @param ctx - the plugin context.
 * @param message - the warning.
 * @returns {void}
 */
function warn(ctx, message) {
  const logger = ctx.get?.('logger') ?? ctx.logger
  if (logger !== undefined && typeof logger.warn === 'function') logger.warn(message)
}

/**
 * Message of a thrown value without assuming it is an `Error`.
 * @param {unknown} error - the thrown value.
 * @returns {string} its message or its string form.
 */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Keep the row loadable. The only Host contribution is suppressing the generic
 * auto-generated settings form for this row, because the Client half renders a
 * dedicated cell on the plugin detail page. Guarded, because a policy conflict
 * must not fail boot; a deployment with no settings service keeps the generic
 * form. It registers no tool, command, route, or Session state.
 * @param ctx - the Host plugin context.
 * @returns {void}
 */
export function apply(ctx) {
  ctx.inject(['settings'], child => child.effect(() => {
    try {
      return child.settings.configure({ auto: false }, ctx.fiber)
    } catch (error) {
      warn(ctx, `${name}: the automatic settings page could not be suppressed: ${errorMessage(error)}`)
      return () => {}
    }
  }))
}
