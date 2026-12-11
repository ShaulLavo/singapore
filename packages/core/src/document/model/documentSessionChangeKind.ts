/** What a document session change did. */
export const DocumentSessionChangeKind = {
  edit: 'edit',
  selection: 'selection',
  undo: 'undo',
  redo: 'redo',
  checkout: 'checkout',
  synchronize: 'synchronize',
  reconcile: 'reconcile',
  saveCheckpoint: 'save-checkpoint',
  none: 'none',
} as const
export type DocumentSessionChangeKind =
  (typeof DocumentSessionChangeKind)[keyof typeof DocumentSessionChangeKind]
