import type { DiffFile, DiffGutterSide } from '@singapore-editor/diff'
import type { HighlightingService, HighlightingThemeSource } from '../../src'

export function loanDiffSyntax(
  service: HighlightingService,
  file: DiffFile,
  theme: HighlightingThemeSource,
  side: DiffGutterSide = 'stacked',
) {
  const controller = new AbortController()
  const sources = service.borrowDiffSyntax(theme)({ file, side, signal: controller.signal })
  return { sources, dispose: () => controller.abort() }
}
