import type * as lsp from 'vscode-languageserver-protocol'
import { expect, onTestFinished, test } from 'vitest'
import { createTypeScriptLspWorkerOwner, TypeScript7Engine, TypeScriptVersion } from '../src'
import { change, close, documentAt, Method, open, publish, uri } from './parity/cases/checks'
import { Method as WorkerMethod } from '../src/version7/bridge'
import { createWorkerParityFixture } from './parity/worker'

const source = '/linked/src/lib.ts'
const alias = '/linked/node_modules/pkg/index.ts'
const caller = '/linked/main.ts'
const importer = 'import * as lib from "./src/lib"; export const n = lib.value'
const name = 'value'
const disk = 'export const other = 1'
const draft = '\nexport const value = 2'
const target = {
  ...documentAt(caller),
  position: { line: 0, character: importer.lastIndexOf(name) },
}
const range = {
  start: { line: 1, character: 13 },
  end: { line: 1, character: 18 },
}

async function linkedProject() {
  const fixture = createWorkerParityFixture({
    worker: createTypeScriptLspWorkerOwner({ engine: TypeScript7Engine.TsRust }),
    version: TypeScriptVersion.Seven,
    canonicalPaths: { [alias]: source },
  })
  onTestFinished(() => fixture.dispose())
  await fixture.initialize()
  await publish(fixture.session, {
    [source]: disk,
    [alias]: disk,
    [caller]: importer,
    '/linked/tsconfig.json': '{"compilerOptions":{"module":"esnext","moduleResolution":"bundler"}}',
  })
  return fixture
}

test('ts-rust returns the linked draft that supplied the ranges for an importer', async () => {
  const { client, session } = await linkedProject()
  await open(session, alias, draft)
  const newName = 'next'
  const changes = await client.request<lsp.WorkspaceEdit>(Method.rename, { ...target, newName })
  expect(changes.changes?.[uri(alias)]).toEqual([{ range, newText: newName }])
  expect(changes.changes?.[uri(source)]).toBeUndefined()
  expect(changes.changes?.[uri(caller)]).toHaveLength(1)
  const references = await client.request<lsp.Location[]>(Method.references, {
    ...target,
    context: { includeDeclaration: true },
  })
  expect(references).toContainEqual({ uri: uri(alias), range })
  const symbols = await client.request<lsp.WorkspaceSymbol[]>(WorkerMethod.WorkspaceSymbol, {
    query: name,
  })
  expect(symbols).toContainEqual(
    expect.objectContaining({ name, location: { uri: uri(alias), range } }),
  )
  const definitions = () => client.request<lsp.LocationLink[]>(Method.definition, target)
  expect(await definitions()).toMatchObject([
    { targetUri: uri(alias), targetSelectionRange: range },
  ])
  await open(session, source, draft)
  expect(await definitions()).toMatchObject([{ targetUri: uri(source) }])
  await close(session, source)
  expect(await definitions()).toMatchObject([{ targetUri: uri(alias) }])
})

test.each([
  [source, alias],
  [alias, source],
])('ts-rust keeps local requests on %s after opening the same text at %s', async (first, last) => {
  const { client, session } = await linkedProject()
  const use = 'export const copy = value'
  const text = draft + '\n' + use
  await open(session, first, text)
  await open(session, last, text)
  const local = { ...documentAt(first), position: { line: 2, character: use.indexOf(name) } }
  const rename = () =>
    client.request<lsp.WorkspaceEdit>(Method.rename, { ...local, newName: 'next' })
  expect(await client.request(Method.definition, local)).toMatchObject([
    { targetUri: uri(first), targetSelectionRange: range },
  ])
  const edits = await rename()
  expect(edits.changes?.[uri(first)]).toContainEqual({ range, newText: 'next' })
  expect(edits.changes?.[uri(last)]).toBeUndefined()
  expect(await client.request(Method.definition, target)).toMatchObject([{ targetUri: uri(last) }])

  await change(session, first, text)
  expect(await client.request(Method.definition, target)).toMatchObject([{ targetUri: uri(first) }])
  await change(session, last, disk)
  await expect(rename()).rejects.toThrow('different unsaved text')
})
