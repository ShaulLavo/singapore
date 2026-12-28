import { LspClient } from '@singapore-editor/lsp'
import { createWorkerLspTransport } from '@singapore-editor/lsp/worker'
import ts from 'typescript-api'
import { expect, it, onTestFinished } from 'vitest'
import type * as lsp from 'vscode-languageserver-protocol'
import {
  DELETE_WORKSPACE_FILES,
  SET_WORKSPACE_FILES,
  UPSERT_WORKSPACE_FILES,
} from '../src/worker/customMethods'
import { ProjectHost } from '../src/worker/projectHost'
import { InProcessTypeScriptWorker } from './inProcessWorker'

it('reparses identical text when the open language changes and restores it on close', () => {
  const file = '/src/main.ts'
  const text = 'export const view = <card />'
  const host = new ProjectHost(new Map([[file, text]]))
  const project = host.createProject(() => [file], { noLib: true, jsx: ts.JsxEmit.Preserve })
  const errors = () => project.languageService.getSyntacticDiagnostics(file).map(({ code }) => code)
  try {
    expect(errors().length).toBeGreaterThan(0)
    host.setOpen(file, text, 'first', 'typescriptreact')
    expect(errors()).toEqual([])
    host.setOpen(file, text, 'second', 'typescript')
    expect(errors().length).toBeGreaterThan(0)
    host.closeOpen(file, 'second')
    expect(errors()).toEqual([])
    host.closeOpen(file, 'first')
    expect(errors().length).toBeGreaterThan(0)
  } finally {
    host.dispose()
  }
})

it('renames one symbol through its package alias and canonical source', () => {
  const files = new Map([
    ['/repo/src/lib.ts', 'export const value = 1'],
    ['/repo/node_modules/pkg/index.ts', 'export const value = 1'],
    ['/repo/node_modules/pkg/package.json', '{"types":"index.ts"}'],
    ['/repo/main.ts', 'import { value } from "pkg"; value'],
  ])
  const project = new ProjectHost(files, {
    '/repo/node_modules/pkg/index.ts': '/repo/src/lib.ts',
  }).createProject(() => ['/repo/src/lib.ts', '/repo/main.ts'], {
    noLib: true,
    moduleResolution: ts.ModuleResolutionKind.Node10,
  })
  const locations = project.languageService.findRenameLocations(
    '/repo/src/lib.ts',
    13,
    false,
    false,
  )
  expect(locations?.map((location) => location.fileName)).toEqual([
    '/repo/src/lib.ts',
    '/repo/main.ts',
    '/repo/main.ts',
  ])
})

const canonical = '/repo/src/lib.ts'
const alias = '/repo/node_modules/pkg/index.ts'

it('uses the language of each surviving alias and rejoins the overlays when the source returns', () => {
  const other = '/repo/other/index.ts'
  const text = 'export const view = <card />'
  const host = new ProjectHost(
    new Map([
      [canonical, text],
      [alias, text],
      [other, text],
    ]),
    { [alias]: canonical, [other]: canonical },
  )
  onTestFinished(() => host.dispose())
  const project = host.createProject(
    () => Array.from(new Set([host.canonical(alias), host.canonical(other)])),
    { noLib: true, jsx: ts.JsxEmit.Preserve },
  )
  const errors = (path: string) =>
    project.languageService.getSyntacticDiagnostics(host.canonical(path))

  host.setOpen(alias, text, 'first', 'typescriptreact')
  host.setOpen(other, text, 'second', 'typescript')
  expect(errors(alias).length).toBeGreaterThan(0)
  host.deleteFile(canonical)
  expect(errors(alias)).toHaveLength(0)
  expect(errors(other).length).toBeGreaterThan(0)
  host.setOpen(alias, text, 'first', 'typescript')
  expect(errors(alias).length).toBeGreaterThan(0)
  host.setOpen(alias, text, 'first', 'tsx')
  expect(errors(alias)).toHaveLength(0)
  host.setFile(canonical, text)
  expect(errors(other)).toHaveLength(0)
  host.closeOpen(alias, 'first')
  expect(errors(other).length).toBeGreaterThan(0)
})

function aliasProject() {
  const host = new ProjectHost(
    new Map([
      [canonical, 'export const value = 1'],
      [alias, 'export const value = 1'],
      ['/repo/node_modules/pkg/package.json', '{"types":"index.ts"}'],
      ['/repo/main.ts', 'import { value } from "./src/lib"; const n: number = value'],
    ]),
    { [alias]: canonical },
  )
  const roots = ['/repo/main.ts']
  const service = host.createProject(() => roots, {
    noLib: true,
    moduleResolution: ts.ModuleResolutionKind.Node10,
  })
  return { ...service, host, roots }
}

it.each([canonical, alias])('retains the other open alias when %s closes', (closed) => {
  const project = aliasProject()
  project.host.setOpen(canonical, 'export const value: string = "dirty"', 'canonical-editor')
  project.host.setOpen(alias, 'export const value: string = "dirty"', 'alias-editor')
  expect(
    project.languageService.getSemanticDiagnostics('/repo/main.ts').map((item) => item.code),
  ).toContain(2322)
  project.host.closeOpen(closed, closed === canonical ? 'canonical-editor' : 'alias-editor')
  expect(
    project.languageService.getSemanticDiagnostics('/repo/main.ts').map((item) => item.code),
  ).toContain(2322)
  project.host.closeOpen(
    closed === canonical ? alias : canonical,
    closed === canonical ? 'alias-editor' : 'canonical-editor',
  )
  expect(
    project.languageService.getSemanticDiagnostics('/repo/main.ts').map((item) => item.code),
  ).not.toContain(2322)
  project.languageService.dispose()
})

it('removes an alias after program creation without deleting its surviving canonical source', () => {
  const project = aliasProject()
  expect(project.languageService.getSemanticDiagnostics('/repo/main.ts')).toHaveLength(0)
  project.host.deleteFile(alias)
  expect(project.languageService.getSemanticDiagnostics('/repo/main.ts')).toHaveLength(0)
  expect(project.getSourceFile(canonical)?.text).toBe('export const value = 1')
  project.languageService.dispose()
})

it('stops resolving a deleted canonical source while its alias survives', () => {
  const project = aliasProject()
  expect(project.languageService.getSemanticDiagnostics('/repo/main.ts')).toHaveLength(0)
  project.host.deleteFile(canonical)
  expect(
    project.languageService.getSemanticDiagnostics('/repo/main.ts').map((item) => item.code),
  ).toContain(2307)
  project.host.setFile(canonical, 'export const value = 1')
  expect(project.languageService.getSemanticDiagnostics('/repo/main.ts')).toHaveLength(0)
  project.languageService.dispose()
})

it('invalidates cached package imports when their logical alias disappears', () => {
  const project = aliasProject()
  project.host.setFile('/repo/aliased.ts', 'import { value } from "pkg"; value')
  project.roots.push('/repo/aliased.ts')
  expect(project.languageService.getSemanticDiagnostics('/repo/aliased.ts')).toHaveLength(0)
  project.host.deleteFile(alias)
  expect(
    project.languageService.getSemanticDiagnostics('/repo/aliased.ts').map((item) => item.code),
  ).toContain(2307)
  expect(project.languageService.getSemanticDiagnostics('/repo/main.ts')).toHaveLength(0)
  project.host.setFile(alias, 'export const value = 1')
  expect(project.languageService.getSemanticDiagnostics('/repo/aliased.ts')).toHaveLength(0)
  project.languageService.dispose()
})

const source = { path: '/src/index.ts', text: 'export const value = 1' }
const supplied = { path: '/link/index.ts', text: source.text }
const dependency = { path: '/node_modules/dep/index.ts', text: 'export const value = "other"' }
const manifest = { path: '/link/package.json', text: '{"name":"pkg"}' }
const consumer = (name: string, from: string) => ({
  path: '/' + name + '.ts',
  text: `import { value } from "${from}"; export const n: number = value`,
})
const direct = consumer('direct', './src/index')
const linked = consumer('linked', './link/index')
const imported = consumer('imported', 'pkg')

async function aliasClient(preserveSymlinks = false) {
  const worker = new InProcessTypeScriptWorker()
  const client = new LspClient({
    rootUri: 'file:///',
    initializationOptions: {
      diagnosticDelayMs: 0,
      compilerOptions: { noLib: true, preserveSymlinks },
      canonicalPaths: { [supplied.path]: source.path, [dependency.path]: source.path },
    },
  })
  onTestFinished(() => {
    client.disconnect()
    worker.terminate()
  })
  await client.connect(createWorkerLspTransport(worker))
  await client.notify(SET_WORKSPACE_FILES, {
    files: [source, supplied, manifest, direct, linked, imported],
  })
  return client
}

async function codes(client: LspClient, file: typeof source) {
  const report = await client.request<lsp.FullDocumentDiagnosticReport>('textDocument/diagnostic', {
    textDocument: { uri: 'file://' + file.path },
  })
  return report.items.map((item) => item.code)
}

async function target(client: LspClient, file: typeof source) {
  const links = await client.request<lsp.LocationLink[]>('textDocument/definition', {
    textDocument: { uri: 'file://' + file.path },
    position: { line: 0, character: file.text.lastIndexOf('value') },
  })
  return links.map((item) => item.targetUri)
}

it.each([false, true])(
  'keeps a supplied alias and its package usable without the source, preserveSymlinks=%s',
  async (preserveSymlinks) => {
    const client = await aliasClient(preserveSymlinks)
    expect(await target(client, imported)).toEqual(['file:///src/index.ts'])
    await client.notify(DELETE_WORKSPACE_FILES, { paths: [source.path] })
    expect(await codes(client, direct)).toEqual([2307])
    expect(await codes(client, imported)).toEqual([])
    expect(await target(client, imported)).toEqual(['file:///link/index.ts'])
    expect(await target(client, linked)).toEqual(['file:///link/index.ts'])

    await client.notify(DELETE_WORKSPACE_FILES, { paths: [supplied.path] })
    expect(await codes(client, imported)).toEqual([2307])
    expect(await codes(client, linked)).toEqual([2307])
    await client.notify(UPSERT_WORKSPACE_FILES, { files: [supplied] })
    expect(await target(client, imported)).toEqual(['file:///link/index.ts'])
    const restored = { ...source, text: 'export const value = "restored"' }
    await client.notify(UPSERT_WORKSPACE_FILES, { files: [restored] })
    expect(await codes(client, direct)).toEqual([2322])
    expect(await codes(client, imported)).toEqual([2322])
    expect(await target(client, imported)).toEqual(['file:///src/index.ts'])
  },
)

it('keeps an open alias editable without reviving its deleted source', async () => {
  const client = await aliasClient()
  const uri = 'file:///link/index.ts'
  const text = 'export const value = "dirty"'
  await client.notify('textDocument/didOpen', {
    textDocument: { uri, languageId: 'typescript', version: 1, text },
  })
  expect(await codes(client, direct)).toEqual([2322])
  await client.notify(DELETE_WORKSPACE_FILES, { paths: [source.path] })
  expect(await codes(client, direct)).toEqual([2307])
  expect(await codes(client, imported)).toEqual([2322])
  expect(await target(client, supplied)).toEqual([uri])
  await client.notify(UPSERT_WORKSPACE_FILES, { files: [source] })
  expect(await codes(client, direct)).toEqual([2322])
  await client.notify('textDocument/didClose', { textDocument: { uri } })
  expect(await codes(client, imported)).toEqual([])
  expect(await target(client, imported)).toEqual(['file:///src/index.ts'])
})

it('reads each supplied path independently until its shared source arrives', async () => {
  const client = await aliasClient()
  const raw = consumer('raw', 'dep')
  await client.notify(SET_WORKSPACE_FILES, {
    files: [manifest, supplied, imported, dependency, raw],
  })
  expect(await target(client, supplied)).toEqual(['file:///link/index.ts'])
  expect(await target(client, raw)).toEqual(['file:///node_modules/dep/index.ts'])
  expect(await codes(client, imported)).toEqual([])
  expect(await codes(client, raw)).toEqual([2322])
  // The dependency changes even though its new bytes match the other supplier.
  await client.notify(UPSERT_WORKSPACE_FILES, { files: [{ ...dependency, text: source.text }] })
  expect(await codes(client, raw)).toEqual([])
  await client.notify(UPSERT_WORKSPACE_FILES, { files: [source] })
  expect(await target(client, raw)).toEqual(['file:///src/index.ts'])
  await client.notify(DELETE_WORKSPACE_FILES, { paths: [dependency.path] })
  expect(await codes(client, raw)).toEqual([2307])
  expect(await target(client, imported)).toEqual(['file:///src/index.ts'])
})

async function importLabels(client: LspClient, file: typeof source) {
  const list = await client.request<lsp.CompletionList | null>('textDocument/completion', {
    textDocument: { uri: 'file://' + file.path },
    position: { line: 0, character: file.text.indexOf('index') },
  })
  return list?.items.map((item) => item.label) ?? []
}

it('offers a deleted source in import completions until its open document closes', async () => {
  const client = await aliasClient()
  const uri = 'file:///src/index.ts'
  await client.notify('textDocument/didOpen', {
    textDocument: { uri, languageId: 'typescript', version: 1, text: source.text },
  })
  expect(await importLabels(client, direct)).toEqual(['index'])
  await client.notify(DELETE_WORKSPACE_FILES, { paths: [source.path] })
  expect(await codes(client, direct)).toEqual([])
  expect(await importLabels(client, direct)).toEqual(['index'])
  await client.notify('textDocument/didClose', { textDocument: { uri } })
  expect(await importLabels(client, direct)).not.toContain('index')
  expect(await importLabels(client, linked)).toContain('index')
})
