import type { EditorPlugin } from '@singapore-editor/dom'
import { createPluginFactory } from '@singapore-editor/dom/internals'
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
  type ComposerSubmitContext,
} from './composerChrome'

export interface ComposerOptions extends ComposerChromeOptions {
  readonly autoGrow?: boolean
  readonly maxHeight?: number
}

export const composerInput = createPluginFactory<ComposerChromeOptions>({
  name: COMPOSER_CHROME_NAME,
  create: createComposerChrome,
  reconfigure: reconfigureComposerChrome,
})

/** A text composer with a replaceable list of plugins. */
export function composer(options: ComposerOptions = {}): {
  height: 'content' | 'container'
  maxHeight: number | undefined
  inputKind: 'prose'
  wordWrap: boolean
  wordWrapBreak: 'word'
  plugins: EditorPlugin[]
} {
  const { autoGrow = true, maxHeight, ...chrome } = options
  return {
    height: autoGrow ? 'content' : 'container',
    maxHeight,
    inputKind: 'prose',
    wordWrap: true,
    wordWrapBreak: 'word',
    plugins: [composerInput(chrome)],
  }
}
