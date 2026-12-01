import { afterEach, beforeEach, expect, it } from 'vitest'
import { Kind } from 'tree-sitter-md'
import { createEditorTextBuffer, createEditorBufferSession } from '@singapore-editor/core'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '../../tree-sitter-languages/src/catalog.generated'
import { resolveTreeSitterLanguageContribution } from '../src'
import { TreeSitterWorkerClient } from '../src/treeSitter/workerClient'
import {
  DocumentDelivery,
  type DocumentRead,
  type DocumentWorkerReadReference,
} from '@singapore-editor/core/internals'

import { createTreeSitterEditPayload } from '../src/session'
import type { TreeSitterParseResult } from '../src/treeSitter/types'

const disposers: Array<() => void> = []
let client: TreeSitterWorkerClient
beforeEach(async () => {
  client = new TreeSitterWorkerClient()
  const descriptors = await Promise.all(
    TREE_SITTER_LANGUAGE_CONTRIBUTIONS.map(resolveTreeSitterLanguageContribution),
  )
  await client.registerLanguages(descriptors)
  await client.warmLanguages(descriptors.filter((descriptor) => descriptor.id === 'markdown'))
})
afterEach(async () => {
  for (const dispose of disposers.splice(0)) dispose()
  await client.dispose()
})
const identity = {
  documentId: 'records.md',
  runtimeSessionId: 'markdown-records',
  languageId: 'markdown',
}

function sourceDocument(text: string) {
  const buffer = createEditorTextBuffer(text)
  const view = createEditorBufferSession(buffer)
  const delivery = new DocumentDelivery(buffer, 'markdown-fixture')
  const unsubscribe = buffer.subscribe((event) => delivery.accept(event))
  const scope = delivery.createScope()
  const dispose = () => {
    scope.dispose()
    unsubscribe()
    delivery.dispose()
  }
  disposers.push(dispose)
  const withRead = async <T>(
    run: (source: DocumentWorkerReadReference) => Promise<T>,
    read: DocumentRead = delivery.current()!,
  ): Promise<T> => {
    const loan = await scope.source.prepareReader(client.sourceEndpoint, read)
    if (!loan) throw new TypeError('The actual Markdown worker must admit its source')
    try {
      return await run(loan.reference)
    } finally {
      await loan.dispose()
    }
  }
  return { buffer, view, delivery, withRead, dispose }
}

function spans(result: TreeSitterParseResult | undefined, kind: number) {
  const records = result?.records?.data ?? []
  const spans: number[][] = []
  for (let index = 0; index < records.length; index += 4) {
    if (records[index + 2] === kind) spans.push([records[index]!, records[index + 1]!])
  }
  return spans
}

it('resolves tables, multiline spans, and EOF definitions beyond 300 paragraphs', async () => {
  const tail =
    '| a | b |\n| - | - |\n| **cell** | [label][ref] |\n\n> **across\n> lines**\n\n[ref]: /destination\n'
  const text =
    Array.from({ length: 310 }, (_, index) => `Paragraph ${index} **bold**`).join('\n\n') +
    '\n\n' +
    tail
  const document = sourceDocument(text)
  await document.withRead((source) =>
    client.parse({ ...identity, snapshotVersion: 1, source, resultMode: 'parseOnly' }),
  )
  const from = text.indexOf('| a |')
  const result = await client.queryRange({
    ...identity,
    snapshotVersion: 1,
    includeHighlights: true,
    range: { startIndex: from, endIndex: text.length },
  })
  expect(result?.records?.languageId).toBe('markdown')
  expect(spans(result, Kind.Strong)).toContainEqual([
    text.indexOf('**cell**'),
    text.indexOf('**cell**') + 8,
  ])
  expect(spans(result, Kind.Strong)).toContainEqual([
    text.indexOf('**across'),
    text.indexOf('lines**') + 7,
  ])
  expect(spans(result, Kind.Link)).toContainEqual([
    text.indexOf('[label]'),
    text.indexOf('[label]') + 12,
  ])
  expect(result?.statistics?.layers).toBe(0)
})

it('resolves EOF reference link targets natively without transporting off-screen definitions', async () => {
  const top = '[label][ref]\n\n'
  const filler = 'Paragraph with [off](https://offscreen.example) and www.offscreen.example\n\n'
  const smallText = top + filler.repeat(40) + '[ref]: /destination\n'
  const largeText = top + filler.repeat(400) + '[ref]: /destination\n'

  const smallDoc = sourceDocument(smallText)
  await smallDoc.withRead((source) =>
    client.parse({ ...identity, snapshotVersion: 1, source, resultMode: 'parseOnly' }),
  )
  const smallResult = await client.queryRange({
    ...identity,
    snapshotVersion: 1,
    includeHighlights: true,
    range: { startIndex: 0, endIndex: 20 },
  })
  expect(spans(smallResult, Kind.Link)).toEqual([[0, 12]])
  expect(spans(smallResult, Kind.Definition)).toEqual([])
  expect(smallResult?.records?.linkTargets).toEqual([
    { start: 0, end: 12, labelStart: 1, labelEnd: 6, url: '/destination' },
  ])

  // Growing unrelated document content 10x keeps viewport records and linkTargets O(viewport).
  const largeIdentity = { ...identity, runtimeSessionId: 'markdown-records-large' }
  const largeDoc = sourceDocument(largeText)
  await largeDoc.withRead((source) =>
    client.parse({ ...largeIdentity, snapshotVersion: 1, source, resultMode: 'parseOnly' }),
  )
  const largeResult = await client.queryRange({
    ...largeIdentity,
    snapshotVersion: 1,
    includeHighlights: true,
    range: { startIndex: 0, endIndex: 20 },
  })
  expect(largeResult?.records?.data).toEqual(smallResult?.records?.data)
  expect(largeResult?.records?.linkTargets).toEqual(smallResult?.records?.linkTargets)

  // Editing the remote EOF definition invalidates the cached top link target.
  const previous = largeDoc.delivery.current()!
  const defStart = largeText.lastIndexOf('/destination')
  const edit = { from: defStart, to: defStart + '/destination'.length, text: '/updated' }
  largeDoc.view.applyEdits([edit])
  await largeDoc.withRead(async (source) => {
    const payload = createTreeSitterEditPayload({
      ...largeIdentity,
      previousSnapshotVersion: 1,
      snapshotVersion: 2,
      previousRead: previous.text,
      source,
      edits: [edit],
    })
    if (!payload) throw new TypeError('Expected remote definition edit payload')
    return client.edit(payload)
  })
  const updatedResult = await client.queryRange({
    ...largeIdentity,
    snapshotVersion: 2,
    includeHighlights: true,
    range: { startIndex: 0, endIndex: 20 },
  })
  expect(spans(updatedResult, Kind.Definition)).toEqual([])
  expect(updatedResult?.records?.linkTargets).toEqual([
    { start: 0, end: 12, labelStart: 1, labelEnd: 6, url: '/updated' },
  ])
  client.disposeDocument(largeIdentity.runtimeSessionId)
})

it('applies multi-cursor batch edits in one editBatch call matching a fresh parse', async () => {
  const text =
    'Alpha [a](https://a.example)\nBeta [b](https://b.example)\nGamma [c][ref]\n\n[ref]: /v1\n'
  const document = sourceDocument(text)
  await document.withRead((source) => client.parse({ ...identity, snapshotVersion: 1, source }))
  const previous = document.delivery.current()!
  const edits = [
    { from: text.indexOf('Beta'), to: text.indexOf('Beta') + 4, text: 'BETA' },
    { from: text.indexOf('Alpha'), to: text.indexOf('Alpha') + 5, text: 'ALPHA' },
    { from: text.lastIndexOf('/v1'), to: text.lastIndexOf('/v1') + 3, text: '/v2' },
  ]
  document.view.applyEdits(edits)
  const actual = await document.withRead(async (source) => {
    const payload = createTreeSitterEditPayload({
      ...identity,
      previousSnapshotVersion: 1,
      snapshotVersion: 2,
      previousRead: previous.text,
      source,
      edits,
    })
    if (!payload) throw new TypeError('Expected multi-cursor Markdown edit payload')
    return client.edit(payload)
  })
  const freshDoc = sourceDocument(document.buffer.materializeFullText())
  const fresh = await freshDoc.withRead((source) =>
    client.parse({ ...identity, runtimeSessionId: 'batch-fresh', snapshotVersion: 2, source }),
  )
  expect(actual?.records).toEqual(fresh?.records)
  expect(actual?.records?.linkTargets?.map((target) => target.url)).toEqual([
    'https://a.example',
    'https://b.example',
    '/v2',
  ])
  client.disposeDocument('batch-fresh')
})

it('preserves piece-table same-offset insert and replace ordering in editBatch vs fresh parse', async () => {
  const text = '[label](https://example.com/) and [other](https://example.com/old)\n'
  const document = sourceDocument(text)
  await document.withRead((source) => client.parse({ ...identity, snapshotVersion: 1, source }))
  const previous = document.delivery.current()!
  const insertAt = text.indexOf(')')
  const replaceAt = text.indexOf('old')
  const edits = [
    { from: insertAt, to: insertAt, text: 'a' },
    { from: insertAt, to: insertAt, text: 'b' },
    { from: replaceAt, to: replaceAt + 3, text: 'X' },
    { from: replaceAt, to: replaceAt, text: 'Y' },
  ]
  document.view.applyEdits(edits)
  const expectedText = document.buffer.materializeFullText()
  expect(expectedText).toBe('[label](https://example.com/ba) and [other](https://example.com/YX)\n')

  const actual = await document.withRead(async (source) => {
    const payload = createTreeSitterEditPayload({
      ...identity,
      previousSnapshotVersion: 1,
      snapshotVersion: 2,
      previousRead: previous.text,
      source,
      edits,
    })
    if (!payload) throw new TypeError('Expected tied same-offset Markdown edit payload')
    return client.edit(payload)
  })
  const freshDoc = sourceDocument(expectedText)
  const fresh = await freshDoc.withRead((source) =>
    client.parse({ ...identity, runtimeSessionId: 'tied-fresh', snapshotVersion: 2, source }),
  )
  expect(actual?.records).toEqual(fresh?.records)
  expect(actual?.records?.linkTargets?.map((target) => target.url)).toEqual([
    'https://example.com/ba',
    'https://example.com/YX',
  ])
  client.disposeDocument('tied-fresh')
})

it('edits and undoes EOF definitions and moving fences with all outputs matching a fresh document', async () => {
  let text = '[label][ref]\n\n```javascript\nconst value = 1\n```\n\n[ref]: /url\n'
  const document = sourceDocument(text)
  const oldRead = document.delivery.current()!
  await document.withRead((source) => client.parse({ ...identity, snapshotVersion: 1, source }))
  const operations = [
    { from: text.lastIndexOf('[ref]:'), to: text.length, text: '' },
    { from: text.lastIndexOf('[ref]:'), to: text.lastIndexOf('[ref]:'), text: '[ref]: /url\n' },
    { from: 0, to: 0, text: '🪐\n\n' },
    { from: 0, to: 4, text: '' },
  ]
  for (const [index, edit] of operations.entries()) {
    const previous = document.delivery.current()!
    document.view.applyEdits([edit])
    const actual = await document.withRead(async (source) => {
      const payload = createTreeSitterEditPayload({
        ...identity,
        previousSnapshotVersion: index + 1,
        snapshotVersion: index + 2,
        previousRead: previous.text,
        source,
        edits: [edit],
      })
      if (!payload) throw new TypeError('The canonical Markdown edit must have a bounded payload')
      return client.edit(payload)
    })
    const freshDocument = sourceDocument(document.buffer.materializeFullText())
    const fresh = await freshDocument.withRead((source) =>
      client.parse({
        ...identity,
        runtimeSessionId: `fresh-${index}`,
        snapshotVersion: index + 2,
        source,
      }),
    )
    expect(actual?.records).toEqual(fresh?.records)
    expect(actual?.captures).toEqual(fresh?.captures)
    expect(actual?.folds).toEqual(fresh?.folds)
    expect(actual?.injections).toEqual(fresh?.injections)
    expect(spans(actual, Kind.Link).length).toBe(index === 0 ? 0 : 1)
    client.disposeDocument(`fresh-${index}`)
    freshDocument.dispose()
    text = text.slice(0, edit.from) + edit.text + text.slice(edit.to)
  }
  const stale = await client.queryRange({
    ...identity,
    snapshotVersion: 1,
    includeHighlights: true,
    range: { startIndex: 0, endIndex: 10 },
  })
  expect(stale).toBeUndefined()
  const staleParse = await document.withRead(
    (source) => client.parse({ ...identity, snapshotVersion: 1, source }),
    oldRead,
  )
  expect(staleParse).toMatchObject({
    status: 'cancelled',
    analysis: { kind: 'cancelled', reason: 'superseded' },
  })
  const current = await client.queryRange({
    ...identity,
    snapshotVersion: 5,
    includeHighlights: true,
    range: { startIndex: 0, endIndex: text.length },
  })
  expect(spans(current, Kind.Link)).toHaveLength(1)
})

it('bounds a giant paragraph result to visible constructs and keeps link text companions', async () => {
  const text = '[**target**](/url) ' + 'plain **strong** and `code` '.repeat(40_000)
  const document = sourceDocument(text)
  await document.withRead((source) =>
    client.parse({ ...identity, snapshotVersion: 1, source, resultMode: 'parseOnly' }),
  )
  const result = await client.queryRange({
    ...identity,
    snapshotVersion: 1,
    includeHighlights: true,
    range: { startIndex: 0, endIndex: 100 },
  })
  expect(result?.records?.data.length).toBeLessThan(100)
  expect(result?.captures.length).toBeLessThan(100)
  expect(spans(result, Kind.LinkText)).toContainEqual([1, 11])
})

it('keeps a sibling document intact after disposal and initialization repeats', async () => {
  const document = sourceDocument('**sibling**')
  const siblingDocument = sourceDocument('**sibling**')
  const sibling = { ...identity, runtimeSessionId: 'sibling' }
  await document.withRead((source) => client.parse({ ...identity, snapshotVersion: 1, source }))
  const before = await siblingDocument.withRead((source) =>
    client.parse({ ...sibling, snapshotVersion: 1, source }),
  )
  client.disposeDocument(identity.runtimeSessionId)
  await client.awaitRuntimeSessionIdle(identity.runtimeSessionId)
  document.dispose()
  const after = await client.queryRange({
    ...sibling,
    snapshotVersion: 1,
    includeHighlights: true,
    range: { startIndex: 0, endIndex: siblingDocument.buffer.getTextSnapshot().length },
  })
  expect(after?.records).toEqual(before?.records)
})

it('preserves Unicode Markdown worker results after measured shared-heap growth', async () => {
  const text = '# שלום 🪐\n\nA **bold** paragraph.\n'
  const document = sourceDocument(text)
  const initial = await document.withRead((source) =>
    client.parse({ ...identity, snapshotVersion: 1, source }),
  )
  expect(initial?.records?.data.length).toBeGreaterThan(0)
  const before = (await client.inspectRetention())?.shared.wasmMemory
  if (before?.kind !== 'committed') throw new TypeError('Expected the initialized parser heap')
  expect(before.bytes).toBeLessThanOrEqual(32 * 1024 * 1024)
  const pressure = sourceDocument('x'.repeat(before.bytes))
  await pressure.withRead((source) =>
    client.parse({
      ...identity,
      runtimeSessionId: 'growth-pressure',
      snapshotVersion: 1,
      source,
      resultMode: 'parseOnly',
    }),
  )
  const after = (await client.inspectRetention())?.shared.wasmMemory
  if (after?.kind !== 'committed') throw new TypeError('Expected the grown parser heap')
  expect(after.bytes).toBeGreaterThan(before.bytes)
  client.disposeDocument('growth-pressure')
  await client.awaitRuntimeSessionIdle('growth-pressure')
  pressure.dispose()
  const retained = await client.queryRange({
    ...identity,
    snapshotVersion: 1,
    includeHighlights: true,
    range: { startIndex: 0, endIndex: text.length },
  })
  expect(retained?.records).toEqual(initial?.records)
  const previous = document.delivery.current()!
  const edit = { from: 0, to: 0, text: '漢字 🦀\n\n' }
  document.view.applyEdits([edit])
  const actual = await document.withRead((source) => {
    const payload = createTreeSitterEditPayload({
      ...identity,
      previousSnapshotVersion: 1,
      snapshotVersion: 2,
      previousRead: previous.text,
      source,
      edits: [edit],
    })
    if (!payload) throw new TypeError('Expected the Unicode Markdown edit payload')
    return client.edit(payload)
  })
  const freshDocument = sourceDocument(edit.text + text)
  const fresh = await freshDocument.withRead((source) =>
    client.parse({ ...identity, runtimeSessionId: 'growth-fresh', snapshotVersion: 2, source }),
  )
  expect(actual?.records?.data.length).toBeGreaterThan(0)
  expect(fresh?.records?.data.length).toBeGreaterThan(0)
  expect(actual?.records).toEqual(fresh?.records)
  expect(actual?.captures).toEqual(fresh?.captures)
  expect(actual?.folds).toEqual(fresh?.folds)
  expect(actual?.injections).toEqual(fresh?.injections)
})

it('reuses untouched fences and nested injections across sequential edits without dangling prior sources', async () => {
  const initialText = [
    '# Fences',
    '',
    '```html',
    '<section><script>const before = 1;</script></section>',
    '```',
    '',
    '```html',
    '<main><script>const middle = 2;</script></main>',
    '```',
    '',
    '```html',
    '<footer><script>const after = 3;</script></footer>',
    '```',
    '',
  ].join('\n')
  const document = sourceDocument(initialText)
  await document.withRead((source) => client.parse({ ...identity, snapshotVersion: 1, source }))

  let version = 1
  for (let step = 0; step < 5; step += 1) {
    const previous = document.delivery.current()!
    const currentText = document.buffer.materializeFullText()
    const target = currentText.indexOf('middle')
    const edit = { from: target, to: target, text: `_${step}` }
    document.view.applyEdits([edit])
    const actual = await document.withRead((source) => {
      const payload = createTreeSitterEditPayload({
        ...identity,
        previousSnapshotVersion: version,
        snapshotVersion: version + 1,
        previousRead: previous.text,
        source,
        edits: [edit],
      })
      if (!payload) throw new TypeError('Expected Markdown fence edit payload')
      return client.edit(payload)
    })
    version += 1

    const freshDocument = sourceDocument(document.buffer.materializeFullText())
    const fresh = await freshDocument.withRead((source) =>
      client.parse({
        ...identity,
        runtimeSessionId: `fences-fresh-${step}`,
        snapshotVersion: version,
        source,
      }),
    )
    expect(actual?.records).toEqual(fresh?.records)
    expect(actual?.captures).toEqual(fresh?.captures)
    expect(actual?.folds).toEqual(fresh?.folds)
    expect(actual?.injections).toEqual(fresh?.injections)
    client.disposeDocument(`fences-fresh-${step}`)
    freshDocument.dispose()
  }

  const finalRange = await client.queryRange({
    ...identity,
    snapshotVersion: version,
    includeHighlights: true,
    includeCaptures: true,
    range: { startIndex: 0, endIndex: document.buffer.materializeFullText().length },
  })
  expect(finalRange?.captures.some((c) => c.languageId === 'javascript')).toBe(true)
})

it('drops nested injections inside an edited fence when a start-tag attribute disables the predicate', async () => {
  const initialText = [
    '```svelte',
    '<style data-foo="nope    ">body { color: red; }</style>',
    '```',
    '',
  ].join('\n')
  const document = sourceDocument(initialText)
  const initial = await document.withRead((source) =>
    client.parse({ ...identity, snapshotVersion: 1, source }),
  )
  expect(initial?.injections.some((injection) => injection.languageId === 'css')).toBe(true)

  const previous = document.delivery.current()!
  const from = initialText.indexOf('nope    ')
  const edit = { from, to: from + 'nope    '.length, text: 'lang=foo' }
  document.view.applyEdits([edit])
  const actual = await document.withRead((source) => {
    const payload = createTreeSitterEditPayload({
      ...identity,
      previousSnapshotVersion: 1,
      snapshotVersion: 2,
      previousRead: previous.text,
      source,
      edits: [edit],
    })
    if (!payload) throw new TypeError('Expected Svelte fence edit payload')
    return client.edit(payload)
  })
  const freshDocument = sourceDocument(document.buffer.materializeFullText())
  const fresh = await freshDocument.withRead((source) =>
    client.parse({
      ...identity,
      runtimeSessionId: 'svelte-predicate-fresh',
      snapshotVersion: 2,
      source,
    }),
  )
  expect(actual?.injections).toEqual(fresh?.injections)
  expect(actual?.captures).toEqual(fresh?.captures)
  expect(actual?.injections.some((injection) => injection.languageId === 'css')).toBe(false)
})

it('invalidates untouched fence reuse when a new language claims an existing nested alias', async () => {
  const initialText = [
    '```javascript',
    'const markup = html`<div>hello</div>`',
    '```',
    '',
    'Trailing prose.',
    '',
  ].join('\n')
  const document = sourceDocument(initialText)
  const initial = await document.withRead((source) =>
    client.parse({ ...identity, snapshotVersion: 1, source }),
  )
  expect(initial?.injections.some((injection) => injection.languageId === 'html')).toBe(true)

  const htmlContribution = TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find(
    (contribution) => contribution.id === 'html',
  )!
  const htmlDescriptor = await resolveTreeSitterLanguageContribution(htmlContribution)
  await client.registerLanguages([
    {
      ...htmlDescriptor,
      id: 'html-override',
      aliases: ['html'],
    },
  ])

  const previous = document.delivery.current()!
  const from = initialText.length
  const edit = { from, to: from, text: 'More prose.\n' }
  document.view.applyEdits([edit])
  const actual = await document.withRead((source) => {
    const payload = createTreeSitterEditPayload({
      ...identity,
      previousSnapshotVersion: 1,
      snapshotVersion: 2,
      previousRead: previous.text,
      source,
      edits: [edit],
    })
    if (!payload) throw new TypeError('Expected alias-change edit payload')
    return client.edit(payload)
  })
  const freshDocument = sourceDocument(document.buffer.materializeFullText())
  const fresh = await freshDocument.withRead((source) =>
    client.parse({
      ...identity,
      runtimeSessionId: 'alias-change-fresh',
      snapshotVersion: 2,
      source,
    }),
  )
  expect(actual?.injections).toEqual(fresh?.injections)
  expect(actual?.captures).toEqual(fresh?.captures)
  expect(actual?.injections.some((injection) => injection.languageId === 'html-override')).toBe(
    true,
  )
})
