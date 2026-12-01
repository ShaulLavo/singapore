import { diffPieceTableSnapshots, type PieceTableSnapshot } from '@singapore-editor/core'
import { DocumentDelivery, createEditorSnapshotBuffer } from '@singapore-editor/core/internals'
import {
  createTreeSitterInputEdits,
  type TreeSitterLanguageDescriptor,
  type TreeSitterMergeUnit,
  type TreeSitterSyntaxRange,
  type TreeSitterWorkerRetentionSnapshot,
} from '@singapore-editor/tree-sitter'
import {
  TreeSitterWorkerClient,
  type TreeSitterBackend,
  type TreeSitterReviewBatchRequest,
} from '@singapore-editor/tree-sitter/internals'

export type TreeSitterReviewUnit = TreeSitterMergeUnit & {
  readonly languageId: string
  readonly hasErrors: boolean
}
export type TreeSitterReviewRead = {
  readonly snapshot: PieceTableSnapshot
  readonly ranges: readonly TreeSitterSyntaxRange[]
  readonly contentKey?: boolean
  readonly selection?: 'enclosing' | 'touching'
  readonly baseSnapshot?: PieceTableSnapshot
}
export type TreeSitterReviewSyntax = ((
  snapshot: PieceTableSnapshot,
  ranges: readonly TreeSitterSyntaxRange[],
  contentKey?: boolean,
  selection?: 'enclosing' | 'touching',
  baseSnapshot?: PieceTableSnapshot,
) => Promise<readonly (readonly TreeSitterReviewUnit[])[] | null>) & {
  batch(
    reads: readonly TreeSitterReviewRead[],
  ): Promise<readonly (readonly (readonly TreeSitterReviewUnit[])[] | null)[]>
  /** Release snapshot trees between review batches. */
  release(): Promise<void>
  dispose(): Promise<void>
}

type SnapshotEntry = {
  readonly id: string
  readonly version: number
  readonly delivery: DocumentDelivery
  readonly scope: ReturnType<DocumentDelivery['createScope']>
  readonly ready: Promise<boolean>
}

type ReviewBatchQuery = TreeSitterReviewBatchRequest['queries'][number]
type ReviewBatchResultRow = readonly (readonly TreeSitterReviewUnit[])[] | null

type BatchExecutionState = {
  queries: ReviewBatchQuery[]
  cleanup: (() => Promise<void>)[]
  readonly results: ReviewBatchResultRow[]
  preparedBase: PieceTableSnapshot | undefined
}

function normalizeReviewUnits(
  units: readonly (readonly (TreeSitterMergeUnit & { readonly languageId: string })[])[],
): readonly (readonly TreeSitterReviewUnit[])[] {
  return units.map((group) =>
    group.map((unit) => ({ ...unit, hasErrors: unit.hasErrors ?? false })),
  )
}

async function prepareSnapshotRead(
  backend: TreeSitterBackend,
  delivery: DocumentDelivery,
  scope: ReturnType<DocumentDelivery['createScope']>,
  identity: {
    readonly documentId: string
    readonly runtimeSessionId: string
    readonly languageId: string
    readonly snapshotVersion: number
  },
  onRetained: (
    retained: TreeSitterWorkerRetentionSnapshot['documents'][number]['snapshots'],
  ) => void,
): Promise<boolean> {
  const loan = await scope.source.prepareReader(backend.sourceEndpoint, delivery.current()!)
  if (!loan) return false
  try {
    const result = await backend.parse({
      ...identity,
      source: loan.reference,
      resultMode: 'parseOnly',
      readOnly: true,
    })
    const retained = (await backend.inspectRetention?.())?.documents.find(
      (document) => document.runtimeSessionId === identity.runtimeSessionId,
    )?.snapshots
    if (retained) onRetained(retained)
    return Boolean(result && (!('status' in result) || result.status === 'parsed'))
  } finally {
    await loan.dispose()
  }
}

async function prepareProjectedQuery(
  backend: TreeSitterBackend,
  entry: SnapshotEntry,
  read: TreeSitterReviewRead,
  identity: {
    readonly documentId: string
    readonly runtimeSessionId: string
    readonly languageId: string
    readonly snapshotVersion: number
    readonly ranges: readonly TreeSitterSyntaxRange[]
    readonly selection: 'enclosing' | 'touching'
    readonly analysis: true
    readonly contentKey?: true
  },
  nextVersion: () => number,
  cleanup: (() => Promise<void>)[],
): Promise<ReviewBatchQuery | null> {
  const delivery = new DocumentDelivery(createEditorSnapshotBuffer(read.snapshot), entry.id)
  const scope = delivery.createScope()
  let loan: Awaited<ReturnType<typeof scope.source.prepareReader>>
  cleanup.push(async () => {
    try {
      await loan?.dispose()
    } finally {
      scope.dispose()
      delivery.dispose()
    }
  })
  loan = await scope.source.prepareReader(backend.sourceEndpoint, delivery.current()!)
  if (!loan) return null
  const baseSnapshot = read.baseSnapshot!
  const edit = diffPieceTableSnapshots(baseSnapshot, read.snapshot)
  return {
    ...identity,
    type: 'projectMergeUnits',
    baseSnapshotVersion: entry.version,
    snapshotVersion: nextVersion(),
    source: loan.reference,
    inputEdits: createTreeSitterInputEdits(
      createEditorSnapshotBuffer(baseSnapshot).getTextSnapshot(),
      edit ? [edit] : [],
    ),
  }
}

async function settleBatchQueries(
  backend: TreeSitterBackend,
  runtimeSessionId: string,
  state: BatchExecutionState,
  isDisposed: () => boolean,
): Promise<void> {
  if (!state.queries.length) return
  try {
    const result = await backend.reviewBatch!({ runtimeSessionId, queries: state.queries })
    for (let index = 0; index < state.queries.length; index++) {
      const entry = result?.results[index]
      const ok = !isDisposed() && entry?.status === 'ok'
      state.results.push(ok ? normalizeReviewUnits(entry.units) : null)
    }
  } finally {
    const retiring = state.cleanup
    state.cleanup = []
    state.queries = []
    await disposeReads(retiring)
  }
}

/** A demand-only worker reader for confirmed and author-projected snapshots. */
export function createTreeSitterReviewSyntax(options: {
  readonly languageId: string
  readonly languages: readonly TreeSitterLanguageDescriptor[]
  readonly backend?: TreeSitterBackend
}): TreeSitterReviewSyntax {
  const backend = options.backend ?? new TreeSitterWorkerClient()
  const snapshots = new Map<PieceTableSnapshot, SnapshotEntry>()
  const lifetime = crypto.randomUUID()
  let batch = 0
  let version = 0
  let disposed = false
  let registration: Promise<void> | undefined
  let tail: Promise<unknown> = Promise.resolve()

  const runtime = () => `merge-review-${lifetime}-${batch}`
  const isDisposed = () => disposed
  const nextVersion = () => ++version

  function serial<T>(run: () => Promise<T>): Promise<T> {
    const task = tail.then(run)
    tail = task.catch(() => {})
    return task
  }

  function pruneSnapshots(
    retained: TreeSitterWorkerRetentionSnapshot['documents'][number]['snapshots'],
  ): void {
    for (const [snapshot, entry] of snapshots) {
      if (retained.some((candidate) => candidate.snapshotVersion === entry.version)) continue
      snapshots.delete(snapshot)
      entry.scope.dispose()
      entry.delivery.dispose()
    }
  }

  async function admit(snapshot: PieceTableSnapshot): Promise<SnapshotEntry> {
    const cached = snapshots.get(snapshot)
    if (cached) return cached
    const buffer = createEditorSnapshotBuffer(snapshot)
    const id = runtime()
    const snapshotVersion = nextVersion()
    const delivery = new DocumentDelivery(buffer, id)
    const scope = delivery.createScope()
    const ready = prepareSnapshotRead(
      backend,
      delivery,
      scope,
      { documentId: id, runtimeSessionId: id, languageId: options.languageId, snapshotVersion },
      pruneSnapshots,
    )
    const entry = { id, version: snapshotVersion, delivery, scope, ready }
    snapshots.set(snapshot, entry)
    return entry
  }

  async function enqueueRead(
    read: TreeSitterReviewRead,
    state: BatchExecutionState,
  ): Promise<boolean> {
    const base = read.baseSnapshot ?? read.snapshot
    // A new admission may evict any previous base under either retention limit.
    if (state.preparedBase && state.preparedBase !== base) {
      await settleBatchQueries(backend, runtime(), state, isDisposed)
    }
    state.preparedBase = base
    const entry = await admit(base)
    if (!(await entry.ready) || disposed) return false
    const identity = {
      documentId: entry.id,
      runtimeSessionId: entry.id,
      languageId: options.languageId,
      snapshotVersion: entry.version,
      ranges: read.ranges,
      selection: read.selection ?? 'enclosing',
      analysis: true as const,
      ...(read.contentKey ? { contentKey: true as const } : {}),
    }
    if (!read.baseSnapshot) {
      state.queries.push({ ...identity, type: 'mergeUnits' })
      return true
    }
    const projected = await prepareProjectedQuery(
      backend,
      entry,
      read,
      identity,
      nextVersion,
      state.cleanup,
    )
    if (!projected) return false
    state.queries.push(projected)
    return true
  }

  async function executeBatch(
    reads: readonly TreeSitterReviewRead[],
  ): Promise<readonly ReviewBatchResultRow[]> {
    if (disposed || !backend.reviewBatch) return reads.map(() => null)
    await (registration ??= backend.registerLanguages(options.languages))
    const state: BatchExecutionState = {
      queries: [],
      cleanup: [],
      results: [],
      preparedBase: undefined,
    }
    try {
      for (const read of reads) {
        if (!(await enqueueRead(read, state))) return reads.map(() => null)
      }
      if (disposed) return reads.map(() => null)
      await settleBatchQueries(backend, runtime(), state, isDisposed)
      return state.results
    } finally {
      await disposeReads(state.cleanup)
    }
  }

  function readBatch(reads: readonly TreeSitterReviewRead[]) {
    return serial(() => executeBatch(reads))
  }

  const read: TreeSitterReviewSyntax = Object.assign(
    async (
      snapshot: PieceTableSnapshot,
      ranges: readonly TreeSitterSyntaxRange[],
      contentKey = false,
      selection: 'enclosing' | 'touching' = 'enclosing',
      baseSnapshot?: PieceTableSnapshot,
    ) => (await readBatch([{ snapshot, ranges, contentKey, selection, baseSnapshot }]))[0] ?? null,
    {
      batch: readBatch,
      release() {
        return serial(async () => {
          const id = runtime()
          const entries = Array.from(snapshots.values())
          snapshots.clear()
          batch++
          version = 0
          for (const entry of entries) entry.scope.dispose()
          backend.disposeDocument(id)
          try {
            await Promise.allSettled(entries.map((entry) => entry.ready))
            await backend.awaitRuntimeSessionIdle?.(id)
          } finally {
            for (const entry of entries) entry.delivery.dispose()
          }
        })
      },
      async dispose() {
        disposed = true
        await read.release()
        if (!options.backend) await backend.dispose?.()
      },
    },
  )
  return read
}

async function disposeReads(cleanup: readonly (() => Promise<void>)[]): Promise<void> {
  const settled = await Promise.allSettled(cleanup.map((dispose) => dispose()))
  const failed = settled.find((result) => result.status === 'rejected')
  if (failed?.status === 'rejected') throw failed.reason
}
