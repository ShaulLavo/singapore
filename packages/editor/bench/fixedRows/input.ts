import { detectPlatform } from '@shaulavo/hotkeys'
import {
  anchorAfter,
  anchorBefore,
  resolveAnchor,
  type AnchorSelection,
  type DocumentTextSnapshot,
} from '@singapore-editor/core'
import { deleteKey, deleteToBoundary } from './deletion'
import { TextDrag } from './drag'
import { pageOrDocumentTarget, isPageKey } from './movement'
import { scheduleFrame, type ScheduledFrame } from '../../src/runtime/scheduleFrame'
import { ArrowKey, beforeInputText, DeleteInput } from '../../src/editor/input/domInput'
import type { EditorPluginContext, EditorRow, EditorSelection } from './types'
import type { PluginSet } from './plugins'
import type { Rows } from './rows'
import type { NativeSelection } from './selection'

type NativeWindow = {
  readonly text: string
  readonly primary: EditorSelection
  readonly snapshot: DocumentTextSnapshot
}

export class Input {
  private readonly lifetime: AbortController
  private composition: NativeWindow | null = null
  private press?: { anchor?: number; snapshot: DocumentTextSnapshot }
  private focusPress?: { events: Event[]; offset: number }
  private selectAll?: Event
  private selectFrame?: ScheduledFrame

  constructor(
    private readonly editor: EditorPluginContext,
    private readonly rows: Rows,
    private readonly selection: NativeSelection,
    private readonly plugins: PluginSet,
    private readonly revealSelection: () => void,
  ) {
    const { content } = rows
    const document = content.ownerDocument
    this.lifetime = new (document.defaultView?.AbortController ?? AbortController)()
    const { signal } = this.lifetime
    new TextDrag(editor, signal)
    document.addEventListener('selectionchange', this.readSelection, { signal })
    content.addEventListener('beforeinput', this.beforeInput, { signal })
    content.addEventListener('input', this.input, { signal })
    content.addEventListener('compositionstart', this.startComposition, { signal })
    content.addEventListener('compositionend', this.endComposition, { signal })
    content.addEventListener('keydown', this.keydown, { signal })
    const selectionHost = editor.readOnly ? document : content
    selectionHost.addEventListener('selectstart', this.selectStart, { signal })
    content.addEventListener('contextmenu', this.cancelGesture, { signal })
    content.addEventListener('pointerdown', this.pointerdown, { signal })
    content.addEventListener('pointercancel', this.cancelPointer, { signal })
    content.addEventListener('touchstart', this.touch, { passive: true, signal })
    content.addEventListener('touchend', this.touch, { passive: true, signal })
    content.addEventListener('touchcancel', this.cancelPointer, { passive: true, signal })
    content.addEventListener('mousedown', this.startPress, { signal })
    editor.scrollElement.addEventListener('mousemove', this.extendPress, { signal })
    // A dialog or drag surface can stop mouseup before it bubbles to document.
    const capture = { capture: true, signal }
    if (document.defaultView)
      document.defaultView.addEventListener('mouseup', this.endPress, capture)
    else document.addEventListener('mouseup', this.endPress, capture)
    content.addEventListener('dragstart', this.cancelGesture, { signal })
    content.addEventListener('focus', this.focus, { signal })
    content.addEventListener('blur', this.blur, { signal })
    editor.scrollElement.addEventListener('pointerdown', this.emptySpace, { signal })
    content.addEventListener('paste', this.paste, { signal })
    content.addEventListener('copy', this.copy, { signal })
    content.addEventListener('cut', this.copy, { signal })
  }

  get composing(): boolean {
    return this.composition !== null
  }

  selectionSet(previous?: AnchorSelection, next?: AnchorSelection): void {
    this.focusPress = undefined
    this.selection.override(previous, next)
    if (!this.rows.content.matches(':focus')) this.cancelGesture()
  }

  documentChanged(local: boolean): void {
    this.focusPress = undefined
    if (!local) return
    this.selectionSet()
    if (!this.composing) return
    this.composition = null
    this.rows.invalidate()
  }

  dispose(): void {
    this.lifetime.abort()
    this.selectFrame?.cancel()
    this.cancelGesture()
  }

  private readonly focus = (): void => {
    // A host can cancel pointerdown after it bubbles out of the editor.
    const press = this.focusPress
    const hit = press && !press.events.some((event) => event.defaultPrevented) ? press.offset : null
    this.focusPress = undefined
    if (this.composing) return
    const primary = this.editor.getSelections()[0]
    const range = this.selection.takeOnFocus(hit, primary)
    if (!range || (range.anchor === primary?.anchorOffset && range.head === primary.headOffset)) {
      this.selection.write(primary)
      return
    }
    this.editor.setSelection(range.anchor, range.head, { reveal: false })
  }

  private readonly cancelPointer = (): void => {
    this.focusPress = undefined
    this.cancelGesture()
  }

  private readonly blur = (): void => {
    this.cancelPointer()
    this.selection.remember()
  }

  private readonly selectStart = (event: Event): void => {
    // Chromium and WebKit target the editing host for Select All, but
    // also for mouse presses in its padding. The latter belong to the drag.
    this.selectAll = undefined
    if (!event.isTrusted || this.press || this.composing) return
    const content = this.rows.content
    const host = this.editor.readOnly ? content.ownerDocument.body : content
    if (event.target !== host || !content.matches(':focus')) return
    this.selectAll = event
    // No selectionchange is required if the visible text was already selected.
    this.selectFrame ??= scheduleFrame(
      this.flushSelectAll,
      this.rows.content.ownerDocument.defaultView ?? undefined,
    )
  }

  private readonly flushSelectAll = (): void => {
    this.selectFrame = undefined
    if (this.selectAll) this.readSelection()
  }

  private readonly readSelection = (): void => {
    if (this.composing) return
    const snapshot = this.editor.getTextSnapshot()
    const press = this.press?.snapshot === snapshot ? this.press : undefined
    const requested = this.selectAll?.defaultPrevented === false
    this.selectAll = undefined
    const selection = this.selection.changed(snapshot.length, requested, press?.anchor)
    if (!selection) return
    this.editor.setSelection(selection.anchor, selection.head, { reveal: false })
  }

  private readonly pointerdown = (event: PointerEvent): void => {
    this.cancelGesture()
    if (this.plugins.pointerdown(event)) event.preventDefault()
    this.focusPress = undefined
    if (event.defaultPrevented || this.rows.content.matches(':focus')) return
    const offset = this.editor.textOffsetFromPoint(event.clientX, event.clientY)
    if (offset !== null) this.focusPress = { events: [event], offset }
  }

  private readonly touch = (event: TouchEvent): void => {
    // A canceled touch can suppress mouseup. Observe its final cancellation
    // state on focus, just as for the original pointerdown.
    this.focusPress?.events.push(event)
  }

  private readonly startPress = (event: MouseEvent): void => {
    this.cancelGesture()
    if (event.defaultPrevented || event.button !== 0) return
    if (event.ctrlKey && detectPlatform() === 'mac') return
    const snapshot = this.editor.getTextSnapshot()
    this.press = { snapshot }
    if (event.detail !== 1) return
    const anchor = event.shiftKey
      ? this.editor.getSelections()[0]!.anchorOffset
      : this.editor.textOffsetFromPoint(event.clientX, event.clientY)
    if (anchor !== null) this.press = { snapshot, anchor }
  }

  private readonly extendPress = (event: MouseEvent): void => {
    // Firefox can send the first move after a wheel scroll to the page
    // around the old rows. Resolve the moving endpoint from the scroller.
    if (!this.press) return
    if (event.type === 'mousemove' && !(event.buttons & 1)) return this.cancelGesture()
    if (this.press.anchor === undefined || !this.selection.clipped) return
    if (this.press.snapshot !== this.editor.getTextSnapshot()) return this.cancelGesture()
    const head = this.editor.textOffsetFromPoint(event.clientX, event.clientY)
    if (head === null || this.editor.getSelections()[0]?.headOffset === head) return
    this.editor.setSelection(this.press.anchor, head, { reveal: false })
  }

  private readonly cancelGesture = (): void => {
    this.selectAll = undefined
    this.press = undefined
  }

  private readonly endPress = (event: MouseEvent): void => {
    this.focusPress = undefined
    if (!this.press) return
    this.readSelection()
    this.extendPress(event)
    this.cancelGesture()
  }

  private readonly emptySpace = (event: PointerEvent): void => {
    const root = this.editor.scrollElement
    if (event.target !== root || event.button !== 0 || event.defaultPrevented) return
    if (event.offsetX >= root.clientWidth || event.offsetY >= root.clientHeight) return
    event.preventDefault()
    this.editor.setSelection(this.editor.getTextSnapshot().length)
    this.editor.focus()
  }

  private readonly keydown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || this.composing) return
    this.readSelection()
    if (this.plugins.keydown(event) || deleteKey(this.editor, event)) {
      event.preventDefault()
      return
    }
    if (this.handleSelectKey(event)) return
    if (this.selection.clipped && this.restoreSelection(event)) return
    if (!isPageKey(event.key) && !event.ctrlKey && !event.metaKey) return
    const primary = this.editor.getSelections()[0]!
    const target = pageOrDocumentTarget(this.editor, event, primary.headOffset)
    if (target === null) return
    event.preventDefault()
    this.editor.setSelection(event.shiftKey ? primary.anchorOffset : target, target)
  }

  private handleSelectKey(event: KeyboardEvent): boolean {
    if (event.altKey || event.key.toLowerCase() !== 'a' || !(event.ctrlKey || event.metaKey))
      return false
    const mac = detectPlatform() === 'mac'
    if (mac ? event.metaKey : event.ctrlKey) {
      event.preventDefault()
      this.editor.setSelection(0, this.editor.getTextSnapshot().length, { reveal: false })
      return true
    }
    if (!mac) return false
    // Control+A is the native line-start motion on macOS.
    event.preventDefault()
    const source = this.editor.getTextSnapshot()
    this.editor.setSelections(
      this.editor.getSelections().map((selection) => {
        const head = source.lineStart(source.lineAt(selection.headOffset))
        return { anchor: event.shiftKey ? selection.anchorOffset : head, head }
      }),
    )
    return true
  }

  private restoreSelection(event: KeyboardEvent): boolean {
    const { key, shiftKey, metaKey, ctrlKey, altKey } = event
    if (metaKey || ctrlKey || altKey) return false
    const primary = this.editor.getSelections()[0]!
    // The native range can end at the overscan boundary. Collapsing it
    // must go to the real endpoint, even when the selection spans the file.
    if (!primary.collapsed && !shiftKey && (key === ArrowKey.left || key === ArrowKey.right)) {
      event.preventDefault()
      this.editor.setSelection(key === ArrowKey.left ? primary.startOffset : primary.endOffset)
      return true
    }
    if (key !== 'Shift' && !this.rows.boundary(primary.headOffset)) this.revealSelection()
    return false
  }

  private readonly beforeInput = (event: InputEvent): void => {
    if (event.defaultPrevented || event.isComposing || this.composing || !event.cancelable) return
    this.readSelection()
    event.preventDefault()
    if (this.editor.readOnly) return
    const type = event.inputType
    if (type === 'historyUndo') return void this.editor.undo()
    if (type === 'historyRedo') return void this.editor.redo()
    const inserted = beforeInputText(event)
    if (inserted) return void this.editor.insertText(inserted)
    if (type === DeleteInput.backward) return void this.editor.deleteBackward()
    if (type === DeleteInput.forward) return void this.editor.deleteForward()
    if (type === 'deleteByDrag' || type === 'insertFromDrop') return
    if (type.startsWith('delete') && deleteToBoundary(this.editor, type)) return
    const text = event.dataTransfer?.getData('text/plain') ?? event.data
    if (type.startsWith('delete')) return this.replaceTarget(event, '')
    if (text === null) return
    this.replaceTarget(event, text)
  }

  private replaceTarget(event: InputEvent, text: string): void {
    const target = event.getTargetRanges?.()[0]
    if (!target) return void this.editor.insertText(text)
    const from = this.rows.offset(target.startContainer, target.startOffset)
    const to = this.rows.offset(target.endContainer, target.endOffset)
    if (from === null || to === null) return
    this.editor.edit({ from, to, text }, { selection: { anchor: from + text.length } })
  }

  private readonly startComposition = (): void => {
    this.readSelection()
    this.composition = this.captureWindow()
  }

  private readonly endComposition = (): void => {
    if (!this.composing) return
    const before = this.composition!
    this.composition = null
    this.commitNativeChange(before)
  }

  private readonly input = (): void => {
    if (!this.composing) this.commitNativeChange(this.captureWindow())
  }

  private captureWindow(): NativeWindow {
    const snapshot = this.editor.getTextSnapshot()
    const text = this.rows.visible
      .map(({ start, end }) => snapshot.readRange(start, end))
      .join('\n')
    return { text, snapshot, primary: this.editor.getSelections()[0]! }
  }

  private commitNativeChange({ text: before, primary, snapshot }: NativeWindow): void {
    const rows = this.rows.visible
    if (!rows.length) return
    const after = Array.from(this.rows.content.childNodes, (node) => node.textContent ?? '').join(
      '\n',
    )
    this.rows.invalidate()
    if (this.editor.readOnly || before === after) {
      this.editor.requestLayout()
      return
    }
    // Equal characters beside the caret can belong to either side of the edit.
    // Leave the selected interval out of the unchanged prefix and suffix.
    const left = windowOffset(rows, primary.startOffset)
    const right = windowOffset(rows, primary.endOffset)
    let start = 0
    while (start < left && before[start] === after[start]) start++
    let end = before.length
    let nextEnd = after.length
    while (end > right && nextEnd > start && before[end - 1] === after[nextEnd - 1]) {
      end--
      nextEnd--
    }
    const text = after.slice(start, nextEnd)
    const selected = start === left && end === right
    const from = selected ? primary.startOffset : sourceOffset(rows, start)
    const to = selected ? primary.endOffset : sourceOffset(rows, end)
    if (snapshot !== this.editor.getTextSnapshot()) {
      this.commitAfterPeerEdit(snapshot, from, to, text)
      return
    }
    if (selected) {
      if (!this.editor.insertText(text)) this.editor.requestLayout()
      return
    }
    this.replace(from, to, text)
  }

  private replace(from: number, to: number, text: string): void {
    const changed = this.editor.edit(
      { from, to, text },
      { selection: { anchor: from + text.length } },
    )
    if (!changed) this.editor.requestLayout()
  }

  private commitAfterPeerEdit(
    before: DocumentTextSnapshot,
    start: number,
    end: number,
    text: string,
  ): void {
    // The native DOM still represents the revision where composition began.
    // A peer's changes are already reflected in the session's anchors.
    const current = this.editor.getTextSnapshot()
    const from = resolveAnchor(current.snapshot, anchorAfter(before.snapshot, start)).offset
    const to = resolveAnchor(current.snapshot, anchorBefore(before.snapshot, end)).offset
    const untouched =
      to - from === end - start && sameText(before, current, start, from, end - start)
    // Never overwrite text a peer has changed inside the replacement range.
    if (!untouched) return this.replace(from, from, text)
    const selection = this.editor.getSelections()[0]!
    if (from === selection.startOffset && to === selection.endOffset) {
      if (!this.editor.insertText(text)) this.editor.requestLayout()
      return
    }
    this.replace(from, to, text)
  }

  private readonly copy = (event: ClipboardEvent): void => {
    if (!event.clipboardData) return
    if (this.editor.readOnly && this.selection.extendsOutsideView()) return
    this.readSelection()
    const ranges = this.editor.getSelections().filter((range) => !range.collapsed)
    if (!ranges.length) return
    const snapshot = this.editor.getTextSnapshot()
    const text = ranges.map((range) => snapshot.readRange(range.startOffset, range.endOffset))
    event.clipboardData.setData('text/plain', text.join('\n'))
    event.preventDefault()
    if (event.type === 'cut') this.editor.insertText('')
  }

  private readonly paste = (event: ClipboardEvent): void => {
    if (!event.clipboardData) return
    this.readSelection()
    event.preventDefault()
    const text = event.clipboardData.getData('text/plain')
    if (text) this.editor.insertText(text)
  }
}

function windowOffset(rows: readonly EditorRow[], offset: number): number {
  let position = 0
  for (const row of rows) {
    if (offset <= row.end) return position + Math.max(0, offset - row.start)
    position += row.end - row.start + 1
  }
  return position - 1
}

/** Native input sees one newline between adjacent visible lines, even across a fold. */
function sourceOffset(rows: readonly EditorRow[], offset: number): number {
  for (const row of rows) {
    const length = row.end - row.start
    if (offset <= length) return row.start + offset
    offset -= length + 1
  }
  return rows.at(-1)!.end
}

function sameText(
  before: DocumentTextSnapshot,
  current: DocumentTextSnapshot,
  start: number,
  from: number,
  length: number,
): boolean {
  for (let i = 0; i < length; i += 4096) {
    const end = Math.min(length, i + 4096)
    if (before.readRange(start + i, start + end) !== current.readRange(from + i, from + end))
      return false
  }
  return true
}
