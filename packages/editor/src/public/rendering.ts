export { applyEditorTheme } from '../theme'
export {
  darkenEditorColor,
  editorColorReference,
  editorColorValue,
  editorThemesEqual,
  effectiveEditorTheme,
  resolveEditorThemeColor,
  firstEditorColor,
  lightenEditorColor,
  mergeEditorThemes,
  registerEditorColor,
  transparentEditorColor,
} from '@singapore-editor/core'
export type {
  EditorColorDefaults,
  EditorColorId,
  EditorColorTransform,
  EditorColorValue,
  EditorThemeType,
} from '@singapore-editor/core'
export {
  createInlineMap,
  inlineReplacementsForBufferRow,
  inlineRowForBufferRow,
  revealInlineMap,
  updateInlineMapForEdit,
} from '../text/inlineMap'
export type {
  InlineMap,
  InlineMapUpdate,
  InlineReplacementRange,
  InlineReplacementReveal,
  InlineReplacementSpec,
} from '../text/inlineMap'
export type {
  InlineColumnRange,
  InlineCursorStops,
  InlineReplacement,
  InlineReplacementRender,
  InlineRow,
  InlineRowSegment,
  MaterializedInlineRow,
} from '../text/displayTransforms'
export type { RangeText, TextContent } from '@singapore-editor/core'
export type { EditorSyntaxTheme, EditorSyntaxThemeColor, EditorTheme } from '@singapore-editor/core'
export { EDITOR_SYNTAX_COLOR_VARIABLES } from '@singapore-editor/core'
export {
  EDITOR_VSCODE_SYNTAX_SCOPE_MAPPINGS,
  editorThemeFromVscodeTheme,
  VSCODE_THEMES,
} from '@singapore-editor/core'
export type {
  EditorVscodeSyntaxScopeMapping,
  VscodeThemeColorMode,
  VscodeThemeDefinition,
  VscodeThemeLike,
  VscodeThemeRegistration,
  VscodeThemeTokenSetting,
} from '@singapore-editor/core'
export type {
  EditorCursorLineHighlightOptions,
  HiddenCharactersMode,
  VirtualizedFoldMarker,
  VirtualizedTextHighlightRange,
  VirtualizedTextHighlightStyle,
  VirtualizedTextRowDecoration,
} from '../virtualization'
export { scheduleFrame, type ScheduledFrame } from '../runtime/scheduleFrame'
