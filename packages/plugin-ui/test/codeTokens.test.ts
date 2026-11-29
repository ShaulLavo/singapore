import type { EditorToken } from '@singapore-editor/core/syntax'
import { expect, it, vi } from 'vitest'
import { createTooltipCodeTokenizer } from '../src/codeTokens'
import { deferred } from './deferred'

const block = { text: 'const x', languageId: 'typescript' }
const red = [{ start: 0, end: 5, style: { color: '#f00' } }]
const blue = [{ start: 0, end: 5, style: { color: '#00f' } }]

it('retires in-flight colors when the theme changes', async () => {
  const old = deferred<readonly EditorToken[]>()
  const fresh = deferred<readonly EditorToken[]>()
  const tokenize = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
  const tokenizer = createTooltipCodeTokenizer({ tokenize })
  const stale = tokenizer.tokenize(block.text, block.languageId)
  tokenizer.clear()
  const current = tokenizer.tokenize(block.text, block.languageId)

  expect(tokenize).toHaveBeenCalledTimes(2)
  fresh.resolve(blue)
  await expect(current).resolves.toEqual(blue)
  old.resolve(red)
  await expect(stale).resolves.toEqual([])
  expect(tokenizer.cached(block.text, block.languageId)).toEqual(blue)
})

it('cancels the hold timer on early completion and evicts old holds with their colors', async () => {
  vi.useFakeTimers()
  try {
    const tokenizer = createTooltipCodeTokenizer({ tokenize: async () => blue })
    await tokenizer.prepare([block])
    expect(vi.getTimerCount()).toBe(0)

    for (let index = 0; index < 64; index++) {
      await tokenizer.tokenize(String(index), block.languageId)
    }
    expect(tokenizer.cached(block.text, block.languageId)).toBeNull()
    const hold = tokenizer.prepare([block])
    expect(hold).not.toBeNull()
    await hold
  } finally {
    vi.useRealTimers()
  }
})
