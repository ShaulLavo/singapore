import { describe, expect, it } from 'vitest'
import {
  budgetFor,
  compareBudgets,
  formatViolation,
  measureCounters,
  readBudgets,
  withCounters,
} from './budgets.mjs'

describe('structural counter budgets', () => {
  it('flags counts over budget, stale budgets and unbudgeted counters', () => {
    const violations = compareBudgets(
      { typing: { 'tree.cloneNode.calls': 10, 'buffers.removed.calls': 5 }, gone: {} },
      { typing: { 'tree.cloneNode.calls': 11, 'reads.added.calls': 2 } },
    )
    expect(violations.map((violation) => violation.kind).toSorted()).toEqual([
      'missing-workload',
      'over',
      'stale',
      'unbudgeted',
    ])
    expect(violations.map(formatViolation).join('\n')).toContain('11 exceeds budget 10')
    expect(budgetFor(100, 0.02)).toBe(102)
    expect(budgetFor(1, 0.02)).toBe(2)
  })

  const budgets = readBudgets()
  it.each(Object.keys(budgets.profiles))(
    'keeps every structural counter within the committed %s budget',
    async (profileName) => {
      const measured = await measureCounters(profileName, budgets.seed)
      const violations = compareBudgets(budgets.profiles[profileName], measured)
      expect(violations.map(formatViolation)).toEqual([])
    },
    120000,
  )
})

it('builds a large original batch with one node per Piece and one index write per insertion', async () => {
  await withCounters((factory, counters) => {
    const table = factory.create('ab\n'.repeat(1024))
    const edits = Array.from({ length: 1024 }, (_, i) => ({
      from: 3 * i,
      to: 3 * i + 1,
      text: 'X',
    }))
    counters.start()
    table.batch(edits)
    const counts = counters.stop()
    expect(table.full()).toBe('Xb\n'.repeat(1024))
    expect(counts['node.createNode.calls']).toBe(table.stats().pieces)
    expect(counts['reverseIndex.applyReverseIndexChanges.calls']).toBe(1)
    expect(counts['reverseIndex.appendSlot.calls']).toBe(edits.length)
    expect(counts['join.join.calls']).toBeUndefined()
    expect(counts['node.cloneNode.calls']).toBeUndefined()
    expect(counts['relabel.rewrite.calls']).toBeUndefined()
  })
})
