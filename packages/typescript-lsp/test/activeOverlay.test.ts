import { LspClient } from '@singapore-editor/lsp'
import { createWorkerLspTransport } from '@singapore-editor/lsp/worker'
import { expect, it, onTestFinished } from 'vitest'
import { SET_WORKSPACE_FILES } from '../src/worker/customMethods'
import { InProcessTypeScriptWorker } from './inProcessWorker'

const source = 'file:///source.ts'
const alias = 'file:///alias.ts'
const initial = 'export const other = 1'
const changed = '\nexport const value = 2'

async function connect(canonicalPaths: Record<string, string>) {
  const worker = new InProcessTypeScriptWorker()
  const client = new LspClient({
    rootUri: 'file:///',
    capabilities: { workspace: { workspaceEdit: { documentChanges: true } } },
    initializationOptions: {
      compilerOptions: { noLib: true },
      canonicalPaths,
    },
  })
  onTestFinished(() => {
    client.disconnect()
    worker.terminate()
  })
  await client.connect(createWorkerLspTransport(worker))
  return client
}

async function openAliases() {
  const client = await connect({ '/alias.ts': '/source.ts' })
  await client.notify('textDocument/didOpen', {
    textDocument: { uri: source, languageId: 'typescript', version: 3, text: initial },
  })
  await client.notify('textDocument/didOpen', {
    textDocument: { uri: alias, languageId: 'typescript', version: 8, text: changed },
  })
  return client
}

async function checkTarget(client: LspClient, uri: string, version: number, line: number) {
  const params = { textDocument: { uri }, position: { line, character: 14 } }
  const range = { start: { line, character: 13 }, end: { line, character: 18 } }
  const references = await client.request('textDocument/references', {
    ...params,
    context: { includeDeclaration: true },
  })
  const rename = await client.request('textDocument/rename', { ...params, newName: 'next' })
  expect(references).toEqual([{ uri, range }])
  expect(rename).toEqual({
    documentChanges: [{ textDocument: { uri, version }, edits: [{ range, newText: 'next' }] }],
  })
}

it('uses the latest open alias for rename and references and restores the previous one on close', async () => {
  const client = await openAliases()
  await checkTarget(client, alias, 8, 1)
  await client.notify('textDocument/didClose', { textDocument: { uri: alias } })
  await checkTarget(client, source, 3, 0)
})

it('replays aliases in edit order after a workspace reset', async () => {
  const client = await openAliases()
  await client.notify('textDocument/didChange', {
    textDocument: { uri: source, version: 4 },
    contentChanges: [{ text: '\n\n' + initial }],
  })
  await client.notify(SET_WORKSPACE_FILES, { files: [] })
  await checkTarget(client, source, 4, 2)
})

it('does not rename a different symbol when a request targets an inactive alias', async () => {
  const client = await openAliases()
  const rename = await client.request('textDocument/rename', {
    textDocument: { uri: source },
    position: { line: 0, character: 14 },
    newName: 'next',
  })
  expect(rename).toBeNull()
})

it('moves edit ownership even when a change matches the active text', async () => {
  const client = await openAliases()
  await checkTarget(client, alias, 8, 1)
  await client.notify('textDocument/didChange', {
    textDocument: { uri: source, version: 4 },
    contentChanges: [{ text: changed }],
  })
  await checkTarget(client, source, 4, 1)
})

it('refreshes offsets when a same-text change replaces a mirror while the source is absent', async () => {
  const link = 'file:///link/index.ts'
  const mirror = 'file:///node_modules/pkg/index.ts'
  const client = await connect({ '/link/index.ts': '/source.ts', '/other.ts': '/source.ts' })
  await client.notify(SET_WORKSPACE_FILES, {
    files: [
      { path: '/link/package.json', text: '{"name":"pkg"}' },
      { path: '/link/index.ts', text: initial },
    ],
  })
  for (const uri of [link, mirror, 'file:///other.ts']) {
    const text = uri === mirror ? '\n' + initial : initial
    await client.notify('textDocument/didOpen', {
      textDocument: { uri, languageId: 'typescript', version: 1, text },
    })
  }
  await checkTarget(client, mirror, 1, 1)
  await client.notify('textDocument/didChange', {
    textDocument: { uri: link, version: 2 },
    contentChanges: [{ text: initial }],
  })
  await checkTarget(client, link, 2, 0)
})
