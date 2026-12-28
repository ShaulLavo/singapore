import type { useAll } from 'uwasi'
import { delay } from '../worker/delay'

type Abi = Parameters<ReturnType<typeof useAll>>[1]
type Subscription = ReturnType<Abi['readSubscriptions']>[number]
type Syscall = (
  first: number,
  second: number,
  count: number,
  result: number,
) => number | Promise<number>

const STDIN = 0
const ERRNO = { success: 0, invalid: 28, unsupported: 58 } as const
const EVENT = { clock: 0, read: 1 } as const
const SUBSCRIPTION = { clock: 'clock', read: 'fd_read' } as const
const MONOTONIC = 1
const RELATIVE = 0
const NS_PER_MS = 1_000_000
const MAX_TIMER_MS = 2_147_483_647

// A timer can win many polls before the same stream read finishes. Keep one waiter
// for the suspended command, so an idle server never accumulates promise handlers.
class Stdin {
  private chunk?: Uint8Array
  private ended = false
  private reading = false
  private failure?: Error
  private wake?: () => void

  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

  get available(): number | undefined {
    if (this.failure) throw this.failure
    return this.ended ? 0 : this.chunk?.length
  }

  private async pull(): Promise<void> {
    this.reading = true
    try {
      while (!this.ended && !this.chunk) {
        const { done, value } = await this.reader.read()
        if (done) this.ended = true
        if (value?.length) this.chunk = value
      }
    } catch (cause) {
      this.failure = new Error('Failed to read TypeScript 7 stdin', { cause })
    } finally {
      this.reading = false
      this.wake?.()
    }
  }

  private readonly wakeOnInput = (wake: () => void) => {
    this.wake = wake
  }

  async wait(listen: boolean, deadline?: number): Promise<void> {
    if (listen && !this.reading) void this.pull()
    do {
      if (deadline === undefined) await new Promise<void>(this.wakeOnInput)
      else {
        const remaining = Math.ceil(deadline - performance.now())
        await delay(
          Math.max(0, Math.min(MAX_TIMER_MS, remaining)),
          listen ? this.wakeOnInput : undefined,
        )
      }
      this.wake = undefined
      if (listen && this.available !== undefined) return
    } while (deadline !== undefined && performance.now() < deadline)
  }

  copyInto(buffers: readonly Uint8Array[]): number {
    let copied = 0
    for (const buffer of buffers) {
      if (!this.chunk) break
      const count = Math.min(buffer.length, this.chunk.length)
      buffer.set(this.chunk.subarray(0, count))
      copied += count
      this.chunk = count === this.chunk.length ? undefined : this.chunk.subarray(count)
    }
    return copied
  }
}

// tsrs subscribes to stdin, a relative monotonic clock, or one of each.
function pollRequest(subscriptions: readonly Subscription[]) {
  let stdin: bigint | undefined
  let clock: bigint | undefined
  let deadline: number | undefined
  for (const sub of subscriptions) {
    if (sub.type === SUBSCRIPTION.read && sub.fd === STDIN && stdin === undefined) {
      stdin = sub.userdata
      continue
    }
    if (sub.type !== SUBSCRIPTION.clock || clock !== undefined) return
    if (sub.clockId !== MONOTONIC || sub.flags !== RELATIVE) return
    clock = sub.userdata
    deadline = performance.now() + Number(sub.timeout) / NS_PER_MS
  }
  return { stdin, clock, deadline }
}

export function commandInput(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  abi: Abi,
  view: () => DataView,
  readFile: Syscall,
): { read: Syscall; poll: Syscall } {
  const input = new Stdin(reader)

  const read: Syscall = (fd, iovs, count, result) => {
    if (fd !== STDIN) return readFile(fd, iovs, count, result)
    const buffers = abi.iovViews(view(), iovs, count)
    const finish = (targets: Uint8Array[]) => {
      view().setUint32(result, input.copyInto(targets), true)
      return ERRNO.success
    }
    if (input.available !== undefined || !buffers.some((b) => b.length)) return finish(buffers)
    // Guest memory may have grown while this import was suspended.
    return input.wait(true).then(() => finish(abi.iovViews(view(), iovs, count)))
  }

  const poll: Syscall = async (subscriptions, events, count, result) => {
    if (count <= 0) return ERRNO.invalid
    const request = pollRequest(abi.readSubscriptions(view(), subscriptions, count))
    if (!request) return ERRNO.unsupported
    const listen = request.stdin !== undefined
    if (!listen || input.available === undefined) await input.wait(listen, request.deadline)
    const bytes = listen ? input.available : undefined
    const memory = view()
    if (request.stdin !== undefined && bytes !== undefined) {
      abi.writeEvent(memory, events, {
        userdata: request.stdin,
        type: EVENT.read,
        error: ERRNO.success,
        nbytes: BigInt(bytes),
        hangup: bytes === 0,
      })
    } else {
      if (request.clock === undefined) throw new Error('TypeScript 7 poll woke without an event')
      abi.writeEvent(memory, events, {
        userdata: request.clock,
        type: EVENT.clock,
        error: ERRNO.success,
      })
    }
    memory.setUint32(result, 1, true)
    return ERRNO.success
  }
  return { read, poll }
}
