import {
  applyBatchToPieceTable,
  createPieceTableSnapshot,
  retainPieceTableSnapshot,
  type DocumentLineEnding,
  type PieceTableSnapshot,
} from '@singapore-editor/textbuffer'
import {
  createDocumentTextSnapshot,
  type DocumentTextSnapshot,
} from '../model/documentTextSnapshot'
import type { TextEdit } from '../../tokens'
import { createError } from '../../logging/errors'
import { DocumentWorkerRejection, DocumentWorkerResultKind } from './workerResultKind'
export type DocumentWorkerIdentity = {
  readonly documentId: string
  readonly documentGeneration: number
  readonly endpointGeneration: number
  readonly registrationId: number
}

export type DocumentWorkerPoint = {
  readonly segment: string
  readonly revision: number
  readonly textVersion: number
}

export type DocumentWorkerSourceCommand =
  | { readonly kind: 'register'; readonly identity: DocumentWorkerIdentity }
  | {
      readonly kind: 'pin'
      readonly identity: DocumentWorkerIdentity
      readonly point: DocumentWorkerPoint
      readonly readId: string
    }
  | { readonly kind: 'unpin'; readonly identity: DocumentWorkerIdentity; readonly readId: string }
  | {
      readonly kind: 'importRead'
      readonly identity: DocumentWorkerIdentity
      readonly point: DocumentWorkerPoint
      readonly readId: string
      /** Full source length for a bounded prefix loan. Never establishes a document frame. */
      readonly prefixOf?: number
      readonly chunks: readonly string[]
      readonly lineEnding: DocumentLineEnding
      readonly byteOrderMark: string
      readonly containsUnusualLineTerminators: boolean
    }
  | {
      readonly kind: 'reset'
      readonly identity: DocumentWorkerIdentity
      readonly base: DocumentWorkerPoint | null
      readonly target: DocumentWorkerPoint
      readonly chunks: readonly string[]
      readonly lineEnding: DocumentLineEnding
      readonly byteOrderMark: string
      readonly containsUnusualLineTerminators: boolean
    }
  | {
      readonly kind: 'advance'
      readonly identity: DocumentWorkerIdentity
      readonly base: DocumentWorkerPoint
      readonly target: DocumentWorkerPoint
      readonly edits: readonly TextEdit[]
    }
  | {
      readonly kind: 'release'
      readonly identity: DocumentWorkerIdentity
    }

export type DocumentWorkerSourceResult =
  | {
      readonly kind: typeof DocumentWorkerResultKind.registered
      readonly identity: DocumentWorkerIdentity
    }
  | {
      readonly kind: typeof DocumentWorkerResultKind.pinned
      readonly reference: DocumentWorkerReadReference
    }
  | {
      readonly kind: typeof DocumentWorkerResultKind.applied
      readonly identity: DocumentWorkerIdentity
      readonly base: DocumentWorkerPoint | null
      readonly target: DocumentWorkerPoint
    }
  | {
      readonly kind: typeof DocumentWorkerResultKind.released
      readonly identity: DocumentWorkerIdentity
    }
  | {
      readonly kind: typeof DocumentWorkerResultKind.rejected
      readonly identity: DocumentWorkerIdentity
      readonly reason: DocumentWorkerRejection
    }

export type DocumentWorkerReadReference = {
  readonly identity: DocumentWorkerIdentity
  readonly point: DocumentWorkerPoint
  readonly readId: string
  readonly prefixOf?: number
}

export type DocumentWorkerRead = Omit<DocumentWorkerReadReference, 'readId'> & {
  readonly text: DocumentTextSnapshot
  isValid(): boolean
  retain(): DocumentWorkerRead | null
  dispose(): void
}

type Reset = Extract<DocumentWorkerSourceCommand, { kind: 'reset' }>
type PendingReset = {
  readonly target: DocumentWorkerPoint
  readonly total: number
  readonly snapshot: PieceTableSnapshot
}

type SourceDocument = {
  readonly identity: DocumentWorkerIdentity
  pending?: PendingReset
  frame: { readonly point: DocumentWorkerPoint; readonly snapshot: PieceTableSnapshot } | null
  readonly reads: Set<DocumentWorkerRead>
  readonly pins: Map<string, DocumentWorkerRead>
}

export function documentWorkerPointsEqual(
  left: DocumentWorkerPoint | null,
  right: DocumentWorkerPoint | null,
): boolean {
  return (
    left === right ||
    Boolean(
      left &&
      right &&
      left.segment === right.segment &&
      left.revision === right.revision &&
      left.textVersion === right.textVersion,
    )
  )
}

function identitiesEqual(left: DocumentWorkerIdentity, right: DocumentWorkerIdentity): boolean {
  return (
    left.documentId === right.documentId &&
    left.documentGeneration === right.documentGeneration &&
    left.endpointGeneration === right.endpointGeneration &&
    left.registrationId === right.registrationId
  )
}

function validPoint(point: unknown): point is DocumentWorkerPoint {
  return (
    typeof point === 'object' &&
    point !== null &&
    'segment' in point &&
    typeof point.segment === 'string' &&
    point.segment.length > 0 &&
    'revision' in point &&
    validOrdinal(point.revision, 0) &&
    'textVersion' in point &&
    validOrdinal(point.textVersion, 0)
  )
}

function validIdentity(identity: unknown): identity is DocumentWorkerIdentity {
  if (typeof identity !== 'object' || identity === null) return false
  return (
    'documentId' in identity &&
    typeof identity.documentId === 'string' &&
    identity.documentId.length > 0 &&
    'documentGeneration' in identity &&
    validOrdinal(identity.documentGeneration, 1) &&
    'endpointGeneration' in identity &&
    validOrdinal(identity.endpointGeneration, 1) &&
    'registrationId' in identity &&
    validOrdinal(identity.registrationId, 1)
  )
}

function validOrdinal(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

function validReference(reference: unknown): reference is DocumentWorkerReadReference {
  if (typeof reference !== 'object' || reference === null) return false
  return (
    'identity' in reference &&
    validIdentity(reference.identity) &&
    'point' in reference &&
    validPoint(reference.point) &&
    'readId' in reference &&
    typeof reference.readId === 'string' &&
    reference.readId.length > 0 &&
    (!('prefixOf' in reference) || validOrdinal(reference.prefixOf, 1))
  )
}

function isSourceReply(value: unknown): value is DocumentWorkerSourceResult {
  if (typeof value !== 'object' || value === null || !('kind' in value)) return false
  if (value.kind === DocumentWorkerResultKind.pinned)
    return 'reference' in value && validReference(value.reference)
  if (!('identity' in value) || !validIdentity(value.identity)) return false
  if (
    value.kind === DocumentWorkerResultKind.registered ||
    value.kind === DocumentWorkerResultKind.released
  )
    return true
  if (value.kind === DocumentWorkerResultKind.applied)
    return (
      'target' in value &&
      validPoint(value.target) &&
      'base' in value &&
      (value.base === null || validPoint(value.base))
    )
  if (value.kind !== DocumentWorkerResultKind.rejected || !('reason' in value)) return false
  return (
    value.reason === DocumentWorkerRejection.disposed ||
    value.reason === DocumentWorkerRejection.detached ||
    value.reason === DocumentWorkerRejection.generation ||
    value.reason === DocumentWorkerRejection.base ||
    value.reason === DocumentWorkerRejection.point ||
    value.reason === DocumentWorkerRejection.unavailable
  )
}

function replyMatches(
  command: DocumentWorkerSourceCommand,
  result: DocumentWorkerSourceResult,
): boolean {
  if (result.kind === DocumentWorkerResultKind.pinned)
    return (
      (command.kind === 'pin' || command.kind === 'importRead') &&
      identitiesEqual(command.identity, result.reference.identity) &&
      documentWorkerPointsEqual(command.point, result.reference.point) &&
      (command.kind === 'importRead' ? command.prefixOf : undefined) ===
        result.reference.prefixOf &&
      command.readId === result.reference.readId
    )
  if (!identitiesEqual(command.identity, result.identity)) return false
  if (result.kind === DocumentWorkerResultKind.rejected) return true
  if (result.kind === DocumentWorkerResultKind.registered) return command.kind === 'register'
  if (result.kind === DocumentWorkerResultKind.released)
    return command.kind === 'release' || command.kind === 'unpin'
  if (command.kind !== 'reset' && command.kind !== 'advance') return false
  return (
    documentWorkerPointsEqual(command.base, result.base) &&
    documentWorkerPointsEqual(command.target, result.target)
  )
}

export function decodeDocumentWorkerReply(
  command: DocumentWorkerSourceCommand,
  value: unknown,
): DocumentWorkerSourceResult {
  if (isSourceReply(value) && replyMatches(command, value)) return value
  throw createError({
    message: 'Document source acknowledgement failed',
    code: 'DOCUMENT_SOURCE_ACKNOWLEDGEMENT',
    status: 409,
    why: 'The reply does not match the source operation and its scope.',
    fix: 'Reconnect the contribution and inspect the worker protocol.',
    internal: {
      operation: command.kind,
      endpointGeneration: command.identity.endpointGeneration,
      registrationId: command.identity.registrationId,
    },
  })
}

function olderPoint(target: DocumentWorkerPoint, current: DocumentWorkerPoint): boolean {
  return target.revision < current.revision || target.textVersion < current.textVersion
}

export class DocumentWorkerReader {
  private readonly documents = new Map<string, SourceDocument>()
  private lastRegistration = 0
  private endpointGeneration: number | null = null
  private disposed = false

  public apply(command: DocumentWorkerSourceCommand): DocumentWorkerSourceResult {
    if (this.disposed) return rejected(command.identity, DocumentWorkerRejection.disposed)
    if (!validIdentity(command.identity))
      return rejected(command.identity, DocumentWorkerRejection.generation)
    if (command.kind === 'register') return this.register(command.identity)
    if (command.kind === 'reset') return this.reset(command)
    const document = this.documents.get(command.identity.documentId)
    if (!document) return rejected(command.identity, DocumentWorkerRejection.detached)
    if (!identitiesEqual(document.identity, command.identity))
      return rejected(command.identity, DocumentWorkerRejection.generation)
    if (command.kind === 'importRead') {
      if (!validPoint(command.point) || document.pins.has(command.readId))
        return rejected(command.identity, DocumentWorkerRejection.point)
      const snapshot = resetSnapshot(command)
      const { prefixOf } = command
      if (
        prefixOf !== undefined &&
        (!snapshot.length || !validOrdinal(prefixOf, snapshot.length + 1))
      )
        return rejected(command.identity, DocumentWorkerRejection.point)
      const read = this.createRead(document, command.point, snapshot, prefixOf)
      document.pins.set(command.readId, read)
      return {
        kind: DocumentWorkerResultKind.pinned,
        reference: {
          identity: command.identity,
          point: command.point,
          readId: command.readId,
          ...(prefixOf === undefined ? {} : { prefixOf }),
        },
      }
    }
    if (command.kind === 'pin') {
      if (document.pins.has(command.readId))
        return rejected(command.identity, DocumentWorkerRejection.point)
      const read = this.acquire({ identity: command.identity, point: command.point })
      if (!read) return rejected(command.identity, DocumentWorkerRejection.unavailable)
      document.pins.set(command.readId, read)
      return {
        kind: DocumentWorkerResultKind.pinned,
        reference: { identity: command.identity, point: command.point, readId: command.readId },
      }
    }
    if (command.kind === 'unpin') {
      const read = document.pins.get(command.readId)
      document.pins.delete(command.readId)
      read?.dispose()
      return { kind: DocumentWorkerResultKind.released, identity: command.identity }
    }
    if (command.kind === 'release') {
      this.release(document)
      return { kind: DocumentWorkerResultKind.released, identity: command.identity }
    }
    const frame = document.frame
    if (!frame) return rejected(command.identity, DocumentWorkerRejection.detached)
    if (!documentWorkerPointsEqual(frame.point, command.base))
      return rejected(command.identity, DocumentWorkerRejection.base)
    if (!validPoint(command.target) || command.target.segment !== command.base.segment)
      return rejected(command.identity, DocumentWorkerRejection.point)
    if (olderPoint(command.target, command.base))
      return rejected(command.identity, DocumentWorkerRejection.unavailable)
    document.frame = {
      snapshot: applyBatchToPieceTable(frame.snapshot, command.edits),
      point: command.target,
    }
    return {
      kind: DocumentWorkerResultKind.applied,
      identity: command.identity,
      base: command.base,
      target: command.target,
    }
  }

  public acquire(
    reference: Omit<DocumentWorkerReadReference, 'readId'> & { readonly readId?: string },
  ): DocumentWorkerRead | null {
    if (this.disposed || reference.prefixOf !== undefined) return null
    const document = this.documents.get(reference.identity.documentId)
    if (!document || !identitiesEqual(document.identity, reference.identity)) return null
    if (reference.readId) {
      const pin = document.pins.get(reference.readId)
      if (
        !pin ||
        pin.prefixOf !== undefined ||
        !documentWorkerPointsEqual(pin.point, reference.point)
      )
        return null
    }
    const snapshot =
      document.frame && documentWorkerPointsEqual(document.frame.point, reference.point)
        ? document.frame.snapshot
        : retainedSnapshot(document, reference.point)
    if (!snapshot) return null
    return this.createRead(document, reference.point, snapshot)
  }

  /** A prefix must be requested by its pin. It cannot satisfy an ordinary point lookup. */
  public acquirePrefix(
    reference: DocumentWorkerReadReference,
    units: number,
  ): DocumentWorkerRead | null {
    if (this.disposed || reference.prefixOf === undefined) return null
    const document = this.documents.get(reference.identity.documentId)
    if (!document || !identitiesEqual(document.identity, reference.identity)) return null
    const pin = document.pins.get(reference.readId)
    if (!pin || !documentWorkerPointsEqual(pin.point, reference.point)) return null
    if (pin.prefixOf !== reference.prefixOf || pin.text.length !== units) return null
    return pin.retain()
  }

  private createRead(
    document: SourceDocument,
    point: DocumentWorkerPoint,
    snapshot: PieceTableSnapshot,
    prefixOf?: number,
  ): DocumentWorkerRead {
    const text = createDocumentTextSnapshot(retainPieceTableSnapshot(snapshot))
    let released = false
    const read: DocumentWorkerRead = {
      identity: document.identity,
      point,
      ...(prefixOf === undefined ? {} : { prefixOf }),
      text,
      isValid: () =>
        !released &&
        !this.disposed &&
        this.documents.get(document.identity.documentId) === document,
      retain: () => (read.isValid() ? this.createRead(document, point, snapshot, prefixOf) : null),
      dispose: () => {
        if (released) return
        released = true
        document.reads.delete(read)
      },
    }
    document.reads.add(read)
    return read
  }

  public inspect(): {
    readonly documents: number
    readonly reads: number
    readonly pins: number
    readonly sourceUnits: number
  } {
    let reads = 0
    let pins = 0
    const roots = new Map<PieceTableSnapshot['root'], number>()
    for (const document of this.documents.values()) {
      reads += document.reads.size
      pins += document.pins.size
      if (document.pending)
        roots.set(document.pending.snapshot.root, document.pending.snapshot.length)
      if (document.frame) roots.set(document.frame.snapshot.root, document.frame.snapshot.length)
      for (const read of document.reads) roots.set(read.text.snapshot.root, read.text.length)
    }
    let sourceUnits = 0
    for (const units of roots.values()) sourceUnits += units
    return { documents: this.documents.size, reads, pins, sourceUnits }
  }

  public dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const document of this.documents.values()) this.release(document)
    this.documents.clear()
  }

  private resetDestination(command: Reset): SourceDocument | DocumentWorkerSourceResult {
    const previous = this.documents.get(command.identity.documentId)
    if (!previous) return rejected(command.identity, DocumentWorkerRejection.detached)
    if (!identitiesEqual(previous.identity, command.identity))
      return rejected(command.identity, DocumentWorkerRejection.generation)
    if (!validPoint(command.target))
      return rejected(command.identity, DocumentWorkerRejection.point)
    const frame = previous.frame
    if (!documentWorkerPointsEqual(frame?.point ?? null, command.base))
      return rejected(command.identity, DocumentWorkerRejection.base)
    if (frame && olderPoint(command.target, frame.point))
      return rejected(command.identity, DocumentWorkerRejection.unavailable)
    return previous
  }

  /** Assemble a large reset privately. Readers keep the old frame until all parts arrive. */
  public applyResetPart(
    command: Reset,
    offset: number,
    total: number,
  ): DocumentWorkerSourceResult | { readonly stagedUnits: number } {
    if (this.disposed) return rejected(command.identity, DocumentWorkerRejection.disposed)
    const owner = this.resetDestination(command)
    if ('kind' in owner) return owner
    const text = command.chunks[0]
    const pending = offset === 0 ? undefined : owner.pending
    owner.pending = undefined
    if (
      !text ||
      command.chunks.length !== 1 ||
      !validOrdinal(total, 1) ||
      offset !== (pending?.snapshot.length ?? 0) ||
      offset + text.length > total ||
      (pending &&
        (pending.total !== total || !documentWorkerPointsEqual(command.target, pending.target)))
    )
      return rejected(command.identity, DocumentWorkerRejection.point)
    const snapshot = pending
      ? applyBatchToPieceTable(pending.snapshot, [{ from: offset, to: offset, text }])
      : resetSnapshot(command)
    if (snapshot.length === total)
      return this.installReset(owner, command, retainPieceTableSnapshot(snapshot))
    owner.pending = { target: command.target, total, snapshot }
    return { stagedUnits: snapshot.length }
  }

  private reset(command: Reset): DocumentWorkerSourceResult {
    const owner = this.resetDestination(command)
    if ('kind' in owner) return owner
    return this.installReset(owner, command, resetSnapshot(command))
  }

  private installReset(
    owner: SourceDocument,
    command: Reset,
    snapshot: PieceTableSnapshot,
  ): DocumentWorkerSourceResult {
    owner.pending = undefined
    owner.frame = { snapshot, point: command.target }
    return {
      kind: DocumentWorkerResultKind.applied,
      identity: command.identity,
      base: command.base,
      target: command.target,
    }
  }

  private register(identity: DocumentWorkerIdentity): DocumentWorkerSourceResult {
    if (this.endpointGeneration !== null && identity.endpointGeneration !== this.endpointGeneration)
      return rejected(identity, DocumentWorkerRejection.generation)
    if (identity.registrationId <= this.lastRegistration)
      return rejected(identity, DocumentWorkerRejection.generation)
    const previous = this.documents.get(identity.documentId)
    if (previous && identity.documentGeneration < previous.identity.documentGeneration)
      return rejected(identity, DocumentWorkerRejection.generation)
    if (previous) this.release(previous)
    this.endpointGeneration = identity.endpointGeneration
    this.lastRegistration = identity.registrationId
    this.documents.set(identity.documentId, {
      identity,
      frame: null,
      reads: new Set(),
      pins: new Map(),
    })
    return { kind: DocumentWorkerResultKind.registered, identity }
  }

  private release(document: SourceDocument): void {
    for (const read of document.reads) read.dispose()
    document.pending = undefined
    document.pins.clear()
    this.documents.delete(document.identity.documentId)
  }
}

function retainedSnapshot(
  document: SourceDocument,
  point: DocumentWorkerPoint,
): PieceTableSnapshot | null {
  for (const read of document.reads) {
    if (read.prefixOf !== undefined) continue
    if (documentWorkerPointsEqual(read.point, point)) return read.text.snapshot
  }
  return null
}

function resetSnapshot(
  command: Extract<DocumentWorkerSourceCommand, { kind: 'reset' | 'importRead' }>,
): PieceTableSnapshot {
  // A fresh document usually arrives as one normalized string. Keep it as the
  // original Piece instead of building an append tree for the entire file.
  let snapshot = createPieceTableSnapshot(command.chunks[0] ?? '', {
    normalized: true,
    transient: true,
    lineEnding: command.lineEnding,
    byteOrderMark: command.byteOrderMark,
    containsUnusualLineTerminators: command.containsUnusualLineTerminators,
  })
  for (let i = 1; i < command.chunks.length; i++) {
    const text = command.chunks[i]!
    if (!text.length) continue
    snapshot = applyBatchToPieceTable(snapshot, [
      { from: snapshot.length, to: snapshot.length, text },
    ])
  }
  return retainPieceTableSnapshot(snapshot)
}

function rejected(
  identity: DocumentWorkerIdentity,
  reason: DocumentWorkerRejection,
): DocumentWorkerSourceResult {
  return { kind: DocumentWorkerResultKind.rejected, identity, reason }
}
