import { Editor } from '@singapore-editor/dom'
import { LspConnectionPool } from '@singapore-editor/lsp/editor'
import { expect, onTestFinished, test } from 'vitest'
import { createTypeScriptLspPlugin, TypeScriptLspWorkspace, TypeScriptVersion } from '../src'

test('the TypeScript 7 plugin refreshes an untouched caller and reseeds an idle worker', async () => {
  const pool = new LspConnectionPool({ idleGraceMs: 60_000 })
  const workspace = new TypeScriptLspWorkspace()
  const filename = '/value.ts'
  const valid = 'export const value = 1'
  const invalid = 'export const value = "wrong"'
  const caller = 'import {value} from "./value"; export const count: number = value'
  workspace.setWorkspaceFiles([
    { path: filename, text: valid },
    {
      path: '/tsconfig.json',
      text: '{"compilerOptions":{"strict":true,"module":"esnext","moduleResolution":"bundler"}}',
    },
  ])
  const clients = new Set()
  const editors = new Set<Editor>()
  const errors: unknown[] = []
  const connectionProvider = pool.provider('project')
  const mount = (path: string, text: string) => {
    const reports: number[][] = []
    const host = document.body.appendChild(document.createElement('div'))
    const editor = new Editor(host, {
      plugins: [
        createTypeScriptLspPlugin({
          uri: 'file://' + path,
          version: TypeScriptVersion.Seven,
          workspace,
          connectionProvider,
          onConnectionCreated: ({ client }) => {
            clients.add(client)
          },
          onDiagnostics: (report) => {
            if (report.freshness !== 'current') return
            reports.push(report.diagnostics.map((item) => Number(item.code)))
          },
          onError: (error) => errors.push(error),
          onRequestError: (_, error) => errors.push(error),
        }),
      ],
    })
    editors.add(editor)
    editor.setText(text, { languageId: 'typescript' })
    return { editor, reports }
  }
  onTestFinished(() => {
    for (const editor of editors) editor.dispose()
    pool.dispose()
    document.body.replaceChildren()
  })
  const input = mount(filename, valid)
  const main = mount('/main.ts', caller)
  await expect.poll(() => main.reports.at(-1)).toEqual([])
  input.editor.edit({ from: 0, to: valid.length, text: invalid })
  await expect.poll(() => main.reports.at(-1)).toEqual([2322])
  input.editor.dispose()
  await expect.poll(() => main.reports.at(-1)).toEqual([])
  main.editor.dispose()
  workspace.upsertWorkspaceFiles([{ path: filename, text: invalid }])
  const reopened = mount('/main.ts', caller)
  await expect.poll(() => reopened.reports[0]).toEqual([2322])
  expect(clients.size).toBe(1)
  expect(errors).toEqual([])
})
