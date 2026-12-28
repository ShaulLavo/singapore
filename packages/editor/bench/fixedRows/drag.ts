import {
  normalizeLineEndings,
  type DocumentTextSnapshot,
  type TextOffsetRange,
} from '@singapore-editor/core'
import { mouseTextMove } from '../../src/editor/input/mouseSelection'
import type { EditorPluginContext } from './types'

type Drag = { snapshot: DocumentTextSnapshot; source: TextOffsetRange; text: string }

// Resolve the target before either side of a native move can change the DOM.
// Keep stale drags recognizable even when a peer edit replaces the source.
export class TextDrag {
  private active?: Drag

  constructor(
    private readonly editor: EditorPluginContext,
    signal: AbortSignal,
  ) {
    const { content } = editor
    content.addEventListener('dragstart', this.start, { signal })
    content.addEventListener('dragend', this.clear, { signal })
    content.addEventListener('pointerdown', this.clear, { signal })
    content.addEventListener('dragover', this.over, { signal })
    content.addEventListener('drop', this.drop, { signal })
  }

  private readonly clear = (): void => {
    this.active = undefined
  }

  private readonly start = (event: DragEvent): void => {
    if (event.defaultPrevented || this.editor.readOnly) return
    const selections = this.editor.getSelections()
    const primary = selections[0]
    if (!primary || primary.collapsed || selections.length !== 1) {
      event.preventDefault()
      return
    }
    const snapshot = this.editor.getTextSnapshot()
    const source = { start: primary.startOffset, end: primary.endOffset }
    const text = snapshot.readRange(source.start, source.end)
    this.active = { source, snapshot, text }
    event.dataTransfer?.setData('text/plain', text)
  }

  private readonly over = (event: DragEvent): void => {
    if (this.editor.readOnly || !event.dataTransfer) return
    if (!this.active && !event.dataTransfer.types.includes('text/plain')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = this.active && !event.altKey && !event.ctrlKey ? 'move' : 'copy'
  }

  private readonly drop = (event: DragEvent): void => {
    const drag = this.active
    this.clear()
    if (event.defaultPrevented) return
    event.preventDefault()
    if (this.editor.readOnly || (drag && drag.snapshot !== this.editor.getTextSnapshot())) return
    const offset = this.editor.textOffsetFromPoint(event.clientX, event.clientY)
    if (offset === null) return
    if (!drag) {
      const text = normalizeLineEndings(event.dataTransfer?.getData('text/plain') ?? '')
      if (!text) return
      this.editor.edit(
        { from: offset, to: offset, text },
        { selection: { anchor: offset + text.length } },
      )
      this.editor.focus()
      return
    }
    const copy = event.altKey || event.ctrlKey || event.dataTransfer?.dropEffect === 'copy'
    const move = mouseTextMove(drag.source, drag.text, offset, copy)
    if (!move) return
    this.editor.edit(move.edits, {
      selection: { anchor: move.selection.start, head: move.selection.end },
    })
    this.editor.focus()
  }
}
