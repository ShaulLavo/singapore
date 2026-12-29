import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { orderHighlights } from '../src/virtualization/highlightRegistryOrder'
import type { HighlightRegistry } from '../src/virtualization/virtualizedTextViewTypes'

const highlights = new Map<string, Highlight>()
const registrations: string[] = []
const registry: HighlightRegistry = {
  set: (name, highlight) => {
    registrations.push(name)
    highlights.set(name, highlight)
  },
  delete: (name) => highlights.delete(name),
  entries: () => highlights.entries(),
}

class MockHighlight extends Set<AbstractRange> {
  priority = 0
}

beforeEach(() => {
  vi.stubGlobal('Highlight', MockHighlight)
})
afterEach(() => {
  highlights.clear()
  registrations.length = 0
  vi.unstubAllGlobals()
})

function register(entries: Record<string, number>): void {
  for (const [name, priority] of Object.entries(entries)) {
    const highlight = new Highlight()
    highlight.priority = priority
    highlights.set(name, highlight)
  }
}

it('re-registers only what follows the late low priority', () => {
  register({ base: 0, token: 0, error: 3, semantic: 2 })
  orderHighlights(registry)
  expect([...highlights.keys()]).toEqual(['base', 'token', 'semantic', 'error'])
  expect(registrations).toEqual(['error'])
})

it('leaves a sorted registry alone and keeps equal priorities in place', () => {
  register({ find: -100, first: 0, second: 0, error: 3 })
  orderHighlights(registry)
  expect([...highlights.keys()]).toEqual(['find', 'first', 'second', 'error'])
  expect(registrations).toEqual([])
})

function ranks(order: Record<string, number>): (highlight: Highlight) => number | undefined {
  const byHighlight = new Map(
    Object.entries(order).map(([name, rank]) => [highlights.get(name), rank]),
  )
  return (highlight) => byHighlight.get(highlight)
}

it('places own highlights around the syntax colors and leaves another editor alone', () => {
  register({ mineB: 0, theirs: 0, token: 0, mineA: 0, base: 0 })
  orderHighlights(registry, ranks({ base: -1, token: 0, mineA: 1, mineB: 2 }))
  expect([...highlights.keys()]).toEqual(['base', 'theirs', 'token', 'mineA', 'mineB'])
})

it('settles when two editors order the same registry in turn', () => {
  register({ firstRange: 0, secondRange: 0, token: 0 })
  const first = ranks({ token: 0, firstRange: 1 })
  const second = ranks({ token: 0, secondRange: 1 })
  orderHighlights(registry, first)
  orderHighlights(registry, second)
  registrations.length = 0
  orderHighlights(registry, first)
  orderHighlights(registry, second)
  expect(registrations).toEqual([])
  expect([...highlights.keys()]).toEqual(['token', 'firstRange', 'secondRange'])
})
