import { afterEach, describe, expect, it, vi } from 'vitest'
import { SpellcheckService } from '../src/service'
import type { SpellcheckWorkerResponse } from '../src/protocol'

function worker() {
  return {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage: vi.fn(),
    terminate: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  } satisfies Worker
}

function pendingCount(service: SpellcheckService): number {
  return Reflect.get(service, 'pending').size
}

function receive(worker: Worker, data: SpellcheckWorkerResponse): void {
  worker.onmessage?.call(worker, new MessageEvent('message', { data }))
}

afterEach(() => vi.useRealTimers())

describe('worker failures', () => {
  it.each(['check', 'suggest'] as const)(
    '%s rejects a throwing factory asynchronously',
    async (method) => {
      const service = new SpellcheckService({
        workerFactory: () => {
          throw new Error('factory failed')
        },
      })
      const result = method === 'check' ? service.check(['befor']) : service.suggest('befor')
      await expect(result).rejects.toThrow('factory failed')
      expect(pendingCount(service)).toBe(0)
      service.dispose()
    },
  )

  it.each([false, true])('cleans up a failed post, with accepted words: %s', async (accepted) => {
    const broken = worker()
    broken.postMessage.mockImplementation(() => {
      throw new Error('post failed')
    })
    const fresh = worker()
    const factory = vi.fn().mockReturnValueOnce(broken).mockReturnValue(fresh)
    const service = new SpellcheckService({ workerFactory: factory })
    if (accepted) service.setAcceptedWords(['fregat'])
    const replayed = service.check(['befor'])
    expect(broken.terminate).toHaveBeenCalledOnce()
    if (accepted)
      expect(fresh.postMessage).toHaveBeenCalledWith({
        type: 'setAcceptedWords',
        words: ['fregat'],
      })
    receive(fresh, { type: 'check', id: 1, misspelled: ['befor'] })
    await expect(replayed).resolves.toEqual(['befor'])
    expect(pendingCount(service)).toBe(0)
    service.dispose()
  })

  it('replays outstanding requests if accepted-word synchronization fails', async () => {
    const current = worker()
    const fresh = worker()
    const workerFactory = vi.fn().mockReturnValueOnce(current).mockReturnValue(fresh)
    const service = new SpellcheckService({ workerFactory })
    const first = service.check(['befor'])
    current.postMessage.mockImplementation(() => {
      throw new Error('post failed')
    })
    const changed = vi.fn()
    service.onDidChangeAcceptedWords(changed)
    service.setAcceptedWords(['fregat'])
    expect(fresh.postMessage.mock.calls).toEqual([
      [{ type: 'setAcceptedWords', words: ['fregat'] }],
      [{ type: 'check', id: 1, words: ['befor'] }],
    ])
    receive(fresh, { type: 'check', id: 1, misspelled: ['befor'] })
    await expect(first).resolves.toEqual(['befor'])
    expect(changed).toHaveBeenCalledOnce()
    expect(service.isAccepted('fregat')).toBe(true)
    expect(pendingCount(service)).toBe(0)
    service.dispose()
  })

  it('replays owned snapshots of checked and accepted words', async () => {
    const current = worker()
    const fresh = worker()
    const service = new SpellcheckService({
      workerFactory: vi.fn().mockReturnValueOnce(current).mockReturnValue(fresh),
    })
    const accepted = ['accepted']
    const words = ['befor']
    try {
      service.setAcceptedWords(accepted)
      const result = service.check(words)
      accepted[0] = 'changed'
      words[0] = 'before'
      receive(current, { type: 'error', id: null, message: 'stopped' })
      receive(fresh, { type: 'check', id: 1, misspelled: ['befor'] })
      await expect(result).resolves.toEqual(['befor'])
      expect(fresh.postMessage.mock.calls).toEqual([
        [{ type: 'setAcceptedWords', words: ['accepted'] }],
        [{ type: 'check', id: 1, words: ['befor'] }],
      ])
    } finally {
      service.dispose()
    }
  })

  it('settles a terminal dictionary failure without starting another worker', async () => {
    const broken = worker()
    const workerFactory = vi.fn(() => broken)
    const service = new SpellcheckService({ workerFactory })
    const failed = vi.fn()
    service.onDidFailDictionary(failed)
    const first = service.check(['befor'])
    const second = service.suggest('befor')
    receive(broken, { type: 'dictionary-error', message: 'missing dictionary' })
    await expect(first).rejects.toBe(service.dictionaryFailure)
    await expect(second).rejects.toThrow('missing dictionary')
    expect(pendingCount(service)).toBe(0)
    expect(broken.onmessage).toBeNull()
    expect(broken.onerror).toBeNull()
    await expect(service.check(['befor'])).rejects.toBe(service.dictionaryFailure)
    expect(workerFactory).toHaveBeenCalledOnce()
    expect(failed).toHaveBeenCalledOnce()
    service.dispose()
    await expect(service.suggest('befor')).rejects.toThrow('disposed')
    expect(pendingCount(service)).toBe(0)
  })

  it('replays once on deadline, rejects stale responses, and waits for demand after cooldown', async () => {
    vi.useFakeTimers()
    const broken: Worker = worker()
    const silent = worker()
    const fresh = worker()
    const workerFactory = vi
      .fn()
      .mockReturnValueOnce(broken)
      .mockReturnValueOnce(silent)
      .mockReturnValue(fresh)
    const service = new SpellcheckService({ workerFactory, requestDeadlineMs: 20 })
    const first = service.check(['befor'])
    const rejected = expect(first).rejects.toThrow('deadline expired')
    const late = broken.onmessage
    vi.advanceTimersByTime(20)
    expect(broken.terminate).toHaveBeenCalledOnce()
    expect(silent.postMessage).toHaveBeenCalledWith({ type: 'check', id: 1, words: ['befor'] })

    const stale: SpellcheckWorkerResponse = { type: 'check', id: 1, misspelled: [] }
    late?.call(broken, new MessageEvent('message', { data: stale }))
    vi.advanceTimersByTime(20)
    await rejected
    expect(silent.terminate).toHaveBeenCalledOnce()
    await expect(service.suggest('befor')).rejects.toThrow('deadline expired')
    expect(workerFactory).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(5_000)
    expect(workerFactory).toHaveBeenCalledTimes(2)
    const resumed = service.check(['befor'])
    receive(fresh, { type: 'check', id: 2, misspelled: ['befor'] })
    await expect(resumed).resolves.toEqual(['befor'])
    expect(vi.getTimerCount()).toBe(0)
    service.dispose()
  })
})

it('cleans up every pending request when a later check post throws', async () => {
  const current = worker()
  const service = new SpellcheckService({ workerFactory: () => current })
  const first = service.check(['befor'])
  current.postMessage.mockImplementation(() => {
    throw new Error('post failed')
  })
  const second = service.suggest('befor')
  await expect(first).rejects.toThrow('post failed')
  await expect(second).rejects.toThrow('post failed')
  expect(pendingCount(service)).toBe(0)
  service.dispose()
})
