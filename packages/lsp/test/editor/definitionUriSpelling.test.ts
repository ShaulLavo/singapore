import { arrayLspLineStarts, type LspTextDocumentSnapshot } from '../../src/index'
import { describe, expect, it, vi } from 'vitest'
import { LanguageServerSet } from '../../src/editor/connection/serverSet'

import {
  preferredDefinitionTarget,
  preferredJumpableDefinitionTarget,
  requestDefinition,
} from '../../src/editor/definitionNavigation'
import type { LanguageServerDefinitionTarget } from '../../src/editor/types'

const OPENED_AS = 'file:///app/(shop)/page.tsx'
const SERVER_SPELLING = 'file:///app/%28shop%29/page.tsx'
const TEXT = 'const price = 1\nprice\n'

const document: LspTextDocumentSnapshot = {
  lineStarts: arrayLspLineStarts([0, 16, 22]),
  textSnapshot: {
    length: TEXT.length,
    readRange: (start, end) => TEXT.slice(start, end),
    forEachTextChunk: (visit) => visit(TEXT, 0, TEXT.length),
  },
}

function target(uri: string, line: number): LanguageServerDefinitionTarget {
  return {
    uri,
    path: 'app/(shop)/page.tsx',
    range: { start: { line, character: 0 }, end: { line, character: 5 } },
  }
}

describe('a definition target the server escaped differently from the open document', () => {
  it('is still preferred as the same document over another file', () => {
    const inNodeModules = target('file:///node_modules/shop/index.d.ts', 0)
    const sameDocument = target(SERVER_SPELLING, 0)

    expect(preferredDefinitionTarget(OPENED_AS, { targets: [inNodeModules, sameDocument] })).toBe(
      sameDocument,
    )
  })

  it('only filters enclosing redirects on request and keeps other definitions', async () => {
    const originSelectionRange = target(OPENED_AS, 0).range
    const local = {
      originSelectionRange,
      targetUri: SERVER_SPELLING,
      targetRange: { start: originSelectionRange.start, end: { line: 0, character: 15 } },
      targetSelectionRange: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } },
    }
    const other = { ...local, targetUri: 'file:///other.ts' }
    const router = new LanguageServerSet([])
    vi.spyOn(router, 'hasReady').mockReturnValue(true)
    const rpc = vi
      .spyOn(router, 'request')
      .mockResolvedValueOnce([local, other])
      .mockResolvedValueOnce([local, other])
      .mockResolvedValueOnce([{ range: local.targetSelectionRange }])
    const request = { uri: OPENED_AS, document, offset: 2 }
    const ordinary = await requestDefinition(router, request)
    expect(ordinary.targets.map((item) => item.uri)).toEqual([SERVER_SPELLING, other.targetUri])
    expect(rpc).toHaveBeenCalledTimes(1)
    const links = await requestDefinition(router, { ...request, matchEnclosingName: true })
    expect(links.targets.map((item) => item.uri)).toEqual([other.targetUri])
    expect(rpc.mock.calls.at(-1)?.[0]).toBe('textDocument/documentHighlight')

    rpc.mockClear().mockResolvedValueOnce([other])
    const external = await requestDefinition(router, { ...request, matchEnclosingName: true })
    expect(external.targets).toEqual(links.targets)
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('is not offered as a jump when it is the identifier under the pointer', () => {
    const declaration = target(SERVER_SPELLING, 0)
    const usage = target(SERVER_SPELLING, 1)

    expect(
      preferredJumpableDefinitionTarget(
        OPENED_AS,
        document,
        { start: 16, end: 21 },
        {
          targets: [usage, declaration],
        },
      ),
    ).toBe(declaration)
  })
})
