import { Editor } from '@singapore-editor/dom'
import { getTestTextView } from '../../../editor/test/testTextView'

export function createVisibleEditor(...args: ConstructorParameters<typeof Editor>): Editor {
  const editor = new Editor(...args)
  // happy-dom has no layout, so deliver the first visible viewport measurement explicitly.
  const view = getTestTextView(editor)
  view.scrollElement.getBoundingClientRect = () => new DOMRect(0, 0, 640, 240)
  view.setScrollMetrics(0, 240, 640)
  return editor
}
