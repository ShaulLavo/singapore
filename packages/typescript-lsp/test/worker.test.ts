/*
 * The session's own protocol, driven raw: a client here is whatever the test sends, so it can be one
 * that never declares pull diagnostics, or one that answers the worker's own requests by hand.
 */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as lsp from 'vscode-languageserver-protocol'
import {
  DELETE_WORKSPACE_FILES,
  LIBRARY_FILES_REQUEST,
  SET_WORKSPACE_FILES,
  UPSERT_WORKSPACE_FILES,
} from '../src/worker/customMethods'
import { createTypeScriptLanguageSession } from '../src/worker/session'
import { libraryFilesFromDisk } from './realTypeScriptService'

type Message = Record<string, unknown>

type RawSession = {
  readonly posted: Message[]
  send(message: Message): void
  request<T>(method: string, params?: unknown): Promise<T>
  notify(method: string, params?: unknown): void
  dispose(): void
}

const sessions: RawSession[] = []

afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose()
})

function rawSession(options: { readonly disk?: boolean } = {}): RawSession {
  const posted: Message[] = []
  const session = createTypeScriptLanguageSession({
    post: (message) => posted.push(message as Message),
    ...(options.disk === false
      ? {}
      : { readLibraryFiles: (names) => Promise.resolve(libraryFilesFromDisk(names)) }),
  })
  let nextId = 1
  const raw: RawSession = {
    posted,
    send: (message) => session.receive(message),
    notify: (method, params) => session.receive({ jsonrpc: '2.0', method, params }),
    request: async <T>(method: string, params?: unknown) => {
      const id = nextId++
      session.receive({ jsonrpc: '2.0', id, method, params })
      const response = await waitFor(() => posted.find((message) => message.id === id))
      if (response.error) throw new Error(JSON.stringify(response.error))
      return response.result as T
    },
    dispose: () => session.dispose(),
  }
  sessions.push(raw)
  return raw
}

async function initialize(
  session: RawSession,
  initializationOptions: Record<string, unknown> = {},
): Promise<void> {
  await session.request('initialize', {
    capabilities: {},
    initializationOptions: { diagnosticDelayMs: 0, ...initializationOptions },
  })
}

function open(session: RawSession, uri: string, text: string, version = 0): void {
  session.notify('textDocument/didOpen', {
    textDocument: { uri, languageId: 'typescript', version, text },
  })
}

function diagnosticCodes(session: RawSession, uri: string): Promise<unknown[]> {
  return session
    .request<lsp.FullDocumentDiagnosticReport>('textDocument/diagnostic', {
      textDocument: { uri },
    })
    .then((report) => report.items.map((item) => item.code))
}

describe('TypeScript worker session', () => {
  it('reports missing React imports and runtime when a project opts into React JSX', async () => {
    const session = rawSession()
    await initialize(session)
    session.notify(SET_WORKSPACE_FILES, {
      files: [{ path: '/tsconfig.json', text: '{"compilerOptions":{"jsx":"react-jsx"}}' }],
    })
    const uri = 'file:///app.tsx'
    open(session, uri, 'import { Fragment } from "react"\nexport const view = <Fragment />')

    expect(await diagnosticCodes(session, uri)).toEqual(expect.arrayContaining([2307, 2875]))
  })

  it('uses installed React declarations for JSX diagnostics and definitions', async () => {
    const session = rawSession()
    await initialize(session)
    const require = createRequire(import.meta.url)
    const reactTypes = dirname(require.resolve('@types/react/package.json'))
    session.notify(SET_WORKSPACE_FILES, {
      files: [{ path: '/tsconfig.json', text: '{"compilerOptions":{"jsx":"react-jsx"}}' }].concat(
        ['package.json', 'global.d.ts', 'index.d.ts', 'jsx-runtime.d.ts'].map((name) => ({
          path: `/node_modules/@types/react/${name}`,
          text: readFileSync(join(reactTypes, name), 'utf8'),
        })),
      ),
    })
    const uri = 'file:///app.tsx'
    open(
      session,
      uri,
      'import { Fragment } from "react"\nexport const view = <Fragment><div /></Fragment>',
    )
    expect(await diagnosticCodes(session, uri)).toEqual([])
    const definitions = await session.request<lsp.Location[]>('textDocument/definition', {
      textDocument: { uri },
      position: { line: 1, character: 23 },
    })
    expect(definitions).toEqual([
      expect.objectContaining({ uri: 'file:///node_modules/%40types/react/index.d.ts' }),
    ])

    open(session, uri, 'export const view = <div tabIndex="wrong" />', 1)
    expect(await diagnosticCodes(session, uri)).toEqual([2322])
  })

  it('checks standalone JSX with supplied declarations without assuming a React runtime', async () => {
    const session = rawSession()
    await initialize(session)
    session.notify(SET_WORKSPACE_FILES, {
      files: [
        {
          path: '/jsx.d.ts',
          text: 'declare namespace JSX { interface IntrinsicElements { card: { name: string } } }',
        },
      ],
    })
    const uri = 'file:///app.tsx'
    open(session, uri, 'export const view = <card name="ok" />')
    expect(await diagnosticCodes(session, uri)).toEqual([])
    const definitions = await session.request<lsp.Location[]>('textDocument/definition', {
      textDocument: { uri },
      position: { line: 0, character: 22 },
    })
    expect(definitions).toEqual([expect.objectContaining({ uri: 'file:///jsx.d.ts' })])

    open(session, uri, 'export const view = <card name={1} />', 1)
    expect(await diagnosticCodes(session, uri)).toEqual([2322])
  })

  it('resolves the JSX runtime selected by a non-React workspace', async () => {
    const session = rawSession()
    await initialize(session)
    session.notify(SET_WORKSPACE_FILES, {
      files: [
        {
          path: '/tsconfig.json',
          text: JSON.stringify({ compilerOptions: { jsx: 'react-jsx', jsxImportSource: 'ui' } }),
        },
        {
          path: '/packages/ui/package.json',
          text: '{"name":"ui","exports":{"./jsx-runtime":"./jsx-runtime.d.ts"}}',
        },
        {
          path: '/packages/ui/jsx-runtime.d.ts',
          text: 'export namespace JSX { interface IntrinsicElements { card: { name: string } } }',
        },
      ],
    })
    const uri = 'file:///app.tsx'
    open(session, uri, 'export const view = <card name="ok" />')
    expect(await diagnosticCodes(session, uri)).toEqual([])
    const definitions = await session.request<lsp.Location[]>('textDocument/definition', {
      textDocument: { uri },
      position: { line: 0, character: 22 },
    })
    expect(definitions).toEqual([
      expect.objectContaining({ uri: 'file:///packages/ui/jsx-runtime.d.ts' }),
    ])
    open(session, uri, 'export const view = <card name={1} />', 1)
    expect(await diagnosticCodes(session, uri)).toEqual([2322])
  })

  it('uses a dirty logical package document as the canonical symbol for rename and diagnostics', async () => {
    const session = rawSession()
    const canonical = '/repo/src/lib.ts'
    const alias = '/repo/node_modules/pkg/index.ts'
    await initialize(session, {
      canonicalPaths: { [alias]: canonical },
      compilerOptions: { noLib: true, preserveSymlinks: false, moduleResolution: 2 },
    })
    session.notify(SET_WORKSPACE_FILES, {
      files: [
        { path: canonical, text: 'export const value = 1' },
        { path: alias, text: 'export const value = 1' },
        { path: '/repo/node_modules/pkg/package.json', text: '{"types":"index.ts"}' },
        { path: '/repo/main.ts', text: 'import { value } from "pkg"; value' },
      ],
    })
    open(session, `file://${alias}`, 'export const value: string = "dirty"', 4)
    const edits = await session.request<lsp.WorkspaceEdit>('textDocument/rename', {
      textDocument: { uri: `file://${alias}` },
      position: { line: 0, character: 14 },
      newName: 'next',
    })
    expect(JSON.stringify(edits)).toContain('file:///repo/main.ts')
    session.notify(UPSERT_WORKSPACE_FILES, {
      files: [
        { path: '/repo/main.ts', text: 'import { value } from "pkg"; const n: number = value' },
      ],
    })
    expect(await diagnosticCodes(session, 'file:///repo/main.ts')).toContain(2322)
  })
  it('retains writes through an alias when changing configuration rebuilds the service', async () => {
    const session = rawSession()
    const path = '/src/value.ts'
    const alias = '/link.ts'
    const text = 'export const value = 1'
    const changed = 'export const value = "now a string"'
    await initialize(session, { canonicalPaths: { [alias]: path } })
    session.notify(SET_WORKSPACE_FILES, {
      files: [
        { path, text },
        { path: alias, text },
        { path: '/main.ts', text: 'import {value} from "./src/value"; const n: number = value' },
      ],
    })
    const uri = 'file:///main.ts'
    expect(await diagnosticCodes(session, uri)).not.toContain(2322)
    session.notify(UPSERT_WORKSPACE_FILES, { files: [{ path: alias, text: changed }] })
    expect(await diagnosticCodes(session, uri)).toContain(2322)
    session.notify(UPSERT_WORKSPACE_FILES, { files: [{ path: '/tsconfig.json', text: '{}' }] })
    expect(await diagnosticCodes(session, uri)).toContain(2322)
    session.notify(UPSERT_WORKSPACE_FILES, {
      files: [
        { path, text },
        { path: alias, text: changed },
      ],
    })
    expect(await diagnosticCodes(session, uri)).not.toContain(2322)
  })
  it.each(['source', 'alias'])(
    'keeps explicit source text when adding a new alias with the %s first',
    async (first) => {
      const session = rawSession()
      const source = { path: '/src/value.ts', text: 'export const value = 1' }
      const alias = { path: '/link.ts', text: 'export const value = "other"' }
      const main = {
        path: '/main.ts',
        text: 'import {value} from "./src/value"; export const n: number = value',
      }
      const uri = 'file:///main.ts'
      await initialize(session, { canonicalPaths: { [alias.path]: source.path } })
      session.notify(SET_WORKSPACE_FILES, { files: [source, main] })
      expect(await diagnosticCodes(session, uri)).toEqual([])
      const files = first === 'source' ? [source, alias] : [alias, source]
      session.notify(UPSERT_WORKSPACE_FILES, { files })
      expect(await diagnosticCodes(session, uri)).toEqual([])
      const config = { path: '/tsconfig.json', text: '{}' }
      session.notify(UPSERT_WORKSPACE_FILES, { files: [config] })
      expect(await diagnosticCodes(session, uri)).toEqual([])

      session.notify(SET_WORKSPACE_FILES, { files: [main] })
      expect(await diagnosticCodes(session, uri)).toContain(2307)
      session.notify(UPSERT_WORKSPACE_FILES, { files })
      expect(await diagnosticCodes(session, uri)).toEqual([])
      session.notify(UPSERT_WORKSPACE_FILES, { files: [config] })
      expect(await diagnosticCodes(session, uri)).toEqual([])
    },
  )
  it.each(['/src/package.json', '/src/metadata.json'])(
    'indexes a linked manifest by the current name of its canonical source %s',
    async (path) => {
      const session = rawSession()
      const source = { path, text: '{"name":"old"}' }
      const alias = { path: '/link/package.json', text: source.text }
      const main = {
        path: '/main.ts',
        text: 'import { value } from "old"; export const n = value',
      }
      const uri = 'file:///main.ts'
      await initialize(session, { canonicalPaths: { [alias.path]: source.path } })
      session.notify(SET_WORKSPACE_FILES, {
        files: [source, alias, main, { path: '/link/index.ts', text: 'export const value = 1' }],
      })
      expect(await diagnosticCodes(session, uri)).toEqual([])
      const renamed = { ...source, text: '{"name":"new"}' }
      session.notify(UPSERT_WORKSPACE_FILES, { files: [renamed] })
      expect(await diagnosticCodes(session, uri)).toContain(2307)
      const updated = { ...main, text: main.text.replace('"old"', '"new"') }
      session.notify(UPSERT_WORKSPACE_FILES, { files: [updated] })
      expect(await diagnosticCodes(session, uri)).toEqual([])
    },
  )
  it('keeps canonical text when a linked manifest adds package mirrors', async () => {
    const session = rawSession()
    const manifest = { path: '/src/metadata.json', text: '{"name":"pkg"}' }
    const link = { path: '/link/package.json', text: '{}' }
    const source = { path: '/src/index.ts', text: 'export const value = 1' }
    const alias = { path: '/link/index.ts', text: 'export const value = "stale"' }
    const direct = {
      path: '/main.ts',
      text: 'import {value} from "./src/index"; export const n: number = value',
    }
    const viaPackage = { path: '/other.ts', text: direct.text.replace('./src/index', 'pkg') }
    await initialize(session, {
      canonicalPaths: { [link.path]: manifest.path, [alias.path]: source.path },
    })
    session.notify(SET_WORKSPACE_FILES, {
      files: [manifest, link, source, alias, direct, viaPackage],
    })
    const check = async () => {
      expect(await diagnosticCodes(session, 'file:///main.ts')).toEqual([])
      expect(await diagnosticCodes(session, 'file:///other.ts')).toEqual([])
    }
    await check()
    // Rebuild with logical package paths so deleting the source exercises the link's own bytes.
    const config = { path: '/tsconfig.json', text: '{"compilerOptions":{"preserveSymlinks":true}}' }
    session.notify(UPSERT_WORKSPACE_FILES, { files: [config] })
    await check()
    session.notify(DELETE_WORKSPACE_FILES, { paths: [source.path] })
    expect(await diagnosticCodes(session, 'file:///main.ts')).toContain(2307)
    expect(await diagnosticCodes(session, 'file:///other.ts')).toContain(2322)
    session.notify(UPSERT_WORKSPACE_FILES, { files: [source] })
    await check()
  })
  it('pushes diagnostics to a client that does not pull', async () => {
    const session = rawSession()
    await initialize(session)
    open(session, 'file:///src/index.ts', 'const value: string = 1;')

    const published = await waitFor(() =>
      session.posted.find((message) => message.method === 'textDocument/publishDiagnostics'),
    )

    expect(published.params).toMatchObject({
      uri: 'file:///src/index.ts',
      version: 0,
      diagnostics: [
        {
          severity: 1,
          code: 2322,
          source: 'typescript',
          range: { start: { line: 0, character: 6 }, end: { line: 0, character: 11 } },
        },
      ],
    })
  })

  it('reads compiler options from the workspace tsconfig', async () => {
    const session = rawSession()
    await initialize(session)
    session.notify(SET_WORKSPACE_FILES, {
      files: [
        { path: 'tsconfig.json', text: JSON.stringify({ compilerOptions: { strict: false } }) },
        { path: 'src/index.ts', text: 'export function take(value) { return value }' },
      ],
    })

    expect(await diagnosticCodes(session, 'file:///src/index.ts')).not.toContain(7006)
  })

  it('resolves a workspace package through its mirror and answers with the workspace path', async () => {
    const session = rawSession()
    await initialize(session)
    session.notify(SET_WORKSPACE_FILES, {
      files: [
        {
          path: 'packages/core/package.json',
          text: JSON.stringify({ name: '@repo/core', exports: { '.': './src/index.ts' } }),
        },
        { path: 'packages/core/src/index.ts', text: 'export const answer = 42;' },
      ],
    })
    open(session, 'file:///app/main.ts', "import { answer } from '@repo/core'\nanswer\n")

    const definition = await session.request<lsp.Location[]>('textDocument/definition', {
      textDocument: { uri: 'file:///app/main.ts' },
      position: { line: 1, character: 1 },
    })

    expect(definition).toEqual([
      {
        uri: 'file:///packages/core/src/index.ts',
        range: { start: { line: 0, character: 13 }, end: { line: 0, character: 19 } },
      },
    ])
  })

  it('applies upserted and deleted files to the running program', async () => {
    const session = rawSession()
    await initialize(session)
    session.notify(SET_WORKSPACE_FILES, {
      files: [{ path: 'src/shape.ts', text: 'export const size = 1' }],
    })
    open(
      session,
      'file:///src/main.ts',
      "import { size } from './shape'\nconst text: string = size\n",
    )
    const codes = () => diagnosticCodes(session, 'file:///src/main.ts')

    expect(await codes()).toEqual([2322, 6133])

    session.notify(UPSERT_WORKSPACE_FILES, {
      files: [{ path: 'src/shape.ts', text: "export const size = 'one'" }],
    })
    expect(await codes()).toEqual([6133])

    session.notify(DELETE_WORKSPACE_FILES, { paths: ['src/shape.ts'] })
    expect(await codes()).toContain(2307)

    session.notify(UPSERT_WORKSPACE_FILES, {
      files: [{ path: 'src/shape.ts', text: 'export const size = 2' }],
    })
    expect(await codes()).toEqual([2322, 6133])
  })

  it('carries an upsert inside a workspace package to the package its importers resolve', async () => {
    const session = rawSession()
    await initialize(session)
    session.notify(SET_WORKSPACE_FILES, {
      files: [
        {
          path: 'packages/core/package.json',
          text: JSON.stringify({ name: '@repo/core', exports: { '.': './src/index.ts' } }),
        },
        { path: 'packages/core/src/index.ts', text: 'export const answer = 42' },
      ],
    })
    open(
      session,
      'file:///app/main.ts',
      "import { answer } from '@repo/core'\nexport const text: string = answer\n",
    )
    expect(await diagnosticCodes(session, 'file:///app/main.ts')).toEqual([2322])

    session.notify(UPSERT_WORKSPACE_FILES, {
      files: [{ path: 'packages/core/src/index.ts', text: "export const answer = 'forty-two'" }],
    })

    expect(await diagnosticCodes(session, 'file:///app/main.ts')).toEqual([])
  })

  it('rebuilds the program when an upsert changes the tsconfig', async () => {
    const session = rawSession()
    await initialize(session)
    session.notify(SET_WORKSPACE_FILES, {
      files: [
        { path: 'tsconfig.json', text: JSON.stringify({ compilerOptions: { strict: true } }) },
        { path: 'src/index.ts', text: 'export function take(value) { return value }' },
      ],
    })
    expect(await diagnosticCodes(session, 'file:///src/index.ts')).toContain(7006)

    session.notify(UPSERT_WORKSPACE_FILES, {
      files: [
        { path: 'tsconfig.json', text: JSON.stringify({ compilerOptions: { strict: false } }) },
      ],
    })

    expect(await diagnosticCodes(session, 'file:///src/index.ts')).not.toContain(7006)
  })

  it('asks the host for library files when the host supplies them', async () => {
    const session = rawSession({ disk: false })
    await initialize(session, { libraryFiles: 'host' })
    open(session, 'file:///src/index.ts', 'export const count: number = [1].length')
    const asked: string[] = []
    const answered = new Set<unknown>()
    const answerLibraryRequests = setInterval(() => {
      for (const message of session.posted) {
        if (message.method !== LIBRARY_FILES_REQUEST || answered.has(message.id)) continue
        answered.add(message.id)
        const names = (message.params as { names: string[] }).names
        asked.push(...names)
        session.send({
          jsonrpc: '2.0',
          id: message.id,
          result: { files: Object.fromEntries(libraryFilesFromDisk(names)) },
        })
      }
    }, 0)

    const codes = await diagnosticCodes(session, 'file:///src/index.ts')
    clearInterval(answerLibraryRequests)

    expect(codes).toEqual([])
    expect(asked).toContain('lib.es2023.full.d.ts')
    expect(asked).toContain('lib.es5.d.ts')
    expect(asked.length).toBeLessThan(108)
  })

  it('fails with a reason when the host answers the library request without files', async () => {
    const session = rawSession({ disk: false })
    await initialize(session, { libraryFiles: 'host' })
    open(session, 'file:///src/index.ts', 'export const count = 1')
    const pending = session.request('textDocument/hover', {
      textDocument: { uri: 'file:///src/index.ts' },
      position: { line: 0, character: 14 },
    })
    const asked = await waitFor(() =>
      session.posted.find((message) => message.method === LIBRARY_FILES_REQUEST),
    )

    session.send({ jsonrpc: '2.0', id: asked.id, result: null })

    await expect(pending).rejects.toThrow(/answered editor\/typescript\/libraryFiles without files/)
  })

  it('gives up on a host that never answers and asks again on the next request', async () => {
    vi.useFakeTimers()
    try {
      const posted: Message[] = []
      const session = createTypeScriptLanguageSession({
        post: (message) => posted.push(message as Message),
      })
      session.receive({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { initializationOptions: { libraryFiles: 'host' } },
      })
      const hover = (id: number) =>
        session.receive({
          jsonrpc: '2.0',
          id,
          method: 'textDocument/hover',
          params: {
            textDocument: { uri: 'file:///src/a.ts' },
            position: { line: 0, character: 0 },
          },
        })
      session.receive({
        jsonrpc: '2.0',
        method: 'textDocument/didOpen',
        params: {
          textDocument: {
            uri: 'file:///src/a.ts',
            languageId: 'typescript',
            version: 0,
            text: 'x',
          },
        },
      })
      const libraryRequests = () =>
        posted.filter((message) => message.method === LIBRARY_FILES_REQUEST)

      hover(2)
      await vi.advanceTimersByTimeAsync(0)
      expect(libraryRequests()).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(posted.find((message) => message.id === 2)).toMatchObject({
        error: { message: 'The host did not answer editor/typescript/libraryFiles' },
      })

      hover(3)
      await vi.advanceTimersByTimeAsync(0)
      expect(libraryRequests()).toHaveLength(2)
      session.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

async function waitFor<T>(find: () => T | undefined): Promise<T> {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const found = find()
    if (found !== undefined) return found
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  throw new Error('Timed out waiting for the session')
}

it.each(['file:///repo/src/lib.ts', 'file:///repo/node_modules/pkg/index.ts'])(
  'keeps the surviving open URI and canonical disk source after closing %s',
  async (closed) => {
    const session = rawSession()
    const canonical = '/repo/src/lib.ts'
    const alias = '/repo/node_modules/pkg/index.ts'
    await initialize(session, {
      canonicalPaths: { [alias]: canonical },
      compilerOptions: { noLib: true, moduleResolution: 2 },
    })
    session.notify(SET_WORKSPACE_FILES, {
      files: [
        { path: canonical, text: 'export const value = 1' },
        { path: alias, text: 'export const value = 1' },
        {
          path: '/repo/main.ts',
          text: 'import { value } from "./src/lib"; const n: number = value',
        },
      ],
    })
    open(session, `file://${canonical}`, 'export const value: string = "dirty"')
    open(session, `file://${alias}`, 'export const value: string = "dirty"')
    expect(await diagnosticCodes(session, 'file:///repo/main.ts')).toContain(2322)
    session.notify('textDocument/didClose', { textDocument: { uri: closed } })
    expect(await diagnosticCodes(session, 'file:///repo/main.ts')).toContain(2322)
    const remaining = closed === `file://${canonical}` ? `file://${alias}` : `file://${canonical}`
    session.notify('textDocument/didClose', { textDocument: { uri: remaining } })
    expect(await diagnosticCodes(session, 'file:///repo/main.ts')).not.toContain(2322)
    session.notify(DELETE_WORKSPACE_FILES, { paths: [alias] })
    expect(await diagnosticCodes(session, 'file:///repo/main.ts')).not.toContain(2307)
  },
)

it('invalidates an existing package import after its alias is deleted and resolves it after re-creation', async () => {
  const session = rawSession()
  const canonical = '/repo/src/lib.ts'
  const alias = '/repo/node_modules/pkg/index.ts'
  await initialize(session, {
    canonicalPaths: { [alias]: canonical },
    compilerOptions: { noLib: true, moduleResolution: 2 },
  })
  session.notify(SET_WORKSPACE_FILES, {
    files: [
      { path: canonical, text: 'export const value = 1' },
      { path: alias, text: 'export const value = 1' },
      { path: '/repo/node_modules/pkg/package.json', text: '{"types":"index.ts"}' },
      { path: '/repo/main.ts', text: 'import { value } from "pkg"; value' },
    ],
  })
  expect(await diagnosticCodes(session, 'file:///repo/main.ts')).not.toContain(2307)
  session.notify(DELETE_WORKSPACE_FILES, { paths: [alias] })
  expect(await diagnosticCodes(session, 'file:///repo/main.ts')).toContain(2307)
  session.notify(UPSERT_WORKSPACE_FILES, {
    files: [{ path: alias, text: 'export const value = 1' }],
  })
  expect(await diagnosticCodes(session, 'file:///repo/main.ts')).not.toContain(2307)
})

it('uses the nearest matching config for open and unopened sources, including JS', async () => {
  const session = rawSession()
  await initialize(session)
  const text = 'export function read(value) { return value }'
  session.notify(SET_WORKSPACE_FILES, {
    files: [
      { path: 'tsconfig.json', text: '{"compilerOptions":{"strict":false}}' },
      { path: 'web/tsconfig.json', text: '{"compilerOptions":{"strict":true}}' },
      { path: 'tools/jsconfig.json', text: '{"compilerOptions":{"checkJs":true}}' },
      { path: 'tools/script.js', text: 'const n = "text"; n.notAStringMember()' },
      { path: 'src/main.ts', text },
      { path: 'web/main.ts', text },
    ],
  })
  expect(await diagnosticCodes(session, 'file:///src/main.ts')).not.toContain(7006)
  expect(await diagnosticCodes(session, 'file:///web/main.ts')).toContain(7006)
  expect(await diagnosticCodes(session, 'file:///tools/script.js')).toContain(2339)
  open(session, 'file:///web/draft.ts', text)
  expect(await diagnosticCodes(session, 'file:///web/draft.ts')).toContain(7006)
  session.notify(DELETE_WORKSPACE_FILES, { paths: ['web/tsconfig.json'] })
  expect(await diagnosticCodes(session, 'file:///web/draft.ts')).not.toContain(7006)
})

it('applies includes, excludes and inherited options without leaking globals from open files', async () => {
  const session = rawSession()
  await initialize(session)
  const main = 'file:///web/src/main.ts'
  const excluded = 'file:///web/src/generated/out.ts'
  const declarations = 'declare const outside: number'
  session.notify(SET_WORKSPACE_FILES, {
    files: [
      { path: 'base.json', text: '{"compilerOptions":{"strict":true}}' },
      {
        path: 'web/tsconfig.json',
        text: '{"extends":"../base.json","include":["src/**/*.ts"],"exclude":["src/generated"]}',
      },
      {
        path: 'web/src/main.ts',
        text: 'export function read(arg) { return arg + outside + extra }',
      },
      { path: 'web/src/generated/out.ts', text: declarations },
      { path: 'web/tests/setup.ts', text: 'declare const extra: number' },
    ],
  })
  const codes = await diagnosticCodes(session, main)
  expect(codes.filter((code) => code === 2304)).toHaveLength(2)
  expect(codes).toContain(7006)
  open(session, excluded, declarations)
  expect((await diagnosticCodes(session, main)).filter((code) => code === 2304)).toHaveLength(2)
  session.notify(UPSERT_WORKSPACE_FILES, {
    files: [
      { path: 'base.json', text: '{"compilerOptions":{"strict":false}}' },
      { path: 'web/src/ambient.d.ts', text: declarations },
    ],
  })
  expect(await diagnosticCodes(session, main)).not.toContain(7006)
  expect((await diagnosticCodes(session, main)).filter((code) => code === 2304)).toHaveLength(1)
  session.notify(DELETE_WORKSPACE_FILES, { paths: ['web/src/ambient.d.ts'] })
  expect((await diagnosticCodes(session, main)).filter((code) => code === 2304)).toHaveLength(2)
})

it('keeps imports outside the root glob and reports each cross-project edit once', async () => {
  const session = rawSession()
  await initialize(session)
  const uri = 'file:///shared/source.ts'
  const consumer = "import { value } from '../shared/source'; export const result: number = value"
  session.notify(SET_WORKSPACE_FILES, {
    files: [
      { path: 'a/tsconfig.json', text: '{}' },
      { path: 'b/tsconfig.json', text: '{}' },
      { path: 'a/use.ts', text: consumer },
      { path: 'b/use.ts', text: consumer },
      { path: 'shared/source.ts', text: 'export const value = 1' },
    ],
  })
  const params = { textDocument: { uri }, position: { line: 0, character: 13 } }
  const request = { ...params, context: { includeDeclaration: true } }
  const refs = await session.request<lsp.Location[]>('textDocument/references', request)
  expect(refs).toHaveLength(5)
  const rename = await session.request<lsp.WorkspaceEdit>('textDocument/rename', {
    ...params,
    newName: 'answer',
  })
  expect(rename.changes?.[uri]).toHaveLength(1)
  expect(rename.changes?.['file:///a/use.ts']).toHaveLength(2)
  expect(rename.changes?.['file:///b/use.ts']).toHaveLength(2)
  const symbols = await session.request<lsp.SymbolInformation[]>('workspace/symbol', {
    query: 'value',
  })
  expect(symbols.filter((s) => s.location.uri === uri)).toHaveLength(1)
  open(session, uri, 'export const value = "wrong"')
  expect(await diagnosticCodes(session, 'file:///a/use.ts')).toContain(2322)
  expect(await diagnosticCodes(session, 'file:///b/use.ts')).toContain(2322)
  session.notify('textDocument/didClose', { textDocument: { uri } })
  expect(await diagnosticCodes(session, 'file:///a/use.ts')).not.toContain(2322)
})

it('routes an excluded file through its importer, while unrelated excluded files stay out', async () => {
  const session = rawSession()
  await initialize(session)
  const error = 'export const problem: string = true'
  session.notify(SET_WORKSPACE_FILES, {
    files: [
      { path: 'tsconfig.json', text: '{"include":["src"]}' },
      { path: 'src/app.ts', text: 'import "../opt/inside"' },
      { path: 'opt/inside.ts', text: error },
      { path: 'opt/outside.ts', text: error },
    ],
  })
  expect(await diagnosticCodes(session, 'file:///opt/inside.ts')).toContain(2322)
  expect(await diagnosticCodes(session, 'file:///opt/outside.ts')).toEqual([])
})

it('follows a namespace use through the declaration to callers in sibling programs', async () => {
  const session = rawSession()
  await initialize(session)
  const text = "import * as shared from '../shared/source'; export const result = shared.value"
  session.notify(SET_WORKSPACE_FILES, {
    files: [
      { path: 'a/tsconfig.json', text: '{}' },
      { path: 'b/tsconfig.json', text: '{}' },
      { path: 'a/use.ts', text },
      { path: 'b/use.ts', text },
      { path: 'shared/source.ts', text: 'export const value = 1' },
    ],
  })
  const params = {
    textDocument: { uri: 'file:///a/use.ts' },
    position: { line: 0, character: text.indexOf('value') },
  }
  const refs = await session.request<lsp.Location[]>('textDocument/references', {
    ...params,
    context: { includeDeclaration: true },
  })
  const uris = refs.map((ref) => ref.uri)
  uris.sort()
  expect(uris).toEqual(['file:///a/use.ts', 'file:///b/use.ts', 'file:///shared/source.ts'])
  const edits = await session.request<lsp.WorkspaceEdit>('textDocument/rename', {
    ...params,
    newName: 'total',
  })
  expect(edits.changes?.['file:///b/use.ts']).toHaveLength(1)
  expect(edits.changes?.['file:///shared/source.ts']).toHaveLength(1)
})

it('keeps imported files in their configured program when an editor opens them', async () => {
  const session = rawSession()
  await initialize(session)
  const text = 'export function read(arg) {return arg}'
  const uri = 'file:///opt/inside.ts'
  session.notify(SET_WORKSPACE_FILES, {
    files: [
      { path: 'tsconfig.json', text: '{"compilerOptions":{"strict":false},"include":["src"]}' },
      { path: 'src/app.ts', text: 'import "../opt/inside"' },
      { path: 'opt/inside.ts', text },
    ],
  })
  expect(await diagnosticCodes(session, uri)).not.toContain(7006)
  open(session, uri, text)
  expect(await diagnosticCodes(session, uri)).not.toContain(7006)
})

it('publishes both documents when a second file opens during library loading', async () => {
  const session = rawSession({ disk: false })
  await initialize(session, { libraryFiles: 'host', compilerOptions: { lib: ['es5'] } })
  open(session, 'file:///a.ts', 'export const n: string = 1')
  const request = await waitFor(() =>
    session.posted.find((packet) => packet.method === LIBRARY_FILES_REQUEST),
  )
  open(session, 'file:///b.ts', 'export const n: number = false')
  session.send({ jsonrpc: '2.0', id: request.id, result: { files: { 'lib.es5.d.ts': '' } } })
  const reports = () =>
    session.posted.filter((packet) => packet.method === 'textDocument/publishDiagnostics')
  await waitFor(() => reports()[1])
  expect(reports()).toHaveLength(2)
  for (const uri of ['file:///a.ts', 'file:///b.ts']) {
    expect(reports()).toContainEqual(
      expect.objectContaining({
        params: expect.objectContaining({
          uri,
          diagnostics: expect.arrayContaining([expect.objectContaining({ code: 2322 })]),
        }),
      }),
    )
  }
})

function themeCaller(specifier: string): string {
  return `import * as theme from '${specifier}'; export const color = theme.base`
}

async function themeRequest(
  files: Record<string, string>,
  origin: string,
  peers: readonly string[],
) {
  const session = rawSession()
  await initialize(session)
  const workspace = Object.entries(files).map(([path, text]) => ({ path, text }))
  session.notify(SET_WORKSPACE_FILES, { files: workspace })

  async function expectClean() {
    for (const { path } of workspace) {
      if (!path.endsWith('.ts')) continue
      expect(await diagnosticCodes(session, `file://${path}`), path).toEqual([])
    }
  }

  function location(path: string): lsp.Location {
    const start = { line: 0, character: files[path]!.indexOf('base') }
    const end = { line: 0, character: start.character + 'base'.length }
    return { uri: `file://${path}`, range: { start, end } }
  }

  await expectClean()
  const source = location(origin)
  const targets = [source].concat(peers.map(location))
  const params = { textDocument: { uri: source.uri }, position: source.range.start }
  const refs = await session.request<lsp.Location[]>('textDocument/references', {
    ...params,
    context: { includeDeclaration: true },
  })
  expect(refs).toHaveLength(targets.length)
  expect(refs).toEqual(expect.arrayContaining(targets))
  const newName = 'primary'
  const request = () =>
    session.request<lsp.WorkspaceEdit>('textDocument/rename', {
      ...params,
      newName,
    })
  return { session, targets, workspace, expectClean, newName, request }
}

async function checkThemeRename(files: Record<string, string>, origin: string, ...peers: string[]) {
  const { session, targets, workspace, expectClean, newName, request } = await themeRequest(
    files,
    origin,
    peers,
  )
  const rename = await request()
  expect(rename).toEqual({
    changes: Object.fromEntries(
      targets.map(({ uri, range }) => [uri, [{ range, newText: newName }]]),
    ),
  })

  const updates = workspace.flatMap(({ path, text }) => {
    const edit = rename.changes?.[`file://${path}`]?.[0]
    if (!edit) return []
    const { start, end } = edit.range
    const updated = text.slice(0, start.character) + edit.newText + text.slice(end.character)
    return [{ path, text: updated }]
  })
  session.notify(UPSERT_WORKSPACE_FILES, { files: updates })
  await expectClean()
}

function mappedThemes(include: readonly string[], appTheme = './theme.ts') {
  const options = (path: string) => ({ paths: { '@theme': [path] } })
  return {
    '/tsconfig.json': JSON.stringify({ compilerOptions: options('./theme.ts'), include }),
    '/app/tsconfig.json': JSON.stringify({ compilerOptions: options(appTheme) }),
    '/theme.ts': 'export const base = 1',
    '/app/theme.ts': 'export const base = 2',
    '/other.ts': themeCaller('@theme'),
    '/app/use.ts': themeCaller('@theme'),
  }
}

const themePairs = [
  ['/app/use.ts', '/app/theme.ts'],
  ['/other.ts', '/theme.ts'],
] as const

it.each(themePairs)('renames the disjoint @theme selected by %s', async (caller, declaration) => {
  await checkThemeRename(mappedThemes(['*.ts']), caller, declaration)
})

it.each(
  themePairs.flatMap(
    ([caller, declaration]) =>
      [
        [caller, declaration],
        [declaration, caller],
      ] as const,
  ),
)('keeps references but refuses an ambiguous @theme rename from %s', async (origin, peer) => {
  const files = mappedThemes(['*.ts', 'app/use.ts'])
  const { request } = await themeRequest(files, origin, [peer])
  await expect(request()).rejects.toThrow(/Cannot rename.*app\/use.ts/)
})

it('renames a shared use once when both projects resolve it to the same export', async () => {
  const files = mappedThemes(['*.ts', 'app/use.ts'], '../theme.ts')
  await checkThemeRename(files, '/app/use.ts', '/theme.ts', '/other.ts')
})

it('keeps a local import alias editable even when the two projects import different exports', async () => {
  const session = rawSession()
  await initialize(session)
  const files = mappedThemes(['*.ts', 'app/use.ts'])
  const text = "import { base as shade } from '@theme'; export const color = shade"
  files['/app/use.ts'] = text
  session.notify(SET_WORKSPACE_FILES, {
    files: Object.entries(files).map(([path, text]) => ({ path, text })),
  })
  const uri = 'file:///app/use.ts'
  const edit = await session.request<lsp.WorkspaceEdit>('textDocument/rename', {
    textDocument: { uri },
    position: { line: 0, character: text.lastIndexOf('shade') },
    newName: 'tone',
  })
  expect(Object.keys(edit.changes!)).toEqual([uri])
  expect(edit.changes![uri]!.map(({ range }) => range.start.character)).toEqual([
    text.indexOf('shade'),
    text.lastIndexOf('shade'),
  ])
})

function themeWorkspace(preserveSymlinks = false) {
  return {
    '/core/tsconfig.json': '{}',
    '/app/tsconfig.json': JSON.stringify({ compilerOptions: { preserveSymlinks } }),
    '/other/tsconfig.json': '{}',
    '/core/package.json': '{"name":"theme","types":"theme.ts"}',
    '/core/theme.ts': 'export const base = 1',
    '/app/use.ts': themeCaller('theme'),
    '/other/use.ts': themeCaller('../core/theme'),
  }
}

it.each([false, true])(
  'finds both package and relative uses with preserveSymlinks=%s',
  async (preserveSymlinks) => {
    await checkThemeRename(
      themeWorkspace(preserveSymlinks),
      '/core/theme.ts',
      '/app/use.ts',
      '/other/use.ts',
    )
  },
)

it('a real dependency shadows a generated package path until its deletion', async () => {
  const dependency = { path: '/node_modules/theme/theme.ts', text: 'export const base = "dark"' }
  const files = Object.entries(themeWorkspace()).map(([path, text]) => ({ path, text }))
  async function load(additional: typeof files) {
    const session = rawSession()
    await initialize(session)
    session.notify(SET_WORKSPACE_FILES, { files: files.concat(additional) })
    return session
  }
  async function snapshot(session: RawSession) {
    const target = 'file:///core/theme.ts'
    const caller = themeCaller('theme')
    const definitions = await session.request<lsp.Location[]>('textDocument/definition', {
      textDocument: { uri: 'file:///app/use.ts' },
      position: { line: 0, character: caller.indexOf('base') },
    })
    const edit = await session.request<lsp.WorkspaceEdit>('textDocument/rename', {
      textDocument: { uri: target },
      position: { line: 0, character: 13 },
      newName: 'primary',
    })
    const edits = Object.keys(edit.changes!)
    edits.sort()
    return { definition: definitions[0]?.uri, edits }
  }
  const session = await load([])
  const shared = await snapshot(session)
  expect(shared.edits).toEqual([
    'file:///app/use.ts',
    'file:///core/theme.ts',
    'file:///other/use.ts',
  ])
  session.notify(UPSERT_WORKSPACE_FILES, { files: [dependency] })
  const separate = await snapshot(await load([dependency]))
  expect(separate).toEqual({
    definition: 'file://' + dependency.path,
    edits: ['file:///core/theme.ts', 'file:///other/use.ts'],
  })
  expect(await snapshot(session)).toEqual(separate)
  session.notify(DELETE_WORKSPACE_FILES, { paths: [dependency.path] })
  expect(await snapshot(session)).toEqual(shared)
})
