import { afterEach, assert, beforeEach, expect, test } from 'vitest'
import {
  Editor,
  definePlugin,
  inlineReplacements,
  lineNumbers,
  textInput,
  type EditorDiagnostic,
  type EditorPlugin,
  type PluginInput,
} from '@singapore-editor/singapore'

let host: HTMLDivElement
let editor: Editor

beforeEach(() => {
  host = document.createElement('div')
  host.style.cssText = 'display:flex;width:480px;height:200px'
  document.body.append(host)
})

afterEach(() => {
  editor?.dispose()
  host.remove()
})

test('inline providers compose, update and leave the source and each other intact', () => {
  const first = inlineReplacements(
    () => [{ id: 'first', startIndex: 0, endIndex: 1, text: 'A', reveal: 'never' }],
    { trigger: 'edit' },
  )
  const second = definePlugin<{ label: string }>({
    name: 'test.second',
    setup(scope, options) {
      const registration = scope.inlineReplacements(
        () => [
          { id: 'second', startIndex: 2, endIndex: 3, text: options.get('label'), reveal: 'never' },
        ],
        { trigger: 'edit' },
      )
      options.watch('label', () => registration.invalidate())
    },
  })
  editor = new Editor(host, { defaultText: 'a b', plugins: [first] })
  const paint = () => host.querySelector('[data-editor-virtual-row="0"]')?.textContent
  const secondOwner = editor.add(second({ label: 'B' }))
  expect(paint()).toBe('A B')
  secondOwner.replace(second({ label: 'C' }))
  expect(paint()).toBe('A C')
  editor.update({ plugins: [] })
  expect(paint()).toBe('a C')
  secondOwner.dispose()
  expect(paint()).toBe('a b')
  expect(editor.getText()).toBe('a b')
  expect(editor.getState().canUndo).toBe(false)
})

test('a reusable plugin watches local options and cleans up once per view', () => {
  const events: string[] = []
  const counter = definePlugin<{ target: HTMLElement }>({
    name: 'test.counter',
    setup(scope, options) {
      events.push('start')
      const render = () => {
        options.get('target').textContent = String(scope.read(textInput).length)
      }
      scope.watch(textInput, render)
      options.watch('target', render)
      return () => events.push('stop')
    },
  })
  const first = document.createElement('output')
  const next = document.createElement('output')
  const otherHost = host.cloneNode() as HTMLElement
  host.after(otherHost)
  const request = counter({ target: first })
  editor = new Editor(host, { defaultText: 'a', plugins: [request] })
  const other = new Editor(otherHost, { defaultText: 'ab', plugins: [request] })
  try {
    expect(first.textContent).toBe('2')
    editor.update({ plugins: [counter({ target: first })] })
    editor.update({ plugins: [counter({ target: next })] })
    expect(next.textContent).toBe('1')
    editor.edit({ from: 0, to: 0, text: 'abc' })
    expect(next.textContent).toBe('4')
    expect(first.textContent).toBe('2')
    expect(events).toEqual(['start', 'start'])
    editor.update({ plugins: [] })
    other.edit({ from: 0, to: 0, text: 'z' })
    expect(first.textContent).toBe('3')
    expect(next.textContent).toBe('4')
    expect(events).toEqual(['start', 'start', 'stop'])
  } finally {
    other.dispose()
    otherHost.remove()
  }
  expect(events).toEqual(['start', 'start', 'stop', 'stop'])
})

test('configured requests compare all fields before changing options and only restart on declared keys', () => {
  const events: string[] = []
  const indicator = definePlugin<{ position: string; palette: { color: string }; worker: string }>({
    name: 'test.indicator',
    equals: { palette: (left, right) => left.color === right.color },
    restartOn: ['worker'],
    setup(scope, options) {
      events.push('start')
      options.watch('palette', (palette) =>
        events.push(options.get('position') + ' ' + palette.color),
      )
      scope.onDispose(() => events.push('stop'))
    },
  })
  const request = (color: string, position: string, worker = 'one') =>
    indicator({ palette: { color }, position, worker })
  editor = new Editor(host, { plugins: [request('red', 'left')] })
  editor.update({ plugins: [request('red', 'left')] })
  editor.update({ plugins: [request('blue', 'right')] })
  expect(events).toEqual(['start', 'left red', 'right blue'])
  editor.update({ plugins: [request('blue', 'right', 'two')] })
  expect(events).toEqual(['start', 'left red', 'right blue', 'stop', 'start', 'right blue'])
})

function gutterWidth() {
  return host.querySelector('.editor-virtualized-gutter')?.getBoundingClientRect().width ?? 0
}

test('inspection explains a setting change and individual plugin holds', () => {
  const article = definePlugin({
    name: 'test.article',
    setup(scope) {
      scope.requireReadOnly()
      scope.suspendWordWrap()
    },
  })
  editor = new Editor(host, { defaultText: 'text', fontSize: 16, wordWrap: true })
  const preview = editor.add(article())
  expect(editor.inspect('fontSize')).toEqual({
    requested: 16,
    effective: 16,
    source: 'constructor',
  })
  expect(editor.inspect('wordWrap')).toEqual({ requested: true, effective: false, holds: 1 })
  expect(editor.inspect('readOnly')).toEqual({ requested: false, effective: true, holds: 1 })
  editor.update({ fontSize: 14, readOnly: true, wordWrap: false })
  expect(editor.inspect('fontSize')).toEqual({ requested: 14, effective: 14, source: 'update' })
  preview.dispose()
  expect(editor.inspect('wordWrap')).toEqual({ requested: false, effective: false, holds: 0 })
  expect(editor.inspect('readOnly')).toEqual({ requested: true, effective: true, holds: 0 })
  editor.update({ fontSize: undefined })
  expect(editor.inspect('fontSize').source).toBe('stylesheet')
})

test.each(['first', 'last'])(
  'lineNumbers resolves configured and bare owners with the bare request %s',
  (order) => {
    const reports: EditorDiagnostic[] = []
    const bare = lineNumbers()
    const wide = lineNumbers({ minWidth: 80 })
    const plugins = order === 'first' ? [bare, wide] : [wide, bare]
    editor = new Editor(host, {
      defaultText: 'x',
      fontSize: 16,
      plugins,
      onDiagnostic: (report) => reports.push(report),
    })
    expect(gutterWidth()).toBe(80)
    const same = editor.add([lineNumbers({}), lineNumbers({ minWidth: 80 })])
    expect(host.querySelectorAll('.editor-virtualized-line-number')).toHaveLength(1)
    const conflict = editor.add(lineNumbers({ minWidth: 120 }))
    expect(host.querySelector('.editor-virtualized-line-number')).toBeNull()
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ code: 'PLUGIN_CONFLICT', plugin: 'line-gutter' })
    assert(reports[0]?.code === 'PLUGIN_CONFLICT')
    expect(reports[0].owners.length).toBeGreaterThanOrEqual(2)
    expect(editor.inspect().diagnostics).toEqual(reports)
    expect(editor.inspect().plugins).not.toContain('line-gutter')
    editor.update({ fontSize: 18, plugins })
    expect(reports).toHaveLength(1)
    conflict.dispose()
    expect(editor.inspect().diagnostics).toEqual([])
    expect(editor.inspect().plugins).toContain('line-gutter')
    expect(gutterWidth()).toBe(80)
    editor.update({ plugins: [bare] })
    expect(gutterWidth()).toBe(80)
    same.dispose()
    expect(gutterWidth()).toBeLessThan(80)
    expect(gutterWidth()).toBeGreaterThan(0)
    expect(editor.getText()).toBe('x')
  },
)

test('different plugin definitions with the same name cannot take over one another', () => {
  const events: string[] = []
  const define = (label: string) =>
    definePlugin({
      name: 'test.singleton',
      setup() {
        events.push(label)
        return () => events.push('stop ' + label)
      },
    })
  const a = define('a')
  const b = define('b')
  const reports: EditorDiagnostic[] = []
  editor = new Editor(host, { plugins: [a()], onDiagnostic: (report) => reports.push(report) })
  const group = editor.add(b())
  expect(events).toEqual(['a', 'stop a'])
  expect(reports.map((report) => report.code)).toEqual(['PLUGIN_CONFLICT'])
  group.replace([a(), a()])
  expect(events).toEqual(['a', 'stop a', 'a'])
  group.dispose()
  expect(events).toEqual(['a', 'stop a', 'a'])
})

test('malformed entries identify their nested location and preserve the working group', () => {
  editor = new Editor(host, { defaultText: 'x' })
  const tools = editor.add(lineNumbers())
  const recipe = { wordWrap: true, plugins: [lineNumbers()] }
  const group: readonly PluginInput[] = [false, [recipe as unknown as EditorPlugin]]
  expect(() => tools.replace(group)).toThrow(/plugins\[1\]\[0\]/)
  expect(gutterWidth()).toBeGreaterThan(0)
})
