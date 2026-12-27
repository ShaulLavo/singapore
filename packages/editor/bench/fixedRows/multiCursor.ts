import './multiCursor.css'
import { caretRect, firstTextRow } from './rows'
import { moveCursors } from './movement'
import type { EditorPluginContext, EditorPlugin, EditorSelection, EditorUpdate } from './types'

function offsets(selection: EditorSelection) {
  return { anchor: selection.anchorOffset, head: selection.headOffset }
}

class Cursors {
  private primary = 0
  private snapshot?: ReturnType<EditorPluginContext['getTextSnapshot']>
  private readonly columns = new Map<string, number>()

  constructor(private readonly editor: EditorPluginContext) {}

  addAt(offset: number): boolean {
    const current = this.editor.getSelections()
    if (current.some(({ headOffset }) => headOffset === offset)) return false
    const original = current[this.primary] ?? current[0]!
    this.editor.setSelections(current.map(offsets).concat({ anchor: offset, head: offset }))
    // The session sorts ranges. Adding above must not turn the new caret
    // into the one that survives Escape.
    this.primary = Math.max(
      0,
      this.editor.getSelections().findIndex((s) => s.headOffset === original.headOffset),
    )
    return true
  }

  addAdjacent(step: number): boolean {
    const selections = this.editor.getSelections()
    const edge = step < 0 ? selections[0] : selections.at(-1)
    if (!edge) return false
    return this.addAt(this.editor.offsetByRows(edge.headOffset, step))
  }

  move(event: KeyboardEvent): boolean {
    const primary = this.primary
    const result = moveCursors(this.editor, event, this.columns)
    if (result) this.primary = Math.min(primary, this.editor.getSelections().length - 1)
    return result
  }

  update({ kind }: EditorUpdate): void {
    const snapshot = this.editor.getTextSnapshot()
    if (kind !== 'selection' && snapshot === this.snapshot) return
    if (
      kind === 'selection' ||
      snapshot.snapshot.buffers.identity !== this.snapshot?.snapshot.buffers.identity
    )
      this.primary = 0
    this.columns.clear()
    this.snapshot = snapshot
  }

  clearSecondary(): boolean {
    const selections = this.editor.getSelections()
    if (selections.length <= 1) return false
    this.editor.setSelections([offsets(selections[this.primary] ?? selections[0]!)])
    return true
  }
}

type LayerGeometry = { bounds: DOMRect; scaleX: number; scaleY: number }

function paintSelection(
  editor: EditorPluginContext,
  selection: EditorSelection,
  geometry: LayerGeometry,
  fragment: DocumentFragment,
): void {
  if (selection.collapsed) {
    const rect = caretRect(editor.range(selection.headOffset))
    if (rect) paintRect(fragment, geometry, rect, true)
    return
  }
  const { startOffset, endOffset } = selection
  const rows = editor.visibleRows
  for (let i = firstTextRow(rows, startOffset); i < rows.length; i++) {
    const row = rows[i]!
    if (row.start >= endOffset) break
    if (row.start === row.end) continue
    const range = editor.range(Math.max(row.start, startOffset), Math.min(row.end, endOffset))
    if (!range) continue
    for (const rect of range.getClientRects()) paintRect(fragment, geometry, rect, false)
  }
}

function paintRect(
  fragment: DocumentFragment,
  { bounds, scaleX, scaleY }: LayerGeometry,
  rect: DOMRect,
  caret: boolean,
): void {
  const mark = fragment.ownerDocument.createElement('span')
  mark.style.left = (rect.left - bounds.left) / scaleX + 'px'
  mark.style.top = (rect.top - bounds.top) / scaleY + 'px'
  mark.style.height = rect.height / scaleY + 'px'
  mark.style.width = caret ? '1px' : rect.width / scaleX + 'px'
  if (!caret) mark.dataset.selection = ''
  fragment.append(mark)
}

function paintCursors(editor: EditorPluginContext, layer: HTMLDivElement): void {
  const selections = editor.getSelections()
  if (selections.length < 2) {
    if (layer.hasChildNodes()) layer.replaceChildren()
    return
  }
  const bounds = layer.getBoundingClientRect()
  const geometry = {
    bounds,
    scaleX: bounds.width / layer.offsetWidth || 1,
    scaleY: bounds.height / layer.offsetHeight || 1,
  }
  const fragment = layer.ownerDocument.createDocumentFragment()
  for (const selection of selections.slice(1)) paintSelection(editor, selection, geometry, fragment)
  layer.replaceChildren(fragment)
}

export function multiCursor(): EditorPlugin {
  return {
    name: 'multiCursor',
    activate(editor) {
      const cursors = new Cursors(editor)
      const layer = editor.content.ownerDocument.createElement('div')
      layer.className = 'sg-base-multiple'
      layer.setAttribute('aria-hidden', 'true')
      editor.content.after(layer)
      return {
        multipleSelections: true,
        keydown: (event) => cursors.move(event),
        commands: {
          addCursorAbove: () => cursors.addAdjacent(-1),
          addCursorBelow: () => cursors.addAdjacent(1),
          clearSecondarySelections: () => cursors.clearSecondary(),
        },
        pointerdown(event) {
          if (!event.altKey || event.button !== 0) return false
          const offset = editor.textOffsetFromPoint(event.clientX, event.clientY)
          if (offset === null) return false
          editor.focus()
          cursors.addAt(offset)
          return true
        },
        update: (update) => {
          cursors.update(update)
          paintCursors(editor, layer)
        },
        dispose: () => layer.remove(),
      }
    },
  }
}
