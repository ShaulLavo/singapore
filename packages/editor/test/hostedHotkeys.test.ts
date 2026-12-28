import { createBrowserDispatcher, type BrowserDispatcher } from '@shaulavo/hotkeys'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Editor } from '../src/editor/Editor'
import { baseEditorKeymap, markdownPack } from '../src/keymap/presets'
import { createPlugin } from '../src/createPlugin'
import { definePlugin } from '../src/definePlugin'
import { setHighlightRegistry } from '../src/public/testing'
import { createVisibleEditor } from './factories/visibleEditor'

const editors: Editor[] = []
const dispatchers: Pick<BrowserDispatcher, 'dispose'>[] = []
beforeEach(() => {
  vi.stubGlobal('Highlight', class extends Set<Range> {})
  setHighlightRegistry(new Map())
})
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  for (const dispatcher of dispatchers.splice(0)) dispatcher.dispose()
  document.body.replaceChildren()
  setHighlightRegistry(undefined)
  vi.unstubAllGlobals()
})
function create(options: ConstructorParameters<typeof Editor>[1] = {}) {
  const container = document.createElement('div')
  document.body.append(container)
  const editor = createVisibleEditor(container, options)
  editors.push(editor)
  editor.setText('alpha beta', { languageId: 'markdown' })
  editor.setSelection(0, 0)
  editor.focus()
  return editor
}
function press(editor: Editor, key: string, ctrlKey = false) {
  const event = new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true, cancelable: true })
  editor.getInputElement().dispatchEvent(event)
  return event
}
function boldPlugin(run: () => boolean) {
  return createPlugin({
    name: 'test.bold',
    view(scope) {
      scope.own(scope.view.registerKeymapContextKey('markdown', () => true))
      scope.handle('markdown.bold', run)
    },
  })
}

function commandPlugin(name: string, shortcut: string, run: () => boolean) {
  return definePlugin({
    name,
    setup(scope) {
      scope.command({ id: `${name}.run`, title: name, shortcut, run })
    },
  })()
}

test('hosted plugins expose commands without installing their default shortcuts', () => {
  const dispatcher = createBrowserDispatcher({
    root: document,
    keymap: [{ keys: 'Control+G', command: 'notes.stamp.run', context: 'Editor' }],
  })
  dispatchers.push(dispatcher)
  const keymap = vi.spyOn(dispatcher, 'setKeymap')
  const editor = create({ hotkeys: dispatcher.asHosted() })
  const run = vi.fn(() => true)
  const installed = editor.add(commandPlugin('notes.stamp', 'Control+J', run))
  expect(press(editor, 'j', true).defaultPrevented).toBe(false)
  expect(press(editor, 'g', true).defaultPrevented).toBe(true)
  editor.update({ readOnly: true })
  expect(press(editor, 'g', true).defaultPrevented).toBe(false)
  editor.update({ readOnly: false })
  installed.dispose()
  expect(press(editor, 'g', true).defaultPrevented).toBe(false)
  expect(keymap).not.toHaveBeenCalled()
  expect(run).toHaveBeenCalledOnce()
})

test('host bindings take precedence and a declined command falls through', () => {
  const run = vi.fn(() => true)
  const editor = create({ plugins: [commandPlugin('notes.comment', 'Control+J', run)] })
  const override = vi.fn(() => false)
  const custom = definePlugin({
    name: 'notes.custom',
    setup(scope) {
      scope.command({ id: 'notes.custom.run', title: 'Custom', run: override })
    },
  })
  const group = editor.add(custom())
  editor.update({ keymap: { bindings: [{ keys: 'Control+J', command: 'notes.custom.run' }] } })
  expect(press(editor, 'j', true).defaultPrevented).toBe(true)
  expect(override).toHaveBeenCalledOnce()
  expect(run).toHaveBeenCalledOnce()
  override.mockReturnValue(true)
  expect(press(editor, 'j', true).defaultPrevented).toBe(true)
  expect(override).toHaveBeenCalledTimes(2)
  expect(run).toHaveBeenCalledOnce()
  group.dispose()
  expect(press(editor, 'j', true).defaultPrevented).toBe(true)
  expect(run).toHaveBeenCalledTimes(2)
})

test('a plugin can withdraw a non-editing command without removing its view', () => {
  const handler = vi.fn(() => {})
  let remove: () => void = () => {}
  const info = definePlugin({
    name: 'notes.info',
    setup(scope) {
      const handle = scope.command({
        id: 'notes.info.open',
        title: 'Show information',
        mutates: false,
        shortcut: 'Control+J',
        run: handler,
      })
      remove = () => handle.dispose()
    },
  })
  const editor = create({ readOnly: true, plugins: [info()] })
  expect(press(editor, 'j', true).defaultPrevented).toBe(true)
  expect(handler).toHaveBeenCalledOnce()
  remove()
  remove()
  expect(editor.dispatchCommand('notes.info.open')).toBe(false)
  expect(editor.getCommandIds()).not.toContain('notes.info.open')
  expect(press(editor, 'j', true).defaultPrevented).toBe(false)
})

test('invalid command registrations leave no handler or declaration behind', () => {
  const failure = vi.fn()
  const run = vi.fn(() => true)
  const probe = definePlugin({
    name: 'notes.probe',
    setup(scope) {
      const id = 'notes.probe.action'
      const add = () => scope.command({ id, title: 'Probe', shortcut: 'Mdo+P', run: failure })
      const foreign = () => scope.command({ id: 'other.run', title: 'Foreign', run: failure })
      expect(add).toThrow(/Invalid shortcut/)
      expect(foreign).toThrow(/namespace/)
      scope.command({ id, title: 'Probe', shortcut: 'Control+J', run })
    },
  })
  const editor = create({ plugins: [probe()] })
  expect(editor.getContributedCommandDeclarations()).toHaveLength(1)
  expect(editor.dispatchCommand('other.run')).toBe(false)
  expect(press(editor, 'j', true).defaultPrevented).toBe(true)
  expect(run).toHaveBeenCalledOnce()
  expect(failure).not.toHaveBeenCalled()
})

test.each([false, true])(
  'conflicting plugin shortcuts recover in either order, reversed %s',
  (reverse) => {
    const report = vi.fn()
    const first = vi.fn(() => true)
    const second = vi.fn(() => true)
    const editor = create({ onDiagnostic: report, keymap: { packs: [] } })
    const a = commandPlugin('notes.stamp', 'Control+J', first)
    const b = commandPlugin('notes.date', 'Ctrl+j', second)
    const initial = editor.add(reverse ? b : a)
    const other = editor.add(reverse ? a : b)
    expect(press(editor, 'j', true).defaultPrevented).toBe(false)
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()
    expect(report).toHaveBeenCalledOnce()
    expect(editor.inspect().diagnostics).toMatchObject([
      {
        code: 'SHORTCUT_CONFLICT',
        shortcut: 'Control+J',
        commands: ['notes.date.run', 'notes.stamp.run'],
      },
    ])
    editor.update({
      keymap: { packs: [], bindings: [{ keys: 'Control+J', command: 'notes.stamp.run' }] },
    })
    expect(press(editor, 'j', true).defaultPrevented).toBe(true)
    expect(first).toHaveBeenCalledOnce()
    editor.update({ keymap: { packs: [] } })
    other.dispose()
    expect(editor.inspect().diagnostics).toEqual([])
    expect(press(editor, 'j', true).defaultPrevented).toBe(true)
    expect(first).toHaveBeenCalledTimes(reverse ? 1 : 2)
    expect(second).toHaveBeenCalledTimes(reverse ? 1 : 0)
    initial.dispose()
    expect(press(editor, 'j', true).defaultPrevented).toBe(false)
  },
)
test('Markdown shortcuts are opt-in on the simple text path and setKeymap updates them', () => {
  const bold = vi.fn(() => true)
  const editor = create({ plugins: [boldPlugin(bold)] })
  expect(press(editor, 'b', true).defaultPrevented).toBe(false)
  expect(bold).not.toHaveBeenCalled()
  editor.setKeymap({ packs: [markdownPack] })
  expect(press(editor, 'b', true).defaultPrevented).toBe(true)
  expect(bold).toHaveBeenCalledOnce()
})
test('hosted editor contributes live context and commands without installing bindings', () => {
  const dispatcher = createBrowserDispatcher<{ sidebar: void; selectAll: void }>({
    root: document,
    platform: 'linux',
    keymap: [
      { keys: 'Control+B', command: 'sidebar', context: 'Workspace', source: 'default' },
      {
        keys: 'Control+L',
        command: 'selectAll',
        context: 'Editor && extension == md',
        source: 'user',
      },
    ],
  })
  dispatchers.push(dispatcher)
  const sidebar = vi.fn(() => true)
  const parent = dispatcher.createNode({ context: 'Workspace', commands: { sidebar } })
  dispatcher.attachElement(parent, document.body)
  const keymap = vi.spyOn(dispatcher, 'setKeymap')
  const editor = create({
    hotkeys: dispatcher.asHosted(),
    hotkeysParent: parent,
    keymapContext: { extension: 'md' },
  })
  expect(keymap).not.toHaveBeenCalled()
  expect(editor.getHotkeysHost().node.parent).toBe(parent)
  expect(press(editor, 'b', true).defaultPrevented).toBe(true)
  expect(sidebar).toHaveBeenCalledOnce()
  expect(press(editor, 'l', true).defaultPrevented).toBe(true)
  expect(editor.getKeymapContext().hasSelection).toBe(true)
  editor.setKeymap({ packs: [markdownPack] })
  expect(keymap).not.toHaveBeenCalled()
  editor.dispose()
  expect(dispatcher.focused()).toBe(parent)
})
test('read-only refusal protects direct and hosted commands', () => {
  const bold = vi.fn(() => true)
  const dispatcher = createBrowserDispatcher({
    root: document,
    platform: 'linux',
    keymap: markdownPack.linux,
  })
  dispatchers.push(dispatcher)
  const editor = create({
    hotkeys: dispatcher,
    editability: 'readonly',
    plugins: [boldPlugin(bold)],
  })
  expect(editor.dispatchCommand('markdown.bold')).toBe(false)
  expect(press(editor, 'b', true).defaultPrevented).toBe(false)
  expect(bold).not.toHaveBeenCalled()
})
test('widget child nodes retain app shortcuts and leave field navigation local', () => {
  const bindings: NonNullable<Parameters<typeof createBrowserDispatcher>[0]>['keymap'] =
    baseEditorKeymap.linux
  const dispatcher = createBrowserDispatcher({
    root: document,
    platform: 'linux',
    keymap: bindings.concat([
      { keys: 'Control+B', command: 'sidebar', context: 'Workspace', source: 'default' },
    ]),
  })
  dispatchers.push(dispatcher)
  const sidebar = vi.fn(() => true)
  const parent = dispatcher.createNode({ context: 'Workspace', commands: { sidebar } })
  const editor = create({ hotkeys: dispatcher, hotkeysParent: parent })
  const widget = document.createElement('input')
  document.body.append(widget)
  const close = vi.fn(() => true)
  const registration = editor.registerKeymapNode({
    element: widget,
    context: 'EditorWidget FindWidget',
    commands: { closeFind: close },
  })
  widget.focus()
  const key = (key: string, ctrlKey = false) => {
    const event = new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true, cancelable: true })
    widget.dispatchEvent(event)
    return event
  }
  expect(key('ArrowLeft').defaultPrevented).toBe(false)
  expect(key('b', true).defaultPrevented).toBe(true)
  expect(sidebar).toHaveBeenCalledOnce()
  expect(key('Escape').defaultPrevented).toBe(true)
  expect(close).toHaveBeenCalledOnce()
  registration.dispose()
})

test('widget commands share the readonly mutation gate', () => {
  const editor = create({ editability: 'readonly' })
  const widget = document.createElement('input')
  document.body.append(widget)
  const accept = vi.fn(() => true)
  const cancel = vi.fn(() => true)
  const registration = editor.registerKeymapNode({
    element: widget,
    context: 'EditorWidget RenameWidget',
    commands: {
      'lsp.rename.accept': accept,
      'lsp.rename.cancel': cancel,
    },
  })
  widget.focus()
  widget.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
  )
  expect(accept).not.toHaveBeenCalled()
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  widget.dispatchEvent(escape)
  expect(cancel).toHaveBeenCalledOnce()
  expect(escape.defaultPrevented).toBe(true)
  registration.dispose()
})

test('same-element plugin nodes share commands and live contexts until their own disposal', () => {
  const bindings: NonNullable<Parameters<typeof createBrowserDispatcher>[0]>['keymap'] =
    baseEditorKeymap.linux
  const dispatcher = createBrowserDispatcher({
    root: document,
    platform: 'linux',
    keymap: bindings.concat([
      { keys: 'Control+B', command: 'probe', context: 'Barrier && HoverVisible' },
    ]),
  })
  dispatchers.push(dispatcher)
  const editor = create({ hotkeys: dispatcher })
  const input = editor.getInputElement()
  const notify = vi.fn(() => false)
  const probe = vi.fn(() => true)
  let hoverVisible = false
  const barrier = editor.registerKeymapNode({
    element: input,
    context: 'Barrier',
    commands: { undo: notify, probe },
  })
  const hover = editor.registerKeymapNode({
    element: input,
    context: () => ({ identifiers: hoverVisible ? ['HoverVisible'] : [] }),
    commands: { 'tooltip.hide': () => true },
  })
  const before = editor.materializeFullText()
  editor.dispatchCommand('insertNewlineAndIndent')
  expect(press(editor, 'z', true).defaultPrevented).toBe(true)
  expect(notify).toHaveBeenCalledOnce()
  expect(editor.materializeFullText()).toBe(before)
  expect(press(editor, 'b', true).defaultPrevented).toBe(false)
  hoverVisible = true
  expect(press(editor, 'b', true).defaultPrevented).toBe(true)
  expect(probe).toHaveBeenCalledOnce()

  barrier.dispose()
  barrier.dispose()
  expect(press(editor, 'b', true).defaultPrevented).toBe(false)
  press(editor, 'z', true)
  expect(notify).toHaveBeenCalledOnce()
  expect(dispatcher.contextStack().some((context) => context.identifiers.has('HoverVisible'))).toBe(
    true,
  )
  hover.dispose()
  expect(dispatcher.hasNode(editor.getHotkeysHost().node)).toBe(true)
  editor.dispatchCommand('insertNewlineAndIndent')
  expect(press(editor, 'z', true).defaultPrevented).toBe(true)
  expect(editor.materializeFullText()).toBe(before)
})
