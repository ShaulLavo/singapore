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

it('orders one owner among its own slots without moving another owner', () => {
  register({ mineB: 2, theirs: 2, mineA: 2 })
  const own = ['mineA', 'mineB'].map((name) => highlights.get(name)!)
  orderHighlights(registry, () => 0, own)
  expect([...highlights.keys()]).toEqual(['mineA', 'theirs', 'mineB'])
})

it('leaves a highlight in place when another editor took over its name', () => {
  register({ shared: 1, mine: 2 })
  const own = Array.from(highlights.values())
  register({ other: 2, shared: 3 })
  orderHighlights(registry, () => 0, own)
  expect(Array.from(highlights.values(), (highlight) => highlight.priority)).toEqual([2, 2, 3])
})
