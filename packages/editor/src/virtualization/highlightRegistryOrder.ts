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

/** Ranks syntax colors among highlights of equal priority. An owner ranks its own around it. */
export const SHARED_TOKEN_RANK = 0

/**
 * Sorts the registry by ascending priority. Where priorities tie, `rankOf` orders the caller's own
 * highlights and the shared syntax colors. It returns undefined for another editor's highlight, which
 * then keeps its place relative to the syntax colors.
 */
export function orderHighlights(
  registry: HighlightRegistry,
  rankOf?: (highlight: Highlight) => number | undefined,
): void {
  if (!registry.entries) return

  const current = Array.from(registry.entries())
  const byPriority = current.toSorted(([, left], [, right]) => left.priority - right.priority)
  const ordered = rankOf ? orderTies(byPriority, rankOf) : byPriority

  // Re-registering repaints a highlight, so everything already in sequence stays where it is.
  let settled = 0
  for (const [name] of current) if (name === ordered[settled]![0]) settled++
  const misplaced = ordered.slice(settled)
  for (const [name] of misplaced) registry.delete(name)
  for (const [name, highlight] of misplaced) registry.set(name, highlight)
}

// Editors that share a registry would keep moving past each other if each sorted its highlights to
// the end of a tie, so nothing moves while the caller's own are already in order.
function orderTies(
  byPriority: readonly RegistryEntry[],
  rankOf: (highlight: Highlight) => number | undefined,
): readonly RegistryEntry[] {
  const rank = (highlight: Highlight) => rankOf(highlight) ?? SHARED_TOKEN_RANK
  const compare = ([, left]: RegistryEntry, [, right]: RegistryEntry) =>
    left.priority - right.priority || rank(left) - rank(right)
  const ranked = byPriority.filter(([, highlight]) => rankOf(highlight) !== undefined)
  const settled = ranked.every(
    (entry, index) => index === 0 || compare(ranked[index - 1]!, entry) <= 0,
  )
  return settled ? byPriority : byPriority.toSorted(compare)
}
