import type { ResizablePaneLayout, ResizablePaneOrientation } from './index'

export class PaneLayoutStyles {
  private readonly element: HTMLStyleElement
  private readonly paneSelector: string
  private readonly fixedRules: readonly string[]

  constructor(
    container: HTMLElement,
    scope: number,
    orientation: ResizablePaneOrientation,
    private readonly paneIds: readonly string[],
  ) {
    const group = `[data-editor-pane-style="${scope}"]`
    this.paneSelector = `${group} > .editor-resizable-pane`
    const handle = `${group} > .editor-resizable-pane-handle`
    const direction = orientation === 'horizontal' ? 'row' : 'column'
    const touchAction = orientation === 'horizontal' ? 'pan-y' : 'pan-x'

    this.fixedRules = [
      `${group} { display: flex !important; flex-flow: ${direction} nowrap !important; overflow: hidden !important; touch-action: ${touchAction} !important; }`,
      `${this.paneSelector} { min-width: 0 !important; min-height: 0 !important; flex-shrink: 1 !important; flex-basis: 0 !important; }`,
      `${handle} { flex-grow: 0 !important; flex-shrink: 0 !important; touch-action: none !important; }`,
      `${handle}[aria-orientation="vertical"] { width: 8px; cursor: ew-resize !important; }`,
      `${handle}[aria-orientation="horizontal"] { height: 8px; cursor: ns-resize !important; }`,
      `${handle}[aria-disabled="true"] { cursor: default !important; }`,
    ]
    this.element = container.ownerDocument.createElement('style')
    this.element.hidden = true
    container.append(this.element)
  }

  setLayout(layout: ResizablePaneLayout): void {
    const rules = this.element.sheet?.cssRules
    if (!rules || rules.length !== this.fixedRules.length + this.paneIds.length) {
      const sizes = this.paneIds.map(
        (id, index) =>
          `${this.paneSelector}[data-editor-pane-index="${index}"] { flex-grow: ${grow(layout, id)} !important; }`,
      )
      this.element.textContent = this.fixedRules.concat(sizes).join('\n')
      return
    }

    for (const [index, id] of this.paneIds.entries()) {
      const rule = rules[this.fixedRules.length + index]
      if (!rule || !('style' in rule)) continue
      const style = (rule as CSSStyleRule).style
      style.setProperty('flex-grow', grow(layout, id), 'important')
    }
  }

  dispose(): void {
    this.element.remove()
  }
}

function grow(layout: ResizablePaneLayout, id: string): string {
  return Number((layout[id] ?? 0).toFixed(4)).toString()
}
