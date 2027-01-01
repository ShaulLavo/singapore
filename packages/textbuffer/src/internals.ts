export {
  BUFFER_CHUNK_SIZE,
  appendChunksToBuffers,
  bufferBranch,
  bufferSpanAt,
  bufferStorageIdentity,
  bufferStoreExtent,
  copyTextRange,
  countLineBreaks,
  createInitialBuffers,
  createOriginalPiece,
  createPiece,
  extendTailChunk,
  getBufferText,
  pieceLineBreakOffsets,
  sharedBufferLimits,
  type BufferBranch,
} from './buffers'

export { compactTombstones, type TombstoneCompactionResult } from './compaction'
export type { EditContext } from './internalTypes'
export {
  documentTextRoundTripStatus,
  type DocumentTextRoundTripIssue,
  type DocumentTextRoundTripStatus,
} from './lineEndings'
export { createNode, getSubtreeLineBreaks, getSubtreeVisibleLength } from './node'
export {
  PIECE_ORDER_MIN_GAP,
  PIECE_ORDER_STEP,
  allocateOrdersBetween,
  assignPieceOrders,
} from './orders'
export type { Piece, PieceTableTreeSnapshot, PieceTreeNode } from './pieceTableTypes'
export { lineStartOffset } from './positions'
export {
  codeUnitAt,
  ensureValidRange,
  isHighSurrogate,
  isLowSurrogate,
  splitsSurrogatePair,
} from './reads'
export {
  reclaimPieceTableText,
  reclaimSnapshotStorage,
  type TextReclamationResult,
} from './reclamation'
export {
  anchoredUnit,
  buildReverseIndex,
  reverseIndexEntries,
  reverseIndexSlot,
} from './reverseIndex'
export { createNormalizedSnapshot, createSnapshot } from './snapshot'
export { splitsPairInText } from './surrogates'
export { TextPage, TextPageOwner, TextPageRegistry } from './textPages'
export { diffPieceTableUnits, type UnitReplacement } from './unitDiff'
export {
  collectTextInRange,
  findOriginalPiece,
  findPieceByOrder,
  findVisiblePieceContainingOffset,
  flattenNodes,
  flattenPieces,
  forEachTextInRange,
  hideVisibleRange,
  normalizePieceOrders,
} from './tree'
