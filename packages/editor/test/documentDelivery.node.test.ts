import {
  createDocumentLogicalRevisionScope,
  createEditorDocumentAnalysis,
  defineHighlighterOperation,
  DocumentDelivery,
  type DocumentSourceConnection,
  type DocumentSourceEndpoint,
  type DocumentProjectionEndpoint,
  type DocumentProjectionUpdate,
  DocumentWorkerReader,
  type DocumentWorkerSourceCommand,
} from '@singapore-editor/core/internals'

import {
  EditorTokenStore,
  type EditorTextBufferChange,
  createEditorBufferSession,
  createEditorTextBuffer,
} from '@singapore-editor/core'
import { expect, it } from 'vitest'

function ownedHighlighter(
  source: ReturnType<typeof endpoint>,
  dispose: () => void,
  unsubscribe: () => void,
) {
  return {
    operation: defineHighlighterOperation((context) => ({
      analyze: async (read) => {
        const loan = await context.source.prepareReader(source.transport, read)
        await loan?.dispose()
        return { tokens: EditorTokenStore.empty() }
      },
      onDidChangeTheme: () => unsubscribe,
      dispose,
    })),
  }
}

it.each(['owner', 'inactive'] as const)(
  'releases all live readers before reporting a failing %s theme cleanup',
  async (boundary) => {
    const buffer = createEditorTextBuffer('owned')
    const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'cleanup' })
    const sources = [endpoint(), endpoint()]
    const disposed = [0, 0]
    const failure = new TypeError('Controlled unsubscribe failure')
    const fail = () => {
      throw failure
    }
    const providers = sources.map((source, index) =>
      ownedHighlighter(
        source,
        () => {
          disposed[index]++
        },
        index === 0 ? fail : () => {},
      ),
    )
    const leases = providers.map((provider) =>
      analysis.borrowHighlighter({ provider, languageId: 'fixture' })!,
    )
    await Promise.all(leases.map((lease) => lease.refresh(buffer.getTextSnapshot())))
    expect(sources.map((source) => source.reader.inspect().documents)).toEqual([1, 1])
    for (const lease of leases) lease.dispose()
    try {
      expect(() =>
        boundary === 'owner'
          ? analysis.dispose()
          : analysis.reclaimInactive({ reason: 'inactive-budget' }),
      ).toThrow(failure)
      expect(disposed).toEqual([1, 1])
      for (const source of sources)
        expect(source.reader.inspect()).toEqual({ documents: 0, reads: 0, pins: 0, sourceUnits: 0 })
    } finally {
      analysis.dispose()
      for (const source of sources) source.reader.dispose()
    }
  },
)

function endpoint() {
  const reader = new DocumentWorkerReader()
  let registration = 0
  const commands: DocumentWorkerSourceCommand[] = []
  const connection: DocumentSourceConnection = {
    generation: 1,
    nextRegistration: () => ++registration,
    send: async (command) => {
      commands.push(command)
      return reader.apply(command)
    },
    release: (identity) => {
      commands.push({ kind: 'release', identity })
      reader.apply({ kind: 'release', identity })
    },
  }
  const transport: DocumentSourceEndpoint = { connect: async () => connection }
  return { reader, commands, connection, transport }
}

it('replays both edges of a history state changed by a skipped edit', async () => {
  const buffer = createEditorTextBuffer('abc')
  const session = createEditorBufferSession(buffer)
  session.applyText('d')
  session.applyEdits([{ from: 4, to: 4, text: '!' }])
  session.undo()
  session.applyEdits([{ from: 3, to: 4, text: 'D' }], { history: 'skip' })

  const delivery = new DocumentDelivery(buffer, 'history')
  const scope = delivery.createScope()
  const external = endpoint()
  const observed: EditorTextBufferChange[] = []
  const unsubscribe = buffer.subscribe((event) => {
    observed.push(event)
    delivery.accept(event)
  })
  const readText = async () => {
    const loan = await scope.source.prepareReader(external.transport, delivery.current()!)
    const read = external.reader.acquire(loan!.reference)!
    const text = read.text.readRange(0, read.text.length)
    read.dispose()
    await loan!.dispose()
    return text
  }
  const steps = ['redo', 'undo', 'undo', 'redo'] as const
  try {
    expect(await readText()).toBe('abcD')
    for (const kind of steps) {
      const change = session[kind]()
      expect(await readText()).toBe(change.textSnapshot.materializeFullText())
    }
    const advances = external.commands.filter((command) => command.kind === 'advance')
    expect(advances.map(({ edits }) => edits)).toEqual(observed.map(({ change }) => change.edits))
    expect(observed.map(({ origin }) => origin)).toEqual(steps)
    for (const { change, textSnapshotBefore } of observed) {
      const undo = change.kind === 'undo'
      const transaction = change.transaction!
      const before = textSnapshotBefore.snapshot
      expect(transaction.snapshotBefore).toBe(undo ? change.snapshot : before)
      expect(transaction.snapshotAfter).toBe(undo ? before : change.snapshot)
      expect(change.edits).toEqual(undo ? transaction.inverseEdits : transaction.edits)
    }
  } finally {
    unsubscribe()
    scope.dispose()
    delivery.dispose()
    external.reader.dispose()
  }
})

it('replays a checkout that deletes one of two neighbouring emoji', async () => {
  const buffer = createEditorTextBuffer('x👍👎y')
  const session = createEditorBufferSession(buffer)
  const original = buffer.getHistoryGraph().currentId
  session.applyEdits([{ from: 1, to: 3, text: '' }])
  const deleted = buffer.getHistoryGraph().currentId
  session.undo()

  const delivery = new DocumentDelivery(buffer, 'emoji')
  const scope = delivery.createScope()
  const external = endpoint()
  const unsubscribe = buffer.subscribe((event) => delivery.accept(event))
  const readText = async () => {
    const loan = await scope.source.prepareReader(external.transport, delivery.current()!)
    const read = external.reader.acquire(loan!.reference)!
    const text = read.text.readRange(0, read.text.length)
    read.dispose()
    await loan!.dispose()
    return text
  }
  try {
    expect(await readText()).toBe('x👍👎y')
    buffer.checkoutHistoryState(deleted)
    expect(await readText()).toBe('x👎y')
    buffer.checkoutHistoryState(original)
    expect(await readText()).toBe('x👍👎y')
    const advances = external.commands.filter((command) => command.kind === 'advance')
    expect(advances.map(({ edits }) => edits)).toEqual([
      [{ from: 1, to: 3, text: '' }],
      [{ from: 1, to: 1, text: '👍' }],
    ])
  } finally {
    unsubscribe()
    scope.dispose()
    delivery.dispose()
    external.reader.dispose()
  }
})

it('isolates a prefix pin from full reads of the same point, including through a reset', async () => {
  const buffer = createEditorTextBuffer('abc😀def\nsecond')
  const delivery = new DocumentDelivery(buffer, 'prefix')
  const scope = delivery.createScope()
  const external = endpoint()
  const transport = { ...external.transport, acceptsPrefixes: true }
  const read = delivery.current()!
  const partial = await scope.source.prepareReader(transport, read, undefined, 4)
  const ref = partial!.reference
  expect(ref.prefixOf).toBe(read.text.length)
  expect(external.commands.map((c) => c.kind)).toEqual(['register', 'importRead'])
  expect(external.reader.inspect()).toMatchObject({ pins: 1, sourceUnits: 4 })
  expect(external.reader.acquire(ref)).toBeNull()
  const point = { identity: ref.identity, point: ref.point }
  expect(external.reader.acquire(point)).toBeNull()
  expect(external.reader.acquirePrefix(ref, 5)).toBeNull()
  expect(external.reader.acquirePrefix({ ...ref, prefixOf: 99 }, 4)).toBeNull()
  const prefix = external.reader.acquirePrefix(ref, 4)!
  expect(prefix.text.readRange(0, 4)).toBe('abc\ud83d')
  const complete = await scope.source.prepareReader(transport, read)
  expect(external.commands.map((c) => c.kind)).toEqual(['register', 'importRead', 'reset', 'pin'])
  const full = external.reader.acquire(complete!.reference)!
  expect(full.text.readRange(0, full.text.length)).toBe('abc😀def\nsecond')
  expect(external.reader.acquire({ ...point, readId: ref.readId })).toBeNull()
  expect(external.reader.acquirePrefix(complete!.reference, 4)).toBeNull()
  await partial!.dispose()
  expect(external.reader.acquirePrefix(ref, 4)).toBeNull()
  const retained = prefix.retain()!
  expect(retained.text.length).toBe(4)
  const reused = await scope.source.prepareReader(transport, read, undefined, 4)
  expect(reused!.reference.prefixOf).toBeUndefined()
  expect(external.commands.filter((c) => c.kind === 'importRead')).toHaveLength(1)
  await complete!.dispose()
  await reused!.dispose()
  prefix.dispose()
  full.dispose()
  scope.dispose()
  expect(retained.isValid()).toBe(false)
  expect(external.reader.inspect()).toEqual({ documents: 0, reads: 0, pins: 0, sourceUnits: 0 })
  delivery.dispose()
})

it('keeps the ordinary admission protocol for endpoints without prefix support', async () => {
  const delivery = new DocumentDelivery(createEditorTextBuffer('complete'), 'full')
  const scope = delivery.createScope()
  const external = endpoint()
  const pin = await scope.source.prepareReader(
    external.transport,
    delivery.current()!,
    undefined,
    2,
  )
  expect(external.commands.map((c) => c.kind)).toEqual(['register', 'reset', 'pin'])
  expect(external.reader.inspect().sourceUnits).toBe(8)
  await pin!.dispose()
  scope.dispose()
  delivery.dispose()
})

it('an edit after the prefix sends the new full revision before any incremental delivery', async () => {
  const buffer = createEditorTextBuffer('initial')
  const delivery = new DocumentDelivery(buffer, 'changed')
  const unsubscribe = buffer.subscribe((event) => delivery.accept(event))
  const scope = delivery.createScope()
  const external = endpoint()
  const transport = { ...external.transport, acceptsPrefixes: true }
  const partial = await scope.source.prepareReader(transport, delivery.current()!, undefined, 3)
  const session = createEditorBufferSession(buffer)
  session.applyText('!')
  const full = await scope.source.prepareReader(transport, delivery.current()!)
  const current = external.reader.acquire(full!.reference)!
  expect(current.text.readRange(0, current.text.length)).toBe('initial!')
  expect(external.commands.find((c) => c.kind === 'reset')?.base).toBeNull()
  expect(external.commands.some((c) => c.kind === 'advance')).toBe(false)
  session.applyText('?')
  const next = await scope.source.prepareReader(transport, delivery.current()!)
  expect(external.commands.filter((c) => c.kind === 'advance')).toHaveLength(1)
  await partial!.dispose()
  await full!.dispose()
  await next!.dispose()
  current.dispose()
  unsubscribe()
  scope.dispose()
  delivery.dispose()
})

it('cancels computation waits independently of a shared source ACK and releases a late pin', async () => {
  const buffer = createEditorTextBuffer('stable')
  const delivery = new DocumentDelivery(buffer, 'work-cancel')
  const scope = delivery.createScope()
  const external = endpoint()
  const send = external.connection.send
  let releaseRegister = () => {}
  let registered = () => {}
  const started = new Promise<void>((resolve) => {
    registered = resolve
  })
  external.connection.send = (command, signal) => {
    if (command.kind !== 'register') return send(command, signal)
    const result = external.reader.apply(command)
    registered()
    return new Promise((resolve) => {
      releaseRegister = () => resolve(result)
    })
  }
  const work = new AbortController()
  const first = scope.source.prepareReader(external.transport, delivery.current()!, work.signal)
  await started
  work.abort()
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  createEditorBufferSession(buffer).applyText('!')
  const latest = delivery.current()!
  const peer = scope.source.prepareReader(external.transport, latest)
  // The first admission sent its source and pin with the (held, unrecorded) register; the peer
  // waits for that admission and sends nothing of its own before it settles.
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(external.commands.map((command) => command.kind)).toEqual(['reset', 'pin'])
  releaseRegister()
  const loan = await peer
  expect(loan?.reference.point.revision).toBe(latest.revision.point.revision)
  await loan?.dispose()
  expect(external.reader.inspect().pins).toBe(0)
  scope.dispose()
  expect(external.reader.inspect()).toEqual({ documents: 0, reads: 0, pins: 0, sourceUnits: 0 })
  delivery.dispose()
})

it.each(['scope', 'owner'] as const)(
  'retires every endpoint after one %s release callback fails',
  async (boundary) => {
    const delivery = new DocumentDelivery(createEditorTextBuffer('owned'), 'cleanup')
    const scope = delivery.createScope()
    const first = endpoint()
    const peer = endpoint()
    const release = first.connection.release
    const failure = new TypeError('Controlled release failure')
    first.connection.release = (identity) => {
      release(identity)
      throw failure
    }
    const loans = await Promise.all(
      [first, peer].map((source) =>
        scope.source.prepareReader(source.transport, delivery.current()!),
      ),
    )
    for (const loan of loans) await loan?.dispose()
    expect([first.reader.inspect().documents, peer.reader.inspect().documents]).toEqual([1, 1])
    try {
      expect(() => (boundary === 'scope' ? scope.dispose() : delivery.dispose())).toThrow(failure)
      expect([first.reader.inspect().documents, peer.reader.inspect().documents]).toEqual([0, 0])
    } finally {
      first.connection.release = release
      delivery.dispose()
    }
  },
)

it('retires the last source scope while preserving a compatible peer and another endpoint', async () => {
  const buffer = createEditorTextBuffer('left😀\r\nright')
  const delivery = new DocumentDelivery(buffer, 'scope.ts')
  const unsubscribe = buffer.subscribe((event) => delivery.accept(event))
  const first = delivery.createScope()
  const peer = delivery.createScope()
  const other = delivery.createScope()
  const tree = endpoint()
  const shiki = endpoint()
  const head = delivery.current()!
  const initial = await first.source.prepareReader(tree.transport, head)
  const compatible = await peer.source.prepareReader(tree.transport, head)
  const independent = await other.source.prepareReader(shiki.transport, head)
  expect(tree.commands.filter((command) => command.kind === 'register')).toHaveLength(1)
  expect(tree.commands.filter((command) => command.kind === 'reset')).toHaveLength(1)
  const pinned = tree.reader.acquire(compatible!.reference)!
  await initial!.dispose()
  first.dispose()
  expect(pinned.isValid()).toBe(true)
  expect(tree.commands.filter((command) => command.kind === 'release')).toHaveLength(0)
  createEditorBufferSession(buffer).applyText('prefix\n')
  const advanced = await peer.source.prepareReader(tree.transport, delivery.current()!)
  const current = tree.reader.acquire(advanced!.reference)!
  expect(current.text.readRange(0, current.text.length)).toBe(
    buffer.getTextSnapshot().materializeFullText(),
  )
  expect(pinned.text.readRange(0, pinned.text.length)).toBe('left😀\nright')
  current.dispose()
  pinned.dispose()
  await compatible!.dispose()
  await advanced!.dispose()
  peer.dispose()
  expect(tree.reader.inspect()).toEqual({ documents: 0, reads: 0, pins: 0, sourceUnits: 0 })
  expect(shiki.reader.inspect().documents).toBe(1)
  await independent!.dispose()
  other.dispose()
  expect(shiki.reader.inspect()).toEqual({ documents: 0, reads: 0, pins: 0, sourceUnits: 0 })
  unsubscribe()
  await delivery.dispose()
})

it.each(['register', 'pin'] as const)(
  'settles a stopped %s reply on scope disposal and rejects late admission',
  async (boundary) => {
    const buffer = createEditorTextBuffer('stable')
    const delivery = new DocumentDelivery(buffer, 'stopped.ts')
    const scope = delivery.createScope()
    const transport = endpoint()
    let admitted = () => {}
    const waiting = new Promise<void>((resolve) => {
      admitted = resolve
    })
    let late = () => {}
    const send = transport.connection.send
    transport.connection.send = (command, signal) => {
      if (command.kind !== boundary) return send(command, signal)
      const result = transport.reader.apply(command)
      admitted()
      return new Promise((resolve, reject) => {
        late = () => resolve(result)
        signal.addEventListener(
          'abort',
          () => reject(new DOMException('Scope released', 'AbortError')),
          { once: true },
        )
      })
    }
    const pending = scope.source.prepareReader(transport.transport, delivery.current()!)
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await waiting
    scope.dispose()
    await rejected
    expect(transport.reader.inspect()).toEqual({ documents: 0, reads: 0, pins: 0, sourceUnits: 0 })
    late()
    await delivery.dispose()
  },
)

// A worker running a long query in slices reads one queued message per slice, so each reply the
// page waits for before sending the next command costs a slice.
function heldEndpoint() {
  const transport = endpoint()
  const held: (() => void)[] = []
  transport.connection.send = (command) => {
    transport.commands.push(command)
    const result = transport.reader.apply(command)
    return new Promise((resolve) => {
      held.push(() => resolve(result))
    })
  }
  const releaseAll = async () => {
    do {
      await new Promise((resolve) => setTimeout(resolve, 0))
      for (const release of held.splice(0)) release()
    } while (held.length > 0)
  }
  return { ...transport, held, releaseAll }
}

it('sends register, source and pin before any of their replies arrive', async () => {
  const buffer = createEditorTextBuffer('first line\nsecond line')
  const delivery = new DocumentDelivery(buffer, 'pipelined.ts')
  const scope = delivery.createScope()
  const transport = heldEndpoint()
  const first = scope.source.prepareReader(transport.transport, delivery.current()!)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(transport.commands.map((command) => command.kind)).toEqual(['register', 'reset', 'pin'])
  await transport.releaseAll()
  const loan = await first
  expect(loan?.reference.point.revision).toBe(delivery.current()!.revision.point.revision)
  const released = loan?.dispose()
  await transport.releaseAll()
  await released

  createEditorBufferSession(buffer).applyText('!')
  transport.commands.length = 0
  const next = scope.source.prepareReader(transport.transport, delivery.current()!)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(transport.commands.map((command) => command.kind)).toEqual(['advance', 'pin'])
  await transport.releaseAll()
  const edited = await next
  expect(edited?.reference.point.revision).toBe(delivery.current()!.revision.point.revision)
  const unpinned = edited?.dispose()
  await transport.releaseAll()
  await unpinned
  expect(transport.reader.inspect().pins).toBe(0)
  scope.dispose()
  delivery.dispose()
})

// Collects unhandled rejections while `run` executes and a few turns after it.
async function unhandledRejectionsDuring(run: () => Promise<void>): Promise<unknown[]> {
  const unhandled: unknown[] = []
  const record = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', record)
  try {
    await run()
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0))
  } finally {
    process.off('unhandledRejection', record)
  }
  return unhandled
}

it('releases the pin sent with a source whose acknowledgement failed', async () => {
  const delivery = new DocumentDelivery(createEditorTextBuffer('stable'), 'rejected.ts')
  const scope = delivery.createScope()
  const transport = endpoint()
  const send = transport.connection.send
  // The worker applies the reset, but its acknowledgement says otherwise.
  transport.connection.send = (command, signal) => {
    if (command.kind !== 'reset') return send(command, signal)
    transport.commands.push(command)
    transport.reader.apply(command)
    return Promise.resolve({ kind: 'rejected', identity: command.identity, reason: 'base' })
  }
  const unhandled = await unhandledRejectionsDuring(async () => {
    await expect(
      scope.source.prepareReader(transport.transport, delivery.current()!),
    ).rejects.toMatchObject({ code: 'DOCUMENT_SOURCE_ADMISSION' })
  })
  expect(unhandled).toEqual([])
  expect(transport.commands.filter((command) => command.kind === 'unpin')).toHaveLength(1)
  expect(transport.reader.inspect().pins).toBe(0)
  scope.dispose()
  delivery.dispose()
})

it('reports a failed pin to the caller while the source acknowledgement is still pending', async () => {
  const delivery = new DocumentDelivery(createEditorTextBuffer('stable'), 'pin-failure.ts')
  const scope = delivery.createScope()
  const transport = endpoint()
  const send = transport.connection.send
  const failure = new TypeError('Controlled pin transport failure')
  let acknowledge = () => {}
  transport.connection.send = (command, signal) => {
    if (command.kind === 'pin') return Promise.reject(failure)
    if (command.kind !== 'reset') return send(command, signal)
    const result = transport.reader.apply(command)
    return new Promise((resolve) => {
      acknowledge = () => resolve(result)
    })
  }
  const unhandled = await unhandledRejectionsDuring(async () => {
    const pending = scope.source.prepareReader(transport.transport, delivery.current()!)
    const rejected = expect(pending).rejects.toBe(failure)
    // The pin fails while the reset acknowledgement is held.
    for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setTimeout(resolve, 0))
    acknowledge()
    await rejected
  })
  expect(unhandled).toEqual([])
  scope.dispose()
  expect(transport.reader.inspect()).toEqual({ documents: 0, reads: 0, pins: 0, sourceUnits: 0 })
  delivery.dispose()
})

it('settles the cleanup unpin that scope disposal aborts', async () => {
  const delivery = new DocumentDelivery(createEditorTextBuffer('stable'), 'aborted-unpin.ts')
  const scope = delivery.createScope()
  const transport = endpoint()
  const send = transport.connection.send
  const failure = new TypeError('Controlled reset acknowledgement failure')
  let unpinSent = () => {}
  const unpinning = new Promise<void>((resolve) => {
    unpinSent = resolve
  })
  transport.connection.send = (command, signal) => {
    if (command.kind === 'reset') {
      transport.reader.apply(command)
      return Promise.reject(failure)
    }
    if (command.kind !== 'unpin') return send(command, signal)
    transport.commands.push(command)
    unpinSent()
    // Held until the scope's release aborts it.
    return new Promise((_resolve, reject) => {
      signal.addEventListener(
        'abort',
        () => reject(new DOMException('Scope released', 'AbortError')),
        { once: true },
      )
    })
  }
  const unhandled = await unhandledRejectionsDuring(async () => {
    await expect(scope.source.prepareReader(transport.transport, delivery.current()!)).rejects.toBe(
      failure,
    )
    await unpinning
    scope.dispose()
  })
  expect(unhandled).toEqual([])
  expect(transport.commands.filter((command) => command.kind === 'unpin')).toHaveLength(1)
  expect(transport.reader.inspect()).toEqual({ documents: 0, reads: 0, pins: 0, sourceUnits: 0 })
  delivery.dispose()
})

it('settles scope disposal while connection is unresolved', async () => {
  const delivery = new DocumentDelivery(createEditorTextBuffer('stable'), 'connect.ts')
  const scope = delivery.createScope()
  const transport: DocumentSourceEndpoint = { connect: () => new Promise(() => {}) }
  let settled = false
  const pending = scope.source.prepareReader(transport, delivery.current()!)
  void pending.then(
    () => {
      settled = true
    },
    () => {
      settled = true
    },
  )
  scope.dispose()
  await Promise.resolve()
  await Promise.resolve()
  expect(settled).toBe(true)
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  await delivery.dispose()
})

it.each(['waiting', 'admitting'] as const)(
  'settles a disposed %s scope independently of a peer source ACK and releases orphan pins',
  async (disposed) => {
    const delivery = new DocumentDelivery(createEditorTextBuffer('stable'), 'peer.ts')
    const admitting = delivery.createScope()
    const waiting = delivery.createScope()
    const external = endpoint()
    let resolveRegister = () => {}
    let admitted = () => {}
    const started = new Promise<void>((resolve) => {
      admitted = resolve
    })
    const send = external.connection.send
    external.connection.send = (command, signal) => {
      if (command.kind !== 'register') return send(command, signal)
      const result = external.reader.apply(command)
      admitted()
      return new Promise((resolve) => {
        resolveRegister = () => resolve(result)
      })
    }
    const head = delivery.current()!
    const first = admitting.source.prepareReader(external.transport, head)
    await started
    const second = waiting.source.prepareReader(external.transport, head)
    const abandoned = disposed === 'waiting' ? second : first
    const survivor = disposed === 'waiting' ? first : second
    let settled = false
    void abandoned.then(
      () => {
        settled = true
      },
      () => {
        settled = true
      },
    )
    await Promise.resolve()
    await Promise.resolve()
    if (disposed === 'waiting') waiting.dispose()
    else admitting.dispose()
    await Promise.resolve()
    await Promise.resolve()
    try {
      expect(settled).toBe(true)
      await expect(abandoned).rejects.toMatchObject({ name: 'AbortError' })
      expect(external.reader.inspect().documents).toBe(1)
      expect(external.commands.filter((command) => command.kind === 'release')).toHaveLength(0)
    } finally {
      resolveRegister()
    }
    const prepared = await survivor
    expect(prepared).not.toBeNull()
    await Promise.resolve()
    await Promise.resolve()
    expect(external.reader.inspect().pins).toBe(1)
    await prepared!.dispose()
    admitting.dispose()
    waiting.dispose()
    expect(external.reader.inspect()).toEqual({ documents: 0, reads: 0, pins: 0, sourceUnits: 0 })
    await delivery.dispose()
  },
)

it.each(['edit', 'unchanged-reconcile'] as const)(
  'preserves revision and textVersion across %s projected delivery',
  async (mode) => {
    const buffer = createEditorTextBuffer('abc')
    const delivery = new DocumentDelivery(buffer, 'scoped.ts')
    const unsubscribe = buffer.subscribe((event) => delivery.accept(event))
    const scope = createDocumentLogicalRevisionScope()
    const first = delivery.createScope()
    const updates: DocumentProjectionUpdate[] = []
    let registration = 0
    const connection = {
      generation: 1,
      nextRegistration: () => ++registration,
      admit: async (update: DocumentProjectionUpdate) => {
        updates.push(update)
        return {
          kind: 'delivered' as const,
          identity: update.identity,
          base: update.base,
          target: update.target,
        }
      },
      release: () => {},
    }
    const endpoint: DocumentProjectionEndpoint = {
      logicalRevisionScope: scope,
      connect: async () => connection,
    }
    const base = delivery.current()!
    await first.source.prepareProjection(endpoint, base)
    if (mode === 'unchanged-reconcile') {
      buffer.reconcile(buffer.getSnapshot(), [], { edits: [] })
    } else {
      createEditorBufferSession(buffer).applyEdits([{ from: 3, to: 3, text: 'X' }])
    }
    const target = delivery.current()!
    expect(
      first.source.changesBetween(base.revision, target.revision, scope)?.logicalRevisionCount,
    ).toBe(mode === 'unchanged-reconcile' ? 0 : 1)
    await first.source.prepareProjection(endpoint, target)
    expect(updates[1]!.baseRead).toBe(base)
    expect(updates[1]!.read).toBe(target)
    if (mode === 'unchanged-reconcile') {
      expect(target.text.readRange(0, target.text.length)).toBe(
        base.text.readRange(0, base.text.length),
      )
      expect(target.revision.point.textVersion).toBe(base.revision.point.textVersion)
      expect(target.revision.point.revision).toBe(base.revision.point.revision + 1)
      expect(updates[1]!.changes?.edits).toEqual([])
    } else {
      expect(target.revision.point.textVersion).toBe(base.revision.point.textVersion + 1)
      expect(updates[1]!.changes?.edits).toEqual([{ from: 3, to: 3, text: 'X' }])
    }
    first.dispose()
    unsubscribe()
    await delivery.dispose()
  },
)

it.each([false, true])(
  'imports a late captured read without rewinding ACK progress, previously delivered=%s',
  async (delivered) => {
    const buffer = createEditorTextBuffer('old😀\r\nline')
    const delivery = new DocumentDelivery(buffer, 'late.ts')
    const unsubscribe = buffer.subscribe((event) => delivery.accept(event))
    const scope = delivery.createScope()
    const external = endpoint()
    const old = delivery.current()!
    if (delivered) {
      const loan = await scope.source.prepareReader(external.transport, old)
      await loan!.dispose()
    }
    createEditorBufferSession(buffer).applyEdits([{ from: 0, to: 3, text: 'new' }])
    const current = delivery.current()!
    const newest = await scope.source.prepareReader(external.transport, current)
    await newest!.dispose()
    const commands = external.commands.length
    const late = await scope.source.prepareReader(external.transport, old)
    const read = external.reader.acquire(late!.reference)!
    expect(read.text.readRange(0, read.text.length)).toBe('old😀\nline')
    expect(read.point.revision).toBe(old.revision.point.revision)
    expect(external.commands.slice(commands).map((command) => command.kind)).toEqual([
      'pin',
      'importRead',
    ])
    const resumed = await scope.source.prepareReader(external.transport, current)
    const latest = external.reader.acquire(resumed!.reference)!
    expect(latest.text.readRange(0, latest.text.length)).toBe('new😀\nline')
    expect(
      external.commands
        .slice(commands)
        .some((command) => command.kind === 'reset' || command.kind === 'advance'),
    ).toBe(false)
    read.dispose()
    latest.dispose()
    await late!.dispose()
    await resumed!.dispose()
    expect(external.reader.inspect()).toMatchObject({
      reads: 0,
      pins: 0,
      sourceUnits: current.text.length,
    })
    scope.dispose()
    unsubscribe()
    await delivery.dispose()
    expect(external.reader.inspect()).toEqual({ documents: 0, reads: 0, pins: 0, sourceUnits: 0 })
  },
)
