import {
  EditorWorkScheduler,
  type DocumentTextSnapshot,
  type FoldRange,
} from '@singapore-editor/core'
import { IndentationFoldIndex } from '../../src/editor/folding/indentationFoldIndex'
import { createTextEditBatch } from '../../src/syntax/textEditBatch'
import type { EditorPluginContext, EditorUpdate } from './types'

export type FoldingOptions = {
  readonly gutter?: boolean
  readonly languageId?: string
  readonly ranges?: (text: DocumentTextSnapshot) => readonly FoldRange[]
}

const workKey = 'base.indentation'

/** A command can finish the same index the gutter is preparing in slices. */
export class FoldSource {
  private readonly scheduler = new EditorWorkScheduler()
  private index?: IndentationFoldIndex
  private snapshot?: DocumentTextSnapshot
  private supplied?: readonly FoldRange[]

  constructor(
    private readonly editor: EditorPluginContext,
    private readonly options: FoldingOptions,
  ) {}

  update(update: EditorUpdate): void {
    const snapshot = this.editor.getTextSnapshot()
    if (this.snapshot === snapshot) return
    const before = this.snapshot
    this.snapshot = snapshot
    const change = update.change
    this.scheduler.cancel(workKey)
    this.index?.cancel()
    // A composition can defer multiple peer edits until a single redraw.
    const incremental =
      before && this.index?.ready && change?.transaction?.snapshotBefore === before.snapshot
    const batch =
      incremental && change.edits.length && change.textSnapshot === snapshot
        ? createTextEditBatch(before, snapshot, change.edits)
        : undefined
    this.supplied = this.options.ranges?.(snapshot)
    if (this.supplied) return
    this.index = new IndentationFoldIndex({
      snapshot,
      languageId: this.options.languageId ?? null,
      tabSize: this.editor.tabSize,
      previous: batch ? this.index : undefined,
      batch,
    })
    if (this.options.gutter === false) return
    // Do not restart the first slice of a large cold scan on every key.
    const coldEdit = update.kind === 'edit' && !batch && snapshot.lineCount > 1024
    if (!coldEdit && this.index.step()) return
    this.schedule(150)
  }

  private schedule(delayMs: number): void {
    this.scheduler.schedule({
      key: workKey,
      taskClass: 'background-derived',
      defer: true,
      delayMs,
      run: this.advance,
    })
  }

  private readonly advance = (): void => {
    if (!this.index) return
    if (!this.index.step()) return this.schedule(0)
    this.editor.requestLayout()
  }

  ranges(row?: number): readonly FoldRange[] {
    if (this.supplied) {
      if (row === undefined) return this.supplied
      return this.supplied.filter((range) => range.startLine === row)
    }
    if (!this.index) return []
    this.scheduler.cancel(workKey)
    const index = this.index.complete()
    return row === undefined ? index.all() : index.headers(row, row)
  }

  headers(first: number, last: number): readonly FoldRange[] {
    if (this.supplied)
      return this.supplied.filter(({ startLine }) => startLine >= first && startLine <= last)
    if (!this.index?.count) return []
    return this.index.headers(first, last)
  }

  dispose(): void {
    this.scheduler.dispose()
    this.index?.cancel()
  }
}
