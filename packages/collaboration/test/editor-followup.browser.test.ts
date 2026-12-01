import { afterEach, expect, test } from 'vitest'
import { commands } from 'vitest/browser'
import { Editor } from '@singapore-editor/dom'
import { createEditorBufferSession } from '@singapore-editor/core'
import { EditorRoom } from './editor-fixture'

let room: EditorRoom | undefined
let shared: Editor | undefined

afterEach(() => {
  shared?.dispose()
  shared = undefined
  room?.dispose()
  room = undefined
  document.body.replaceChildren()
})

test('an unbound view executes the shared buffer selective Undo and Redo', async () => {
  room = new EditorRoom(2, 'seed')
  const element = document.createElement('div')
  element.style.cssText = 'flex:1;min-width:0;height:100%;'
  room.host.append(element)
  shared = new Editor(element)
  shared.attachSession(createEditorBufferSession(room.editors[0]!.getBufferSession()!.buffer))
  expect(shared.getState().canUndo).toBe(false)
  expect(shared.getState().canRedo).toBe(false)
  shared.edit({ from: 4, to: 4, text: 'shared' })
  room.flush()
  room.editors[1]!.edit({ from: 10, to: 10, text: 'remote' })
  room.flush()
  expect(shared.getState().canUndo).toBe(true)
  shared.dispatchCommand('undo')
  room.flush()
  expect(shared.materializeFullText()).toBe('seedremote')
  expect(room.texts()).toEqual(['seedremote', 'seedremote'])
  expect(shared.getState().canUndo).toBe(false)
  expect(shared.getState().canRedo).toBe(true)
  expect(room.editors[0]!.getState().canRedo).toBe(true)
  shared.dispatchCommand('redo')
  room.flush()
  expect(shared.materializeFullText()).toBe('seedsharedremote')
  expect(room.texts()).toEqual(['seedsharedremote', 'seedsharedremote'])
  expect(shared.getState().canUndo).toBe(true)
  expect(shared.getState().canRedo).toBe(false)
  await commands.editorLook('shared-view-history')
})
