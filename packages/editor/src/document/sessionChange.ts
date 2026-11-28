import type {
  DocumentSessionChange,
  DocumentSessionChangeKind,
  DocumentTransaction,
  DocumentTransactionMetadata,
  EditorTimingMeasurement,
} from './model/documentSession'
import type { DocumentTextSnapshot } from './model/documentTextSnapshot'
import type { DocumentLogicalRevisionScope } from './model/editChain'

type DocumentSessionChangeFields = DocumentSessionChange

export function createDocumentSessionChange(
  fields: DocumentSessionChangeFields,
): DocumentSessionChange {
  return { ...fields } // TODO why do we need this func??
}

export function ordinaryTransactionMetadata(
  source: DocumentTransactionMetadata['source'],
  intent: DocumentTransactionMetadata['intent'],
  undoGroup?: string,
): DocumentTransactionMetadata {
  return {
    source,
    intent,
    undoGroup,
    logicalRevisionCount: 1,
    logicalRevisionScope: null,
  }
}

export function documentChangeLogicalRevision(
  kind: DocumentSessionChangeKind,
  transaction: DocumentTransaction | null,
): { readonly count: number; readonly scope: DocumentLogicalRevisionScope | null } {
  if (kind === 'checkout' && !transaction) return { count: 0, scope: null }
  if (kind === 'undo' || kind === 'redo' || kind === 'checkout' || kind === 'reconcile')
    return { count: 1, scope: null }
  if (kind !== 'edit' || !transaction) return { count: 0, scope: null }
  return {
    count: transaction.metadata.logicalRevisionCount,
    scope: transaction.metadata.logicalRevisionScope,
  }
}

export function documentSessionChangeTextSnapshot(
  change: DocumentSessionChange,
): DocumentTextSnapshot {
  return change.textSnapshot
}

export function withDocumentSessionChangeTimings(
  change: DocumentSessionChange,
  timings: readonly EditorTimingMeasurement[],
): DocumentSessionChange {
  return createDocumentSessionChange({
    kind: change.kind,
    edits: change.edits,
    transaction: change.transaction,
    snapshot: change.snapshot,
    selections: change.selections,
    textSnapshot: documentSessionChangeTextSnapshot(change),
    timings,
    canUndo: change.canUndo,
    canRedo: change.canRedo,
    isDirty: change.isDirty,
    logicalRevisionCount: change.logicalRevisionCount,
    logicalRevisionScope: change.logicalRevisionScope,
  })
}

export function nowMs(): number {
  return globalThis.performance?.now() ?? Date.now()
}

export function appendTiming(
  change: DocumentSessionChange,
  name: string,
  startMs: number,
): DocumentSessionChange {
  return withDocumentSessionChangeTimings(
    change,
    change.timings.concat([{ name, durationMs: nowMs() - startMs }]),
  )
}
