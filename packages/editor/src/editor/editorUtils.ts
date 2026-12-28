import type { DocumentSessionChange, SelectionAffinity } from '@singapore-editor/core'
import type { EditorViewContributionUpdateKind } from '../plugins'

import type { EditorSetSelectionOptions } from './view/selectionReveal'
import { DocumentSessionChangeKind } from '@singapore-editor/core'

export const TextChangeSource = {
  external: 'external',
  unclaimed: 'unclaimed',
} as const

export type SessionChangeOptions = {
  readonly syncDomSelection?: boolean
  readonly revealOffset?: number
  /** Present only when revealOffset names the active caret rather than an arbitrary document point. */
  readonly revealAffinity?: SelectionAffinity
  readonly revealBlock?: EditorSetSelectionOptions['revealBlock']
  /** The change is keyboard text input, which contributions keep instant. */
  readonly typing?: boolean
  /** Only the initiating editor can claim a buffer publication for its text callback. */
  readonly textSource?: (typeof TextChangeSource)[keyof typeof TextChangeSource]
}

export function viewContributionKindForChange(
  change: DocumentSessionChange,
): EditorViewContributionUpdateKind {
  if (change.kind === DocumentSessionChangeKind.selection) return 'selection'
  return 'content'
}

export function indentTimingName(direction: 'indent' | 'outdent'): string {
  return direction === 'indent' ? 'input.indent' : 'input.outdent'
}

export function removeArrayItem<T>(items: T[], item: T): void {
  const index = items.indexOf(item)
  if (index === -1) return

  items.splice(index, 1)
}

export function capitalize(value: string): string {
  return `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`
}

export function selectionsWithLastAddedAtEnd<T>(
  selections: readonly T[],
  lastAddedIndex: number | undefined,
): readonly T[] {
  // Session selection ids encode creation order. Replaying the saved last-added range last restores
  // that identity while the caller retains the original order for revealing the primary.
  if (lastAddedIndex === undefined || lastAddedIndex === selections.length - 1) return selections
  if (lastAddedIndex < 0 || lastAddedIndex >= selections.length) return selections

  const lastAdded = selections[lastAddedIndex]
  if (!lastAdded) return selections
  return selections.filter((_selection, index) => index !== lastAddedIndex).concat(lastAdded)
}
