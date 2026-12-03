import type { ComponentPropsWithoutRef } from 'react'
import type { EditorBindingComponentDocumentProps } from '@singapore-editor/dom/internals'
import type { ReactEditorOptions } from './index'

type HostProps = Pick<ComponentPropsWithoutRef<'div'>, 'id' | 'className' | 'style'>

type TextChange = NonNullable<ReactEditorOptions['onTextChange']>

type DocumentProps = EditorBindingComponentDocumentProps<TextChange>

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
