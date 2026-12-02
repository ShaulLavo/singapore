import { describe, expect, it } from 'vitest'

import { documentLinkAtOffset, documentLinksInRows } from '../src/documentLinks'
import { textRows } from './factories/visibleRows'

describe('documentLinksInRows', () => {
  it('finds a url and reports it in document offsets', () => {
    const links = documentLinksInRows(textRows(['see https://example.com now']))

    expect(links).toEqual([{ end: 23, start: 4, url: 'https://example.com' }])
  })

  it('finds links on later rows', () => {
    const links = documentLinksInRows(textRows(['first', 'go https://a.dev']))

    // 'first\n' is 6 characters, then 'go ' — so the link starts at 9 and runs its own length.
    expect(links).toEqual([{ end: 9 + 'https://a.dev'.length, start: 9, url: 'https://a.dev' }])
  })

  it('drops sentence punctuation that is not part of the address', () => {
    const links = documentLinksInRows(textRows(['read https://example.com.']))

    expect(links[0]?.url).toBe('https://example.com')
  })

  // Wiki-style URLs really do end in ')', so a closer the URL itself opened is kept.
  it('keeps a closing paren the url opened', () => {
    const links = documentLinksInRows(textRows(['https://en.wikipedia.org/wiki/Foo_(bar)']))

    expect(links[0]?.url).toBe('https://en.wikipedia.org/wiki/Foo_(bar)')
  })

  it('drops a closing paren that merely wraps the url', () => {
    const links = documentLinksInRows(textRows(['(https://example.com)']))

    expect(links[0]?.url).toBe('https://example.com')
  })

  it('finds several links on one row', () => {
    const links = documentLinksInRows(textRows(['https://a.dev and https://b.dev']))

    expect(links.map((link) => link.url)).toEqual(['https://a.dev', 'https://b.dev'])
  })

  it('ignores text that only looks address-like', () => {
    const links = documentLinksInRows(textRows(['import x from "./a/b"', 'Map<string, number>']))

    expect(links).toEqual([])
  })

  it('skips rows that are not primary document text', () => {
    const [row] = textRows(['https://example.com'])
    if (!row) throw new Error('fixture row missing')

    expect(documentLinksInRows([{ ...row, primaryText: false }])).toEqual([])
  })

  it('finds a link on a soft-wrap continuation', () => {
    const [row] = textRows(['https://example.com'])
    if (!row) throw new Error('fixture row missing')

    expect(documentLinksInRows([{ ...row, firstWrapSegment: false }])).toEqual([
      { end: 19, start: 0, url: 'https://example.com' },
    ])
  })
})

describe('documentLinkAtOffset', () => {
  const links = documentLinksInRows(textRows(['see https://example.com now']))

  it('finds the link under an offset inside it', () => {
    expect(documentLinkAtOffset(links, 10)?.url).toBe('https://example.com')
  })

  it('includes the first character and excludes the one past the end', () => {
    expect(documentLinkAtOffset(links, 4)).not.toBeNull()
    expect(documentLinkAtOffset(links, 23)).toBeNull()
  })

  it('returns null outside every link', () => {
    expect(documentLinkAtOffset(links, 0)).toBeNull()
  })
})
