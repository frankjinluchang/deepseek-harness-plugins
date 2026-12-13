/**
 * Client half of dsh-global-tps: one compact block at the sidebar foot
 * (`sidebar.footer.action`) showing global token throughput — output, uncached
 * input and cached input — over 3 s / 1 min / 10 min / 1 h windows, summed
 * across every Session in the Host process.
 *
 * One shared module-level poll store feeds the block: the sidebar's wide
 * content unmounts when the column collapses to its 56px rail, and a store
 * frozen inside the component would lose the reading across that unmount.
 * Collapsed, the same entry renders a 36px chip whose click — like a click on
 * the block — opens the full matrix card.
 *
 * The width tiers are container queries on the block's own inline size, not
 * window media queries: the sidebar footer row is shared with other plugins'
 * foot actions, so the block's width is its flex share, not the viewport's.
 *
 * The block's placement in that shared row is tunable on the plugin's detail
 * page: an own-row switch and a footer slot order, both stored in the Host
 * row's volatile config. The Host's synced config reference is the live input;
 * a change re-registers the footer entry, which remounts this block (and closes
 * an open card) while the module-level poll store keeps the reading.
 */
window.__ModuleLoader__.load({
  id: 'dsh-global-tps',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'dsh-global-tps'
    const ENDPOINT = '/dsh-global-tps/state.json'
    const POLL_MS = 300
    /** Stable id the trigger points at with `aria-controls`. */
    const CARD_ID = 'dsh-global-tps-card'

    /** Window rows of the Host snapshot, with the short row label each renders. */
    const WINDOWS = [
      { key: 's3', label: '3s' },
      { key: 'm1', label: '1m' },
      { key: 'm10', label: '10m' },
      { key: 'h1', label: '1h' },
    ]

    /** Metric columns: snapshot field, full label key, abbreviated label key. */
    const METRICS = [
      { key: 'output', label: 'output', short: 'outputShort' },
      { key: 'input', label: 'input', short: 'inputShort' },
      { key: 'cacheRead', label: 'cache', short: 'cacheShort' },
    ]

    /**
     * Inline client dictionaries. They must stay key-for-key and value-for-value
     * identical to `locale/<language>.json` minus its `meta` object.
     */
    const EN = {
      title: 'Global token speed',
      output: 'Output',
      input: 'Uncached input',
      cache: 'Cached input',
      outputShort: 'out',
      inputShort: 'in',
      cacheShort: 'cache',
      expand: 'Expand global token speed',
      collapse: 'Collapse global token speed',
      close: 'Close global token speed',
      'reading.one': '\u26A1 {tps} tok/s \u00B7 {sessions} session',
      'reading.other': '\u26A1 {tps} tok/s \u00B7 {sessions} sessions',
      'config.heading': 'Sidebar placement',
      'config.description': 'Choose where the block sits in the sidebar footer. Both values save to this bundle and apply live.',
      'config.ownRow.label': 'Own row above the footer',
      'config.ownRow.description': 'On: the block takes a full-width first line of the footer action area, so the shared foot row wraps it above other plugins\u2019 cards, such as the cost meter whose first row is Balance. Off: the block stays inline in the footer row.',
      'config.ownRow.default': 'Default: on',
      'config.order.label': 'Footer order',
      'config.order.description': 'Slot order used while the block sits inline. Lower values come first; the cost meter registers 0 and the default -10 already precedes it. Slot order alone cannot split another plugin\u2019s card, which is why the own-row control is separate.',
      'config.order.unit': 'slot order',
      'config.order.inlineOnly': 'Applies only while the block is inline. With own row on, the block always registers first and this value is kept for later.',
      'config.order.default': 'Default: -10',
      'status.loading': 'Loading the sidebar placement\u2026',
      'status.unavailable': 'This deployment does not serve the global-tps settings namespace, so the placement cannot be edited here.',
      'status.readOnly': 'These values are read-only in this deployment.',
      'status.saved': 'Saved. The footer updates immediately; an open card closes when the placement is re-applied.',
      'status.refused': 'The Host refused the change; the values shown are the ones still in force.',
      'error.invalidOrder': 'Footer order must be a whole number between -9999 and 9999.',
      'action.save': 'Save',
      'action.saving': 'Saving\u2026',
      'action.reset': 'Reset',
    }
    const ZH = {
      title: '\u5168\u5C40 Token \u901F\u5EA6',
      output: '\u8F93\u51FA',
      input: '\u975E\u7F13\u5B58\u8F93\u5165',
      cache: '\u7F13\u5B58\u8F93\u5165',
      outputShort: '\u51FA',
      inputShort: '\u5165',
      cacheShort: '\u7F13\u5B58',
      expand: '\u5C55\u5F00\u5168\u5C40 Token \u901F\u5EA6',
      collapse: '\u6536\u8D77\u5168\u5C40 Token \u901F\u5EA6',
      close: '\u5173\u95ED\u5168\u5C40 Token \u901F\u5EA6',
      'reading.one': '\u26A1 {tps} tok/s \u00B7 {sessions} \u4E2A\u4F1A\u8BDD',
      'reading.other': '\u26A1 {tps} tok/s \u00B7 {sessions} \u4E2A\u4F1A\u8BDD',
      'config.heading': '\u4FA7\u8FB9\u680F\u4F4D\u7F6E',
      'config.description': '\u9009\u62E9\u533A\u5757\u5728\u4FA7\u8FB9\u680F\u5E95\u90E8\u7684\u4F4D\u7F6E\u3002\u4E24\u4E2A\u503C\u90FD\u4F1A\u4FDD\u5B58\u5230\u8FD9\u4E2A\u63D2\u4EF6\u5305\u5E76\u5373\u65F6\u751F\u6548\u3002',
      'config.ownRow.label': '\u5728\u5E95\u90E8\u533A\u57DF\u72EC\u5360\u4E00\u884C',
      'config.ownRow.description': '\u5F00\u542F\uFF1A\u533A\u5757\u5360\u636E\u5E95\u90E8\u64CD\u4F5C\u533A\u7684\u6574\u884C\u9996\u884C\uFF0C\u5171\u4EAB\u7684\u5E95\u90E8\u884C\u4F1A\u6362\u884C\uFF0C\u628A\u5B83\u653E\u5728\u5176\u4ED6\u63D2\u4EF6\u7684\u5361\u7247\uFF08\u4F8B\u5982\u9996\u884C\u4E3A Balance \u7684 cost meter\uFF09\u4E0A\u65B9\u3002\u5173\u95ED\uFF1A\u533A\u5757\u4FDD\u6301\u5185\u8054\u5728\u5E95\u90E8\u884C\u4E2D\u3002',
      'config.ownRow.default': '\u9ED8\u8BA4\uFF1A\u5F00\u542F',
      'config.order.label': '\u5E95\u90E8\u987A\u5E8F',
      'config.order.description': '\u533A\u5757\u5185\u8054\u65F6\u4F7F\u7528\u7684\u69FD\u4F4D\u987A\u5E8F\u3002\u6570\u503C\u8D8A\u5C0F\u8D8A\u9760\u524D\uFF1Bcost meter \u6CE8\u518C\u4E3A 0\uFF0C\u9ED8\u8BA4\u503C -10 \u5DF2\u7ECF\u6392\u5728\u5B83\u524D\u9762\u3002\u4EC5\u9760\u69FD\u4F4D\u987A\u5E8F\u65E0\u6CD5\u62C6\u5206\u5176\u4ED6\u63D2\u4EF6\u7684\u5361\u7247\uFF0C\u56E0\u6B64\u201C\u72EC\u5360\u4E00\u884C\u201D\u662F\u5355\u72EC\u7684\u63A7\u5236\u9879\u3002',
      'config.order.unit': '\u69FD\u4F4D\u987A\u5E8F',
      'config.order.inlineOnly': '\u4EC5\u5728\u533A\u5757\u5185\u8054\u65F6\u751F\u6548\u3002\u5F00\u542F\u201C\u72EC\u5360\u4E00\u884C\u201D\u65F6\u533A\u5757\u59CB\u7EC8\u6700\u5148\u6CE8\u518C\uFF0C\u6B64\u503C\u4F1A\u4FDD\u7559\u4F9B\u4E4B\u540E\u4F7F\u7528\u3002',
      'config.order.default': '\u9ED8\u8BA4\uFF1A-10',
      'status.loading': '\u6B63\u5728\u52A0\u8F7D\u4FA7\u8FB9\u680F\u4F4D\u7F6E\u2026',
      'status.unavailable': '\u5F53\u524D\u90E8\u7F72\u672A\u63D0\u4F9B global-tps \u8BBE\u7F6E\u547D\u540D\u7A7A\u95F4\uFF0C\u65E0\u6CD5\u5728\u6B64\u7F16\u8F91\u4F4D\u7F6E\u3002',
      'status.readOnly': '\u5F53\u524D\u90E8\u7F72\u4E2D\u8FD9\u4E9B\u503C\u4E3A\u53EA\u8BFB\u3002',
      'status.saved': '\u5DF2\u4FDD\u5B58\u3002\u5E95\u90E8\u4F1A\u7ACB\u5373\u66F4\u65B0\uFF1B\u91CD\u65B0\u5E94\u7528\u4F4D\u7F6E\u65F6\u5DF2\u6253\u5F00\u7684\u5361\u7247\u4F1A\u5173\u95ED\u3002',
      'status.refused': 'Host \u62D2\u7EDD\u4E86\u6B64\u6B21\u66F4\u6539\uFF1B\u663E\u793A\u7684\u4ECD\u662F\u5F53\u524D\u751F\u6548\u7684\u503C\u3002',
      'error.invalidOrder': '\u5E95\u90E8\u987A\u5E8F\u5FC5\u987B\u662F -9999 \u5230 9999 \u4E4B\u95F4\u7684\u6574\u6570\u3002',
      'action.save': '\u4FDD\u5B58',
      'action.saving': '\u6B63\u5728\u4FDD\u5B58\u2026',
      'action.reset': '\u91CD\u7F6E',
    }

    /**
     * Block styles. The sidebar foot renders no plugin stylesheet of its own,
     * so the entry carries one `<style>` child (a `<style>` child must be
     * text). Design tokens only; the card is the only positioned element.
     */
    const STYLE_TEXT = [
      '.dgt-root { display: contents; }',
      '.dgt-block { box-sizing: border-box; flex: 1 1 200px; min-width: 0; container-type: inline-size; display: block; width: auto; margin: 4px 0 2px; padding: 6px 8px; border: 0; border-top: 0.5px solid var(--dsw-alias-border-l3); border-radius: 0; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 11px; line-height: 16px; text-align: left; cursor: pointer; font-variant-numeric: tabular-nums; }',
      '.dgt-block:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: -2px; border-radius: var(--dsw-radius-sm); }',
      '@media (hover: hover) { .dgt-block:hover { background: var(--dsw-alias-interactive-bg-hover); border-radius: var(--dsw-radius-sm); } }',
      '.dgt-body { display: block; }',
      '.dgt-matrix { display: block; }',
      '.dgt-head, .dgt-row { display: grid; grid-template-columns: minmax(0, 0.9fr) repeat(3, minmax(0, 1fr)); column-gap: 4px; }',
      '.dgt-head { color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 14px; align-items: start; }',
      '.dgt-row { align-items: baseline; }',
      '.dgt-num { text-align: right; font-variant-numeric: tabular-nums; }',
      '.dgt-col { min-width: 0; text-align: right; overflow-wrap: anywhere; }',
      '.dgt-window { color: var(--dsw-alias-label-secondary); }',
      '.dgt-label-short { display: none; }',
      '.dgt-summary { display: none; }',
      '.dgt-sum { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }',
      '@container (max-width: 209.99px) { .dgt-body { font-size: 10px; line-height: 15px; } .dgt-head, .dgt-row { column-gap: 3px; } .dgt-label-full { display: none; } .dgt-label-short { display: inline; } }',
      '@container (max-width: 129.99px) { .dgt-matrix { display: none; } .dgt-summary { display: block; } }',
      '.dgt-chip { flex: none; display: grid; place-items: center; width: 36px; height: 36px; margin: 2px; padding: 0; border: 0; border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 16px; line-height: 1; cursor: pointer; }',
      '.dgt-chip[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-hover); }',
      '@media (hover: hover) { .dgt-chip:hover { background: var(--dsw-alias-interactive-bg-hover); } }',
      '.dgt-chip:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: -2px; }',
      '.dgt-card { position: fixed; z-index: 30; box-sizing: border-box; display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 10px 12px; max-height: 60vh; overflow-y: auto; overscroll-behavior: contain; border: 0.5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-elevation-prominent); font-size: 11px; line-height: 16px; font-variant-numeric: tabular-nums; animation: dgt-card-in 150ms ease-out; }',
      '@keyframes dgt-card-in { from { opacity: 0; transform: translateY(4px); } }',
      '@media (prefers-reduced-motion: reduce) { .dgt-card { animation: none; } }',
      '.dgt-card:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }',
      '.dgt-card-title { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 12px; line-height: 18px; }',
      '.dgt-card-heading { display: flex; flex-direction: column; gap: 2px; min-width: 0; }',
      '.dgt-card-sub { color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 14px; }',
      '.dgt-card-close { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 20px; height: 20px; margin: 0; padding: 0; border: 0; border-radius: var(--dsw-radius-sm); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 14px; line-height: 1; cursor: pointer; }',
      '@media (hover: hover) { .dgt-card-close:hover { background: var(--dsw-alias-interactive-bg-hover); } }',
      '.dgt-card-close:focus-visible { outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: -2px; }',
      '.dgt-card-head, .dgt-card-row { display: grid; grid-template-columns: minmax(0, 0.9fr) repeat(3, minmax(0, 1fr)); column-gap: 6px; }',
      '.dgt-card-head { color: var(--dsw-alias-label-secondary); font-size: 10px; line-height: 14px; align-items: start; }',
      '.dgt-card-row { align-items: baseline; }',
      '.dgt-card-col { min-width: 0; text-align: right; overflow-wrap: anywhere; }',
      // Placement: the footer action list is one flex row shared with other
      // plugins, so `above` makes our block its own full-width line and the
      // `:has()` rule lets that one row wrap while such a block is mounted.
      '.dgt-root[data-dgt-placement="above"] .dgt-block { flex: 0 0 100%; order: -1; }',
      ':where(:has(> [data-slot="sidebar.footer.action"] .dgt-root[data-dgt-placement="above"])) { flex-wrap: wrap; align-content: flex-start; }',
      '.dgt-cell { box-sizing: border-box; display: flex; flex-direction: column; gap: 16px; width: 100%; min-width: 0; color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px; }',
      '.dgt-cell-title { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }',
      '.dgt-note { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 1.5; }',
      '.dgt-field { display: flex; flex-direction: column; gap: 6px; padding: 12px 0; }',
      '.dgt-field + .dgt-field { border-top: 0.5px solid var(--dsw-alias-border-l2); }',
      '.dgt-field-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }',
      '.dgt-field-label { color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 500; line-height: 1.5; }',
      '.dgt-field-value { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }',
      '.dgt-description, .dgt-default { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 1.5; }',
      '.dgt-input { box-sizing: border-box; width: 160px; height: 34px; padding: 0 12px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 1.5; }',
      '.dgt-input:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); }',
      '.dgt-input:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }',
      '.dgt-switch { box-sizing: border-box; position: relative; flex: 0 0 auto; width: 36px; height: 20px; padding: 2px; border: 0; border-radius: 999px; background: var(--dsw-alias-border-l3); cursor: pointer; }',
      '.dgt-switch[aria-checked="true"] { background: var(--dsw-alias-brand-primary); }',
      '.dgt-switch:disabled { cursor: default; opacity: 0.5; }',
      '.dgt-switch:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 2px; }',
      '.dgt-switch-thumb { display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-switch-thumb); transition: transform 120ms ease; }',
      '.dgt-switch[aria-checked="true"] .dgt-switch-thumb { background: var(--dsw-alias-label-primary-foreground); transform: translateX(16px); }',
      '.dgt-alert { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 1.5; }',
      '.dgt-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding-top: 16px; }',
      '.dgt-button { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; height: 28px; padding: 0 12px; border: 0; border-radius: var(--dsw-radius-sm); font: inherit; font-size: 12px; line-height: 18px; cursor: pointer; background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }',
      '.dgt-outline { border: 0.5px solid var(--dsw-alias-border-l3); background: transparent; color: var(--dsw-alias-label-primary); }',
      '.dgt-button:disabled, .dgt-outline:disabled { opacity: 0.4; cursor: default; }',
      '.dgt-save { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; height: auto; padding: 5px 14px; border: 0; border-radius: var(--dsw-radius-md); background: var(--dsw-alias-label-primary); color: var(--dsw-alias-bg-layer-3); font-size: 13px; line-height: 1.5; }',
      '.dgt-button:focus-visible { outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 1px; }',
      '@media (hover: hover) { .dgt-outline:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); } }',
    ].join('\n')

    /* ── placement config ────────────────────────────────────────────────── */

    /** Shipped placement when no synced config reference is resolvable. */
    const OWN_ROW_DEFAULT = true
    const FOOTER_ORDER_DEFAULT = -10
    const FOOTER_ORDER_MIN = -9999
    const FOOTER_ORDER_MAX = 9999
    /**
     * Registration order used while `ownRow` is on. `footerOrder` is ignored in
     * that mode: the block must always register first so its full-width line
     * cannot land below another plugin's card (the cost meter registers at `0`,
     * so any configured `0` or positive order would put it first instead).
     */
    const ABOVE_ORDER = -9999

    /**
     * Footer placement shared by every mounted instance. The Host row's
     * volatile config is the source of truth; a config change re-registers the
     * footer entry, and the remounted component reads this value rather than a
     * prop (the re-injection path has no per-instance prop channel).
     */
    let footerPlacement = { above: OWN_ROW_DEFAULT, order: FOOTER_ORDER_DEFAULT }

    /**
     * Coerce one footer-order value to the integer slot order the Host schema
     * accepts: finite, whole, and inside the schema bounds. Anything unusable
     * falls back to the shipped default instead of breaking the registration.
     * @param value - the raw synced value.
     * @returns the slot order used for the sidebar registration.
     */
    function footerOrderOf(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return FOOTER_ORDER_DEFAULT
      return Math.min(FOOTER_ORDER_MAX, Math.max(FOOTER_ORDER_MIN, Math.round(value)))
    }

    /**
     * Read the synced config references (`apply(ctx, config)`).
     *
     * Each field is a `Volatile` reference with `get()` and `subscribe()`, not a
     * plain value; an absent reference (an older Host, or the offline harness's
     * default boot) means the shipped defaults. The Host schema already
     * validates writes, so this only defends against a missing or unusable ref.
     * @param config - the synced config object, when the Host supplies one.
     * @returns `{ above, order }`.
     */
    function placementOf(config) {
      const ownRow = config === null || config === undefined ? undefined : config.ownRow
      const footerOrder = config === null || config === undefined ? undefined : config.footerOrder
      const above = ownRow !== null && typeof ownRow === 'object' && typeof ownRow.get === 'function'
        ? ownRow.get()
        : undefined
      const order = footerOrder !== null && typeof footerOrder === 'object' && typeof footerOrder.get === 'function'
        ? footerOrder.get()
        : undefined
      return {
        above: typeof above === 'boolean' ? above : OWN_ROW_DEFAULT,
        order: footerOrderOf(order),
      }
    }

    /** Whether two placements would register the identical footer entry. */
    function samePlacement(left, right) {
      return left.above === right.above && left.order === right.order
    }

    /**
     * The slot order the footer registration uses. Above mode always registers
     * at {@link ABOVE_ORDER} and ignores the configured footer order; inline
     * mode uses it.
     * @param current - the placement read from the synced config.
     * @returns the effective slot order.
     */
    function registrationOrder(current) {
      return current.above ? ABOVE_ORDER : current.order
    }

    /* ── shared store ────────────────────────────────────────────────────── */

    /** Last published reading; null until the first successful snapshot. */
    let reading = null
    /** Slot components subscribed through `useSyncExternalStore`. */
    const listeners = new Set()

    function subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }

    function getReading() {
      return reading
    }

    /** Read the shared reading; rerenders the caller on the next change. */
    function useReading() {
      return React.useSyncExternalStore(subscribe, getReading)
    }

    /** Coerce one counter to a usable non-negative finite rate. */
    function rate(value) {
      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
    }

    /** Coerce one snapshot window to its four counters. */
    function windowOf(source) {
      const source_ = source !== null && typeof source === 'object' ? source : {}
      return { s3: rate(source_.s3), m1: rate(source_.m1), m10: rate(source_.m10), h1: rate(source_.h1) }
    }

    /** Whether one series carries all four finite window rates. */
    function isSeries(source) {
      return source !== null && typeof source === 'object' && !Array.isArray(source)
        && WINDOWS.every(window => typeof source[window.key] === 'number' && Number.isFinite(source[window.key]))
    }

    /**
     * Reduce one route payload to the values this block renders. Any partial,
     * array, or non-object payload yields null, so a transient malformed reply
     * keeps the last good reading on screen instead of blanking it to zeros.
     */
    function normalize(data) {
      if (data === null || typeof data !== 'object' || Array.isArray(data)) return null
      if (!isSeries(data.output) || !isSeries(data.input) || !isSeries(data.cacheRead)) return null
      const sessions = typeof data.sessions === 'number'
        ? data.sessions
        : Array.isArray(data.sessions) ? data.sessions.length : undefined
      if (sessions === undefined || !Number.isInteger(sessions) || sessions < 0) return null
      return {
        output: windowOf(data.output),
        input: windowOf(data.input),
        cacheRead: windowOf(data.cacheRead),
        sessions,
      }
    }

    /** Whether two readings would render identically through the display formatter. */
    function sameReading(left, right) {
      if (left === null || right === null) return false
      if (left.sessions !== right.sessions) return false
      for (const metric of METRICS) {
        for (const window of WINDOWS) {
          if (formatRate(left[metric.key][window.key]) !== formatRate(right[metric.key][window.key])) return false
        }
      }
      return true
    }

    /** Publish a changed reading to every mounted subscriber. */
    function publish(next) {
      reading = next
      for (const listener of [...listeners]) listener()
    }

    /**
     * Start the one poll loop: read the route every POLL_MS, aborting the
     * previous request, skipping hidden tabs and swallowing transient errors.
     * Publish only when a rendered value changed — `updatedAt` alone does not
     * re-render the block.
     * @returns the loop's disposer for `ctx.effect`.
     */
    function startPolling() {
      let disposed = false
      let pending = null
      const read = async () => {
        if (disposed || document.hidden) return
        pending?.abort()
        const controller = new AbortController()
        pending = controller
        try {
          const response = await fetch(ENDPOINT, {
            cache: 'no-store',
            credentials: 'same-origin',
            signal: controller.signal,
          })
          if (!response.ok) return
          const data = await response.json()
          if (disposed || controller.signal.aborted) return
          const next = normalize(data)
          if (next !== null && !sameReading(reading, next)) publish(next)
        } catch {
          // A transient Host restart must not surface as a page error; the
          // last reading simply stays until the route answers again.
        }
      }
      read()
      const timer = setInterval(read, POLL_MS)
      return () => {
        disposed = true
        clearInterval(timer)
        pending?.abort()
        pending = null
      }
    }

    /* ── rendering ───────────────────────────────────────────────────────── */

    /**
     * Format one rate for a matrix cell: short enough for a narrow metric
     * column, never scientific notation, never more than four characters.
     */
    function formatRate(value) {
      const number = rate(value)
      if (number >= 999500) return `${Math.round(number / 100000) / 10}M`
      if (number >= 10000) return `${Math.round(number / 1000)}k`
      if (number >= 1000) return `${Math.round(number / 100) / 10}k`
      if (number >= 10) return String(Math.round(number))
      if (number > 0) return String(Math.round(number * 10) / 10)
      return '0'
    }

    /**
     * Windows × metrics matrix at the block's full and abbreviated tiers:
     * metric columns, one window row each, so the four windows read top to
     * bottom and the three rates sit side by side.
     */
    function matrix(t, current) {
      return h('span', { className: 'dgt-matrix' },
        h('span', { className: 'dgt-head' },
          h('span', { key: 'corner', 'aria-hidden': 'true' }),
          ...METRICS.map(metric => h('span', { key: metric.key, className: 'dgt-col' },
            h('span', { className: 'dgt-label-full' }, t(metric.label)),
            h('span', { className: 'dgt-label-short' }, t(metric.short))))),
        ...WINDOWS.map(window => h('span', { key: window.key, className: 'dgt-row' },
          h('span', { className: 'dgt-window' }, window.label),
          ...METRICS.map(metric => h('span', { key: metric.key, className: 'dgt-num' },
            formatRate(current[metric.key][window.key]))))))
    }

    /** One-line fallback for a block squeezed below its matrix tier. */
    function summary(t, current) {
      const text = t(current.sessions === 1 ? 'reading.one' : 'reading.other', {
        tps: formatRate(current.output.s3),
        sessions: String(current.sessions),
      })
      return h('span', { className: 'dgt-summary' }, h('span', { className: 'dgt-sum' }, text))
    }

    /** Full matrix card body: title, window durations, metric columns, close. */
    function cardBody(t, current, close) {
      return [
        h('div', { key: 'title', className: 'dgt-card-title' },
          h('span', { className: 'dgt-card-heading' },
            h('span', null, t('title')),
            h('span', { className: 'dgt-card-sub' }, '3 / 60 / 600 / 3600 s')),
          h('button', {
            key: 'close',
            type: 'button',
            className: 'dgt-card-close',
            'aria-label': t('close'),
            onClick: close,
          }, '\u00D7')),
        h('div', { key: 'head', className: 'dgt-card-head' },
          h('span', { key: 'corner', 'aria-hidden': 'true' }),
          ...METRICS.map(metric => h('span', { key: metric.key, className: 'dgt-card-col' }, t(metric.label)))),
        ...WINDOWS.map(window => h('div', { key: window.key, className: 'dgt-card-row' },
          h('span', { className: 'dgt-window' }, window.label),
          ...METRICS.map(metric => h('span', { key: metric.key, className: 'dgt-num' },
            formatRate(current[metric.key][window.key]))))),
      ]
    }

    /* ── settings cell ───────────────────────────────────────────────────── */

    /**
     * Seed one draft from a ready settings section. The slot order stays as
     * input text so an intermediate value the user is typing is never
     * rewritten; the save path parses and bounds it once.
     * @param value - the namespace's accepted values.
     * @returns the draft text pair.
     */
    function seedPlacement(value) {
      const source = value !== null && typeof value === 'object' ? value : {}
      return {
        ownRow: source.ownRow === false ? 'false' : 'true',
        order: typeof source.footerOrder === 'number' && Number.isFinite(source.footerOrder)
          ? String(source.footerOrder)
          : String(FOOTER_ORDER_DEFAULT),
      }
    }

    /** The shipped-default draft the Reset action stages; it writes nothing. */
    function defaultPlacement() {
      return { ownRow: String(OWN_ROW_DEFAULT), order: String(FOOTER_ORDER_DEFAULT) }
    }

    /**
     * The keyed `plugins.bundle.config` cell on this bundle's own detail page.
     * The page dispatches the cell only on the bundle's page and passes
     * `view: 'page'`; the summary pass renders nothing. Every hook runs before
     * the gate so the summary and page passes keep an identical hook order.
     * @param props - slot props.
     * @param props.view - `summary` renders no cell; `page` renders the form.
     * @param props.t - localized copy for this bundle's namespace.
     * @param props.form - the shared form over the `global-tps` Host namespace.
     * @returns the form, or null on the summary pass.
     */
    function TpsSettingsCell({ view, t, form }) {
      // The controller's methods need their receiver, and uSES resubscribes
      // whenever `subscribe` identity changes, so both seats are memoized to
      // one stable pair per form rather than handing uSES the bare methods.
      const subscribe = React.useCallback(listener => form.subscribe(listener), [form])
      const getSnapshot = React.useCallback(() => form.getSnapshot(), [form])
      const snapshot = React.useSyncExternalStore(subscribe, getSnapshot)

      const [edit, setEdit] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const [outcome, setOutcome] = React.useState(null)

      if (view !== 'page') return null

      const status = snapshot === undefined || snapshot === null || typeof snapshot.status !== 'string'
        ? 'loading'
        : snapshot.status
      const ready = status === 'ready'
      const writable = ready && snapshot.writable !== false
      const disabled = !ready || !writable
      const value = snapshot === undefined || snapshot === null ? undefined : snapshot.value
      // The accepted section identity. A save's accepted view (or a refusal's
      // recovery read) changes the revision or the value, which drops a stale
      // staged draft instead of saving it against a document it never saw.
      const seedKey = ready ? `${String(snapshot.revision)}|${JSON.stringify(value ?? null)}` : ''
      const baseline = ready ? seedPlacement(value) : defaultPlacement()
      const shown = edit !== null && edit.seedKey === seedKey ? edit : baseline
      const dirty = ready && (shown.ownRow !== baseline.ownRow || shown.order !== baseline.order)

      /** Stage a draft edit against the snapshot currently on screen. */
      const stage = (patch) => {
        setEdit({ seedKey, ownRow: shown.ownRow, order: shown.order, ...patch })
        setOutcome(null)
      }

      /** Stage the shipped defaults for review; Save performs the write. */
      const reset = () => {
        if (disabled || saving) return
        setEdit({ seedKey, ...defaultPlacement() })
        setOutcome(null)
      }

      /** Validate the draft and submit both fields as one atomic write. */
      const save = () => {
        if (disabled || saving) return
        const order = Number(shown.order)
        if (shown.order.trim() === '' || !Number.isInteger(order)
          || order < FOOTER_ORDER_MIN || order > FOOTER_ORDER_MAX) {
          setOutcome({ kind: 'invalid' })
          return
        }
        setSaving(true)
        setOutcome(null)
        const ops = [
          { op: 'set', path: ['ownRow'], value: shown.ownRow === 'true' },
          { op: 'set', path: ['footerOrder'], value: order },
        ]
        form.mutate(ops, snapshot.revision).then(
          (accepted) => {
            setSaving(false)
            setEdit(null)
            setOutcome({ kind: accepted === true ? 'saved' : 'refused' })
          },
          () => {
            setSaving(false)
            setEdit(null)
            setOutcome({ kind: 'refused' })
          },
        )
      }

      const note = outcome === null
        ? null
        : outcome.kind === 'invalid'
          ? h('p', { className: 'dgt-alert', role: 'alert' }, t('error.invalidOrder'))
          : outcome.kind === 'refused'
            ? h('p', { className: 'dgt-alert', role: 'alert' }, t('status.refused'))
            : h('p', { className: 'dgt-note', role: 'status' }, t('status.saved'))

      const ownRowField = h('div', { key: 'own-row', className: 'dgt-field' },
        h('div', { className: 'dgt-field-head' },
          h('span', { className: 'dgt-field-label', id: 'dgt-own-row-label' }, t('config.ownRow.label')),
          h('button', {
            type: 'button',
            className: 'dgt-switch',
            role: 'switch',
            'aria-checked': shown.ownRow === 'true' ? 'true' : 'false',
            'aria-label': t('config.ownRow.label'),
            'aria-describedby': 'dgt-own-row-description',
            disabled,
            onClick: () => { stage({ ownRow: shown.ownRow === 'true' ? 'false' : 'true' }) },
          }, h('span', { className: 'dgt-switch-thumb' }))),
        h('p', { className: 'dgt-description', id: 'dgt-own-row-description' }, t('config.ownRow.description')),
        h('span', { className: 'dgt-default' }, t('config.ownRow.default')))

      const orderField = h('div', { key: 'order', className: 'dgt-field' },
        h('div', { className: 'dgt-field-head' },
          h('label', { className: 'dgt-field-label', htmlFor: 'dgt-footer-order' }, t('config.order.label')),
          h('span', { className: 'dgt-description' }, t('config.order.unit'))),
        h('div', { className: 'dgt-field-value' },
          h('input', {
            id: 'dgt-footer-order',
            className: 'dgt-input',
            type: 'number',
            inputMode: 'numeric',
            step: 1,
            min: FOOTER_ORDER_MIN,
            max: FOOTER_ORDER_MAX,
            // Above mode always registers first, so the order value has no
            // effect there; keep it stored and editable again inline.
            disabled: disabled || shown.ownRow === 'true',
            'aria-describedby': 'dgt-footer-order-description',
            value: shown.order,
            onChange: (event) => { stage({ order: event.target.value }) },
          })),
        h('p', { className: 'dgt-description', id: 'dgt-footer-order-description' }, t('config.order.description')),
        shown.ownRow === 'true'
          ? h('p', { className: 'dgt-description' }, t('config.order.inlineOnly'))
          : null,
        h('span', { className: 'dgt-default' }, t('config.order.default')))

      return h('div', { className: 'dgt-cell', 'data-dgt-config': '' },
        h('style', { key: 'style' }, STYLE_TEXT),
        h('h3', { className: 'dgt-cell-title' }, t('config.heading')),
        h('p', { className: 'dgt-note' }, t('config.description')),
        status === 'loading' ? h('p', { className: 'dgt-note' }, t('status.loading')) : null,
        status === 'unavailable' ? h('p', { className: 'dgt-note' }, t('status.unavailable')) : null,
        ready && !writable ? h('p', { className: 'dgt-note' }, t('status.readOnly')) : null,
        ready ? [ownRowField, orderField] : null,
        ready
          ? h('div', { className: 'dgt-actions' },
            h('button', {
              type: 'button',
              className: 'dgt-save',
              disabled: disabled || saving || !dirty,
              'aria-busy': saving ? 'true' : undefined,
              onClick: save,
            }, saving ? t('action.saving') : t('action.save')),
            h('button', {
              type: 'button',
              className: 'dgt-button dgt-outline',
              disabled: disabled || saving,
              onClick: reset,
            }, t('action.reset')))
          : null,
        note)
    }

    /**
     * Sidebar-foot entry. Receives only the column state (`wide`); the
     * reading arrives from the shared store.
     */
    function TpsPanel({ wide, t }) {
      const current = useReading()
      const [open, setOpen] = React.useState(false)
      const [anchor, setAnchor] = React.useState(null)
      const [placement, setPlacement] = React.useState(null)
      const cardRef = React.useRef(null)

      // A collapse/expand swaps the trigger element, so an open card's geometry
      // no longer belongs to anything on screen.
      React.useEffect(() => {
        setOpen(false)
        setPlacement(null)
      }, [wide])

      React.useEffect(() => {
        if (!open) return undefined
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          dismiss(true)
        }
        const onPointerDown = (event) => {
          const target = event.target
          const element = target !== null && typeof target === 'object' && typeof target.closest === 'function'
            ? target
            : null
          if (element !== null
            && (element.closest('[data-dgt-card]') !== null || element.closest('[data-dgt-trigger]') !== null)) return
          dismiss(true)
        }
        document.addEventListener('keydown', onKeyDown, true)
        document.addEventListener('pointerdown', onPointerDown, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown, true)
          document.removeEventListener('pointerdown', onPointerDown, true)
        }
      }, [open, anchor])

      // Focus moves into the dialog when it opens, so the announced role and
      // its content are reachable without a Tab press.
      React.useEffect(() => {
        if (!open) return undefined
        const card = cardRef.current
        if (card !== null && typeof card.focus === 'function') card.focus({ preventScroll: true })
        return undefined
      }, [open])

      /** Close the card and return focus to the trigger that opened it. */
      function dismiss(restoreFocus) {
        setOpen(false)
        setPlacement(null)
        if (restoreFocus && anchor !== null && anchor.isConnected && typeof anchor.focus === 'function') {
          anchor.focus({ preventScroll: true })
        }
      }

      /** Open the card above the clicked trigger, or close it. */
      function toggle(event) {
        if (open) {
          dismiss(true)
          return
        }
        const element = event.currentTarget
        const rect = element.getBoundingClientRect()
        const viewportWidth = Number(globalThis.innerWidth) > 0 ? Number(globalThis.innerWidth) : 390
        const viewportHeight = Number(globalThis.innerHeight) > 0 ? Number(globalThis.innerHeight) : 640
        const width = Math.min(280, Math.max(180, viewportWidth - 16))
        const left = Math.max(8, Math.min(rect.left, viewportWidth - width - 8))
        // The card opens above the trigger, but its own 60vh cap must not push
        // its top edge off a short viewport.
        const bottom = Math.max(8, Math.min(viewportHeight - rect.top + 6, viewportHeight * 0.4 - 8))
        setAnchor(element)
        setPlacement({ left: Math.round(left), bottom: Math.round(bottom), width: Math.round(width) })
        setOpen(true)
      }

      // The foot stays empty until the first snapshot, so the block never
      // flashes a zero matrix while the route is still warming up.
      if (current === null) return null

      const label = t(open ? 'collapse' : 'expand')
      const shared = {
        type: 'button',
        'data-dgt-trigger': '',
        'aria-expanded': open ? 'true' : 'false',
        'aria-controls': CARD_ID,
        'aria-label': label,
        title: t('title'),
        onClick: toggle,
      }
      const trigger = wide
        ? h('button', { ...shared, key: 'trigger', className: 'dgt-block', 'data-dsh-global-tps': 'block' },
          h('span', { className: 'dgt-body' }, matrix(t, current), summary(t, current)))
        : h('button', { ...shared, key: 'trigger', className: 'dgt-chip', 'data-dsh-global-tps': 'chip' },
          h('span', { 'aria-hidden': 'true' }, '\u26A1'))

      return h('div', {
        className: 'dgt-root',
        'data-dgt-placement': footerPlacement.above ? 'above' : 'inline',
      },
        h('style', { key: 'style' }, STYLE_TEXT),
        trigger,
        open && placement !== null
          ? h('div', {
            key: 'card',
            className: 'dgt-card',
            'data-dgt-card': '',
            role: 'dialog',
            id: CARD_ID,
            tabIndex: -1,
            ref: cardRef,
            'aria-label': t('title'),
            style: {
              left: `${placement.left}px`,
              bottom: `${placement.bottom}px`,
              width: `${placement.width}px`,
            },
          }, cardBody(t, current, () => dismiss(true)))
          : null)
    }

    return {
      name: 'dsh-global-tps',
      inject: ['slots', 'locale', 'configForms'],
      /**
       * Register the dictionaries, the shared poll, the placement cell, and the
       * footer entry.
       *
       * The footer entry is re-registered whenever the synced volatile config
       * changes placement: the old registration is disposed and the slot is
       * re-injected with the new `order`. `startPolling` and the reading store
       * stay at module scope, so the remount does not lose data — but it does
       * unmount the block, which closes an open card. That is the documented
       * cost of applying a placement change live.
       * @param ctx - client root context.
       * @param config - synced config refs for this row (`ownRow`,
       *   `footerOrder`); each is a `Volatile` with `get()`/`subscribe()`.
       */
      apply(ctx, config) {
        ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'dsh-global-tps: locale en')
        ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'dsh-global-tps: locale zh')
        ctx.effect(() => startPolling(), 'dsh-global-tps: state poll')

        // The settings cell edits the `global-tps` row's namespace, while the
        // cell itself is keyed by the package name the Plugins page dispatches.
        const form = ctx.configForms.get('global-tps')
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: 'dsh-global-tps',
          locale: NS,
          inject: () => ({ form }),
        }, TpsSettingsCell))

        footerPlacement = placementOf(config)
        /** Disposer of the live footer registration, if one is installed. */
        let disposeFooter
        /** Dispose the old footer entry and register the current placement. */
        const registerFooter = () => {
          if (typeof disposeFooter === 'function') disposeFooter()
          disposeFooter = ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
            name: 'sidebar.footer.action',
            id: 'global-tps',
            order: registrationOrder(footerPlacement),
            locale: NS,
          }, TpsPanel))
        }
        ctx.effect(() => {
          registerFooter()
          const disposers = []
          for (const ref of [config === null || config === undefined ? undefined : config.ownRow,
            config === null || config === undefined ? undefined : config.footerOrder]) {
            if (ref !== null && typeof ref === 'object' && typeof ref.subscribe === 'function') {
              const dispose = ref.subscribe(() => {
                // Both fields are written before either subscriber runs, so one
                // callback already sees the complete new placement; the second
                // one finds it identical and does not re-register.
                const next = placementOf(config)
                if (samePlacement(next, footerPlacement)) return
                footerPlacement = next
                registerFooter()
              })
              if (typeof dispose === 'function') disposers.push(dispose)
            }
          }
          return () => {
            for (const dispose of disposers) dispose()
            if (typeof disposeFooter === 'function') disposeFooter()
            disposeFooter = undefined
          }
        }, 'dsh-global-tps: sidebar foot entry')
      },
    }
  },
})
