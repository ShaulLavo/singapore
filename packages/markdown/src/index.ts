export { markdownInlineReplacements, type MarkdownInlineReplacementOptions } from './replacements'
export type { MarkdownLinkTarget } from './linkDestination'
export { createMarkdownAuthoringPlugin } from './authoringPlugin'
export { createMarkdownPreviewPlugin, type MarkdownPreviewPluginOptions } from './projection'
export {
  createMarkdownPlugin,
  reconfigureMarkdownPlugin,
  MARKDOWN_PLUGIN_NAME,
  type MarkdownMode,
  type MarkdownPlugin,
  type MarkdownPluginOptions,
} from './plugin'
