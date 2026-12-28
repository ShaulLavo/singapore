import type { EditorPlugin } from '@singapore-editor/dom'
import { find } from '@singapore-editor/find'
import { basicSetup } from './basicSetup'
import { bracketMatching, documentLinks, occurrenceHighlight } from './codePlugins'

/** Copy this recipe to omit a tool. To add one, group its plugins with yours. */
export function codeEditor(): { wordWrap: boolean; plugins: EditorPlugin[] } {
  return {
    wordWrap: false,
    plugins: basicSetup.concat(find(), bracketMatching(), occurrenceHighlight(), documentLinks()),
  }
}
