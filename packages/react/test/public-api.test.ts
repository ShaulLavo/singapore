import { describe, expect, expectTypeOf, it } from 'vitest'
import type { DocumentSession, EditorTextBuffer, EditorViewSession } from '@singapore-editor/core'
import {
  Editor,
  useEditor,
  useEditorSelector,
  type EditorProps,
  type ReactEditorController,
} from '@singapore-editor/react'

describe('public API facade', () => {
  it('exports the React editor adapter from the package root', () => {
    const controller = null as ReactEditorController | null

    expect(Editor).toBeTypeOf('function')
    expect(useEditor).toBeTypeOf('function')
    expect(useEditorSelector).toBeTypeOf('function')
    expect(controller).toBeNull()
  })

  it('exports mutually exclusive component document props', () => {
    type OnChange = (text: string) => void
    type Session = { session: DocumentSession }
    type BufferView = { buffer: EditorTextBuffer; view: EditorViewSession }

    expectTypeOf(Editor).parameter(0).toEqualTypeOf<EditorProps>()
    expectTypeOf<{}>().toExtend<EditorProps>()
    expectTypeOf<{ defaultValue: string; onTextChange: OnChange }>().toExtend<EditorProps>()
    expectTypeOf<{ value: string; onChange: OnChange }>().toExtend<EditorProps>()
    expectTypeOf<{ document: Session; storeSync: 'none' }>().toExtend<EditorProps>()
    expectTypeOf<{ document: BufferView }>().toExtend<EditorProps>()
    expectTypeOf<{ value: string }>().not.toExtend<EditorProps>()
    expectTypeOf<{ onChange: OnChange }>().not.toExtend<EditorProps>()
    expectTypeOf<{
      defaultValue: string
      value: string
      onChange: OnChange
    }>().not.toExtend<EditorProps>()
    expectTypeOf<{
      document: Session
      value: string
      onChange: OnChange
    }>().not.toExtend<EditorProps>()
    expectTypeOf<{ document: Session; defaultValue: string }>().not.toExtend<EditorProps>()
    expectTypeOf<{ document: { buffer: EditorTextBuffer } }>().not.toExtend<EditorProps>()
  })
})
