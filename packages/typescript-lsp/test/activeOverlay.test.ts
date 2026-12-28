import { LspClient } from '@singapore-editor/lsp'
import { createWorkerLspTransport } from '@singapore-editor/lsp/worker'
import { expect, it, onTestFinished } from 'vitest'
import {
  DELETE_WORKSPACE_FILES,
  SET_WORKSPACE_FILES,
  UPSERT_WORKSPACE_FILES,
} from '../src/worker/customMethods'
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

async function checkTarget(client: LspClient, uri: string, version: number | null, line: number) {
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

it.each([
  [source, alias],
  [alias, source],
])('keeps requests in %s when %s opens with the same text', async (first, last) => {
  const client = await connect({ '/alias.ts': '/source.ts' })
  const open = (uri: string, version: number) =>
    client.notify('textDocument/didOpen', {
      textDocument: { uri, languageId: 'typescript', version, text: changed },
    })
  await open(first, 3)
  await open(last, 8)
  await checkTarget(client, first, 3, 1)
  await checkTarget(client, last, 8, 1)

  const checkDefinition = async (uri: string, character: number, targetUri: string) => {
    const links = await client.request('textDocument/definition', {
      textDocument: { uri },
      position: { line: 1, character },
    })
    expect(links).toMatchObject([
      {
        targetUri,
        targetSelectionRange: {
          start: { line: 1, character: 13 },
          end: { line: 1, character: 18 },
        },
      },
    ])
  }
  await checkDefinition(first, 14, first)
  const caller = 'file:///caller.ts'
  await client.notify('textDocument/didOpen', {
    textDocument: {
      uri: caller,
      languageId: 'typescript',
      version: 1,
      text: "import { value } from './source'\nvalue",
    },
  })
  await checkDefinition(caller, 1, last)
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

it('keeps a mirror on the correct owner through removal and restoration of its backing file', async () => {
  const link = 'file:///link/index.ts'
  const mirror = 'file:///node_modules/pkg/index.ts'
  const supplied = { path: '/link/index.ts', text: initial }
  const client = await connect({})
  await client.notify(SET_WORKSPACE_FILES, {
    files: [supplied, { path: '/link/package.json', text: '{"name":"pkg"}' }],
  })
  const open = (uri: string, version: number) =>
    client.notify('textDocument/didOpen', {
      textDocument: { uri, languageId: 'typescript', version, text: initial },
    })
  const closeMirror = () =>
    client.notify('textDocument/didClose', { textDocument: { uri: mirror } })

  await open(link, 3)
  await open(mirror, 8)
  await checkTarget(client, mirror, 8, 0)
  await client.notify(DELETE_WORKSPACE_FILES, { paths: [supplied.path] })
  await closeMirror()
  await checkTarget(client, link, 3, 0)
  await open(mirror, 9)
  await checkTarget(client, mirror, 9, 0)
  await client.notify(UPSERT_WORKSPACE_FILES, { files: [supplied] })
  await checkTarget(client, mirror, 9, 0)
  await closeMirror()
  await checkTarget(client, link, 3, 0)
})

it('keeps the selected supplier through text changes when two packages share a name', async () => {
  const client = await connect({})
  const owner = 'file:///b/index.ts'
  const mirror = 'file:///node_modules/pkg/index.ts'
  const first = { path: '/a/index.ts', text: initial }
  const second = { path: '/b/index.ts', text: initial }
  const manifest = '{"name":"pkg"}'
  await client.notify(SET_WORKSPACE_FILES, {
    files: [
      { path: '/a/package.json', text: manifest },
      first,
      { path: '/b/package.json', text: manifest },
      second,
    ],
  })
  const open = (uri: string, version: number) =>
    client.notify('textDocument/didOpen', {
      textDocument: { uri, languageId: 'typescript', version, text: initial },
    })
  await open(owner, 3)
  await open(mirror, 8)
  await checkTarget(client, mirror, 8, 0)
  await client.notify(UPSERT_WORKSPACE_FILES, { files: [{ ...first, text: changed }] })
  await checkTarget(client, mirror, 8, 0)
  await client.notify('textDocument/didClose', { textDocument: { uri: mirror } })
  await checkTarget(client, owner, 3, 0)
  await client.notify('textDocument/didClose', { textDocument: { uri: owner } })
  await client.notify(UPSERT_WORKSPACE_FILES, { files: [{ ...second, text: changed }] })
  await checkTarget(client, owner, null, 1)
})

it('refreshes a generated mirror used as the canonical target on text updates', async () => {
  const client = await connect({ '/link/index.ts': '/node_modules/pkg/index.ts' })
  const path = '/link/index.ts'
  const main = {
    path: '/main.ts',
    text: 'import { value } from "pkg"; export const n: number = value',
  }
  const text = 'export const value = 1'
  const diagnostics = () =>
    client.request('textDocument/diagnostic', {
      textDocument: { uri: 'file:///main.ts' },
    })
  await client.notify(SET_WORKSPACE_FILES, {
    files: [{ path: '/link/package.json', text: '{"name":"pkg"}' }, { path, text }, main],
  })
  expect(await diagnostics()).toMatchObject({ items: [] })
  await client.notify(UPSERT_WORKSPACE_FILES, {
    files: [{ path, text: 'export const value = "changed"' }],
  })
  expect(await diagnostics()).toMatchObject({ items: [{ code: 2322 }] })
  await client.notify(UPSERT_WORKSPACE_FILES, { files: [{ path, text }] })
  expect(await diagnostics()).toMatchObject({ items: [] })
})
