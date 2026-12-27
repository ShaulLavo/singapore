import type { PortableAbortSignal } from '@singapore-editor/core'
import {
  decodeDocumentWorkerReply,
  type DocumentWorkerSourceCommand,
  type DocumentWorkerSourceResult,
} from '@singapore-editor/core/internals'
import type { SourcePart, TreeSitterWorkerRequestPayload, TreeSitterWorkerResult } from './types'

// Cloning a whole large string in one postMessage can block input for many frames.
// Wait for each acknowledgement to yield to input and bound the data in flight.
export const SOURCE_PART_UNITS = 2 * 1024 * 1024
type SourceMessage = Extract<TreeSitterWorkerRequestPayload, { type: 'source' | 'sourcePart' }>
type Post = (payload: SourceMessage, signal: PortableAbortSignal) => Promise<TreeSitterWorkerResult>

function* parts(chunks: readonly string[]): Generator<string> {
  let part = ''
  for (const chunk of chunks) {
    let from = 0
    while (from < chunk.length) {
      const to = Math.min(chunk.length, from + SOURCE_PART_UNITS - part.length)
      part += chunk.slice(from, to)
      from = to
      if (part.length !== SOURCE_PART_UNITS) continue
      yield part
      part = ''
    }
  }
  if (part) yield part
}

export class SourceSender {
  private readonly uploads = new Map<number, Promise<DocumentWorkerSourceResult>>()

  constructor(private readonly post: Post) {}

  async send(
    command: DocumentWorkerSourceCommand,
    signal: PortableAbortSignal,
  ): Promise<DocumentWorkerSourceResult> {
    const key = command.identity.registrationId
    // A pin is normally posted immediately behind a reset. Keep that ordering
    // across a multipart reset without holding up unrelated documents.
    const prior = this.uploads.get(key)
    if (prior && command.kind !== 'unpin' && command.kind !== 'release') await prior
    if (command.kind === 'reset') {
      const total = command.chunks.reduce((sum, chunk) => sum + chunk.length, 0)
      if (total > SOURCE_PART_UNITS) return this.upload(command, total, signal)
    }
    return decodeDocumentWorkerReply(command, await this.post({ type: 'source', command }, signal))
  }

  private async upload(command: SourcePart['command'], total: number, signal: PortableAbortSignal) {
    const key = command.identity.registrationId
    const upload = this.sendParts(command, total, signal)
    this.uploads.set(key, upload)
    try {
      return await upload
    } finally {
      this.uploads.delete(key)
    }
  }

  private async sendParts(
    command: SourcePart['command'],
    total: number,
    signal: PortableAbortSignal,
  ): Promise<DocumentWorkerSourceResult> {
    let offset = 0
    for (const part of parts(command.chunks)) {
      signal.throwIfAborted()
      const result = await this.post(
        {
          type: 'sourcePart',
          offset,
          total,
          command: { ...command, chunks: [part] },
        },
        signal,
      )
      offset += part.length
      if (offset === total || (result && 'kind' in result && result.kind === 'rejected'))
        return decodeDocumentWorkerReply(command, result)
      if (!result || !('stagedUnits' in result) || result.stagedUnits !== offset)
        throw new Error('The worker did not accept the expected source part')
    }
    throw new Error('Missing final source part')
  }
}
