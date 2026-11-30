import { describe, expect, expectTypeOf, it } from 'vitest'
import type { DocumentSession, EditorTextBuffer, EditorViewSession } from '@singapore-editor/core'
import {
  Editor,
  createEditor,
  type EditorProps,
  type SolidEditorController,
} from '@singapore-editor/solid'

describe('public API facade', () => {
  it('exports the Solid editor primitive from the package root', () => {
    const controller = null as SolidEditorController | null

    expect(Editor).toBeTypeOf('function')
    expect(createEditor).toBeTypeOf('function')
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
    expectTypeOf<{ document: Session }>().toExtend<EditorProps>()
    expectTypeOf<{ document: BufferView }>().toExtend<EditorProps>()
    expectTypeOf<{ value: string }>().not.toExtend<EditorProps>()
    expectTypeOf<{ onChange: OnChange }>().not.toExtend<EditorProps>()
    expectTypeOf<{
      defaultValue: string
      value: string
      onChange: OnChange
    }>().not.toExtend<EditorProps>()
    expectTypeOf<{ document: Session; defaultValue: string }>().not.toExtend<EditorProps>()
    expectTypeOf<{
      document: Session
      value: string
      onChange: OnChange
    }>().not.toExtend<EditorProps>()
    expectTypeOf<{ document: Session & BufferView }>().not.toExtend<EditorProps>()
    expectTypeOf<{ document: { buffer: EditorTextBuffer } }>().not.toExtend<EditorProps>()
  })
})
