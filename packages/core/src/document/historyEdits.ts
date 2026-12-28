import type { PieceTableAnchor, PieceTableSnapshot } from '@singapore-editor/textbuffer'
import {
  captureIdentitySelections,
  repairIdentitySelections,
  type AuthoredHistoryEdge,
  type DocumentAuthoredHistory,
} from './model/authoredHistory'
import type {
  DocumentTransaction,
  DocumentTransactionMetadata,
  EditorHistoryGraph,
} from './model/documentSession'
import {
  amendEditorHistory,
  commitEditorHistory,
  editorHistoryNodes,
  editorHistoryPath,
  restoreEditorHistory,
  type EditorHistory,
} from './model/history'
import type { SelectionSet } from '../text/selections'
import type { TextEdit } from '../tokens'
import { invertTextEdits } from './textEdits'

export type DocumentHistory = EditorHistory<
  PieceTableSnapshot,
  SelectionSet<PieceTableAnchor>,
  DocumentTransaction
>

type DocumentTransactionIntent = DocumentTransactionMetadata['intent']

type TypingRunKind = 'insert' | 'backspace' | 'delete'

// Idle pause that breaks a contiguous typing or deletion run into a fresh undo step.
const TYPING_RUN_IDLE_BREAK_MS = 500

// Whether the run currently ends in a space, and whether that space had one
// before it. A lone space belongs to the word that follows, so it must not end
// a run; a second one is deliberate enough that the text either side of it is
// worth undoing separately.
type TypingRunSpacing = 'none' | 'first-space' | 'consecutive-space'

export type TypingRun = {
  readonly kind: TypingRunKind
  readonly spacing: TypingRunSpacing
  // Where the run left the caret, which is the only place the next keystroke of
  // the same kind can continue it from: inserts and forward deletes start here,
  // a backspace ends here.
  readonly caretOffset: number
}

export function createDocumentTransaction(
  snapshotBefore: PieceTableSnapshot,
  snapshotAfter: PieceTableSnapshot,
  selectionBefore: SelectionSet<PieceTableAnchor>,
  selectionAfter: SelectionSet<PieceTableAnchor>,
  edits: readonly TextEdit[],
  metadata: DocumentTransactionMetadata,
  author?: DocumentAuthoredHistory,
): DocumentTransaction {
  const captured = author?.capture()
  return {
    ...(captured
      ? {
          authored: {
            ...captured,
            before: captureIdentitySelections(snapshotBefore, selectionBefore),
            after: captureIdentitySelections(snapshotAfter, selectionAfter),
          },
        }
      : {}),
    edits,
    inverseEdits: invertTextEdits(snapshotBefore, edits),
    snapshotBefore,
    snapshotAfter,
    selectionBefore,
    selectionAfter,
    metadata,
  }
}

export function recordDocumentEdit(
  history: DocumentHistory,
  transaction: DocumentTransaction,
  run: TypingRun | null,
  committedAt: number,
  idleExpired: boolean,
): DocumentHistory {
  const { snapshotAfter, selectionAfter, selectionBefore, edits, metadata } = transaction
  const previous = history.undo?.transaction
  const kind = typingRunKind(metadata.intent)
  if (
    transaction.authored &&
    previous?.authored &&
    sameOperationGroup(transaction.authored, previous.authored)
  ) {
    return amendEditorHistory(
      history,
      snapshotAfter,
      selectionAfter,
      {
        ...transaction,
        snapshotBefore: previous.snapshotBefore,
        selectionBefore: previous.selectionBefore,
        authored: { ...transaction.authored, before: previous.authored.before },
      },
      { committedAt },
    )
  }

  if (
    !transaction.authored &&
    kind &&
    previous &&
    shouldAmendTypingRun(run, kind, edits, transaction, previous, idleExpired)
  ) {
    return amendEditorHistory(
      history,
      snapshotAfter,
      selectionAfter,
      createAmendedTypingTransaction(previous, transaction, kind),
      { committedAt },
    )
  }

  return commitEditorHistory(history, snapshotAfter, selectionAfter, transaction, {
    committedAt,
    selectionsBefore: selectionBefore,
  })
}

function shouldAmendTypingRun(
  run: TypingRun | null,
  kind: TypingRunKind,
  edits: readonly TextEdit[],
  transaction: DocumentTransaction,
  previous: DocumentTransaction,
  idleExpired: boolean,
): boolean {
  if (!run || run.kind !== kind || idleExpired) return false

  const edit = singleTypingRunEdit(edits, kind)
  if (!edit) return false
  if (!continuesTypingRun(run, edit)) return false
  if (kind === 'insert' && endsInsertRun(run.spacing, edit.text)) return false
  if (kind !== 'insert' && !removesSingleCodePoint(transaction)) return false
  return canAmendTypingTransaction(previous, kind)
}

export function settleAuthoredHistory(
  history: DocumentHistory,
  snapshot: PieceTableSnapshot,
  effects: NonNullable<ReturnType<DocumentAuthoredHistory['settlement']>>,
): DocumentHistory {
  const active = new Map(effects.map(({ op, active }) => [operationKey(op), active]))
  const nodes = new Map(history.nodes)
  const parents = new Map<number, number>()
  for (const node of editorHistoryNodes(history)) {
    const edge = node.transaction?.authored
    if (!edge || node.parentId === null) continue
    const parentId = parents.get(node.parentId) ?? node.parentId
    const edits = edge.edits.filter((id) => active.has(operationKey(id)))
    if (edits.length === 0) {
      parents.set(node.id, parentId)
      nodes.delete(node.id)
      continue
    }
    nodes.set(node.id, {
      ...node,
      parentId,
      transaction: {
        ...node.transaction!,
        authored: {
          ...edge,
          id: edits[0]!,
          edits,
          before: repairIdentitySelections(snapshot, edge.before),
          after: repairIdentitySelections(snapshot, edge.after),
        },
      },
    })
  }
  const pathMatches = (id: number): boolean => {
    const path = new Set(editorHistoryPath({ ...history, nodes }, id))
    return Array.from(nodes.values()).every(
      (node) =>
        !node.transaction?.authored ||
        node.transaction.authored.edits.every(
          (op) => active.get(operationKey(op)) === path.has(node.id),
        ),
    )
  }
  const current = parents.get(history.currentId) ?? history.currentId
  let target = pathMatches(current) ? current : undefined
  if (target === undefined) {
    const byRecency = Array.from(nodes.values())
    byRecency.sort((a, b) => b.visitedAt - a.visitedAt)
    target = byRecency.find((node) => pathMatches(node.id))?.id
  }
  if (target === undefined)
    throw new TypeError('author effects do not match a retained history path')
  const restored = restoreEditorHistory(
    Array.from(nodes.values(), (node) => ({
      ...node,
      preferredChildId:
        node.preferredChildId !== null && nodes.has(node.preferredChildId)
          ? node.preferredChildId
          : null,
    })),
    { ...history, currentId: target },
  )
  return { ...restored, graphRevision: history.graphRevision + 1 }
}

function typingRunKind(intent: DocumentTransactionIntent): TypingRunKind | null {
  if (intent === 'insert-text') return 'insert'
  if (intent === 'backspace') return 'backspace'
  if (intent === 'delete') return 'delete'
  return null
}

export function isTypingRunIdleExpired(previousCommittedAt: number, committedAt: number): boolean {
  const elapsed = committedAt - previousCommittedAt
  return elapsed < 0 || elapsed > TYPING_RUN_IDLE_BREAK_MS
}

// A run is what one held-down key produces, so it is built from single edits
// only; a multi-cursor pass or an inserted newline is a separate action and gets
// its own undo entry.
function singleTypingRunEdit(edits: readonly TextEdit[], kind: TypingRunKind): TextEdit | null {
  const edit = edits[0]
  if (edits.length !== 1 || !edit) return null

  if (kind === 'insert') {
    if (edit.from !== edit.to || edit.text.length === 0) return null
    return edit.text.includes('\n') ? null : edit
  }

  return edit.from !== edit.to && edit.text.length === 0 ? edit : null
}

function continuesTypingRun(run: TypingRun, edit: TextEdit): boolean {
  return run.kind === 'backspace' ? edit.to === run.caretOffset : edit.from === run.caretOffset
}

// Deleting a selection is one deliberate action rather than a keystroke in a
// run, so it must not swallow the keystrokes around it into its undo entry.
function removesSingleCodePoint(transaction: DocumentTransaction): boolean {
  const removed = transaction.inverseEdits[0]?.text ?? ''
  return [...removed].length === 1
}

function isWhitespace(text: string): boolean {
  return /\s/u.test(text)
}

function endsInsertRun(spacing: TypingRunSpacing, text: string): boolean {
  const typed = text[0]
  if (!typed) return false
  if (spacing === 'first-space') return false
  return isWhitespace(typed) !== (spacing === 'consecutive-space')
}

function nextTypingRunSpacing(spacing: TypingRunSpacing, text: string): TypingRunSpacing {
  const last = text.at(-1)!
  if (!isWhitespace(last)) return 'none'
  return spacing === 'none' ? 'first-space' : 'consecutive-space'
}

export function createTypingRun(
  previous: TypingRun | null,
  edits: readonly TextEdit[],
  intent: DocumentTransactionIntent,
  transaction: DocumentTransaction,
): TypingRun | null {
  const kind = typingRunKind(intent)
  if (!kind) return null

  const edit = singleTypingRunEdit(edits, kind)
  if (!edit) return null

  if (kind !== 'insert') {
    return removesSingleCodePoint(transaction)
      ? { kind, spacing: 'none', caretOffset: edit.from }
      : null
  }

  return {
    kind,
    spacing: nextTypingRunSpacing(
      previous?.kind === 'insert' ? previous.spacing : 'none',
      edit.text,
    ),
    caretOffset: edit.from + edit.text.length,
  }
}

function canAmendTypingTransaction(transaction: DocumentTransaction, kind: TypingRunKind): boolean {
  return singleTypingRunEdit(transaction.edits, kind) !== null
}

function createAmendedTypingTransaction(
  previous: DocumentTransaction,
  next: DocumentTransaction,
  kind: TypingRunKind,
): DocumentTransaction {
  const merged =
    kind === 'insert'
      ? mergeInsertedRun(previous, next)
      : mergeRemovedRun(previous, next, kind === 'backspace')

  return {
    ...previous,
    edits: merged.edits,
    inverseEdits: merged.inverseEdits,
    snapshotAfter: next.snapshotAfter,
    selectionAfter: next.selectionAfter,
  }
}

type MergedRunEdits = {
  readonly edits: readonly TextEdit[]
  readonly inverseEdits: readonly TextEdit[]
}

function mergeInsertedRun(
  previous: DocumentTransaction,
  next: DocumentTransaction,
): MergedRunEdits {
  const previousEdit = previous.edits[0]!
  const runStart = previousEdit.from
  const text = previousEdit.text + next.edits[0]!.text

  return {
    edits: [{ from: runStart, to: runStart, text }],
    inverseEdits: [{ from: runStart, to: runStart + text.length, text: '' }],
  }
}

// Both edits are ranges of the document the run started from, and a backspace
// only ever widens that range to the left while a forward delete only widens it
// to the right — which is also the order the removed text has to be put back in.
function mergeRemovedRun(
  previous: DocumentTransaction,
  next: DocumentTransaction,
  backwards: boolean,
): MergedRunEdits {
  const previousEdit = previous.edits[0]!
  const nextEdit = next.edits[0]!
  const previousText = previous.inverseEdits[0]!.text
  const nextText = next.inverseEdits[0]!.text

  const from = backwards ? nextEdit.from : previousEdit.from
  const to = backwards ? previousEdit.to : previousEdit.to + (nextEdit.to - nextEdit.from)
  const text = backwards ? nextText + previousText : previousText + nextText

  return {
    edits: [{ from, to, text: '' }],
    inverseEdits: [{ from, to: from, text }],
  }
}

function sameOperationGroup(left: AuthoredHistoryEdge, right: AuthoredHistoryEdge): boolean {
  return left.id.actor === right.id.actor && left.id.seq === right.id.seq
}

const operationKey = (id: { readonly actor: string; readonly seq: number }): string =>
  JSON.stringify([id.actor, id.seq])

export function describeDocumentHistory(history: DocumentHistory): EditorHistoryGraph {
  return {
    revision: history.graphRevision,
    rootId: history.rootId,
    currentId: history.currentId,
    retainedStates: history.retainedStates,
    nodes: editorHistoryNodes(history).map((node) => ({
      id: node.id,
      parentId: node.parentId,
      childIds: node.childIds,
      preferredChildId: node.preferredChildId,
      sequence: node.sequence,
      revision: node.revision,
      committedAt: node.committedAt,
      sealed: node.sealed,
      isCurrent: node.id === history.currentId,
      snapshot: node.snapshot,
      transaction: node.transaction ?? null,
    })),
  }
}

export function* historyStorageSnapshots(history: DocumentHistory): Generator<PieceTableSnapshot> {
  for (const node of history.nodes.values()) {
    yield node.snapshot
    if (!node.transaction) continue
    yield node.transaction.snapshotBefore
    yield node.transaction.snapshotAfter
  }
}
