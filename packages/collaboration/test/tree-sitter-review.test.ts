import { describe, expect, it, vi } from 'vitest'
import { applyBatchToPieceTable, createPieceTableSnapshot } from '@singapore-editor/core'
import type {
  DocumentSourceConnection,
  DocumentWorkerSourceCommand,
  DocumentWorkerSourceResult,
} from '@singapore-editor/core/internals'
import type {
  TreeSitterLanguageDescriptor,
  TreeSitterMergeUnit,
} from '@singapore-editor/tree-sitter'
import type {
  TreeSitterBackend,
  TreeSitterReviewBatchRequest,
  TreeSitterReviewBatchResult,
} from '@singapore-editor/tree-sitter/internals'
import { createTreeSitterReviewSyntax } from '../src/tree-sitter'

const sampleLanguage: TreeSitterLanguageDescriptor = {
  id: 'typescript',
  aliases: ['ts'],
  extensions: ['.ts'],
  wasmUrl: 'data:application/wasm;base64,',
}

const sampleUnit: TreeSitterMergeUnit & { readonly languageId: string } = {
  startIndex: 0,
  endIndex: 16,
  type: 'lexical_declaration',
  source: 'syntax',
  languageId: 'typescript',
  signature: 'value',
  parent: null,
}

function createFakeBackend(options?: {
  readonly shouldRejectUnpin?: () => boolean
  readonly onReviewBatch?: (
    request: Omit<TreeSitterReviewBatchRequest, 'type'>,
  ) => TreeSitterReviewBatchResult
}) {
  const pins = new Map<string, number>()
  let unpinCount = 0
  let registration = 0
  const retainedVersions = new Map<string, number[]>()

  const pinKey = (identity: { readonly registrationId: number }, readId: string) =>
    `${identity.registrationId}:${readId}`

  const connection: DocumentSourceConnection = {
    generation: 1,
    nextRegistration: () => ++registration,
    release: (identity) => {
      for (const [key, ownerRegistration] of pins) {
        if (ownerRegistration === identity.registrationId) pins.delete(key)
      }
    },
    async send(command: DocumentWorkerSourceCommand): Promise<DocumentWorkerSourceResult> {
      if (command.kind === 'register') {
        return { kind: 'registered', identity: command.identity }
      }
      if (command.kind === 'reset' || command.kind === 'advance') {
        return {
          kind: 'applied',
          identity: command.identity,
          base: command.base,
          target: command.target,
        }
      }
      if (command.kind === 'pin' || command.kind === 'importRead') {
        pins.set(pinKey(command.identity, command.readId), command.identity.registrationId)
        return {
          kind: 'pinned',
          reference: {
            identity: command.identity,
            point: command.point,
            readId: command.readId,
          },
        }
      }
      if (command.kind === 'unpin') {
        unpinCount++
        if (options?.shouldRejectUnpin?.()) throw 'loan release refused'
        pins.delete(pinKey(command.identity, command.readId))
        return { kind: 'released', identity: command.identity }
      }
      return { kind: 'released', identity: command.identity }
    },
  }

  const backend: TreeSitterBackend = {
    generation: 1,
    sourceEndpoint: {
      connect: vi.fn(async () => connection),
    },
    registerLanguages: vi.fn(async () => {}),
    parse: vi.fn(async (payload) => {
      const list = retainedVersions.get(payload.runtimeSessionId) ?? []
      list.push(payload.snapshotVersion)
      retainedVersions.set(payload.runtimeSessionId, list)
      return {
        status: 'parsed' as const,
        documentId: payload.documentId,
        snapshotVersion: payload.snapshotVersion,
        languageId: payload.languageId,
        changedRanges: [],
        timings: [],
      }
    }),
    edit: vi.fn(async () => undefined),
    select: vi.fn(async () => undefined),
    reviewBatch: vi.fn(
      async (
        request: Omit<TreeSitterReviewBatchRequest, 'type'>,
      ): Promise<TreeSitterReviewBatchResult> => {
        if (options?.onReviewBatch) return options.onReviewBatch(request)
        return {
          results: request.queries.map((query) => ({
            status: 'ok' as const,
            documentId: query.documentId,
            snapshotVersion: query.snapshotVersion,
            languageId: query.languageId,
            units: query.ranges.map(() => [sampleUnit]),
          })),
        }
      },
    ),
    inspectRetention: vi.fn(async () => {
      const totalSnapshots = Array.from(retainedVersions.values()).reduce(
        (sum, list) => sum + list.length,
        0,
      )
      return {
        documentCount: retainedVersions.size,
        snapshotCount: totalSnapshots,
        projectionCleanupVisits: 0,
        treeCount: totalSnapshots,
        markdownDocumentEntries: 0,
        markdownDocumentCount: 0,
        injectedMarkdownDocumentCount: 0,
        highlight: { packCount: 0, themeCount: 0 },
        source: {
          documentCount: retainedVersions.size,
          readCount: pins.size,
          pinCount: pins.size,
          sourceUnits: 0,
        },
        shared: {
          registeredLanguages: 1,
          wasmMemory: { kind: 'uninitialized' as const },
          runtimeEntries: 0,
          runtimeCount: 0,
          parserCount: 0,
          languageCount: 0,
          queryCount: 0,
          sliceLanguageCount: 0,
          sliceGrammarCount: 0,
          runtimes: [],
        },
        unmeasuredResources: [],
        unmeasuredBytes: [],
        documents: Array.from(retainedVersions.entries(), ([runtimeSessionId, versions]) => ({
          runtimeSessionId,
          snapshots: versions.map((snapshotVersion) => ({
            snapshotVersion,
            languageId: 'typescript',
            sourceUnits: 0,
            layerCount: 1,
            treeCount: 1,
            markdownDocumentCount: 0,
          })),
        })),
      }
    }),
    disposeDocument: vi.fn((runtimeSessionId: string) => {
      retainedVersions.delete(runtimeSessionId)
    }),
    awaitRuntimeSessionIdle: vi.fn(async () => {}),
    dispose: vi.fn(async () => {}),
  }

  return {
    backend,
    pins,
    getUnpinCount: () => unpinCount,
    resetUnpinCount: () => {
      unpinCount = 0
    },
    retainedVersions,
  }
}

describe('createTreeSitterReviewSyntax', () => {
  it('admits base snapshots read-only once, projects edits via reviewBatch, and normalizes hasErrors', async () => {
    const { backend, pins } = createFakeBackend()
    const syntax = createTreeSitterReviewSyntax({
      languageId: 'typescript',
      languages: [sampleLanguage],
      backend,
    })
    const base = createPieceTableSnapshot('const value = 0;\n')
    const projected = applyBatchToPieceTable(base, [{ from: 14, to: 15, text: '1' }])
    const ranges = [{ startIndex: 14, endIndex: 15 }]

    const [currentUnits, projectedUnits] = await syntax.batch([
      { snapshot: base, ranges },
      { snapshot: projected, ranges, baseSnapshot: base, contentKey: true, selection: 'touching' },
    ])

    expect(backend.registerLanguages).toHaveBeenCalledTimes(1)
    expect(backend.parse).toHaveBeenCalledTimes(1)
    expect(backend.parse).toHaveBeenCalledWith(
      expect.objectContaining({ resultMode: 'parseOnly', readOnly: true }),
    )
    expect(backend.reviewBatch).toHaveBeenCalledTimes(1)
    const batchCall = vi.mocked(backend.reviewBatch!).mock.calls[0]![0]
    expect(batchCall.queries).toHaveLength(2)
    expect(batchCall.queries[0]).toMatchObject({ type: 'mergeUnits', analysis: true })
    expect(batchCall.queries[1]).toMatchObject({
      type: 'projectMergeUnits',
      analysis: true,
      contentKey: true,
      selection: 'touching',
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
    expect(currentUnits).toEqual([[{ ...sampleUnit, hasErrors: false }]])
    expect(projectedUnits).toEqual([[{ ...sampleUnit, hasErrors: false }]])
    expect(pins.size).toBe(0)

    await syntax.release()
    expect(backend.disposeDocument).toHaveBeenCalledTimes(1)
    expect(backend.awaitRuntimeSessionIdle).toHaveBeenCalledTimes(1)
    await syntax.dispose()
    expect(backend.dispose).not.toHaveBeenCalled()
  })

  it('flushes pending queries before admitting a different base snapshot and returns null for stale entries', async () => {
    const { backend } = createFakeBackend({
      onReviewBatch: (request) => ({
        results: request.queries.map((query, index) =>
          index === 0 && query.type === 'mergeUnits'
            ? {
                status: 'stale' as const,
                documentId: query.documentId,
                snapshotVersion: query.snapshotVersion,
                languageId: query.languageId,
                units: [] as const,
              }
            : {
                status: 'ok' as const,
                documentId: query.documentId,
                snapshotVersion: query.snapshotVersion,
                languageId: query.languageId,
                units: query.ranges.map(() => [{ ...sampleUnit, hasErrors: true }]),
              },
        ),
      }),
    })
    const syntax = createTreeSitterReviewSyntax({
      languageId: 'typescript',
      languages: [sampleLanguage],
      backend,
    })
    const first = createPieceTableSnapshot('const a = 1;\n')
    const second = createPieceTableSnapshot('const b = 2;\n')
    const ranges = [{ startIndex: 0, endIndex: 12 }]

    const results = await syntax.batch([
      { snapshot: first, ranges },
      { snapshot: second, ranges },
    ])

    expect(backend.reviewBatch).toHaveBeenCalledTimes(2)
    expect(results).toEqual([null, null])
    await syntax.dispose()
  })

  it('retires every projected loan even when unpin rejects', async () => {
    let failUnpin = false
    const { backend, getUnpinCount, resetUnpinCount, pins } = createFakeBackend({
      shouldRejectUnpin: () => failUnpin,
    })
    const syntax = createTreeSitterReviewSyntax({
      languageId: 'typescript',
      languages: [sampleLanguage],
      backend,
    })
    const base = createPieceTableSnapshot('const value = 0;\n')
    const ranges = [{ startIndex: 14, endIndex: 15 }]

    await syntax(base, [])
    expect(backend.reviewBatch).toHaveBeenCalledTimes(1)
    resetUnpinCount()
    failUnpin = true

    await expect(
      syntax.batch([
        {
          snapshot: applyBatchToPieceTable(base, [{ from: 14, to: 15, text: '1' }]),
          ranges,
          baseSnapshot: base,
        },
        {
          snapshot: applyBatchToPieceTable(base, [{ from: 14, to: 15, text: '2' }]),
          ranges,
          baseSnapshot: base,
        },
      ]),
    ).rejects.toBe('loan release refused')
    expect(backend.reviewBatch).toHaveBeenCalledTimes(2)
    expect(getUnpinCount()).toBe(2)
    expect(pins.size).toBe(0)
    await syntax.dispose()
  })
})
