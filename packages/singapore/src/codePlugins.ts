import {
  EDITOR_BRACKET_MATCH_PLUGIN_ID,
  EDITOR_DOCUMENT_LINK_PLUGIN_ID,
  EDITOR_OCCURRENCE_HIGHLIGHT_PLUGIN_ID,
  createBracketMatchPlugin,
  createDocumentLinkPlugin,
  createOccurrenceHighlightPlugin,
  type EditorBracketMatchPluginOptions,
  type EditorDocumentLinkPluginOptions,
  type EditorOccurrenceHighlightPluginOptions,
} from '@singapore-editor/dom'
import { createPluginFactory } from '@singapore-editor/dom/internals'

export const bracketMatching = createPluginFactory<EditorBracketMatchPluginOptions>({
  name: EDITOR_BRACKET_MATCH_PLUGIN_ID,
  create: createBracketMatchPlugin,
})
export const documentLinks = createPluginFactory<EditorDocumentLinkPluginOptions>({
  name: EDITOR_DOCUMENT_LINK_PLUGIN_ID,
  create: createDocumentLinkPlugin,
})
export const occurrenceHighlight = createPluginFactory<EditorOccurrenceHighlightPluginOptions>({
  name: EDITOR_OCCURRENCE_HIGHLIGHT_PLUGIN_ID,
  create: createOccurrenceHighlightPlugin,
})
