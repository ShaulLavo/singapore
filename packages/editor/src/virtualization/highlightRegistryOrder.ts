import type { HighlightRegistry } from './virtualizedTextViewTypes'

type RegistryEntry = readonly [name: string, highlight: Highlight]

// WORKAROUND (WebKit): the engine sorts the highlights over a text box by priority while it
// collects them in registry order. When one arrives after a higher priority, WebKit without
// afc112e9b57d (1 December 2026) computes the wrong insertion index: it paints in the wrong order,
// or underflows and kills the page. Registering in ascending priority never reaches that insertion.
// Chromium and Firefox do not need this. See docs/display/browser-quirks.md.

const pendingRegistries = new WeakSet<HighlightRegistry>()
let webKit: boolean | null = null

/** Call after registering a highlight. */
export function scheduleHighlightPriorityOrder(registry: HighlightRegistry | null): void {
  if (!registry?.entries || pendingRegistries.has(registry)) return
  webKit ??= globalThis.CSS?.supports?.('-webkit-nbsp-mode', 'space') ?? false
  if (!webKit) return

  pendingRegistries.add(registry)
  /**
   * @justification Sorts once per registry however many highlights one update registers. Microtasks
   * drain before the browser paints, so WebKit never paints the unsorted registry.
   */
  queueMicrotask(() => {
    pendingRegistries.delete(registry)
    orderHighlights(registry)
  })
}

/**
 * Sorts the registry by ascending priority, then by `layerOf`. Highlights listed in `own` follow
 * that order wherever both tie; everything else keeps its place among its equals.
 */
export function orderHighlights(
  registry: HighlightRegistry,
  layerOf: (highlight: Highlight) => number = () => 0,
  own: readonly Highlight[] = [],
): void {
  if (!registry.entries) return

  const current = Array.from(registry.entries())
  const ordered = placeOwnHighlights(
    current.toSorted(
      ([, left], [, right]) => left.priority - right.priority || layerOf(left) - layerOf(right),
    ),
    own,
  )

  // Re-registering repaints a highlight, so everything already in sequence stays where it is.
  let settled = 0
  for (const [name] of current) if (name === ordered[settled]![0]) settled++
  const misplaced = ordered.slice(settled)
  for (const [name] of misplaced) registry.delete(name)
  for (const [name, highlight] of misplaced) registry.set(name, highlight)
}

// `own` is already sorted by priority, so refilling the slots its highlights occupy keeps the whole
// sequence sorted without moving another editor's highlights. Two editors can use the same name, and
// the registry then holds only the later one, so ownership goes by object.
function placeOwnHighlights(
  sorted: readonly RegistryEntry[],
  own: readonly Highlight[],
): readonly RegistryEntry[] {
  if (own.length === 0) return sorted
  const entries = new Map(sorted.map((entry) => [entry[1], entry]))
  const ownEntries = own.flatMap((highlight) => {
    const entry = entries.get(highlight)
    return entry ? [entry] : []
  })
  const slots = new Set(ownEntries)
  let next = 0
  return sorted.map((entry) => (slots.has(entry) ? ownEntries[next++]! : entry))
}
