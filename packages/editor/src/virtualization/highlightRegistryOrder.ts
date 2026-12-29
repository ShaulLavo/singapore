import type { HighlightRegistry } from './virtualizedTextViewTypes'

type RegistryEntry = readonly [name: string, highlight: Highlight]

// WORKAROUND (WebKit): the engine sorts the highlights over a text box by priority while it
// collects them in registry order. When one arrives after a higher priority, WebKit without
// afc112e9b57d (1 December 2026) computes the wrong insertion index: it paints in the wrong order,
// or underflows and kills the page. Registering in ascending priority never reaches that insertion.
// Chromium and Firefox do not need this. See docs/display/browser-quirks.md.

type OwnNames = () => readonly string[]

const pendingRegistries = new WeakMap<HighlightRegistry, OwnNames[]>()
let webKit: boolean | null = null

/**
 * Call after registering a highlight or changing its priority. A changed priority can tie with
 * highlights it was sorted past, so that caller also passes its declared order.
 */
export function scheduleHighlightPriorityOrder(
  registry: HighlightRegistry | null,
  ownNames?: OwnNames,
): void {
  if (!registry?.entries) return
  webKit ??= globalThis.CSS?.supports?.('-webkit-nbsp-mode', 'space') ?? false
  if (!webKit) return

  const pending = pendingRegistries.get(registry)
  if (pending) {
    if (ownNames) pending.push(ownNames)
    return
  }
  const owners = ownNames ? [ownNames] : []
  pendingRegistries.set(registry, owners)
  /**
   * @justification Sorts once per registry however many highlights one update registers. Microtasks
   * drain before the browser paints, so WebKit never paints the unsorted registry.
   */
  queueMicrotask(() => {
    pendingRegistries.delete(registry)
    orderHighlights(registry)
    for (const names of owners) orderHighlights(registry, undefined, names())
  })
}

/**
 * Sorts the registry by ascending priority, then by `layerOf`. Highlights named in `ownNames`
 * follow that order wherever both tie; everything else keeps its place among its equals.
 */
export function orderHighlights(
  registry: HighlightRegistry,
  layerOf: (name: string, highlight: Highlight) => number = () => 0,
  ownNames: readonly string[] = [],
): void {
  if (!registry.entries) return

  const current = Array.from(registry.entries())
  const ordered = placeOwnHighlights(
    current.toSorted(
      ([leftName, left], [rightName, right]) =>
        left.priority - right.priority || layerOf(leftName, left) - layerOf(rightName, right),
    ),
    ownNames,
  )

  // Re-registering repaints a highlight, so everything already in sequence stays where it is.
  let settled = 0
  for (const [name] of current) if (name === ordered[settled]![0]) settled++
  const misplaced = ordered.slice(settled)
  for (const [name] of misplaced) registry.delete(name)
  for (const [name, highlight] of misplaced) registry.set(name, highlight)
}

// `ownNames` is already sorted by priority, so refilling the slots its highlights occupy keeps
// the whole sequence sorted without moving another editor's highlights.
function placeOwnHighlights(
  sorted: readonly RegistryEntry[],
  ownNames: readonly string[],
): readonly RegistryEntry[] {
  if (ownNames.length === 0) return sorted
  const highlights = new Map(sorted)
  const own = ownNames.filter((name) => highlights.has(name))
  const slots = new Set(own)
  let next = 0
  return sorted.map((entry) => {
    if (!slots.has(entry[0])) return entry
    const name = own[next++]!
    return [name, highlights.get(name)!]
  })
}
