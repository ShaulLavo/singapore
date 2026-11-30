import { mergeProps, splitProps, type JSX } from 'solid-js'
import type {
  SolidEditorDocument,
  SolidEditorOptions,
  SolidEditorUncontrolledDocument,
} from './index'

type HostProps = Pick<JSX.IntrinsicElements['div'], 'id' | 'class' | 'style'>

type DocumentMetadata = Pick<
  SolidEditorUncontrolledDocument,
  'documentId' | 'documentMode' | 'languageId'
>

type TextChange = NonNullable<SolidEditorOptions['onTextChange']>

type DocumentProps = DocumentMetadata &
  (
    | {
        /** Initial text, read when the document opens. */
        readonly defaultValue?: string
        readonly value?: never
        readonly onChange?: never
        readonly onTextChange?: TextChange
      }
    | {
        readonly defaultValue?: never
        readonly value: string
        /** Receives the full proposed text after each edit. */
        readonly onChange: TextChange
        readonly onTextChange?: never
      }
  )

export type EditorProps = HostProps &
  Omit<
    SolidEditorOptions,
    'defaultText' | 'document' | 'documentMode' | 'onChange' | 'onTextChange'
  > &
  DocumentProps

export function componentOptions(props: EditorProps): SolidEditorOptions {
  const [document, options] = splitProps(props, [
    'id',
    'class',
    'style',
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
