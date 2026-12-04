import type { Editor, EditorOptions } from '../../../../packages/editor/src/editor.ts'

export type { Editor }

declare global {
  interface Window {
    touchEditor?: Editor
    mountTouchFixtureEditor?: (host: HTMLElement, options?: EditorOptions) => Editor
    touchSelectionChanges?: ReturnType<Editor['getSelections']>[number][]
    gutterActivations?: string[]
  }
}

export function fixtureElement<T extends HTMLElement>(
  selector: string,
  constructor: { new (): T },
): T {
  const element = document.querySelector(selector)
  if (!(element instanceof constructor)) throw new Error(`Missing fixture element ${selector}`)
  return element
}
