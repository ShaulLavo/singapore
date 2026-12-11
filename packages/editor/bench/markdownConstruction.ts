import assert from 'node:assert/strict'
import { cpus } from 'node:os'
import { resolve } from 'node:path'
import { init, MarkdownDocument } from 'tree-sitter-md'
import { createPieceTableSnapshot, createDocumentTextSnapshot } from '@singapore-editor/core'
import { markdownInlineReplacements } from '../../markdown/src/replacements'

await init()
const entry = resolve(import.meta.dir, process.env.SINGAPORE_DOM_ENTRY ?? '../dist/index.js')
const { createInlineMap } = (await import(entry)) as typeof import('../src/index')
const projectionEntry = resolve(entry, '../virtualization/projection/displayProjection.js')
const { DisplayProjection } = (await import(
  projectionEntry
)) as typeof import('../src/virtualization/projection/displayProjection')
const mixed = process.argv.includes('--mixed')
const unit = mixed
  ? '## [**Release notes**](https://example.com)\n\n**bold** *italic* ~~old~~ `code` [**bold** and `code`](url)\n\n| Work | Detail |\n| --- | --- |\n| **bold** | `code` |\n\n'
  : 'read [the long label with words and averylongidentifier](https://example.com) now\n'
const sizes = process.argv
  .slice(2)
  .filter((arg) => arg !== '--mixed')
  .map(Number)
const median = (values: number[]): number =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!

function assertProjection(links: number, rows: number, length: number): void {
  if (mixed) return
  assert.equal(links, length / unit.length)
  assert.equal(rows, links * 2 + 1)
}
console.log(
  JSON.stringify({
    experiment: mixed ? 'Mixed Markdown construction' : 'Link-heavy Markdown construction',
    date: new Date().toISOString(),
    runtime: process.versions,
    cpu: cpus()[0]?.model,
    platform: process.platform,
    includes: 'fresh parser, piece table, replacement specs, inline map and projection row count',
    excludes: 'browser layout, paint, fonts, workers and network',
  }),
)
for (const size of sizes.length ? sizes : [524288, 1048576]) {
  const text = unit.repeat(Math.ceil(size / unit.length))
  const samples = []
  for (let run = 0; run < 5; run++) {
    const parser = new MarkdownDocument()
    try {
      const start = performance.now()
      parser.setText(text)
      const parsed = performance.now()
      const buffer = createPieceTableSnapshot(text)
      const snapshot = createDocumentTextSnapshot(buffer)
      const replacements = markdownInlineReplacements(
        snapshot,
        parser.decorations(0, text.length),
        {
          linkTargets: parser.linkTargets(0, text.length),
        },
      )
      const decorated = performance.now()
      const inlineMap = createInlineMap(buffer, replacements)
      const mapped = performance.now()
      const projection = new DisplayProjection({
        textSnapshot: snapshot,
        foldMap: null,
        inlineMap,
        injectedTextRows: [],
        wrapColumn: 40,
        wrapBreak: 'word',
        tabSize: 4,
      })
      const rows = projection.rowCount
      const finished = performance.now()
      const links = inlineMap.ranges.filter((range) => range.kind === 'link').length
      assertProjection(links, rows, text.length)
      const styles = inlineMap.ranges.filter((range) => range.passthrough)
      const copiedStyledBytes = styles.reduce((size, range) => size + range.text.length * 2, 0)
      assert.equal(copiedStyledBytes, 0)
      const sample = {
        run,
        units: text.length,
        links,
        replacements: inlineMap.ranges.length,
        styledRuns: styles.length,
        copiedStyledBytes,
        rows,
        parseMs: parsed - start,
        replacementsMs: decorated - parsed,
        inlineMapMs: mapped - decorated,
        projectionMs: finished - mapped,
        totalMs: finished - start,
      }
      samples.push(sample)
      console.log(JSON.stringify(sample))
    } finally {
      parser.dispose()
    }
  }
  console.log(
    JSON.stringify({
      units: text.length,
      medianReplacementMs: median(samples.map((sample) => sample.replacementsMs)),
      medianInlineMapMs: median(samples.map((sample) => sample.inlineMapMs)),
      medianProjectionMs: median(samples.map((sample) => sample.projectionMs)),
      medianTotalMs: median(samples.map((sample) => sample.totalMs)),
    }),
  )
}
