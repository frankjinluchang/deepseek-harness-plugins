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
    ].join('\n')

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

      return h('div', { className: 'dgt-root' },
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
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'dsh-global-tps: locale en')
        ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'dsh-global-tps: locale zh')
        ctx.effect(() => startPolling(), 'dsh-global-tps: state poll')
        ctx.effect(() => ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'global-tps',
          order: -10,
          locale: NS,
        }, TpsPanel)), 'dsh-global-tps: sidebar foot entry')
      },
    }
  },
})
