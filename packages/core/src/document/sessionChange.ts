import { nowMs } from '../runtime/clock'
import type {
  DocumentSessionChange,
  DocumentTransaction,
  DocumentTransactionMetadata,
  EditorTimingMeasurement,
} from './model/documentSession'
import type { DocumentTextSnapshot } from './model/documentTextSnapshot'
import type { DocumentLogicalRevisionScope } from './model/editChain'
import { DocumentSessionChangeKind } from './model/documentSessionChangeKind'

type DocumentSessionChangeFields = DocumentSessionChange

export function createDocumentSessionChange(
  fields: DocumentSessionChangeFields,
): DocumentSessionChange {
  return { ...fields } // TODO why do we need this func??
}

export function ordinaryTransactionMetadata(
  source: DocumentTransactionMetadata['source'],
  intent: DocumentTransactionMetadata['intent'],
): DocumentTransactionMetadata {
  return {
    source,
    intent,
    logicalRevisionCount: 1,
    logicalRevisionScope: null,
  }
}

export function programmaticEditMetadata(
  logicalRevisionCount = 1,
  logicalRevisionScope: DocumentLogicalRevisionScope | null = null,
): DocumentTransactionMetadata {
  return {
    source: 'programmatic',
    intent: 'programmatic-edit',
    logicalRevisionCount,
    logicalRevisionScope,
  }
}

export function documentChangeLogicalRevision(
  kind: DocumentSessionChangeKind,
  transaction: DocumentTransaction | null,
): { readonly count: number; readonly scope: DocumentLogicalRevisionScope | null } {
  if (kind === DocumentSessionChangeKind.checkout && !transaction) return { count: 0, scope: null }
  if (
    kind === DocumentSessionChangeKind.undo ||
    kind === DocumentSessionChangeKind.redo ||
    kind === DocumentSessionChangeKind.checkout ||
    kind === DocumentSessionChangeKind.reconcile
  )
    return { count: 1, scope: null }
  if (
    !transaction ||
    (kind !== DocumentSessionChangeKind.edit && kind !== DocumentSessionChangeKind.synchronize)
  )
    return { count: 0, scope: null }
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
