import type { Editor } from '@singapore-editor/dom'
import type { VirtualizedTextView } from '../src/virtualization/virtualizedTextView'

type TestTextView = Pick<
  VirtualizedTextView,
  'scrollElement' | 'setScrollMetrics' | 'scrollToRow' | 'getState'
>

export function getTestTextView(editor: Editor): TestTextView {
  const view: unknown = Reflect.get(editor, 'view')
  if (!hasTestTextView(view)) throw new Error('Expected an editor text view')
  return view
}

function hasTestTextView(view: unknown): view is TestTextView {
  return (
    typeof view === 'object' &&
    view !== null &&
    'scrollElement' in view &&
    view.scrollElement instanceof HTMLElement &&
    'setScrollMetrics' in view &&
    typeof view.setScrollMetrics === 'function' &&
    'scrollToRow' in view &&
    typeof view.scrollToRow === 'function' &&
    'getState' in view &&
    typeof view.getState === 'function'
  )
}
