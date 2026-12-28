import { createFoldingPlugin } from '../src/foldingPlugin'
import { definePlugin } from '../src/definePlugin'
import { afterEach, expect, test } from 'vitest'
import { commands } from 'vitest/browser'
import { detectPlatform } from '@shaulavo/hotkeys'
import { Editor } from '../src/editor/Editor'
import type { EditorKeymapOptions } from '../src/keymap/presets'
import { createEditorFindPlugin } from '../../find/src/plugin'
import '../src/style.css'
const nativeModifier = detectPlatform() === 'mac' ? 'Meta' : 'Control'

test('a plugin chord uses the platform modifier and releases both strokes', async () => {
  const editor = create({ packs: [] }, false, false, 'textarea')
  const stamp = definePlugin({
    name: 'notes.stamp',
    setup(scope) {
      scope.command({
        id: 'notes.stamp.insert',
        title: 'Insert stamp',
        shortcut: 'Mod+K Mod+Y',
        run: () => scope.insertText('!'),
      })
    },
  })
  const installed = editor.add(stamp())
  const chord = async () => {
    await commands.proofKeyPress(`${nativeModifier}+k`)
    await commands.proofKeyPress(`${nativeModifier}+y`)
  }
  await chord()
  expect(editor.getText()).toBe('!alpha beta')
  expect(editor.undo()).toBe(true)
  expect(editor.getText()).toBe('alpha beta')
  editor.setText('fresh')
  installed.dispose()
  await chord()
  expect(editor.getText()).toBe('fresh')
})

declare module 'vitest/browser' {
  interface BrowserCommands {
    proofKeyPress: (key: string) => Promise<void>
    proofKeyDown: (key: string) => Promise<void>
    proofKeyUp: (key: string) => Promise<void>
  }
}
const editors: Editor[] = []
const elements: HTMLElement[] = []
afterEach(async () => {
  for (const key of ['k', 'c', 'x', 'Control']) await commands.proofKeyUp(key)
  for (const editor of editors.splice(0)) editor.dispose()
  for (const element of elements.splice(0)) element.remove()
})
function create(
  keymap?: EditorKeymapOptions,
  readOnly = false,
  find = false,
  inputRoute?: 'textarea' | 'edit-context',
) {
  const container = document.createElement('div')
  container.style.cssText = 'width:600px;height:160px'
  document.body.append(container)
  elements.push(container)
  const editor = new Editor(container, {
    keymap,
    inputRoute,
    plugins: find ? [createEditorFindPlugin()] : [],
    editability: readOnly ? 'readonly' : 'editable',
  })
  editors.push(editor)
  editor.openDocument({ documentId: 'test.txt', text: 'alpha beta' })
  editor.setSelection(0, 0)
  editor.focus()
  return editor
}
const custom: EditorKeymapOptions = {
  packs: [],
  bindings: [{ keys: ['Control+K', 'Control+C'], command: 'selectAll' }],
}
async function press(key: string) {
  await commands.proofKeyPress(key)
}
test('ordinary options execute once with trusted input and no inserted strokes', async () => {
  const editor = create(custom)
  let executions = 0
  const dispatch = editor.dispatchCommand.bind(editor)
  editor.dispatchCommand = (command, context) => {
    executions += 1
    return dispatch(command, context)
  }
  let trusted = false
  editor.getInputElement().addEventListener(
    'keydown',
    (event) => {
      trusted = event.isTrusted
    },
    { once: true },
  )
  await press('Control+k')
  expect(executions).toBe(0)
  await press('Control+c')
  expect(trusted).toBe(true)
  expect(executions).toBe(1)
  expect(editor.getKeymapContext().hasSelection).toBe(true)
  expect(editor.materializeFullText()).toBe('alpha beta')
})
test('held prefix and completion stay owned while a mismatch resumes text input', async () => {
  const editor = create(custom)
  await commands.proofKeyDown('Control')
  await commands.proofKeyDown('k')
  await commands.proofKeyDown('k')
  await commands.proofKeyDown('c')
  editor.setSelection(0, 0)
  await commands.proofKeyDown('c')
  expect(editor.getKeymapContext().hasSelection).toBe(false)
  await commands.proofKeyUp('Control')
  await commands.proofKeyDown('k')
  await commands.proofKeyDown('c')
  expect(editor.materializeFullText()).toBe('alpha beta')
  await commands.proofKeyUp('k')
  await commands.proofKeyUp('c')
  await press('Control+k')
  await commands.proofKeyDown('x')
  await commands.proofKeyDown('x')
  expect(editor.materializeFullText()).toBe('xxalpha beta')
})
test('unbinding retains held ownership; replacement installs one matcher', async () => {
  const editor = create(custom)
  await commands.proofKeyDown('Control')
  await commands.proofKeyDown('k')
  editor.setKeymap({
    packs: [],
    bindings: [{ keys: 'Control+K Control+C', command: null, context: 'Editor' }],
  })
  await commands.proofKeyUp('Control')
  await commands.proofKeyDown('k')
  expect(editor.materializeFullText()).toBe('alpha beta')
  await commands.proofKeyUp('k')
  await press('x')
  expect(editor.materializeFullText()).toBe('xalpha beta')
  editor.setKeymap(custom)
  await press('Control+k')
  await press('Control+c')
  expect(editor.getKeymapContext().hasSelection).toBe(true)
})
test('focus changes and pointer cancellation cannot complete another editor sequence', async () => {
  const first = create(custom)
  const second = create(custom)
  first.focus()
  await press('Control+k')
  second.focus()
  await press('Control+c')
  expect(first.getKeymapContext().hasSelection).toBe(false)
  expect(second.getKeymapContext().hasSelection).toBe(false)
  first.focus()
  await press('Control+c')
  expect(first.getKeymapContext().hasSelection).toBe(false)
  await press('Control+k')
  first.getInputElement().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  await press('Control+c')
  expect(first.getKeymapContext().hasSelection).toBe(false)
})
test('binding replacement cancels pending and disposal removes listeners', async () => {
  const editor = create(custom)
  await press('Control+k')
  editor.setKeymap({
    packs: [],
    bindings: [{ keys: ['Control+K', 'Control+D'], command: 'selectAll' }],
  })
  await press('Control+c')
  expect(editor.getKeymapContext().hasSelection).toBe(false)
  await press('Control+k')
  await press('Control+d')
  expect(editor.getKeymapContext().hasSelection).toBe(true)
  editor.dispose()
  editors.splice(editors.indexOf(editor), 1)
  const input = document.createElement('input')
  elements.push(input)
  document.body.append(input)
  input.focus()
  await press('x')
  expect(input.value).toBe('x')
})
test('a bound prefix times out without releasing a held key into text', async () => {
  const editor = create({
    packs: [],
    bindings: [
      { keys: 'Control+K', command: 'cursorRight' },
      { keys: 'Control+K Control+C', command: 'selectAll' },
    ],
  })
  await commands.proofKeyDown('Control')
  await commands.proofKeyDown('k')
  await new Promise((resolve) => setTimeout(resolve, 1100))
  await commands.proofKeyUp('Control')
  await commands.proofKeyDown('k')
  await commands.proofKeyUp('k')
  await press('Control+c')
  expect(editor.getKeymapContext().hasSelection).toBe(false)
  expect(editor.materializeFullText()).toBe('alpha beta')
})
test('Tab moves real focus and read-only navigation survives', async () => {
  const editor = create()
  const next = document.createElement('button')
  next.textContent = 'Next'
  elements.push(next)
  document.body.append(next)
  editor.update({ tabMovesFocus: true })
  await press('Tab')
  expect(document.activeElement).toBe(next)
  const reader = create(undefined, true)
  await press('ArrowRight')
  await press('Backspace')
  expect(reader.materializeFullText()).toBe('alpha beta')
  expect(reader.getKeymapContext().writable).toBe(false)
})
test('the fold chord hides rows when folding is installed', async () => {
  const editor = create()
  editor.add(createFoldingPlugin())
  editor.setText('first\nsecond\nthird\nfourth')
  editor.setSelection(0, 18)
  expect(editor.dispatchCommand('editor.createFoldingRangeFromSelection')).toBe(true)
  editor.unfoldAll()
  const before = editor.getInputElement().parentElement?.textContent
  await press(`${nativeModifier}+k`)
  await press(`${nativeModifier}+0`)
  const after = editor.getInputElement().parentElement?.textContent
  expect(after).not.toBe(before)
  expect(after).not.toContain('second')
})
test('local find input handles trusted editing and Escape before idle editor shortcuts', async () => {
  const editor = create(undefined, false, true)
  await press(`${nativeModifier}+f`)
  expect(editor.getKeymapContext().findVisible).toBe(true)
  const input = document.activeElement
  expect(input).toBeInstanceOf(HTMLInputElement)
  await press('a')
  await press('b')
  await press('Backspace')
  expect((input as HTMLInputElement).value).toBe('a')
  expect(editor.materializeFullText()).toBe('alpha beta')
  await press('Escape')
  expect(editor.getKeymapContext().findVisible).toBe(false)
})
test('minimal base preserves trusted native cut and paste', async () => {
  const editor = create({ packs: [] })
  editor.setSelection(0, 5)
  await press(`${nativeModifier}+x`)
  await expect.poll(() => editor.materializeFullText()).toBe(' beta')
  await press(`${nativeModifier}+v`)
  await expect.poll(() => editor.materializeFullText()).toBe('alpha beta')
})

for (const route of ['textarea', 'edit-context'] as const) {
  test(`a printable prefix replays into the ${route} input`, async () => {
    const editor = create(
      { packs: [], bindings: [{ keys: 'g g', command: 'selectAll', context: 'Editor' }] },
      false,
      false,
      route,
    )
    await press('g')
    expect(editor.materializeFullText()).toBe('alpha beta')
    await press('x')
    expect(editor.materializeFullText()).toBe('gxalpha beta')
  })
}
