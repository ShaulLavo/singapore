import { defineEditorFeature, type EditorFeature, type EditorKit } from '@singapore-editor/dom'
import {
  COMPOSER_CHROME_NAME,
  createComposerChrome,
  reconfigureComposerChrome,
  type ComposerChromeOptions,
} from './composerChrome'

export {
  defaultComposerSubmitPolicy,
  type ComposerEnterContext,
  type ComposerSubmitIntent,
  type ComposerSubmitPolicy,
} from './composerChrome'

export interface ComposerOptions extends ComposerChromeOptions {
  readonly autoGrow?: boolean
  readonly maxHeight?: number
  readonly markdown?: EditorFeature | false
  readonly trigger?: EditorFeature
}

export function composer(options: ComposerOptions = {}): EditorKit {
  const { autoGrow = true, maxHeight, markdown, trigger, ...chrome } = options
  const features = [
    defineEditorFeature({
      name: COMPOSER_CHROME_NAME,
      options: chrome,
      create: createComposerChrome,
      reconfigure: reconfigureComposerChrome,
    }),
  ]
  if (markdown) features.push(markdown)
  if (trigger) features.push(trigger)

  return {
    name: 'composer',
    defaults: {
      height: autoGrow ? 'content' : 'container',
      maxHeight,
      inputKind: 'prose',
      wordWrap: true,
      wordWrapBreak: 'word',
      languageId: markdown ? 'markdown' : undefined,
    },
    features,
  }
}
