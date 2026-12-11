// Kept out of workerReader so the internals entry, which re-exports that module, does not
// widen: only the delivery path inside core compares worker replies.
export const DocumentWorkerResultKind = {
  registered: 'registered',
  pinned: 'pinned',
  applied: 'applied',
  released: 'released',
  rejected: 'rejected',
} as const
export const DocumentWorkerRejection = {
  disposed: 'disposed',
  detached: 'detached',
  generation: 'generation',
  base: 'base',
  point: 'point',
  unavailable: 'unavailable',
} as const
export type DocumentWorkerRejection =
  (typeof DocumentWorkerRejection)[keyof typeof DocumentWorkerRejection]
