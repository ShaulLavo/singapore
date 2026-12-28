import { WASI } from 'uwasi'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { commandInput } from '../src/version7/commandInput'

function host() {
  let source!: ReadableStreamDefaultController<Uint8Array>
  const reader = new ReadableStream<Uint8Array>({
    start(controller) {
      source = controller
    },
  }).getReader()
  onTestFinished(async () => {
    await reader.cancel()
    reader.releaseLock()
  })
  const pull = vi.spyOn(reader, 'read')
  const readFile = vi.fn(() => 8)
  const memory = new WebAssembly.Memory({ initial: 1 })
  const view = () => new DataView(memory.buffer)
  let input!: ReturnType<typeof commandInput>
  new WASI({
    features: [
      (_, abi) => {
        input = commandInput(reader, abi, view, readFile)
        return {}
      },
    ],
  })
  return { source, pull, memory, view, readFile, ...input }
}

afterEach(() => {
  vi.useRealTimers()
})

it('rebuilds the vectors after suspension and exposes the remaining bytes to poll', async () => {
  const { memory, view, source, read, poll, pull } = host()
  view().setUint32(0, 160, true)
  view().setUint32(4, 2, true)
  view().setUint32(8, 240, true)
  view().setUint32(12, 3, true)
  const pending = read(0, 0, 2, 16)
  memory.grow(1)
  source.enqueue(Uint8Array.of(1, 2, 3, 4, 5, 6, 7))
  expect(await pending).toBe(0)
  expect(view().getUint32(16, true)).toBe(5)
  expect(new Uint8Array(memory.buffer, 160, 2)).toEqual(Uint8Array.of(1, 2))
  expect(new Uint8Array(memory.buffer, 240, 3)).toEqual(Uint8Array.of(3, 4, 5))

  view().setUint8(32 + 8, 1) // fd_read on stdin
  expect(await poll(32, 96, 1, 20)).toBe(0)
  expect(view().getUint32(20, true)).toBe(1)
  expect(view().getBigUint64(96 + 16, true)).toBe(2n)
  expect(read(0, 0, 2, 16)).toBe(0)
  expect(view().getUint32(16, true)).toBe(2)
  expect(new Uint8Array(memory.buffer, 160, 2)).toEqual(Uint8Array.of(6, 7))
  expect(pull).toHaveBeenCalledTimes(1)
})

it('completes empty vectors and delegates regular files without pulling stdin', () => {
  const { view, read, pull, readFile } = host()
  view().setUint32(16, 42, true)
  expect(read(0, 0, 2, 16)).toBe(0)
  expect(view().getUint32(16, true)).toBe(0)
  expect(read(4, 0, 2, 16)).toBe(8)
  expect(readFile).toHaveBeenCalledExactlyOnceWith(4, 0, 2, 16)
  expect(pull).not.toHaveBeenCalled()
})

it('honors clock-only waits and reuses one pending read across repeated deadlines', async () => {
  vi.useFakeTimers()
  const { view, poll, pull, memory, source } = host()
  view().setBigUint64(0, 123n, true)
  view().setUint32(16, 1, true) // monotonic clock
  view().setBigUint64(24, 2_500_000n, true)
  view().setBigUint64(48, 456n, true)
  view().setUint8(48 + 8, 1) // fd_read on stdin
  const tick = async (count: number) => {
    view().setUint32(128, 0, true)
    const pending = poll(0, 96, count, 128)
    await vi.advanceTimersByTimeAsync(2)
    expect(view().getUint32(128, true)).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(await pending).toBe(0)
    expect(view().getBigUint64(96, true)).toBe(123n)
  }
  await tick(1)
  expect(pull).not.toHaveBeenCalled()
  await tick(2)
  await tick(2)

  const ready = poll(0, 96, 2, 128)
  memory.grow(1)
  source.enqueue(Uint8Array.of(3))
  expect(await ready).toBe(0)
  expect(view().getBigUint64(96, true)).toBe(456n)
  expect(view().getUint32(128, true)).toBe(1)
  expect(pull).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('rejects empty and unsupported subscriptions without waiting', async () => {
  const { view, poll, pull } = host()
  expect(await poll(0, 96, 0, 128)).toBe(28)
  view().setUint8(8, 1) // fd_read on another descriptor
  view().setUint32(16, 4, true)
  expect(await poll(0, 96, 1, 128)).toBe(58)
  expect(pull).not.toHaveBeenCalled()
})
