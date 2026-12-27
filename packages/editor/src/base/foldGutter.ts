import type { FoldRange } from '@singapore-editor/core'
import type { EditorPluginContext, EditorRow } from './types'

export class FoldGutter {
  private readonly layer: HTMLDivElement
  private readonly controls = new Map<number, HTMLButtonElement>()

  constructor(
    private readonly editor: EditorPluginContext,
    private readonly toggle: (row: number) => void,
  ) {
    const { content } = editor
    this.layer = content.ownerDocument.createElement('div')
    this.layer.className = 'sg-base-folds'
    content.after(this.layer)
  }

  render(rows: readonly EditorRow[], ranges: readonly FoldRange[], foldedRows: boolean): void {
    this.editor.content.toggleAttribute('data-fold-gutter', true)
    if (!foldedRows && !ranges.length && !this.controls.size) return
    const headers = new Set(ranges.map(({ startLine }) => startLine))
    const keep = new Set<number>()
    this.layer.style.transform = this.editor.content.style.transform
    for (const [index, { row, element }] of rows.entries()) {
      const folded = element.hasAttribute('data-folded')
      if (!folded && !headers.has(row)) continue
      keep.add(row)
      const button = this.controls.get(row) ?? this.button(row)
      const top = index * this.editor.lineHeight + 'px'
      if (button.style.top !== top) button.style.top = top
      if (button.ariaExpanded === String(!folded)) continue
      button.ariaExpanded = String(!folded)
      button.setAttribute('aria-label', (folded ? 'Unfold line ' : 'Fold line ') + (row + 1))
    }
    for (const [row, button] of this.controls) {
      if (keep.has(row)) continue
      button.remove()
      this.controls.delete(row)
    }
  }

  private button(row: number): HTMLButtonElement {
    const button = this.layer.ownerDocument.createElement('button')
    button.type = 'button'
    button.tabIndex = -1
    button.onmousedown = (event) => event.preventDefault()
    button.onclick = () => this.toggle(row)
    this.layer.append(button)
    this.controls.set(row, button)
    return button
  }

  dispose(): void {
    this.layer.remove()
    this.editor.content.removeAttribute('data-fold-gutter')
  }
}
