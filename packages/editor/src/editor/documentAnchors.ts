import { projectReconciliationEdits } from '@singapore-editor/core/internals'
import { type EditorTextBufferChange, type TextOffsetRange } from '@singapore-editor/core'
import { type EditorDecorationRange } from './view/decorationStore'
import type { EditorDocumentController } from './documentController'
import { anchorAt, type PieceTableAnchor, resolveAnchor } from '@singapore-editor/textbuffer'
import {
  type EditorTextAnchor,
  type EditorTrackedPoint,
  type EditorTrackedRanges,
} from './../plugins'

type TrackedAnchor = {
  anchor: PieceTableAnchor
  deleted: boolean
}

type TrackedAnchorRange = {
  readonly start: TrackedAnchor
  readonly end: TrackedAnchor
}

export class EditorDocumentAnchors {
  constructor(private readonly document: EditorDocumentController) {}

  private readonly trackedAnchors = new Set<WeakRef<TrackedAnchor>>()

  /**
   * A caller that names no bias asked for a region of the document rather than for the characters
   * that were in it, so text arriving at either edge belongs to the span it gets back.
   */
  trackDocumentRanges(
    ranges: readonly TextOffsetRange[],
    bias: Pick<EditorDecorationRange, 'startBias' | 'endBias'> = {
      startBias: 'left',
      endBias: 'right',
    },
  ): EditorTrackedRanges {
    const snapshot = this.document.session?.getSnapshot()
    const tracked = snapshot
      ? ranges.map((range) => ({
          start: this.trackAnchor(anchorAt(snapshot, range.start, bias.startBias)),
          end: this.trackAnchor(anchorAt(snapshot, range.end, bias.endBias)),
        }))
      : []

    return { resolve: () => this.resolveTrackedRanges(tracked) }
  }

  trackDocumentPoint(
    descriptor: Extract<EditorTextAnchor, { readonly kind: 'point' }>,
  ): EditorTrackedPoint {
    const snapshot = this.document.session?.getSnapshot()
    const tracked = snapshot
      ? this.trackAnchor(anchorAt(snapshot, descriptor.offset, descriptor.bias))
      : null

    return {
      resolve: () => {
        const current = this.document.session?.getSnapshot()
        if (!current || !tracked) return null

        const resolved = resolveAnchor(current, tracked.anchor)
        if (tracked.deleted || resolved.liveness === 'deleted') return { kind: 'deleted' }

        return { kind: 'live', offset: resolved.offset }
      },
    }
  }

  private trackAnchor(anchor: PieceTableAnchor): TrackedAnchor {
    const tracked = { anchor, deleted: false }
    this.trackedAnchors.add(new WeakRef(tracked))
    return tracked
  }

  reconcileTrackedAnchors(event: EditorTextBufferChange): void {
    if (this.trackedAnchors.size === 0) return
    // Project on the old identity space first to retain deletion and edge bias,
    // then transplant surviving positions onto the independently supplied base.
    const projected = projectReconciliationEdits(
      event.textSnapshotBefore.snapshot,
      event.change.edits,
    )
    for (const reference of this.trackedAnchors) {
      const tracked = reference.deref()
      if (!tracked) {
        this.trackedAnchors.delete(reference)
        continue
      }
      const resolved = resolveAnchor(projected, tracked.anchor)
      tracked.deleted ||= resolved.liveness === 'deleted'
      const bias = tracked.anchor.kind === 'anchor' ? tracked.anchor.bias : 'left'
      tracked.anchor = anchorAt(event.change.snapshot, resolved.offset, bias)
    }
  }

  private resolveTrackedRanges(tracked: readonly TrackedAnchorRange[]): readonly TextOffsetRange[] {
    const snapshot = this.document.session?.getSnapshot()
    if (!snapshot) return []

    const resolved: TextOffsetRange[] = []
    for (const range of tracked) {
      const start = resolveAnchor(snapshot, range.start.anchor).offset
      const end = resolveAnchor(snapshot, range.end.anchor).offset
      // A span whose text is gone has nothing left to hold, and the point it collapsed onto is a
      // range the caller never asked about.
      if (end > start) resolved.push({ start, end })
    }

    return resolved
  }
}
