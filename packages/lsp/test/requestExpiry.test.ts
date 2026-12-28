import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  LspClient,
  LspRequestCancelledError,
  LspRequestTimeoutError,
  LspResponseError,
} from '../src/index.ts'
import { FakeTransport } from './fakes.ts'

const method = 'textDocument/diagnostic'
const timeoutMs = 50

class Transport extends FakeTransport {
  public isClosed(): boolean {
    return this.closed
  }

  public messages(): unknown[] {
    return this.sent.map((message) => JSON.parse(message) as unknown)
  }
}

let client: LspClient
let transport: Transport

beforeEach(() => {
  vi.useFakeTimers()
  client = new LspClient()
  transport = new Transport()
})

afterEach(() => {
  client.disconnect()
  vi.useRealTimers()
})

async function connect(): Promise<void> {
  const connecting = client.connect(transport)
  const { id } = JSON.parse(transport.sent.at(-1)!) as { id: number }
  transport.receive({ jsonrpc: '2.0', id, result: { capabilities: {} } })
  await connecting
  transport.sent.length = 0
}

it('cancels only the expired request and ignores late replies on the same connection', async () => {
  await connect()
  const controller = new AbortController()
  const remove = vi.spyOn(controller.signal, 'removeEventListener')
  const slow = client.requestHandle(method, {}, { timeoutMs, signal: controller.signal })
  const other = client.requestHandle(method)
  vi.advanceTimersByTime(timeoutMs)
  await expect(slow.response).rejects.toThrow(`LSP request timed out: ${method}`)
  controller.abort()
  slow.cancel()
  transport.receive({ jsonrpc: '2.0', id: slow.id, result: 'late' })
  transport.receive({ jsonrpc: '2.0', id: other.id, result: 'current' })
  await expect(other.response).resolves.toBe('current')
  expect(remove).toHaveBeenCalledOnce()
  await expect(slow.response).rejects.toMatchObject({ name: 'LspRequestTimeoutError', method })
  await expect(slow.response).rejects.toBeInstanceOf(LspRequestTimeoutError)
  expect(transport.messages().slice(2)).toEqual([
    { jsonrpc: '2.0', method: '$/cancelRequest', params: { id: slow.id } },
  ])
  expect(vi.getTimerCount()).toBe(0)
  expect(client.initialized).toBe(true)
})

it.each(['timeout', 'abort'])('retires the request before cancellation on %s', async (cause) => {
  await connect()
  const request = client.requestHandle(method, {}, { timeoutMs })
  const send = vi.spyOn(transport, 'send').mockImplementationOnce(() => {
    transport.receive({ jsonrpc: '2.0', id: request.id, result: 'too late' })
    request.cancel()
  })
  if (cause === 'abort') request.cancel()
  vi.advanceTimersByTime(timeoutMs)
  await expect(request.response).rejects.toBeInstanceOf(Error)
  expect(send).toHaveBeenCalledOnce()
  const reason = cause === 'abort' ? LspRequestCancelledError : LspRequestTimeoutError
  await expect(request.response).rejects.toBeInstanceOf(reason)
  expect(vi.getTimerCount()).toBe(0)
})

it('preserves the timeout if the cancellation send throws', async () => {
  await connect()
  const request = client.request(method, {}, { timeoutMs })
  const send = vi.spyOn(transport, 'send').mockImplementationOnce(() => {
    throw new Error('cancel failed')
  })
  vi.advanceTimersByTime(timeoutMs)
  await expect(request).rejects.toThrow(`LSP request timed out: ${method}`)
  expect(send).toHaveBeenCalledOnce()
  expect(client.initialized).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('skips cancellation on a closed transport', async () => {
  await connect()
  const request = client.request(method, {}, { timeoutMs })
  transport.close()
  vi.advanceTimersByTime(timeoutMs)
  await expect(request).rejects.toThrow(`LSP request timed out: ${method}`)
  expect(transport.sent).toHaveLength(1)
})

it('never sends a stale cancellation if checking closure reconnects the same transport', async () => {
  await connect()
  const request = client.request(method, {}, { timeoutMs })
  let reconnect: Promise<void> | undefined
  vi.spyOn(transport, 'isClosed').mockImplementationOnce(() => {
    reconnect = connect()
    return false
  })
  const send = vi.spyOn(transport, 'send')
  vi.advanceTimersByTime(timeoutMs)
  await expect(request).rejects.toThrow(`LSP request timed out: ${method}`)
  await reconnect
  expect(send).toHaveBeenCalledTimes(2)
  expect(client.initialized).toBe(true)
})

it('keeps a server error with the same message distinct and clears its deadline', async () => {
  await connect()
  const request = client.requestHandle(method, {}, { timeoutMs })
  const error = { code: -32000, message: `LSP request timed out: ${method}` }
  transport.receive({ jsonrpc: '2.0', id: request.id, error })
  vi.advanceTimersByTime(timeoutMs)
  await expect(request.response).rejects.toBeInstanceOf(LspResponseError)
  expect(transport.sent).toHaveLength(1)
})

it('keeps cancellation of an unsent request local', async () => {
  const send = vi.spyOn(transport, 'send')
  const connecting = connect()
  const request = client.requestHandle(method, {}, { timeoutMs })
  request.cancel()
  await connecting
  await expect(request.response).rejects.toBeInstanceOf(LspRequestCancelledError)
  vi.advanceTimersByTime(timeoutMs)
  expect(send).toHaveBeenCalledTimes(2)
})

it('expires initialization without sending another message', async () => {
  const connecting = client.connect(transport)
  const queued = client.request(method)
  vi.runAllTimers()
  await Promise.all([
    expect(connecting).rejects.toMatchObject({ method: 'initialize' }),
    expect(queued).rejects.toMatchObject({ method: 'initialize' }),
  ])
  expect(client.initialized).toBe(false)
  expect(transport.sent).toHaveLength(1)
})

it('sends no cancellations after shutdown starts', async () => {
  await connect()
  const request = client.request(method, {}, { timeoutMs })
  const shutdown = client.shutdown()
  vi.runAllTimers()
  await Promise.all([
    expect(request).rejects.toMatchObject({ method }),
    expect(shutdown).rejects.toMatchObject({ method: 'shutdown' }),
  ])
  expect(transport.sent).toHaveLength(2)
})

it('clears a disconnected request before the same transport connects again', async () => {
  await connect()
  const request = client.request(method, {}, { timeoutMs })
  const send = vi.spyOn(transport, 'send')
  await connect()
  vi.advanceTimersByTime(timeoutMs)
  await expect(request).rejects.toThrow('LSP client disconnected')
  expect(send).toHaveBeenCalledTimes(2)
})
