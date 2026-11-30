import {
  EDITOR_BRACKET_MATCH_PLUGIN_ID,
  EDITOR_DOCUMENT_LINK_PLUGIN_ID,
  EDITOR_MERGE_CONFLICT_FEATURE_ID,
  EDITOR_OCCURRENCE_HIGHLIGHT_PLUGIN_ID,
  createBracketMatchPlugin,
  createDocumentLinkPlugin,
  createMergeConflictPlugin,
  createOccurrenceHighlightPlugin,
  defineEditorFeature,
  type EditorBracketMatchPluginOptions,
  type EditorDocumentLinkPluginOptions,
  type EditorFeature,
  type EditorKit,
  type EditorMergeConflictPluginOptions,
  type EditorOccurrenceHighlightPluginOptions,
  type EditorPlugin,
} from '@singapore-editor/dom'
import {
  createFoldGutterPlugin,
  createLineGutterPlugin,
  type FoldGutterPluginOptions,
  type LineGutterPluginOptions,
} from '@singapore-editor/gutters'
import { createEditorFindPlugin, type EditorFindOptions } from '@singapore-editor/find'
import {
  createTreeSitterLanguagePlugin,
  type TreeSitterLanguageContribution,
} from '@singapore-editor/tree-sitter'
import { diffFeature, type DiffOptions } from './diff'

type BuiltInOptions<T> = T | boolean

export interface CodeEditorOptions {
  readonly lineNumbers?: BuiltInOptions<LineGutterPluginOptions>
  readonly foldGutter?: BuiltInOptions<FoldGutterPluginOptions>
  readonly find?: BuiltInOptions<EditorFindOptions>
  readonly bracketMatching?: BuiltInOptions<EditorBracketMatchPluginOptions>
  readonly occurrenceHighlight?: BuiltInOptions<EditorOccurrenceHighlightPluginOptions>
  readonly documentLinks?: BuiltInOptions<EditorDocumentLinkPluginOptions>
  readonly mergeConflict?: BuiltInOptions<EditorMergeConflictPluginOptions>
  readonly minimap?: EditorFeature | false
  readonly scopeLines?: EditorFeature | false
  readonly lsp?: EditorFeature | false
  readonly languages?: readonly TreeSitterLanguageContribution[]
  readonly highlighter?: EditorFeature | false
  readonly diff?: DiffOptions | false
  readonly touchSelection?: boolean
  readonly wordWrap?: boolean
}

const CODE_LANGUAGES_NAME = 'singapore.code.languages'

export function codeEditor(options: CodeEditorOptions = {}): EditorKit {
  const features: EditorFeature[] = []
  addBuiltIn(features, 'line-gutter', createLineGutterPlugin, options.lineNumbers)
  addBuiltIn(features, 'fold-gutter', createFoldGutterPlugin, options.foldGutter)
  addBuiltIn(features, 'editor.find', createEditorFindPlugin, options.find)
  addBuiltIn(
    features,
    EDITOR_BRACKET_MATCH_PLUGIN_ID,
    createBracketMatchPlugin,
    options.bracketMatching,
  )
  addBuiltIn(
    features,
    EDITOR_OCCURRENCE_HIGHLIGHT_PLUGIN_ID,
    createOccurrenceHighlightPlugin,
    options.occurrenceHighlight,
  )
  addBuiltIn(
    features,
    EDITOR_DOCUMENT_LINK_PLUGIN_ID,
    createDocumentLinkPlugin,
    options.documentLinks,
  )
  addBuiltIn(
    features,
    EDITOR_MERGE_CONFLICT_FEATURE_ID,
    createMergeConflictPlugin,
    options.mergeConflict ?? false,
  )
  if (options.minimap) features.push(options.minimap)
  if (options.scopeLines) features.push(options.scopeLines)
  if (options.lsp) features.push(options.lsp)
  if (options.languages?.length) features.push(codeLanguages(options.languages))
  if (options.highlighter) features.push(options.highlighter)
  if (options.diff) features.push(diffFeature(options.diff))
  return {
    name: 'code',
    defaults: {
      wordWrap: options.wordWrap ?? false,
      touchSelection: options.touchSelection,
    },
    features,
  }
}

function addBuiltIn<T extends object>(
  features: EditorFeature[],
  name: string,
  create: (options?: T) => EditorPlugin,
  options: BuiltInOptions<T> | undefined,
): void {
  if (options === false) return
  features.push(
    defineEditorFeature({
      name,
      options: options === true ? undefined : options,
      create,
      equals: sameOptions,
    }),
  )
}

function codeLanguages(languages: readonly TreeSitterLanguageContribution[]): EditorFeature {
  return defineEditorFeature({
    name: CODE_LANGUAGES_NAME,
    options: languages,
    equals: (left, right) =>
      left.length === right.length && left.every((item, index) => item === right[index]),
    create: createCodeLanguages,
  })
}

function createCodeLanguages(languages: readonly TreeSitterLanguageContribution[]): EditorPlugin {
  return createTreeSitterLanguagePlugin(languages, { name: CODE_LANGUAGES_NAME })
}

function sameOptions<T extends object>(left: T | undefined, right: T | undefined): boolean {
  if (left === right) return true
  if (!left || !right) return false
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every(
    (key) =>
      Object.hasOwn(right, key) && Object.is(Reflect.get(left, key), Reflect.get(right, key)),
  )
}
