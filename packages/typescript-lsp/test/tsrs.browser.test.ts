import { expect, onTestFinished, test } from 'vitest'
import { TypeScriptVersion } from '../src/version'
import { UPSERT_WORKSPACE_FILES } from '../src/worker/customMethods'
import { diagnosticsFromReport } from './parity/validators'
import { createWorkerParityFixture } from './parity/worker'

test('tsrs keeps checking edits after a duplicate JSDoc receiver', async () => {
  const fixture = createWorkerParityFixture({
    worker: new Worker(new URL('../src/typescript7.worker.ts', import.meta.url), {
      type: 'module',
    }),
    version: TypeScriptVersion.Seven,
  })
  onTestFinished(() => fixture.dispose())
  await fixture.initialize()
  const { client, session } = fixture
  const path = '/example/receiver.js'
  const text = '/** @this {{ e: number }} */\nfunction C(x, this) {\n}\n'
  const config = { compilerOptions: { allowJs: true, checkJs: true, noEmit: true, types: [] } }
  await client.notify(UPSERT_WORKSPACE_FILES, {
    files: [
      { path: '/example/tsconfig.json', text: JSON.stringify(config) },
      { path, text },
    ],
  })
  const uri = session.uri(path)
  const diagnostics = async () =>
    diagnosticsFromReport(
      await client.request('textDocument/diagnostic', { textDocument: { uri } }),
    )
  await client.notify('textDocument/didOpen', {
    textDocument: { uri, version: 1, languageId: 'javascript', text },
  })
  expect(await diagnostics()).toContainEqual(expect.objectContaining({ code: 2300 }))
  const point = { line: 2, character: 0 }
  await client.notify('textDocument/didChange', {
    textDocument: { uri, version: 2 },
    contentChanges: [{ range: { start: point, end: point }, text: '\tc\n' }],
  })
  expect(await diagnostics()).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining("Cannot find name 'c'") }),
  )
})
