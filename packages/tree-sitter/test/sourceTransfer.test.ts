import { expect, it } from 'vitest'
import {
  DocumentWorkerReader,
  type DocumentWorkerSourceCommand,
} from '@singapore-editor/core/internals'
import { SOURCE_PART_UNITS, SourceSender } from '../src/treeSitter/sourceTransfer'

const identity = {
  documentGeneration: 1,
  endpointGeneration: 1,
  documentId: 'test',
  registrationId: 1,
}
const point = { segment: 'seg', revision: 0, textVersion: 0 }
const reset: Extract<DocumentWorkerSourceCommand, { kind: 'reset' }> = {
  kind: 'reset',
  identity,
  base: null,
  target: point,
  lineEnding: '\n',
  byteOrderMark: '',
  chunks: ['x'.repeat(SOURCE_PART_UNITS - 1) + '😀\n' + 'z'.repeat(SOURCE_PART_UNITS)],
  containsUnusualLineTerminators: false,
}

it.each(['one string', 'many chunks'])(
  'bounds each post for %s and keeps the pin after the last part',
  async (shape) => {
    const reader = new DocumentWorkerReader()
    const calls: string[] = []
    const sender = new SourceSender(async (payload) => {
      calls.push(payload.type)
      if (payload.type === 'source') return reader.apply(payload.command)
      expect(payload.command.chunks[0]!.length).toBeLessThanOrEqual(SOURCE_PART_UNITS)
      return reader.applyResetPart(payload.command, payload.offset, payload.total)
    })
    const { signal } = new AbortController()
    reader.apply({ kind: 'register', identity })
    const text = reset.chunks[0]!
    const chunks =
      shape === 'one string'
        ? reset.chunks
        : [text.slice(0, 42), '', text.slice(42, -50), text.slice(-50)]
    const upload = sender.send({ ...reset, chunks }, signal)
    const pin = sender.send({ kind: 'pin', point, identity, readId: 'first' }, signal)
    expect(calls).toEqual(['sourcePart'])
    expect(reader.acquire({ identity, point })).toBeNull()
    expect(await upload).toMatchObject({ kind: 'applied' })
    expect(await pin).toMatchObject({ kind: 'pinned' })
    expect(calls).toEqual(['sourcePart', 'sourcePart', 'sourcePart', 'source'])
    const source = reader.acquire({ identity, point, readId: 'first' })!
    expect(source.text.length).toBe(reset.chunks[0]!.length)
    expect(source.text.lineStart(1)).toBe(SOURCE_PART_UNITS + 2)
    expect(source.text.readRange(SOURCE_PART_UNITS - 1, SOURCE_PART_UNITS + 3)).toBe('😀\nz')
    source.dispose()
    reader.dispose()
  },
)

it('releases an old pin while an upload is in flight without blocking another document', async () => {
  let resume = () => {}
  const paused = new Promise<void>((resolve) => {
    resume = resolve
  })
  const issued: string[] = []
  const sender = new SourceSender(async (payload) => {
    const { command } = payload
    if (payload.type === 'sourcePart') {
      await paused
      return { stagedUnits: -1 }
    }
    issued.push(command.kind)
    if (command.kind === 'unpin') return { kind: 'released', identity }
    return { kind: 'registered', identity: command.identity }
  })
  const { signal } = new AbortController()
  const pending = expect(sender.send(reset, signal)).rejects.toThrow(/expected source part/)
  const release = sender.send({ kind: 'unpin', identity, readId: 'old' }, signal)
  const other = sender.send(
    { kind: 'register', identity: { ...identity, documentId: 'peer', registrationId: 2 } },
    signal,
  )
  try {
    expect(issued).toEqual(['unpin', 'register'])
  } finally {
    resume()
    await Promise.all([release, other, pending])
  }
  await expect(release).resolves.toMatchObject({ kind: 'released' })
  await expect(other).resolves.toMatchObject({ kind: 'registered' })
})

it('preserves an admission rejection from a non-final part and stops the upload', async () => {
  const rejection = { kind: 'rejected', identity, reason: 'generation' } as const
  let posts = 0
  const sender = new SourceSender(async () => {
    posts++
    return rejection
  })
  await expect(sender.send(reset, new AbortController().signal)).resolves.toEqual(rejection)
  expect(posts).toBe(1)
})

it('does not post a later part after cancellation, or accept a stale part receipt', async () => {
  const controller = new AbortController()
  const sender = new SourceSender(async () => {
    controller.abort()
    return { stagedUnits: SOURCE_PART_UNITS }
  })
  await expect(sender.send(reset, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  const stale = new SourceSender(async () => ({ stagedUnits: -1 }))
  await expect(stale.send(reset, new AbortController().signal)).rejects.toThrow(
    /expected source part/,
  )
})
