import type { ComponentPropsWithoutRef } from 'react'
import type {
  ReactEditorLiveDocument,
  ReactEditorOptions,
  ReactEditorUncontrolledDocument,
} from './index'

type HostProps = Pick<ComponentPropsWithoutRef<'div'>, 'id' | 'className' | 'style'>

type DocumentMetadata = Pick<
  ReactEditorUncontrolledDocument,
  'documentId' | 'documentMode' | 'languageId'
>

type LiveDocument = ReactEditorLiveDocument &
  (
    | {
        readonly session: NonNullable<ReactEditorLiveDocument['session']>
        readonly buffer?: never
        readonly view?: never
      }
    | {
        readonly session?: never
        readonly buffer: NonNullable<ReactEditorLiveDocument['buffer']>
        readonly view: NonNullable<ReactEditorLiveDocument['view']>
      }
  )

type TextChange = NonNullable<ReactEditorOptions['onTextChange']>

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

type ComponentOptions = Omit<
  ReactEditorOptions,
  'defaultText' | 'document' | 'documentMode' | 'languageId' | 'onChange' | 'onTextChange'
> &
  DocumentProps

export type EditorProps = HostProps & ComponentOptions

export function componentOptions(props: ComponentOptions): ReactEditorOptions {
  const {
    defaultValue,
    value,
    onChange,
    onTextChange,
    document,
    documentId,
    documentMode,
    languageId,
    ...options
  } = props
  const metadata = { documentId, documentMode, languageId }
  return {
    ...options,
    document:
      document ??
      (value === undefined
        ? { ...metadata, defaultText: defaultValue }
        : { ...metadata, text: value }),
    onTextChange: onChange ?? onTextChange,
  }
}
