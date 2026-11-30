import { describe, expect, expectTypeOf, it } from 'vitest'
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

  it('exports mutually exclusive component text props', () => {
    type OnChange = (text: string) => void

    expectTypeOf(Editor).parameter(0).toEqualTypeOf<EditorProps>()
    expectTypeOf<{}>().toExtend<EditorProps>()
    expectTypeOf<{ defaultValue: string; onTextChange: OnChange }>().toExtend<EditorProps>()
    expectTypeOf<{ value: string; onChange: OnChange }>().toExtend<EditorProps>()
    expectTypeOf<{ value: string }>().not.toExtend<EditorProps>()
    expectTypeOf<{ onChange: OnChange }>().not.toExtend<EditorProps>()
    expectTypeOf<{
      defaultValue: string
      value: string
      onChange: OnChange
    }>().not.toExtend<EditorProps>()
  })
})
