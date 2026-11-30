import { describe, expect, it } from 'vitest'
import { createDiffPaneRows, diffSourceOffsets } from '../src/browserProjection'
import { liveSplitRows, liveUnifiedRows } from '../src/liveProjection'
import { createTextDiff } from '../src'
import type { DiffFile } from '../src'

describe('live projection invariants', () => {
  const boundaries: readonly (readonly [string, string, string])[] = [
    ['deletion at file start', 'gone\na\nb\n', 'a\nb\n'],
    ['deletion at file end', 'a\nb\ngone\n', 'a\nb\n'],
    ['every line deleted', 'a\nb\nc\n', ''],
    ['old one line, new empty', 'only\n', ''],
    ['old empty, new populated', '', 'a\nb\n'],
    ['both empty', '', ''],
    ['first and last deleted', 'x\na\nb\ny\n', 'a\nb\n'],
    ['whole file replaced', 'a\nb\n', 'c\nd\n'],
    ['no trailing newline', 'a\nb', 'a\nB'],
    ['consecutive deletions', 'a\nx\ny\nb\n', 'a\nb\n'],
    ['delete then add at one spot', 'a\nold\nb\n', 'a\nnew\nb\n'],
    ['single line changed', 'a\n', 'b\n'],
    ['literal hunk header', 'old', '@@ -1 +1 @@'],
  ]

  for (const [name, oldText, newText] of boundaries) {
    it(`holds its invariants: ${name}`, () => {
      expectProjectionInvariants(textDiff(oldText, newText), newText)
    })
  }

  it('holds them across randomised old/new pairs', () => {
    for (let seed = 1; seed <= 1500; seed += 1) {
      const random = mulberry(seed)
      // Biased towards an empty new file, the degenerate case that broke the first fuzz attempt.
      const newText = random() < 0.15 ? '' : randomText(random)
      const oldText = randomText(random)
      expectProjectionInvariants(textDiff(oldText, newText), newText, `seed ${seed}`)
    }
  })
})

function expectProjectionInvariants(file: DiffFile, newText: string, label = ''): void {
  const offsets = diffSourceOffsets(file)
  const split = liveSplitRows(file)
  const original = createDiffPaneRows(file, offsets, split.leftRows, false)
  const sideBySide = createDiffPaneRows(file, offsets, split.rightRows, true)
  const projection = createDiffPaneRows(file, offsets, liveUnifiedRows(file), true)
  expect(original.text, label).toBe(file.oldLines.join('\n'))
  expect(sideBySide.text, label).toBe(newText)
  expect(projection.text, label).toBe(newText)
  expect(split.leftRows.length, label).toBe(split.rightRows.length)
  const bufferLines = newText.split('\n')
  const context = label ? ` (${label})` : ''

  const ids = projection.injectedRows.map((row) => row.id)
  expect(new Set(ids).size, `duplicate injected ids${context}`).toBe(ids.length)
  expect(
    ids.every((id) => typeof id === 'string' && id.length > 0),
    `empty injected id${context}`,
  ).toBe(true)

  for (const row of projection.injectedRows) {
    expect(row.anchorBufferRow, `anchor below range${context}`).toBeGreaterThanOrEqual(0)
    expect(row.anchorBufferRow, `anchor above range${context}`).toBeLessThan(bufferLines.length)
    // A deletion row shows a line that left the new side, so it must have come from the old one.
    expect(
      row.text === '' || file.oldLines.includes(row.text),
      `injected text not in old file${context}`,
    ).toBe(true)
  }

  for (const [bufferRow, text] of bufferLines.entries()) {
    const row = projection.bufferRow(bufferRow)?.row
    expect(row, label).toBeDefined()
    expect(bufferRow, `mapped row below range${context}`).toBeGreaterThanOrEqual(0)
    expect(bufferRow, `mapped row above range${context}`).toBeLessThan(bufferLines.length)
    // The whole point of the map: what it returns for a buffer row is that buffer row.
    expect(row?.text, `mapped row text mismatch at ${bufferRow}${context}`).toBe(text)
    expect(row?.newLineNumber, `mapped row line number at ${bufferRow}${context}`).toBe(
      bufferRow + 1,
    )
  }

  for (const bufferRow of projection.decorations.keys()) {
    expect(bufferRow, `decoration below range${context}`).toBeGreaterThanOrEqual(0)
    expect(bufferRow, `decoration above range${context}`).toBeLessThan(bufferLines.length)
  }
}

function textDiff(oldText: string, newText: string): DiffFile {
  return createTextDiff({
    contextLines: Math.max(oldText.length, newText.length),
    oldFile: { path: 'note.txt', text: oldText },
    newFile: { path: 'note.txt', text: newText },
  })
}

function randomText(random: () => number): string {
  const count = Math.floor(random() * 11)
  const alphabet = ['a', 'b', 'c', '', '\t', '  ', 'longer line']
  return Array.from(
    { length: count },
    () => alphabet[Math.floor(random() * alphabet.length)]!,
  ).join('\n')
}

function mulberry(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a += 0x6d2b79f5
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
