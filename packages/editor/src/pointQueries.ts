import type { DisplayTextRowSource } from './text/displayTransforms'
import type { SuspiciousCharacterKind } from './text/unicodeHighlight'

export type EditorPointHit = {
  readonly bufferRow: number
  readonly displayRow: number
  readonly source: DisplayTextRowSource
  readonly region: 'text' | 'gutter' | 'trailing'
  readonly offset: number | null
}

export type EditorMarkerHit = {
  readonly kind: 'space' | 'tab' | SuspiciousCharacterKind
  readonly offset: number
}
