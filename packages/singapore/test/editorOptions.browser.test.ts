import { Editor, lineNumbers, type EditorPlugin } from '@singapore-editor/singapore'
import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'
import { tsx } from '@singapore-editor/tree-sitter-languages/tsx'
import { find } from '@singapore-editor/find'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

let host: HTMLElement
let editor: Editor

beforeEach(() => {
  host = document.createElement('div')
  host.style.cssText = 'display:flex;width:260px;height:220px'
  document.body.append(host)
})

afterEach(() => {
  editor?.dispose()
  vi.unstubAllGlobals()
  host.remove()
})

const numbers = () => host.querySelectorAll('.editor-virtualized-line-number').length

test('wrapping, caret and history survive adding and removing the gutter and grammar', async () => {
  const source = 'const answer: number = 42\n' + '// Hello world '.repeat(12)
  editor = new Editor(host, { wordWrap: true })
  editor.setText(source)
  expect(editor.isWordWrapEnabled()).toBe(true)
  expect(editor.getState().syntaxStatus).toBe('plain')
  expect(numbers()).toBe(0)
  editor.edit({ from: 0, to: 0, text: 'export ' })
  editor.setSelection(7, 12)
  const session = editor.getBufferSession()
  editor.update({ plugins: [[lineNumbers(), false], null, typescript()] })
  await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
  expect(editor.getState().languageId).toBe('typescript')
  expect(editor.getState().initialHighlightStatus).toBe('painted')
  await expect.poll(numbers).toBeGreaterThan(2)
  editor.update({ fontSize: 16 })
  expect(editor.getState().syntaxStatus).toBe('ready')
  editor.update({ plugins: [] })
  await expect.poll(numbers).toBe(0)
  expect(editor.getState()).toMatchObject({ languageId: null, syntaxStatus: 'plain' })
  expect(editor.isWordWrapEnabled()).toBe(true)
  expect(editor.getBufferSession()).toBe(session)
  expect(editor.getSelections()).toMatchObject([{ anchorOffset: 7, headOffset: 12 }])
  expect(editor.undo()).toBe(true)
  expect(editor.getText()).toBe(source)
  expect(editor.undo()).toBe(false)
  expect(editor.redo()).toBe(true)
  expect(editor.redo()).toBe(false)
  expect(editor.getText()).toBe('export ' + source)
})

test('a patch keeps Find, resets a preference and wins over a keyboard toggle', () => {
  const options = {
    defaultText: 'hello',
    ariaLabel: 'Notes',
    readOnly: true,
    wordWrap: false,
    plugins: [find()],
  }
  editor = new Editor(host, options)
  expect(editor.getInputElement().getAttribute('aria-label')).toBe('Notes')
  editor.edit({ from: 0, to: 0, text: '!' })
  expect(editor.getText()).toBe('hello')
  editor.update({ readOnly: false, wordWrap: true })
  expect(editor.get(find)?.open()).toBe(true)
  editor.get(find)?.close()
  expect(editor.isWordWrapEnabled()).toBe(true)
  editor.update({ wordWrap: undefined })
  expect(editor.isWordWrapEnabled()).toBe(false)
  editor.dispatchCommand('editor.action.toggleWordWrap')
  expect(editor.isWordWrapEnabled()).toBe(true)
  editor.update({ wordWrap: false })
  expect(editor.isWordWrapEnabled()).toBe(false)
  editor.edit({ from: 0, to: 0, text: '!' })
  expect(editor.getText()).toBe('!hello')
})

test('a patch updates either part of content sizing without dropping the other', () => {
  editor = new Editor(host, { defaultText: 'text', height: 'content', maxHeight: 240 })
  const view = host.querySelector<HTMLElement>('.editor-virtualized')!
  const sizing = () => [view.dataset.editorHeight, view.style.getPropertyValue('--editor-height')]
  expect(sizing()).toEqual(['content', '240px'])
  editor.update({ maxHeight: 160 })
  expect(sizing()).toEqual(['content', '160px'])
  editor.update({ fontSize: 16 })
  expect(sizing()).toEqual(['content', '160px'])
  editor.update({ height: 'container' })
  expect(sizing()).toEqual(['container', ''])
  editor.update({ height: 'content' })
  expect(sizing()).toEqual(['content', '160px'])
  editor.update({ maxHeight: undefined })
  expect(sizing()).toEqual(['content', ''])
  editor.update({ height: undefined })
  expect(sizing()).toEqual(['container', ''])
})

test('clearing a gutter inset restores the flush lane on the same view', () => {
  editor = new Editor(host, {
    plugins: [lineNumbers()],
    defaultText: 'one',
    gutterLeadingInset: 12,
  })
  const view = host.querySelector<HTMLElement>('.editor-virtualized')!
  expect(view.style.getPropertyValue('--editor-gutter-inset')).toBe('12px')
  editor.update({ gutterLeadingInset: undefined })
  expect(view.style.getPropertyValue('--editor-gutter-inset')).toBe('')
  expect(numbers()).toBe(1)
})

test('a read-only request survives conflicting legacy options and still allows later edits', () => {
  editor = new Editor(host, { defaultText: 'first', readOnly: true, editability: 'editable' })
  expect(editor.getState().editability).toBe('readonly')
  editor.update({ readOnly: false })
  editor.edit({ from: 0, to: 0, text: '!' })
  editor.update({ readOnly: true })
  expect(editor.undo()).toBe(false)
  expect(editor.getText()).toBe('!first')
  editor.update({ readOnly: undefined })
  expect(editor.undo()).toBe(true)
  expect(editor.getText()).toBe('first')
})

test('a single grammar colors unnamed text, ambiguity and explicit plain text stay plain', async () => {
  const ts = typescript()
  const jsx = tsx()
  editor = new Editor(host, { plugins: [ts, jsx] })
  editor.setText('let n = 1')
  expect(editor.getState().languageId).toBeNull()
  editor.update({ plugins: [ts] })
  await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
  editor.setText('let n = 2', { languageId: null })
  expect(editor.getState().languageId).toBeNull()
  editor.update({ plugins: [jsx, ts] })
  editor.setText('let n = 3', { filename: 'demo.ts' })
  expect(editor.getState().languageId).toBe('typescript')
  editor.setLanguage('tsx')
  expect(editor.getState().languageId).toBe('tsx')
  editor.setLanguage(undefined)
  expect(editor.getState().languageId).toBe('typescript')
  editor.openDocument({ documentId: '/src/App.tsx', text: 'const el = <div />' })
  expect(editor.getState().languageId).toBe('tsx')
  editor.setText('unnamed')
  expect(editor.getState().languageId).toBeNull()
})

test('replacing the app list preserves a separately added owner', () => {
  const events: string[] = []
  const plugin: EditorPlugin = {
    activate() {
      events.push('start')
      return { dispose: () => events.push('stop') }
    },
  }
  editor = new Editor(host, { defaultText: 'hello', plugins: [[plugin], plugin] })
  const group = editor.add(plugin)
  editor.update({ wordWrap: true })
  editor.update({ plugins: [] })
  expect(events).toEqual(['start'])
  group.dispose()
  expect(events).toEqual(['start', 'stop'])
})

test('independent owners can replace groups without losing shared plugins', () => {
  editor = new Editor(host, { defaultText: 'hello' })
  const gutter = lineNumbers()
  const first = editor.add([gutter, typescript()])
  const second = editor.add(lineNumbers())
  expect(editor.getState().languageId).toBe('typescript')
  first.replace([tsx(), gutter])
  expect(editor.getState().languageId).toBe('tsx')
  expect(numbers()).toBe(1)
  editor.update({ plugins: [] })
  first.dispose()
  first.replace(typescript())
  expect(editor.getState().languageId).toBeNull()
  expect(numbers()).toBe(1)
  second.dispose()
  expect(numbers()).toBe(0)
})

test('a group queues replacements from setup and cannot reopen during cleanup', () => {
  editor = new Editor(host)
  const events: string[] = []
  const group = editor.add([])
  const second: EditorPlugin = {
    activate() {
      events.push('second')
      return {
        dispose() {
          events.push('stop second')
          group.replace(lineNumbers())
        },
      }
    },
  }
  group.replace({
    activate() {
      events.push('first')
      group.replace(second)
      return { dispose: () => events.push('stop first') }
    },
  })
  expect(events).toEqual(['first', 'stop first', 'second'])
  group.dispose()
  group.dispose()
  editor.setText('ready')
  expect(events).toEqual(['first', 'stop first', 'second', 'stop second'])
  expect(numbers()).toBe(0)
})

test('disposing the editor releases a shared group only once and closes its handle', () => {
  let active = 0
  const plugin = {
    activate() {
      active++
      return {
        dispose() {
          active--
        },
      }
    },
  }
  editor = new Editor(host, { plugins: [plugin] })
  const group = editor.add([plugin, plugin])
  expect(active).toBe(1)
  editor.dispose()
  group.replace(plugin)
  group.dispose()
  expect(active).toBe(0)
})

test('equivalent configured grammar requests keep the active parser through rerenders', async () => {
  const NativeWorker = Worker
  const workers: Worker[] = []
  vi.stubGlobal(
    'Worker',
    class extends NativeWorker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args)
        workers.push(this)
      }
    },
  )
  const grammar = () => typescript({ name: 'example.typescript' })
  editor = new Editor(host, { defaultText: 'const x = 1', plugins: [grammar()] })
  await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
  const initial = workers.length
  expect(initial).toBeGreaterThan(0)
  editor.update({ plugins: [grammar()] })
  await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
  expect(workers).toHaveLength(initial)
  const owner = editor.add(grammar())
  expect(editor.inspect().plugins.filter((name) => name === 'example.typescript')).toHaveLength(1)
  editor.update({ plugins: [] })
  expect(workers).toHaveLength(initial)
  owner.dispose()
  expect(editor.getState().languageId).toBeNull()
})

test('default text starts syntax without a subsequent edit and keeps it on rerender', async () => {
  editor = new Editor(host, { defaultText: 'const x = 1', plugins: [typescript(), lineNumbers()] })
  await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
  expect(editor.getState().initialHighlightStatus).toBe('painted')
  const cell = host.querySelector('.editor-virtualized-line-number')
  expect(cell).not.toBeNull()
  editor.update({ plugins: [typescript(), lineNumbers()] })
  expect(host.querySelector('.editor-virtualized-line-number')).toBe(cell)
  expect(editor.getState().syntaxStatus).toBe('ready')
})

test('several views can share a grammar definition and paint their initial text independently', async () => {
  const grammar = typescript()
  const views: Editor[] = []
  try {
    for (let index = 0; index < 4; index++) {
      const container = document.createElement('div')
      container.style.cssText = 'width:60px;height:200px'
      host.append(container)
      views.push(
        new Editor(container, {
          plugins: [grammar],
          defaultText: 'const x = ' + index,
          languageId: 'typescript',
        }),
      )
    }
    views.shift()?.dispose()
    await expect
      .poll(() => views.map((view) => view.getState().syntaxStatus))
      .toEqual(['ready', 'ready', 'ready'])
    expect(views.map((view) => view.getText())).toEqual([
      'const x = 1',
      'const x = 2',
      'const x = 3',
    ])
  } finally {
    for (const view of views) view.dispose()
  }
})

test('the constructor accepts the same plugins as a patch and remembers an explicit language', async () => {
  editor = new Editor(host, { plugins: [lineNumbers(), typescript()], wordWrap: true })
  editor.setText('const answer = 42')
  await expect.poll(() => editor.getState().syntaxStatus).toBe('ready')
  expect(numbers()).toBe(1)
  editor.setLanguage('typescript')
  editor.update({ plugins: [] })
  expect(editor.getState()).toMatchObject({ languageId: 'typescript', syntaxStatus: 'plain' })
  expect(editor.isWordWrapEnabled()).toBe(true)
})

test('a malformed nested group fails before it can change a setting or remove Find', () => {
  editor = new Editor(host, { defaultText: 'text', plugins: [find()] })
  const cycle: unknown[] = []
  cycle.push(cycle)
  expect(() => editor.update({ wordWrap: true, plugins: cycle as EditorPlugin[] })).toThrow(
    /Circular/,
  )
  expect(editor.isWordWrapEnabled()).toBe(false)
  expect(editor.get(find)?.open()).toBe(true)
})
