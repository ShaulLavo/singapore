import { afterEach, expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { Editor } from '@singapore-editor/dom'
import { createEditorTextBuffer, createEditorBufferSession } from '@singapore-editor/core'
import type { LspWorkerLike } from '@singapore-editor/lsp/worker'
import type { LanguageServerConnectionContext } from '@singapore-editor/lsp/editor'
import {
  createTypeScriptLspPlugin,
  typescriptLsp,
  TypeScriptVersion,
  type TypeScriptLspPluginOptions,
} from '../src'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose()
})

function fixture(fileName = 'main.ts', useDocumentMetadata = false) {
  const uri = `file:///${fileName}`
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:600px;height:200px'
  document.body.append(host)
  const state: {
    context: LanguageServerConnectionContext | null
    terminated: number
    sent: Record<string, unknown>[]
    errors: unknown[]
    ready: number
  } = { context: null, terminated: 0, sent: [], errors: [], ready: 0 }
  const plugin = createTypeScriptLspPlugin({
    version: TypeScriptVersion.Six,
    diagnosticDelayMs: 0,
    uri: useDocumentMetadata ? undefined : uri,
    documentSync: {
      shouldSyncUri: () => true,
      shouldSyncLanguageId: () => true,
      languageIdForDocument: () => (fileName.endsWith('.tsx') ? 'typescriptreact' : 'typescript'),
    },
    onConnectionCreated(context) {
      state.context = context
    },
    onStatusChange(status) {
      if (status === 'ready') state.ready++
    },
    onError(error) {
      state.errors.push(error)
    },
    workerFactory: () => {
      const worker = new Worker(new URL('../src/typescriptLsp.worker.ts', import.meta.url), {
        type: 'module',
      })
      const handle: LspWorkerLike = {
        postMessage(message) {
          if (isRecord(message)) state.sent.push(message)
          worker.postMessage(message)
        },
        addEventListener: (type, handler) => worker.addEventListener(type, handler),
        removeEventListener: (type, handler) => worker.removeEventListener(type, handler),
        terminate: () => {
          state.terminated++
          worker.terminate()
        },
      }
      return handle
    },
  })
  const editor = new Editor(host)
  editor.add(plugin)
  cleanup.push(() => {
    editor.dispose()
    host.remove()
  })
  const context = () => {
    if (!state.context) expect.unreachable('Real connection required')
    return state.context
  }
  const symbols = () =>
    context().client.request<readonly { name: string }[]>('textDocument/documentSymbol', {
      textDocument: { uri },
    })
  return { host, editor, state, context, symbols, plugin, uri }
}

test('a TypeScript plugin reports a real error and survives equivalent option updates', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:480px;height:180px'
  document.body.append(host)
  let connections = 0
  const clients: LanguageServerConnectionContext['client'][] = []
  const disconnected: string[] = []
  let errors: number | undefined
  let codes: readonly (number | string | undefined)[] = []
  const options: TypeScriptLspPluginOptions = {
    version: TypeScriptVersion.Six,
    uri: 'file:///src/main.ts',
    diagnosticDelayMs: 0,
    onConnectionCreated(context) {
      connections++
      clients.push(context.client)
      return { dispose: () => disconnected.push('original') }
    },
    onDiagnostics(summary) {
      if (summary.freshness !== 'current') return
      errors = summary.counts.error
      codes = summary.diagnostics.map((diagnostic) => diagnostic.code)
    },
  }
  const request = (
    strict = true,
    overrides: Pick<TypeScriptLspPluginOptions, 'onConnectionCreated' | 'onDiagnostics'> = {},
  ) =>
    typescriptLsp({
      ...options,
      compilerOptions: { strict, paths: { '@lib/*': ['src/lib/*'] } },
      clientInfo: { name: 'editor' },
      canonicalPaths: { '/src/main.ts': '/src/main.ts' },
      ...overrides,
    })
  const service = request()
  expect(connections).toBe(0)
  const editor = new Editor(host, { plugins: [service] })
  cleanup.push(() => {
    editor.dispose()
    host.remove()
  })
  editor.setText('const answer: number = "42"', { languageId: 'typescript' })
  await expect.poll(() => codes).toContain(2322)
  expect(errors).toBe(1)
  editor.update({ plugins: [request()] })
  editor.update({ plugins: [request(), request()] })
  expect(editor.inspect().diagnostics).not.toContainEqual(
    expect.objectContaining({ code: 'PLUGIN_CONFLICT' }),
  )
  let nextErrors: number | undefined
  editor.update({
    plugins: [
      request(true, {
        onConnectionCreated(context) {
          clients.push(context.client)
          return { dispose: () => disconnected.push('replacement') }
        },
        onDiagnostics(summary) {
          if (summary.freshness === 'current') nextErrors = summary.counts.error
        },
      }),
    ],
  })
  editor.replaceText('const answer: number = 42')
  await expect.poll(() => nextErrors).toBe(0)
  expect(errors).toBe(1)
  expect(connections).toBe(1)
  expect(clients).toHaveLength(2)
  expect(clients[1]).toBe(clients[0])
  expect(disconnected).toEqual(['original'])
  expect(editor.getState().documentId).toBeNull()
  editor.update({ plugins: [request(false)] })
  await expect.poll(() => connections).toBe(2)
  expect(clients[2]).not.toBe(clients[0])
  expect(disconnected).toEqual(['original', 'replacement'])
  editor.update({ plugins: [] })
  expect(disconnected).toEqual(['original', 'replacement', 'original'])
})

test('a document URI overrides the fallback and changing the language reparses the same text', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:480px;height:180px'
  document.body.append(host)
  const fallback = 'file:///main.ts'
  const uri = 'file:///view.ts'
  let connection: LanguageServerConnectionContext | undefined
  const editor = new Editor(host, {
    plugins: [
      typescriptLsp({
        uri: fallback,
        version: TypeScriptVersion.Six,
        compilerOptions: { jsx: 1 },
        onConnectionCreated: (context) => {
          connection = context
        },
      }),
    ],
  })
  cleanup.push(() => {
    editor.dispose()
    host.remove()
  })
  editor.setText('let x = 1', { languageId: 'typescript' })
  const active = (path: string) => connection?.workspace.getDocument(path)?.languageId
  await expect.poll(() => active(fallback)).toBe('typescript')
  const text =
    'declare namespace JSX { interface IntrinsicElements { card: { name: string } } }\nconst view = <card name="a" />'
  editor.setText(text, { documentUri: uri, languageId: 'typescript' })
  await expect.poll(() => active(uri)).toBe('typescript')
  expect(active(fallback)).toBeUndefined()
  const diagnostics = async () => {
    const result = await connection!.client.request<{ items: readonly { code: number }[] }>(
      'textDocument/diagnostic',
      { textDocument: { uri } },
    )
    return result?.items.map(({ code }) => code)
  }
  expect(await diagnostics()).toContain(1005)
  editor.setLanguage('tsx')
  await expect.poll(() => active(uri)).toBe('typescriptreact')
  expect(await diagnostics()).toEqual([])
  editor.setLanguage('typescript')
  await expect.poll(() => active(uri)).toBe('typescript')
  expect(await diagnostics()).toContain(1005)
  expect(editor.getText()).toBe(text)
})

test('plain TSX resolves the declarations supplied by the plugin host', async () => {
  const { editor, state, context, plugin, uri } = fixture('main.tsx')
  plugin.setWorkspaceFiles([
    {
      path: '/jsx.d.ts',
      text: 'declare namespace JSX { interface IntrinsicElements { card: { name: string } } }',
    },
  ])
  editor.setText('export const view = <card name={1} />', { languageId: 'typescriptreact' })
  await expect.poll(() => state.ready).toBe(1)
  const result = await context().client.request<{ items: readonly { code: number }[] }>(
    'textDocument/diagnostic',
    { textDocument: { uri } },
  )
  expect(result?.items.map((item) => item.code)).toEqual([2322])
  const definitions = await context().client.request<readonly { targetUri: string }[]>(
    'textDocument/definition',
    { textDocument: { uri }, position: { line: 0, character: 22 } },
  )
  expect(definitions).toEqual([expect.objectContaining({ targetUri: 'file:///jsx.d.ts' })])
  expect(state.errors).toEqual([])
})

test('plain Editor setText reaches the real TypeScript worker and replacement retires source', async () => {
  const { editor, host, state, context, symbols } = fixture()
  editor.setText('export const first = 1', { languageId: 'typescript' })
  await expect
    .poll(() => ({ ready: state.ready, errors: state.errors }))
    .toEqual({ ready: 1, errors: [] })
  expect((await symbols()).map((symbol) => symbol.name)).toContain('first')
  const initial = context().workspace.getDocument('file:///main.ts')!
  expect(initial.textSnapshot.readRange(0, initial.textSnapshot.length)).toBe(
    editor.materializeFullText(),
  )
  await expect
    .poll(() => host.querySelector('[data-editor-virtual-row="0"]')?.textContent)
    .toContain('first')
  await page.screenshot({ element: host, path: '../.vitest/evidence/typescript-plain-initial.png' })
  editor.setText('export const second = 2', { languageId: 'typescript' })
  expect((await symbols()).map((symbol) => symbol.name)).toContain('second')
  await expect
    .poll(() => host.querySelector('[data-editor-virtual-row="0"]')?.textContent)
    .toContain('second')
  await page.screenshot({
    element: host,
    path: '../.vitest/evidence/typescript-plain-replaced.png',
  })
  expect(context().workspace.getDocument('file:///main.ts')?.sourceSegment).not.toBe(
    initial.sourceSegment,
  )
  editor.clear()
  await expect.poll(() => context().workspace.getDocument('file:///main.ts')).toBeNull()
  await expect
    .poll(() => host.querySelector('[data-editor-virtual-row="0"]')?.textContent ?? '')
    .toBe('')
  await page.screenshot({ element: host, path: '../.vitest/evidence/typescript-clear.png' })
  editor.dispose()
  expect(state.terminated).toBe(1)
  expect(state.errors).toEqual([])
})

test('shared buffer edits, undo and save synchronize once before real worker queries', async () => {
  const { editor, state, context, symbols, uri } = fixture('main.ts', true)
  const buffer = createEditorTextBuffer('export const alpha = 1')
  const session = createEditorBufferSession(buffer)
  editor.attachSession(session, {
    documentId: 'workspace:opaque-id',
    documentUri: uri,
    languageId: 'typescript',
  })
  await expect
    .poll(() => ({ ready: state.ready, errors: state.errors }))
    .toEqual({ ready: 1, errors: [] })
  expect((await symbols()).map((symbol) => symbol.name)).toContain('alpha')
  session.applyEdits([{ from: 13, to: 18, text: 'omega' }])
  expect((await symbols()).map((symbol) => symbol.name)).toContain('omega')
  const change = state.sent.filter((frame) => frame.method === 'textDocument/didChange')
  expect(change).toHaveLength(1)
  expect(context().workspace.getDocument('file:///main.ts')?.version).toBe(1)
  buffer.undo()
  expect((await symbols()).map((symbol) => symbol.name)).toContain('alpha')
  await context().workspace.saveDocument('file:///main.ts')
  editor.dispose()
  const count = state.sent.length
  session.applyText('!')
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  expect(state.sent).toHaveLength(count)
  expect(state.terminated).toBe(1)
  expect(state.errors).toEqual([])
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
