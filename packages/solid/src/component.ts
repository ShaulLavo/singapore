import { mergeProps, splitProps, type JSX } from 'solid-js'
import type {
  SolidEditorDocument,
  SolidEditorLiveDocument,
  SolidEditorOptions,
  SolidEditorUncontrolledDocument,
} from './index'

type HostProps = Pick<JSX.IntrinsicElements['div'], 'id' | 'class' | 'style'>

type DocumentMetadata = Pick<
  SolidEditorUncontrolledDocument,
  'documentId' | 'documentMode' | 'languageId'
>

type TextChange = NonNullable<SolidEditorOptions['onTextChange']>

type LiveDocument = SolidEditorLiveDocument &
  (
    | {
        readonly session: NonNullable<SolidEditorLiveDocument['session']>
        readonly buffer?: never
        readonly view?: never
      }
    | {
        readonly session?: never
        readonly buffer: NonNullable<SolidEditorLiveDocument['buffer']>
        readonly view: NonNullable<SolidEditorLiveDocument['view']>
      }
  )

type DocumentProps =
  | (DocumentMetadata & {
      /** Initial text, read when the document opens. */
      readonly defaultValue?: string
      readonly value?: never
      readonly onChange?: never
      readonly onTextChange?: TextChange
      readonly document?: never
    })
  | (DocumentMetadata & {
      readonly defaultValue?: never
      readonly value: string
      /** Receives the full proposed text after each edit. */
      readonly onChange: TextChange
      readonly onTextChange?: never
      readonly document?: never
    })
  | {
      readonly defaultValue?: never
      readonly value?: never
      readonly onChange?: never
      readonly onTextChange?: TextChange
      readonly document: LiveDocument
      readonly documentId?: never
      readonly documentMode?: never
      readonly languageId?: never
    }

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
