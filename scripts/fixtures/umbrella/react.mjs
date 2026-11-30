import { StrictMode, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Editor } from '@singapore-editor/singapore/react'

export function mountEditor(host) {
  const root = createRoot(host)
  return {
    update: (props) => root.render(createElement(StrictMode, null, createElement(Editor, props))),
    dispose: () => root.unmount(),
  }
}
