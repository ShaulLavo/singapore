import { MemoryFileSystem } from 'uwasi'
import { afterEach, expect, it, vi } from 'vitest'
import { assertCommandSupport, runCommand } from '../src/version7/command'

const binary = (encoded: string) => new WebAssembly.Module(Buffer.from(encoded, 'base64'))

// A Preview 1 guest polls stdin + a 1 ms monotonic clock, writes the 32-byte event
// to stderr, echoes one read of up to 8192 bytes to stdout and calls proc_exit(nread).
// Run `base64 -d | wasm-tools print` on the fixture to inspect the guest.
const probe = binary(
  'AGFzbQEAAAABEANgBH9/f38Bf2ABfwBgAAACjAEEFndhc2lfc25hcHNob3RfcHJldmlldzEHZmRfcmVhZAAA' +
    'Fndhc2lfc25hcHNob3RfcHJldmlldzEIZmRfd3JpdGUAABZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxC3BvbGxf' +
    'b25lb2ZmAAAWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQlwcm9jX2V4aXQAAQMCAQIFAwEAAQcTAgZtZW1vcnkC' +
    'AAZfc3RhcnQABAo7ATkAQRhBgAFBAkEQEAIEQAALQQJBCEEBQRQQARpBAEEAQQFBBBAAGkEBQQBBAUEUEAEa' +
    'QQQoAgAQAwsLQgUAQQALEKAAAAAAIAAAgAAAACAAAAAAQRgLCQEAAAAAAAD/AQBByAALCAIAAAAAAAD/AEHY' +
    'AAsBAQBB4AALA0BCDw==',
)

function streams() {
  let source!: ReadableStreamDefaultController<Uint8Array>
  const cancel = vi.fn()
  const stdin = new ReadableStream<Uint8Array>({
    start: (c) => {
      source = c
    },
    cancel,
  })
  const stdout = vi.fn<(bytes: Uint8Array) => void>()
  const stderr = vi.fn<(bytes: Uint8Array) => void>()
  const options = { files: new MemoryFileSystem(), cwd: '/', stdin, stdout, stderr }
  return { options, source, cancel, stdout, stderr }
}

function decodeEvent(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  return {
    userdata: view.getBigUint64(0, true),
    error: view.getUint16(8, true),
    type: view.getUint8(10),
    nbytes: view.getBigUint64(16, true),
    flags: view.getUint16(24, true),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it.each(['Suspending', 'promising'])('reports missing WebAssembly.%s before startup', (name) => {
  vi.stubGlobal('WebAssembly', Object.create(WebAssembly, { [name]: { value: undefined } }))
  expect(assertCommandSupport).toThrow(/TypeScript 7.*JSPI.*TypeScript 6/)
})

it('delivers a whole 6 KiB stream chunk in one read and cancels the losing clock', async () => {
  vi.useFakeTimers()
  const { options, source, stdout, stderr, cancel } = streams()
  const bytes = Uint8Array.from({ length: 6156 }, (_, i) => i)
  source.enqueue(new Uint8Array())
  source.enqueue(bytes)
  expect(await runCommand(probe, options)).toBe(bytes.length)
  expect(stdout).toHaveBeenCalledExactlyOnceWith(bytes)
  expect(decodeEvent(stderr.mock.calls[0]![0])).toEqual({
    userdata: 0xff00000000000001n,
    type: 1,
    error: 0,
    nbytes: BigInt(bytes.length),
    flags: 0,
  })
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(options.stdin.locked).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps the pending read for input sent only after the clock event', async () => {
  const { options, source, stdout, stderr } = streams()
  const bytes = Uint8Array.of(0xff, 0, 0xc3)
  stderr.mockImplementation(() => source.enqueue(bytes))
  expect(await runCommand(probe, options)).toBe(bytes.length)
  expect(stdout).toHaveBeenCalledExactlyOnceWith(bytes)
  expect(decodeEvent(stderr.mock.calls[0]![0])).toEqual({
    userdata: 0xff00000000000002n,
    type: 0,
    error: 0,
    nbytes: 0n,
    flags: 0,
  })
})

it('reports hangup and a zero-byte read at EOF', async () => {
  const { options, source, stdout, stderr } = streams()
  source.close()
  expect(await runCommand(probe, options)).toBe(0)
  expect(stdout).toHaveBeenCalledExactlyOnceWith(new Uint8Array())
  expect(decodeEvent(stderr.mock.calls[0]![0])).toEqual({
    userdata: 0xff00000000000001n,
    type: 1,
    error: 0,
    nbytes: 0n,
    flags: 1,
  })
  expect(options.stdin.locked).toBe(false)
})

it('releases a pending read when the output callback fails after a clock wake', async () => {
  const { options, cancel, stderr } = streams()
  stderr.mockImplementation(() => {
    throw new Error('broken output')
  })
  await expect(runCommand(probe, options)).rejects.toThrow(/broken output/)
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(options.stdin.locked).toBe(false)
})

it('retains input failure and clears its clock even when cancelling rejects', async () => {
  vi.useFakeTimers()
  const { options, source } = streams()
  const cause = new Error('stream failed')
  source.error(cause)
  await expect(runCommand(probe, options)).rejects.toMatchObject({ cause: { cause } })
  expect(options.stdin.locked).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('returns zero for a normally returning _start', async () => {
  const guest = binary('AGFzbQEAAAABBAFgAAADAgEABQMBAAEHEwIGbWVtb3J5AgAGX3N0YXJ0AAAKBAECAAs=')
  expect(await runCommand(guest, streams().options)).toBe(0)
})

it.each([
  ['AGFzbQEAAAAFAwEAAQcKAQZtZW1vcnkCAA==', /failed to start.*_start/],
  [
    'AGFzbQEAAAABBAFgAAACJgEWd2FzaV9zbmFwc2hvdF9wcmV2aWV3MQtzb2NrX2FjY2VwdAAAAwIBAAUDAQABBxMCBm1lbW9yeQIABl9zdGFydAABCgQBAgAL',
    /failed to start.*Unsupported WASI import.*sock_accept/,
  ],
  ['AGFzbQEAAAABBAFgAAADAgEABQMBAAEHEwIGbWVtb3J5AgAGX3N0YXJ0AAAKBQEDAAAL', /trapped.*unreachable/],
])('identifies startup failures and traps, and releases stdin (%#)', async (encoded, message) => {
  const { options, cancel } = streams()
  await expect(runCommand(binary(encoded), options)).rejects.toThrow(message)
  expect(options.stdin.locked).toBe(false)
  expect(cancel).toHaveBeenCalledTimes(1)
})

it('reports a locked stream at startup and leaves the existing reader alone', async () => {
  const { options, cancel } = streams()
  const reader = options.stdin.getReader()
  try {
    await expect(runCommand(probe, options)).rejects.toThrow(/failed to start.*locked/i)
    expect(options.stdin.locked).toBe(true)
    expect(cancel).not.toHaveBeenCalled()
  } finally {
    reader.releaseLock()
  }
})
