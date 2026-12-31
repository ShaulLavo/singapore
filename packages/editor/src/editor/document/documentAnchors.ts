import { createTrackedFollower } from '@singapore-editor/core/internals'
import type {
  EditorTextBuffer,
  EditorTextBufferChange,
  TextOffsetRange,
} from '@singapore-editor/core'
import type { EditorDecorationRange } from '../view/decorationStore'
import { editorBufferSession, type EditorDocumentController } from '../documentController'
import { anchorAt, type PieceTableAnchor, resolveAnchor } from '@singapore-editor/textbuffer'
import type { EditorTextAnchor, EditorTrackedPoint, EditorTrackedRanges } from './trackedRangeTypes'

type TrackedPoint = {
  readonly buffer: EditorTextBuffer | undefined
  anchor: PieceTableAnchor
  deleted: boolean
}

type TrackedRanges = {
  readonly buffer: EditorTextBuffer | undefined
  ranges: readonly { start: PieceTableAnchor; end: PieceTableAnchor }[]
  /** The ranges come in document order. */
  ordered: boolean
}

export class EditorDocumentAnchors {
  constructor(private readonly document: EditorDocumentController) {}

  private readonly trackedRanges = new Set<WeakRef<TrackedRanges>>()

  private readonly trackedPoints = new Set<WeakRef<TrackedPoint>>()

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
    if (!snapshot) return { resolve: () => [], dispose: () => undefined }

    const tracked: TrackedRanges = {
      buffer: this.buffer,
      ordered: ranges.every((range, index) => {
        const previous = ranges[index - 1]
        return !previous || (previous.start <= range.start && previous.end <= range.end)
      }),
      ranges: ranges.map((range) => ({
        start: anchorAt(snapshot, range.start, bias.startBias),
        end: anchorAt(snapshot, range.end, bias.endBias),
      })),
    }
    const reference = new WeakRef(tracked)
    this.trackedRanges.add(reference)
    return {
      resolve: () => this.resolveTrackedRanges(tracked),
      dispose: () => {
        this.trackedRanges.delete(reference)
        tracked.ranges = []
      },
    }
  }

  trackDocumentPoint(
    descriptor: Extract<EditorTextAnchor, { readonly kind: 'point' }>,
  ): EditorTrackedPoint {
    const snapshot = this.document.session?.getSnapshot()
    if (!snapshot) return { resolve: () => null }

    const tracked: TrackedPoint = {
      buffer: this.buffer,
      anchor: anchorAt(snapshot, descriptor.offset, descriptor.bias),
      deleted: false,
    }
    this.trackedPoints.add(new WeakRef(tracked))
    return {
      resolve: () => {
        const current = this.document.session?.getSnapshot()
        if (!current) return null

        const resolved = resolveAnchor(current, tracked.anchor)
        if (tracked.deleted || resolved.liveness === 'deleted') return { kind: 'deleted' }

        return { kind: 'live', offset: resolved.offset }
      },
    }
  }

  /** Runs as each change commits, so a caller always resolves against the text it was moved to. */
  followTextChange(buffer: EditorTextBuffer, event: EditorTextBufferChange): void {
    if (this.trackedRanges.size === 0 && this.trackedPoints.size === 0) return

    const follow = createTrackedFollower(event.textSnapshotBefore.snapshot, event.change)
    if (follow.moveRanges) {
      for (const tracked of liveTracks(this.trackedRanges, buffer)) follow.moveRanges(tracked)
    }
    if (follow.point) this.movePoints(buffer, follow.point)
  }

  private get buffer(): EditorTextBuffer | undefined {
    return editorBufferSession(this.document.session)?.buffer
  }

  private movePoints(
    buffer: EditorTextBuffer,
    move: (anchor: PieceTableAnchor) => Pick<TrackedPoint, 'anchor' | 'deleted'>,
  ): void {
    for (const point of liveTracks(this.trackedPoints, buffer)) {
      const next = move(point.anchor)
      point.deleted ||= next.deleted
      point.anchor = next.anchor
    }
  }

  private resolveTrackedRanges({ ranges }: TrackedRanges): readonly TextOffsetRange[] {
    const snapshot = this.document.session?.getSnapshot()
    if (!snapshot) return []

    const resolved: TextOffsetRange[] = []
    for (const range of ranges) {
      const start = resolveAnchor(snapshot, range.start).offset
      const end = resolveAnchor(snapshot, range.end).offset
      // A span whose text is gone has nothing left to hold, and the point it collapsed onto is a
      // range the caller never asked about.
      if (end > start) resolved.push({ start, end })
    }

    return resolved
  }
}

/** What a caller still holds, for the buffer it was tracked in. */
function* liveTracks<T extends TrackedPoint | TrackedRanges>(
  tracks: Set<WeakRef<T>>,
  buffer: EditorTextBuffer,
): Generator<T> {
  for (const reference of tracks) {
    const tracked = reference.deref()
    if (!tracked) tracks.delete(reference)
    else if (tracked.buffer === buffer) yield tracked
  }
}
