import {
  pieceTableSnapshotsHaveSameText,
  retainPieceTableSnapshot,
  type PieceTableSnapshot,
} from '@singapore-editor/textbuffer'
import type { DocumentTextSnapshot } from './documentTextSnapshot'

const editorSaveCheckpointBrand = Symbol('EditorSaveCheckpoint')

/** A retained snapshot and its save checkpoint, valid for the buffer that captured it. */
export type EditorSaveCheckpoint = {
  readonly [editorSaveCheckpointBrand]: true
  readonly textSnapshot: DocumentTextSnapshot
}

export class DocumentSaveState {
  private readonly checkpoints = new WeakMap<EditorSaveCheckpoint, PieceTableSnapshot>()
  private cleanSnapshot: PieceTableSnapshot
  private dirtyCacheSnapshot: PieceTableSnapshot | null = null
  private dirtyCacheValue = false

  public constructor(snapshot: PieceTableSnapshot) {
    this.cleanSnapshot = snapshot
  }

  public capture(textSnapshot: DocumentTextSnapshot): EditorSaveCheckpoint {
    const checkpoint: EditorSaveCheckpoint = Object.freeze({
      [editorSaveCheckpointBrand]: true,
      textSnapshot,
    })
    this.checkpoints.set(checkpoint, retainPieceTableSnapshot(textSnapshot.snapshot))
    return checkpoint
  }

  public resolve(checkpoint: EditorSaveCheckpoint): PieceTableSnapshot {
    const snapshot = this.checkpoints.get(checkpoint)
    if (!snapshot) throw new TypeError('Save checkpoint does not belong to this buffer')
    return snapshot
  }

  public markClean(snapshot: PieceTableSnapshot): boolean {
    if (snapshot === this.cleanSnapshot) return false
    this.cleanSnapshot = snapshot
    this.dirtyCacheSnapshot = null
    return true
  }

  public isDirty(snapshot: PieceTableSnapshot): boolean {
    if (this.dirtyCacheSnapshot === snapshot) return this.dirtyCacheValue
    this.dirtyCacheValue = !pieceTableSnapshotsHaveSameText(snapshot, this.cleanSnapshot)
    this.dirtyCacheSnapshot = snapshot
    return this.dirtyCacheValue
  }

  public *storageSnapshots(): Generator<PieceTableSnapshot> {
    yield this.cleanSnapshot
    if (this.dirtyCacheSnapshot) yield this.dirtyCacheSnapshot
  }
}
