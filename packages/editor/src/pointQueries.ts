import type { DisplayTextRowSource } from './text/displayTransforms'
import type { SuspiciousCharacterKind } from '@singapore-editor/core/internals'

export type EditorPointHit = {
  readonly bufferRow: number
  readonly displayRow: number
  readonly source: DisplayTextRowSource
  readonly injectedTextRowId?: string
  readonly region: 'text' | 'gutter' | 'trailing'
  readonly offset: number | null
}

export type EditorMarkerHit = {
  readonly kind: 'space' | 'tab' | SuspiciousCharacterKind
  readonly offset: number
}
