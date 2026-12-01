import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { applyBatchToPieceTable, createPieceTableSnapshot } from '@singapore-editor/core'
import { resolveTreeSitterLanguageContribution } from '@singapore-editor/tree-sitter'
import { TreeSitterWorkerClient } from '@singapore-editor/tree-sitter/internals'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'
import { createTreeSitterReviewSyntax, type TreeSitterReviewRead } from '../src/tree-sitter'

let client: TreeSitterWorkerClient
beforeEach(async () => {
  client = new TreeSitterWorkerClient()
  const descriptors = await Promise.all(
    ['typescript', 'javascript', 'html', 'markdown', 'mdx', 'json'].map((id) =>
      resolveTreeSitterLanguageContribution(
        TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((entry) => entry.id === id)!,
      ),
    ),
  )
  await client.registerLanguages(descriptors)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await client.dispose()
})

it('the live review reader admits snapshots and retires worker sources', async () => {
  const descriptor = await resolveTreeSitterLanguageContribution(
    TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((language) => language.id === 'typescript')!,
  )
  const syntax = createTreeSitterReviewSyntax({
    languageId: 'typescript',
    languages: [descriptor],
    backend: client,
  })
  const parse = vi.spyOn(client, 'parse')
  const project = vi.spyOn(client, 'reviewBatch')
  const base = createPieceTableSnapshot('const value = 0;\n')
  const projected = applyBatchToPieceTable(base, [{ from: 14, to: 15, text: '1' }])
  const ranges = [{ startIndex: 14, endIndex: 15 }]
  expect((await syntax(base, ranges))?.[0]?.[0]?.type).toBe('lexical_declaration')
  expect((await syntax(projected, ranges, false, 'enclosing', base))?.[0]?.[0]?.type).toBe(
    'lexical_declaration',
  )
  expect(parse).toHaveBeenCalledTimes(1)
  expect(project).toHaveBeenCalledTimes(2)
  expect(project.mock.calls[1]![0].queries[0]).toMatchObject({
    baseSnapshotVersion: parse.mock.calls[0]![0].snapshotVersion,
    inputEdits: [
      {
        startIndex: 14,
        oldEndIndex: 15,
        newEndIndex: 15,
        startPosition: { row: 0, column: 14 },
        oldEndPosition: { row: 0, column: 15 },
        newEndPosition: { row: 0, column: 15 },
      },
    ],
  })
  expect((await client.inspectRetention())?.documentCount).toBe(1)
  for (let index = 0; index < 8; index++) {
    const next = applyBatchToPieceTable(base, [{ from: 14, to: 15, text: String(index + 2) }])
    expect((await syntax(next, ranges, false, 'enclosing', base))?.[0]?.[0]?.type).toBe(
      'lexical_declaration',
    )
  }
  expect(parse).toHaveBeenCalledTimes(1)
  expect(project).toHaveBeenCalledTimes(10)
  await syntax.release()
  const retired = await client.inspectRetention()
  expect(retired?.documentCount).toBe(0)
  expect(retired?.source.readCount).toBe(0)
  await syntax.dispose()
})

it('the live review reader preserves nested fence languages in projected units', async () => {
  const languages = await Promise.all(
    ['markdown', 'javascript', 'json'].map((id) =>
      resolveTreeSitterLanguageContribution(
        TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((language) => language.id === id)!,
      ),
    ),
  )
  const syntax = createTreeSitterReviewSyntax({
    languageId: 'markdown',
    languages,
    backend: client,
  })
  const text = '```javascript\nconst palette = json`{"amber": 1, "violet": 2}`;\n```\n'
  const base = createPieceTableSnapshot(text)
  const startIndex = text.indexOf('1')
  const ranges = [{ startIndex, endIndex: startIndex + 1 }]
  const projected = applyBatchToPieceTable(base, [
    { from: startIndex, to: startIndex + 1, text: '9' },
  ])
  const parse = vi.spyOn(client, 'parse')
  const project = vi.spyOn(client, 'reviewBatch')
  expect((await syntax(base, ranges, true))?.[0]?.[0]).toMatchObject({
    type: 'pair',
    languageId: 'json',
  })
  expect((await syntax(projected, ranges, true, 'enclosing', base))?.[0]?.[0]).toMatchObject({
    type: 'pair',
    languageId: 'json',
    hasErrors: false,
  })
  expect(parse).toHaveBeenCalledTimes(1)
  expect(project).toHaveBeenCalledTimes(2)
  const result = await project.mock.results[1]!.value
  expect(result).toMatchObject({
    results: [{ languageId: 'markdown', units: [[{ languageId: 'json' }]] }],
  })
  await syntax.dispose()
  expect((await client.inspectRetention())?.source.readCount).toBe(0)
})

it.each(['stale', 'cancelled'] as const)(
  'the live review reader returns unavailable for a %s projection and releases its source',
  async (status) => {
    const descriptor = await resolveTreeSitterLanguageContribution(
      TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((language) => language.id === 'typescript')!,
    )
    const syntax = createTreeSitterReviewSyntax({
      languageId: 'typescript',
      languages: [descriptor],
      backend: client,
    })
    const base = createPieceTableSnapshot('const value = 0;\n')
    const projected = applyBatchToPieceTable(base, [{ from: 14, to: 15, text: '1' }])
    const ranges = [{ startIndex: 14, endIndex: 15 }]
    await syntax(base, ranges)
    const baseline = await client.inspectRetention()
    const query = client.reviewBatch.bind(client)
    const cancellationBuffer = new SharedArrayBuffer(4)
    Atomics.store(new Int32Array(cancellationBuffer), 0, 1)
    const project = vi.spyOn(client, 'reviewBatch').mockImplementation((request) =>
      query({
        ...request,
        queries: request.queries.map((item) => {
          if (item.type !== 'projectMergeUnits') return item
          return status === 'stale'
            ? { ...item, baseSnapshotVersion: -1 }
            : { ...item, cancellationBuffer }
        }),
      }),
    )
    expect(await syntax(projected, ranges, false, 'enclosing', base)).toBeNull()
    expect(await project.mock.results[0]!.value).toMatchObject({ results: [{ status, units: [] }] })
    expect((await client.inspectRetention())?.source).toEqual(baseline?.source)
    project.mockRestore()
    expect((await syntax(projected, ranges, false, 'enclosing', base))?.[0]?.[0]?.type).toBe(
      'lexical_declaration',
    )
    await syntax.dispose()
    expect((await client.inspectRetention())?.source.readCount).toBe(0)
  },
)

it('groups current ranges and independent projections without changing units or retaining sources', async () => {
  const descriptor = await resolveTreeSitterLanguageContribution(
    TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((language) => language.id === 'typescript')!,
  )
  const syntax = createTreeSitterReviewSyntax({
    languageId: 'typescript',
    languages: [descriptor],
    backend: client,
  })
  const base = createPieceTableSnapshot('const value = 0;\n')
  const ranges = Array.from({ length: 100 }, () => ({ startIndex: 14, endIndex: 15 }))
  const current = await syntax(base, ranges)
  const before = await client.inspectRetention()
  const batch = vi.spyOn(client, 'reviewBatch')
  const reads = [{ snapshot: base, ranges }].concat(
    Array.from({ length: 10 }, (_, index) => ({
      snapshot: applyBatchToPieceTable(base, [{ from: 14, to: 15, text: String(index) }]),
      ranges,
      baseSnapshot: base,
    })),
  )
  const result = await syntax.batch(reads)
  expect(batch).toHaveBeenCalledTimes(1)
  expect(result).toHaveLength(11)
  expect(result.every((units) => JSON.stringify(units) === JSON.stringify(current))).toBe(true)
  expect((await client.inspectRetention())?.source).toEqual(before?.source)
  await syntax.release()
  const after = await client.inspectRetention()
  expect(after?.documentCount).toBe(0)
  expect(after?.source.readCount).toBe(0)
  await syntax.dispose()
})

it('retires every projected source when a loan release rejects', async () => {
  const descriptor = await resolveTreeSitterLanguageContribution(
    TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((language) => language.id === 'typescript')!,
  )
  const syntax = createTreeSitterReviewSyntax({
    languageId: 'typescript',
    languages: [descriptor],
    backend: client,
  })
  const base = createPieceTableSnapshot('const value = 0;\n')
  await syntax(base, [])
  const connect = client.sourceEndpoint.connect.bind(client.sourceEndpoint)
  let releases = 0
  const spy = vi.spyOn(client.sourceEndpoint, 'connect').mockImplementation(async () => {
    const connection = await connect()
    if (!connection) return null
    return {
      ...connection,
      send: (command, signal) => {
        if (command.kind === 'unpin') {
          releases++
          return Promise.reject('loan release refused')
        }
        return connection.send(command, signal)
      },
    }
  })
  try {
    await expect(
      syntax.batch(
        Array.from({ length: 2 }, (_, index) => ({
          snapshot: applyBatchToPieceTable(base, [{ from: 14, to: 15, text: String(index + 1) }]),
          ranges: [{ startIndex: 14, endIndex: 15 }],
          baseSnapshot: base,
        })),
      ),
    ).rejects.toBe('loan release refused')
    expect(releases).toBe(2)
    await syntax.release()
    const retention = await client.inspectRetention()
    expect(retention?.documentCount).toBe(0)
    expect(retention?.source.readCount).toBe(0)
  } finally {
    spy.mockRestore()
    await syntax.dispose()
  }
})

it.each([0, 3_000_000])(
  'batch retention matches sequential reads across current snapshots and projected bases with %i padding',
  async (paddingSize) => {
    const descriptor = await resolveTreeSitterLanguageContribution(
      TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((language) => language.id === 'typescript')!,
    )
    const syntax = createTreeSitterReviewSyntax({
      languageId: 'typescript',
      languages: [descriptor],
      backend: client,
    })
    const padding = paddingSize ? '/*' + 'x'.repeat(paddingSize) + '*/\n' : ''
    const snapshots = Array.from({ length: paddingSize ? 3 : 7 }, (_, index) =>
      createPieceTableSnapshot(padding + `const value = ${index};\n`),
    )
    const ranges = [{ startIndex: padding.length + 14, endIndex: padding.length + 15 }]
    const reads: TreeSitterReviewRead[] = snapshots
      .map((snapshot) => ({ snapshot, ranges }))
      .concat(
        snapshots.map((baseSnapshot) => ({
          snapshot: applyBatchToPieceTable(baseSnapshot, [
            { from: padding.length + 14, to: padding.length + 15, text: '9' },
          ]),
          baseSnapshot,
          ranges,
        })),
      )
    const expected = []
    for (const read of reads)
      expected.push(await syntax(read.snapshot, read.ranges, false, 'enclosing', read.baseSnapshot))
    await syntax.release()
    expect(await syntax.batch(reads)).toEqual(expected)
    await syntax.dispose()
    expect((await client.inspectRetention())?.source.readCount).toBe(0)
    expect((await client.inspectRetention())?.documentCount).toBe(0)
  },
  60_000,
)

it('declares retained review snapshots immutable before parsing them', async () => {
  const descriptor = await resolveTreeSitterLanguageContribution(
    TREE_SITTER_LANGUAGE_CONTRIBUTIONS.find((language) => language.id === 'typescript')!,
  )
  const syntax = createTreeSitterReviewSyntax({
    languageId: 'typescript',
    languages: [descriptor],
    backend: client,
  })
  const parse = vi.spyOn(client, 'parse')
  try {
    expect(
      await syntax(createPieceTableSnapshot('const value = 0;\n'), [
        { startIndex: 14, endIndex: 15 },
      ]),
    ).not.toBeNull()
    expect(parse).toHaveBeenCalledWith(
      expect.objectContaining({ readOnly: true, resultMode: 'parseOnly' }),
    )
  } finally {
    await syntax.dispose()
  }
})
