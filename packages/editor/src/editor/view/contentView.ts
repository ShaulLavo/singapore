import { EDITOR_SYNTAX_COLOR_VARIABLES } from '@singapore-editor/core'
import type { EditorScrollPosition } from '../types'

/** Owns the scrollport while a plugin presents a document in normal flow. */
export class ContentView {
  private readonly observer: ResizeObserver | undefined
  private readonly sizing: MutationObserver
  private height = -1

  constructor(
    private readonly rows: HTMLElement,
    readonly element: HTMLElement,
    readonly revealLine: (row: number) => void,
    private readonly onScroll: () => void,
    private readonly onHeight: (height: number) => void,
  ) {
    const restoreFocus = rows.contains(rows.ownerDocument.activeElement)
    rows.classList.add('editor-rows-suspended')
    element.classList.add('editor-content-view')
    rows.after(element)
    this.syncStyle()
    this.sizing = new MutationObserver(() => this.syncStyle())
    this.sizing.observe(rows, {
      attributes: true,
      attributeFilter: ['data-editor-height', 'style', 'data-editor-theme-type'],
    })
    element.addEventListener('scroll', onScroll)
    this.observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => this.measure())
    this.observer?.observe(element)
    if (element.firstElementChild) this.observer?.observe(element.firstElementChild)
    if (restoreFocus) element.focus({ preventScroll: true })
  }

  private syncStyle(): void {
    const style = getComputedStyle(this.rows)
    // The content view is a sibling of the rows. Its code spans use the
    // same syntax variables, including any defaults from the stylesheet.
    const { color, backgroundColor } = style
    const syntax = EDITOR_SYNTAX_COLOR_VARIABLES.map((name) => style.getPropertyValue(name))
    this.element.style.color = color
    this.element.style.backgroundColor = backgroundColor
    EDITOR_SYNTAX_COLOR_VARIABLES.forEach((name, index) => {
      this.element.style.setProperty(name, syntax[index]!)
    })
    this.element.dataset.editorHeight = this.rows.dataset.editorHeight ?? 'container'
    this.element.style.maxHeight = this.rows.style.getPropertyValue('--editor-height')
    this.element.toggleAttribute('data-height-limited', Boolean(this.element.style.maxHeight))
  }

  private measure(): void {
    const height = this.element.scrollHeight
    if (this.height === height) return
    this.height = height
    this.onHeight(height)
    this.onScroll()
  }

  scroll(position: EditorScrollPosition): void {
    if (position.top !== undefined) this.element.scrollTop = position.top
    if (position.left !== undefined) this.element.scrollLeft = position.left
    this.onScroll()
  }

  dispose(): boolean {
    const focused = this.element.contains(this.element.ownerDocument.activeElement)
    this.observer?.disconnect()
    this.sizing.disconnect()
    this.element.removeEventListener('scroll', this.onScroll)
    this.element.remove()
    this.rows.classList.remove('editor-rows-suspended')
    return focused
  }
}
