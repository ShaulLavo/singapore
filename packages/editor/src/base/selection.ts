import {
  anchorAfter,
  anchorBefore,
  resolveAnchor,
  resolveSelection,
  type AnchorSelection,
  type PieceTableAnchor,
} from '@singapore-editor/core'
import type { EditorSelection } from './types'
import type { Boundary, Rows } from './rows'

type Offsets = { anchor: number; head: number }

// Only one highlight can own the next focus. A fresh browser match
// replaces the range left behind by a previous host selection.
type SavedSelection =
  | { kind: 'match'; start: PieceTableAnchor; end: PieceTableAnchor; reversed: boolean }
  | { kind: 'displaced'; range: AnchorSelection }

export class NativeSelection {
  private projected: Offsets | null = null
  private unfocused?: [Boundary, Boundary] | null
  private saved?: SavedSelection
  private logicalAnchor = 0
  clipped = false

  constructor(private readonly rows: Rows) {}

  private read(selection: Selection): Offsets | null {
    const anchor = this.rows.offset(selection.anchorNode, selection.anchorOffset)
    const head = this.rows.offset(selection.focusNode, selection.focusOffset)
    if (anchor === null || head === null) return null
    return { anchor, head }
  }

  remember(): void {
    const content = this.rows.content
    const native = content.ownerDocument.getSelection()
    this.unfocused = null
    if (!native?.anchorNode || !native.focusNode) return
    if (!this.inside(native)) return
    this.unfocused = [
      { node: native.anchorNode, offset: native.anchorOffset },
      { node: native.focusNode, offset: native.focusOffset },
    ]
  }

  override(previous?: AnchorSelection, next?: AnchorSelection): void {
    const old = this.unfocused
    if (old === undefined) return
    const native = this.rows.content.ownerDocument.getSelection()
    if (this.saved?.kind === 'match' || !old || !native || !sameSelection(native, old[0], old[1]))
      this.saved = undefined
    this.remember()
    const snapshot = this.rows.renderedSnapshot
    if (!previous || !next || !snapshot || !this.unfocused) {
      this.saved = undefined
      return
    }
    const before = resolveSelection(snapshot, previous)
    const after = resolveSelection(snapshot, next)
    if (before.collapsed) return
    if (before.startOffset === after.startOffset && before.endOffset === after.endOffset) return
    // Only an explicit move away from the highlighted range can supersede
    // it. Save the real anchors, never a truncated DOM projection.
    const edges = this.endpoints(before)
    if (edges && native && sameSelection(native, edges[0], edges[1]))
      this.saved = { kind: 'displaced', range: previous }
  }

  // A Find match can appear before the view gains focus. Capture it in
  // coordinates of the rows about to be recycled, even on a peer edit.
  beforeRender(): void {
    if (this.unfocused === undefined) return
    const snapshot = this.rows.renderedSnapshot
    if (!snapshot) return
    const range = this.freshRange(null)
    if (!range || range.anchor === range.head) return
    this.saved = {
      kind: 'match',
      start: anchorAfter(snapshot, Math.min(range.anchor, range.head)),
      end: anchorBefore(snapshot, Math.max(range.anchor, range.head)),
      reversed: range.head < range.anchor,
    }
  }

  private freshRange(hit: number | null, primary?: EditorSelection): Offsets | null {
    const native = this.rows.content.ownerDocument.getSelection()
    if (!native || (native.isCollapsed && hit === null)) return null
    const actual = this.read(native)
    if (!actual) return null
    // Tab can place a default caret at zero. A real pointer can select
    // the exact same caret or word the browser kept highlighted on blur.
    if (native.isCollapsed) return actual.head === hit ? actual : null
    // The DOM only paints the mounted part of a long selection. A press
    // inside that projection must keep the full logical range.
    if (primary && this.clipped) {
      const edges = this.endpoints(primary)
      if (edges && sameSelection(native, edges[0], edges[1])) return null
    }
    const old = this.unfocused
    if (!old || !sameSelection(native, old[0], old[1])) return actual
    return this.pressedRange(hit, actual)
  }

  private pressedRange(hit: number | null, actual: Offsets): Offsets | null {
    const snapshot = this.rows.renderedSnapshot
    if (!snapshot || this.saved?.kind !== 'displaced' || hit === null) return null
    if (hit < Math.min(actual.anchor, actual.head) || hit > Math.max(actual.anchor, actual.head))
      return null
    const range = resolveSelection(snapshot, this.saved.range)
    if (hit < range.startOffset || hit > range.endOffset) return null
    return { anchor: range.anchorOffset, head: range.headOffset }
  }

  takeOnFocus(hit: number | null, primary: EditorSelection | undefined): Offsets | null {
    const current = this.freshRange(hit, primary)
    const pending = this.saved
    this.unfocused = undefined
    this.saved = undefined
    if (current) return current
    const snapshot = this.rows.renderedSnapshot
    if (pending?.kind !== 'match' || !snapshot) return null
    const start = resolveAnchor(snapshot, pending.start).offset
    const end = Math.max(start, resolveAnchor(snapshot, pending.end).offset)
    return pending.reversed ? { anchor: end, head: start } : { anchor: start, head: end }
  }

  changed(length: number, selectAll: boolean, mouseAnchor?: number): Offsets | null {
    const content = this.rows.content
    if (!content.matches(':focus')) {
      if (this.saved) this.checkPending()
      return null
    }
    const native = content.ownerDocument.getSelection()
    if (!native) return null
    const actual = this.read(native)
    if (!actual) return null
    // Firefox selects the host's child list. A text range spanning exactly
    // the same rows can be an ordinary user selection, even on a single fold.
    if (selectsChildren(native, content) || (selectAll && this.coversWindow(actual))) {
      this.projected = actual
      return { anchor: 0, head: length }
    }
    // The native caret does not change when clicking on the primary caret,
    // but a plain click there still clears the other selections.
    const click = !this.clipped && mouseAnchor === actual.anchor && actual.anchor === actual.head
    if (!click && actual.anchor === this.projected?.anchor && actual.head === this.projected.head)
      return null
    // Recycling a row during a drag can put both native endpoints on
    // the new row under the pointer. The press is still the source anchor.
    if (mouseAnchor !== undefined) return { anchor: mouseAnchor, head: actual.head }
    const extending =
      this.clipped && actual.anchor === this.projected?.anchor && actual.anchor !== actual.head
    this.projected = actual
    return extending ? { anchor: this.logicalAnchor, head: actual.head } : actual
  }

  // By focus time the browser may already have replaced the outside
  // selection with a default caret, so observe abandonment as it happens.
  private checkPending(): void {
    const content = this.rows.content
    const native = content.ownerDocument.getSelection()
    if (this.inside(native)) return
    this.saved = undefined
    this.unfocused = null
  }

  private inside(native: Selection | null): boolean {
    const content = this.rows.content
    return (
      native !== null && content.contains(native.anchorNode) && content.contains(native.focusNode)
    )
  }

  needsRestore(): boolean {
    const content = this.rows.content
    return content.matches(':focus') && !this.inside(content.ownerDocument.getSelection())
  }

  extendsOutsideView(): boolean {
    const native = this.rows.content.ownerDocument.getSelection()
    if (!native || native.isCollapsed) return false
    return !this.inside(native)
  }

  private coversWindow({ anchor, head }: Offsets): boolean {
    const rows = this.rows.visible
    return anchor === rows[0]?.start && head === rows.at(-1)?.end
  }

  write(primary: EditorSelection | undefined): void {
    const content = this.rows.content
    if (!content.matches(':focus')) return this.remember()
    if (!primary) return
    const native = content.ownerDocument.getSelection()
    if (!native) return
    this.logicalAnchor = primary.anchorOffset
    const endpoints = this.endpoints(primary)
    if (!endpoints) {
      this.clipped = true
      this.projected = null
      if (content.contains(native.anchorNode)) native.removeAllRanges()
      return
    }
    const [anchor, head] = endpoints
    if (!sameSelection(native, anchor, head)) {
      native.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset)
    }
    this.projected = this.read(native)
    this.clipped =
      this.projected?.anchor !== primary.anchorOffset || this.projected.head !== primary.headOffset
  }

  private endpoints(primary: EditorSelection): [Boundary, Boundary] | null {
    const { startOffset, endOffset, reversed } = primary
    const start = this.rows.boundary(startOffset) ?? this.clampToWindow(startOffset)
    if (!start) return null
    if (primary.collapsed) return [start, start]
    const end = this.rows.boundary(endOffset) ?? this.clampToWindow(endOffset)
    if (!end) return null
    return reversed ? [end, start] : [start, end]
  }

  // Chromium resets an empty native selection to the first mounted row on keydown.
  // Keep projected carets one row inside overscan. Shift-selecting to a
  // file edge then differs from a native Select All spanning the window.
  private clampToWindow(offset: number): Boundary | null {
    const rows = this.rows.visible
    if (rows.length > 2 && offset < rows[0]!.start) return this.rows.boundary(rows[1]!.start)
    if (rows.length > 2 && offset > rows.at(-1)!.end) return this.rows.boundary(rows.at(-2)!.end)
    let edge = rows[0]?.start
    for (const row of rows) {
      if (row.start > offset) break
      edge = row.end
    }
    return edge === undefined ? null : this.rows.boundary(edge)
  }
}

function selectsChildren(native: Selection, content: HTMLElement): boolean {
  if (native.anchorNode !== content || native.focusNode !== content) return false
  return native.anchorOffset === 0 && native.focusOffset === content.childNodes.length
}

function sameSelection(native: Selection, anchor: Boundary, head: Boundary): boolean {
  return (
    native.anchorNode === anchor.node &&
    native.anchorOffset === anchor.offset &&
    native.focusNode === head.node &&
    native.focusOffset === head.offset
  )
}
