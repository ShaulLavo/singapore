import { afterEach, expect, it, vi } from 'vitest'
import type { TouchSelectionPhase } from '../src/editor/input/touchSelection'
import {
  TouchSelectionActions,
  type TouchInputCommandState,
} from '../src/editor/input/touchSelectionActions'

const owned: { dispose(): void }[] = []
afterEach(() => {
  for (const entry of owned) entry.dispose()
  owned.length = 0
  vi.restoreAllMocks()
})

function touchFixture(haptics = false) {
  const element = document.createElement('div')
  document.body.append(element)
  let headOffset = 11
  const state: { current: TouchInputCommandState } = {
    current: { editable: true, canUndo: false, canRedo: false },
  }
  const runInputCommand = vi.fn()
  const actions = new TouchSelectionActions(
    {
      element,
      selectionAnchor: () => ({ x: 100, y: 100, bottom: 120 }),
      selectionOffsets: () => ({ anchorOffset: 6, headOffset }),
      selectedText: () => 'bravo',
      inputCommandState: () => state.current,
      runInputCommand,
    },
    { haptics },
  )
  owned.push({ dispose: () => element.remove() }, actions)
  return {
    actions,
    runInputCommand,
    state,
    emit(phase: TouchSelectionPhase, head = 11) {
      headOffset = head
      actions.gesture(phase)
    },
  }
}

it('opens only after a settled gesture and disposes all owned chrome', () => {
  const fixture = touchFixture()
  fixture.emit('start')
  expect(document.querySelector('.editor-touch-menu')).toBeNull()
  expect(document.querySelector('style[data-editor-touch-menu]')).toBeNull()
  fixture.emit('end')
  expect(document.querySelector('.editor-touch-menu')).not.toBeNull()
  expect(document.querySelector('style[data-editor-touch-menu]')).not.toBeNull()
  fixture.emit('cancel')
  expect(document.querySelector('.editor-touch-menu')).toBeNull()
  fixture.actions.dispose()
  expect(document.querySelector('style[data-editor-touch-menu]')).toBeNull()
  fixture.emit('end')
  expect(document.querySelector('.editor-touch-menu')).toBeNull()
})

it('shows history actions from current command availability and uses the editor command', async () => {
  const fixture = touchFixture()
  fixture.emit('end')
  expect(document.querySelector('[data-action="undo"]')).toBeNull()
  expect(document.querySelector('[data-action="redo"]')).toBeNull()
  fixture.state.current = { editable: true, canUndo: true, canRedo: false }
  fixture.emit('end')
  document.querySelector<HTMLButtonElement>('[data-action="undo"]')!.click()
  expect(fixture.runInputCommand).toHaveBeenCalledWith('undo')
  await Promise.resolve()
  fixture.state.current = { editable: true, canUndo: false, canRedo: true }
  fixture.emit('end')
  expect(document.querySelector('[data-action="undo"]')).toBeNull()
  document.querySelector<HTMLButtonElement>('[data-action="redo"]')!.click()
  expect(fixture.runInputCommand).toHaveBeenLastCalledWith('redo')
  fixture.state.current = { editable: false, canUndo: true, canRedo: true }
  fixture.emit('end')
  expect(document.querySelector('[data-action="undo"]')).toBeNull()
  expect(document.querySelector('[data-action="redo"]')).toBeNull()
})

it('gives one supported tick per selection start, changed snap and menu appearance', () => {
  const vibrate = vi.fn(() => true)
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'vibrate')
  Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate })
  try {
    const fixture = touchFixture(true)
    fixture.emit('start')
    fixture.emit('update')
    fixture.emit('update', 19)
    fixture.emit('update', 19)
    fixture.emit('end', 19)
    expect(vibrate.mock.calls).toEqual([[8], [8], [8]])
    const silent = touchFixture()
    silent.emit('start')
    silent.emit('end')
    expect(vibrate).toHaveBeenCalledTimes(3)
  } finally {
    if (descriptor) Object.defineProperty(navigator, 'vibrate', descriptor)
    else Reflect.deleteProperty(navigator, 'vibrate')
  }
})
