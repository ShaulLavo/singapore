import { LspClient } from '@singapore-editor/lsp'
import { expect, test, vi } from 'vitest'
import { renameTargets } from './parity/cases/navigation'
import { errorCodes } from './parity/cases/checks'
import { CORE_CASES } from './parity/cases/core'
import { QUALIFICATION_CASES, SMOKE_CASES } from './parity/cases/qualification'
import { diagnosticsFromReport } from './parity/validators'

test('both majors qualify against every original contract and the smoke rows', () => {
  const ids = QUALIFICATION_CASES.map((entry) => entry.id)
  expect(new Set(ids).size).toBe(ids.length)
  expect(QUALIFICATION_CASES.slice(0, CORE_CASES.length)).toEqual(CORE_CASES)
  for (const row of SMOKE_CASES) expect(QUALIFICATION_CASES).toContain(row)
})

test('quick fixes receive the original diagnostic with opaque server data', () => {
  const start = { line: 3, character: 2 }
  const range = { start, end: { line: 3, character: 7 } }
  const item = {
    code: 2552,
    source: 'typescript',
    message: 'Unknown identifier',
    range,
    data: { id: 'opaque' },
    relatedInformation: [{ location: { uri: 'file:///code.ts', range }, message: 'Declaration' }],
  }
  expect(diagnosticsFromReport({ kind: 'full', items: [item] })[0]).toBe(item)
})

test('a missing or malformed diagnostic report cannot pass a clean-file check', async (context) => {
  const client = new LspClient()
  const session = {
    client,
    capabilities: null,
    uri: (path: string) => path,
    diagnostics: async () => [],
  }
  const request = vi.spyOn(client, 'request')
  context.onTestFinished(() => request.mockRestore())
  for (const reply of [null, { kind: 'unchanged' }, { kind: 'full', items: [{}] }]) {
    request.mockResolvedValueOnce(reply)
    await expect(errorCodes(session, '/file.ts')).rejects.toThrow()
  }
  request.mockResolvedValueOnce({ kind: 'full', items: [] })
  await expect(errorCodes(session, '/file.ts')).resolves.toEqual([])
})

test('accepts both workspace edit forms and rejects a supplied stale version', () => {
  const uri = 'file:///a.ts'
  const start = { line: 0, character: 0 }
  const edits = [{ range: { start, end: { line: 0, character: 1 } }, newText: 'value' }]
  const versions = { [uri]: 2 }
  const versioned = (version: number) => ({
    documentChanges: [{ textDocument: { uri, version }, edits }],
  })
  expect(renameTargets({ changes: { [uri]: edits } }, versions)).toEqual([uri])
  expect(renameTargets(versioned(2), versions)).toEqual([uri])
  expect(() => renameTargets(versioned(1), versions)).toThrow('Unexpected version')
})
