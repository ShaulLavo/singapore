import {
  Editor,
  type EditorPlugin,
  type EditorViewContributionContext,
} from '@singapore-editor/dom'
import type { LspClient } from '@singapore-editor/lsp'
import { expect, onTestFinished, test, vi } from 'vitest'
import { createTypeScriptLspPlugin, TypeScriptVersion } from '../src'

const source = [
  'import { value as amount } from "./helper"',
  'export interface Item { return: number; interface: number }',
  'export function measure(obj: Item): number {',
  '  return obj.return + obj.interface || measure(obj) + amount',
  '}',
].join('\n')
const uri = 'file:///main.ts'

const versions = [TypeScriptVersion.Six, TypeScriptVersion.Seven]

async function mount(version: TypeScriptVersion, text = source) {
  let view: EditorViewContributionContext | undefined
  const inspector: EditorPlugin = {
    name: 'test.pointer',
    activate: (plugin) =>
      plugin.registerViewContribution({
        createContribution: (context) => {
          view = context
          return null
        },
      }),
  }
  const host = document.body.appendChild(document.createElement('div'))
  host.style.cssText = 'width:720px;height:240px'
  const errors: unknown[] = []
  const opened: string[] = []
  let connected: LspClient | undefined
  let ready = false
  const plugin = createTypeScriptLspPlugin({
    uri,
    version,
    onConnectionCreated: ({ client }) => {
      connected = client
    },
    onDiagnostics: (report) => {
      if (report.freshness === 'current') ready = true
    },
    onOpenDefinition: (target) => {
      opened.push(target.uri)
      return true
    },
    onError: (error) => errors.push(error),
    onRequestError: (_, error) => errors.push(error),
  })
  plugin.setWorkspaceFiles([
    { path: '/helper.ts', text: 'export const value = 1' },
    {
      path: '/tsconfig.json',
      text: '{"compilerOptions":{"module":"esnext","moduleResolution":"bundler"}}',
    },
  ])
  const editor = new Editor(host, { plugins: [inspector, plugin] })
  onTestFinished(() => {
    editor.dispose()
    host.remove()
  })
  editor.setText(text, { languageId: 'typescript' })
  await expect.poll(() => ready).toBe(true)
  if (!view || !connected) throw new Error('Missing view or connection')
  const context = view
  const requests = vi.spyOn(connected, 'request')
  const dispatch = async (event: MouseEvent, hasTarget = true) => {
    requests.mockClear()
    context.scrollElement.dispatchEvent(event)
    const index = requests.mock.calls.findIndex(([method]) => method === 'textDocument/definition')
    expect(index).toBeGreaterThanOrEqual(0)
    const result = await requests.mock.results[index]!.value
    expect(result).toHaveLength(hasTarget ? 1 : 0)
    // Let the controller process the reply and await any follow-up occurrence query.
    await new Promise(requestAnimationFrame)
    await Promise.allSettled(requests.mock.results.map((response) => response.value))
    await new Promise(requestAnimationFrame)
    expect(errors).toEqual([])
  }
  const link = () => CSS.highlights.get(`${context.highlightPrefix}-typescript-lsp-definition-link`)
  return { context, dispatch, editor, link, opened }
}

function pointAt(view: EditorViewContributionContext, offset: number) {
  const rect = view.getRangeClientRect(offset, offset + 1)!
  const clientX = rect.left + rect.width / 4
  const clientY = rect.top + rect.height / 2
  expect(view.textOffsetFromPoint(clientX, clientY)).toBe(offset)
  return { clientX, clientY, ctrlKey: true, bubbles: true, cancelable: true }
}

test.each(versions)('modifier hover and click skip keywords in TypeScript %i', async (version) => {
  const { context, dispatch, editor, link, opened } = await mount(version)
  for (const word of ['export', 'interface', 'function', 'return obj']) {
    editor.setSelection(0)
    const selection = editor.getSelections()
    const point = pointAt(context, source.indexOf(word) + 2)
    const hasTarget = version !== TypeScriptVersion.Six || word !== 'interface'
    await dispatch(new PointerEvent('pointermove', point), hasTarget)
    expect.soft(context.scrollElement.style.cursor, word).not.toBe('pointer')
    expect.soft(link()?.size ?? 0, word).toBe(0)
    await dispatch(new MouseEvent('mousedown', point), hasTarget)
    expect.soft(editor.getSelections(), word).toEqual(selection)
  }
  expect(opened).toEqual([])
})

test.each(versions)(
  'TypeScript %i links keyword-shaped properties, recursive calls and imported aliases',
  async (version) => {
    const { context, dispatch, editor, link, opened } = await mount(version)
    for (const word of ['return', 'interface', 'obj', 'measure', 'amount']) {
      const point = pointAt(context, source.lastIndexOf(word) + 2)
      await dispatch(new PointerEvent('pointermove', point))
      expect(context.scrollElement.style.cursor, word).toBe('pointer')
      expect(Array.from(link() ?? [], String), word).toEqual([word])
      await dispatch(new MouseEvent('mousedown', point))
      if (word === 'amount') continue
      const start = source.indexOf(word, source.indexOf('Item {'))
      expect(editor.getSelections()[0], word).toMatchObject({
        startOffset: start,
        endOffset: start + word.length,
      })
    }
    expect(opened).toEqual(['file:///helper.ts'])
  },
)

const counter = [
  'class Counter {',
  '  return(n: number): number {',
  '    return n ? this["return"](n - 1) : 0',
  '  }',
  '  "bounce"(n: number): number { return n ? this.bounce(n - 1) : 0 }',
  "  tick(n: number): number { return n ? this['tick'](n - 1) : 0 }",
  '  next(n: number): number { return n ? this.next(n - 1) : 0 }',
  '}',
].join('\n')

test.each(versions)(
  'TypeScript %i separates a return statement from a recursive property',
  async (version) => {
    const { context, dispatch, editor, link } = await mount(version, counter)
    editor.setSelection(0)
    const statement = pointAt(context, counter.indexOf('return n') + 2)
    await dispatch(new PointerEvent('pointermove', statement))
    expect.soft(context.scrollElement.style.cursor).not.toBe('pointer')
    expect.soft(link()?.size ?? 0).toBe(0)
    await dispatch(new MouseEvent('mousedown', statement))
    expect.soft(editor.getSelections()[0]!.headOffset).toBe(0)

    const references = [
      ['"return"', 'return'],
      ['bounce', '"bounce"'],
      ["'tick'", 'tick'],
      ['next', 'next'],
    ] as const
    for (const [use, name] of references) {
      editor.setSelection(0)
      const access = pointAt(context, counter.lastIndexOf(use) + 2)
      await dispatch(new PointerEvent('pointermove', access))
      expect.soft(context.scrollElement.style.cursor, use).toBe('pointer')
      expect.soft(Array.from(link() ?? [], String), use).toEqual([use])
      await dispatch(new MouseEvent('mousedown', access))
      const start = counter.indexOf(name)
      expect.soft(editor.getSelections()[0], use).toMatchObject({
        startOffset: start,
        endOffset: start + name.length,
      })
    }
  },
)
