import type { EditorDisposable } from '@singapore-editor/core'
import { type EditorLifecycleLogger, editorLogError } from '../lifecycleLogger'
import { disposableOnce } from '../../runtime/disposables'
import type { EditorContributionLifetime } from '../contributionLifetime'
import type { EditorScrollPosition } from '../types'
import type { EditorOverlaySide } from '../../plugins'

export class EditorViewportNotifications {
  constructor(
    private readonly getScrollPosition: () => Required<EditorScrollPosition>,
    private readonly telemetry: EditorLifecycleLogger,
    private readonly contributionLifetime: EditorContributionLifetime,
    private readonly isDisposed: () => boolean,
  ) {}

  /**
   * Called when the editor's logical scroll position changes, including after a programmatic move or
   * clamp. View contributions receive the visible viewport when an outside ancestor scrolls.
   */
  onDidScroll(listener: (position: Required<EditorScrollPosition>) => void): EditorDisposable {
    if (this.scrollListeners.size === 0) this.reportedScroll = this.getScrollPosition()
    this.scrollListeners.add(listener)
    return disposableOnce(() => this.scrollListeners.delete(listener))
  }

  /**
   * Called with the rows' total height in pixels whenever it changes: lines added or removed, wrap
   * reflowing, the font changing. A host that grows with its text sizes itself from this.
   */
  onDidChangeContentHeight(listener: (height: number) => void): EditorDisposable {
    this.contentHeightListeners.add(listener)
    return disposableOnce(() => this.contentHeightListeners.delete(listener))
  }

  notifyContentHeight(height: number): void {
    for (const listener of this.contentHeightListeners) {
      if (this.isDisposed()) return
      listener(height)
    }
  }

  private readonly scrollListeners = new Set<(position: Required<EditorScrollPosition>) => void>()

  private readonly contentHeightListeners = new Set<(height: number) => void>()

  private reportedScroll: Required<EditorScrollPosition> | null = null

  reportScroll(): void {
    if (this.scrollListeners.size === 0) return
    const { top, left } = this.getScrollPosition()
    const reported = this.reportedScroll
    if (reported?.top === top && reported.left === left) return

    this.reportedScroll = { top, left }
    for (const listener of Array.from(this.scrollListeners))
      this.deliverScroll(listener, { top, left })
  }

  private deliverScroll(
    listener: (position: Required<EditorScrollPosition>) => void,
    position: Required<EditorScrollPosition>,
  ): void {
    try {
      listener(position)
    } catch (error) {
      this.telemetry.log({
        action: 'editor.scroll_listener_failed',
        level: 'error',
        error: editorLogError(error),
      })
    }
  }

  private readonly reservedWidthListeners = new Set<(side: EditorOverlaySide) => void>()

  private readonly pendingReservedWidthSides: EditorOverlaySide[] = []

  private notifyingReservedWidth = false

  addReservedWidthListener(listener: (side: EditorOverlaySide) => void): EditorDisposable {
    this.reservedWidthListeners.add(listener)
    return this.contributionLifetime.claim(
      disposableOnce(() => this.reservedWidthListeners.delete(listener)),
    )
  }

  // A change made by a listener queues behind the one being delivered; nothing is dropped.
  notifyReservedWidth(side: EditorOverlaySide): void {
    this.pendingReservedWidthSides.push(side)
    if (this.notifyingReservedWidth) return

    this.notifyingReservedWidth = true
    try {
      for (let next = this.pendingReservedWidthSides.shift(); next;) {
        this.deliverReservedWidth(next)
        next = this.pendingReservedWidthSides.shift()
      }
    } finally {
      this.notifyingReservedWidth = false
    }
  }

  private deliverReservedWidth(side: EditorOverlaySide): void {
    for (const listener of Array.from(this.reservedWidthListeners)) {
      try {
        listener(side)
      } catch (error) {
        this.telemetry.contributionFailure('view', 'reserved-width', error)
      }
    }
  }
}
