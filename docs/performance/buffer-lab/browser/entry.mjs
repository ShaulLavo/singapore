import { Editor } from '../../../../packages/editor/dist/index.js'
import { createEditorFindPlugin } from '../../../../packages/find/dist/index.js'

function enter(host, selector, value) {
  const element = host.querySelector(selector)
  if (!element) throw Error('Missing field ' + selector)
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

function action(editor, host, mode, edits) {
  if (mode !== 'find') return () => editor.edit(edits)
  editor.openFindReplace()
  enter(host, '.editor-find-input', 'value')
  enter(host, '.editor-find-input-standalone', 'item')
  return () => {
    if (!editor.replaceAll()) throw Error('Replacement was not accepted')
  }
}
function frame() {
  return new Promise((resolve) => requestAnimationFrame(resolve))
}
function assertState(editor, expected, step) {
  if (editor.materializeFullText() !== expected) throw Error('Wrong document at ' + step)
  for (const sel of editor.getSelections()) {
    if (sel.startOffset < 0 || sel.endOffset > expected.length)
      throw Error('Wrong selection at ' + step)
  }
}
async function measure(editor, host, name) {
  const [mode, size] = name.split('-')
  const n = Number(size)
  const row = 'const value = 1\n'
  let source = row.repeat(n)
  let expected = 'const item = 1\n'.repeat(n)
  editor.setText(source)
  if (mode === 'edited') {
    editor.edit({ from: 0, to: 1, text: 'C' })
    source = 'C' + source.slice(1)
    expected = 'C' + expected.slice(1)
  }
  const edits = Array.from({ length: n }, (_, i) => ({
    from: i * row.length + 6,
    to: i * row.length + 11,
    text: 'item',
  }))
  const act = action(editor, host, mode, edits)
  await frame()
  await frame()
  globalThis.metrics = { ms: 0, applied: 0, direct: 0, edits: 0 }
  const start = performance.now()
  act()
  const sync = performance.now() - start
  const { ms, applied, direct, edits: count } = globalThis.metrics
  globalThis.metrics = null
  await frame()
  await frame()
  const frames = performance.now() - start
  assertState(editor, expected, 'apply')
  editor.dispatchCommand('undo')
  assertState(editor, source, 'undo')
  editor.dispatchCommand('redo')
  assertState(editor, expected, 'redo')
  if (applied !== 1 || count !== n)
    throw Error('Unexpected batch ' + JSON.stringify({ applied, count, n }))
  return { name, sync, frames, buffer: ms, applied, direct, count }
}
globalThis.bench = async function (name) {
  const host = document.createElement('div')
  host.style.cssText = 'width:800px;height:320px'
  document.body.append(host)
  const editor = name.startsWith('find-')
    ? new Editor(host, { plugins: [createEditorFindPlugin({ cursorMoveOnType: false })] })
    : new Editor(host)
  try {
    return await measure(editor, host, name)
  } finally {
    editor.dispose()
    host.remove()
  }
}
