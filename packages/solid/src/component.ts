import { mergeProps, splitProps, type JSX } from 'solid-js'
import type { EditorBindingComponentDocumentProps } from '@singapore-editor/dom/internals'
import type { SolidEditorDocument, SolidEditorOptions } from './index'

type HostProps = Pick<JSX.IntrinsicElements['div'], 'id' | 'class' | 'style'>

type TextChange = NonNullable<SolidEditorOptions['onTextChange']>

type DocumentProps = EditorBindingComponentDocumentProps<TextChange>

export type EditorProps = HostProps &
  Omit<
    SolidEditorOptions,
    'defaultText' | 'document' | 'documentMode' | 'languageId' | 'onChange' | 'onTextChange'
  > &
  DocumentProps

export function componentOptions(props: EditorProps): SolidEditorOptions {
  const [document, options] = splitProps(props, [
    'id',
    'class',
    'style',
    'document',
    'documentId',
    'documentMode',
    'languageId',
    'defaultValue',
    'value',
    'onChange',
    'onTextChange',
  ])
  return mergeProps(options, {
    get document(): SolidEditorDocument {
      const live = document.document
      if (live) return live

      const { documentId, documentMode, languageId, defaultValue, value } = document
      const metadata = { documentId, documentMode, languageId }
      return value === undefined
        ? { ...metadata, defaultText: defaultValue }
        : { ...metadata, text: value }
    },
    get onTextChange(): TextChange | undefined {
      return document.onChange ?? document.onTextChange
    },
  })
}
