import { createMinimapPlugin } from '@singapore-editor/minimap'
import { mountPlayground as mountTypeScript } from './5-typescript'

export function mountPlayground(element: HTMLElement, onError?: (error: unknown) => void) {
  return mountTypeScript(element, onError, [createMinimapPlugin()])
}
