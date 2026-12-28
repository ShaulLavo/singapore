import type {
  EditorInlineReplacementProvider,
  EditorInlineReplacementProviderOptions,
  EditorPlugin,
} from './plugins'

/** Display alternative text, styles or widgets without changing the buffer.
 * Providers compose. Use trigger: 'edit' for ranges derived directly from text.
 */
export function inlineReplacements(
  provide: EditorInlineReplacementProvider,
  options?: EditorInlineReplacementProviderOptions,
): EditorPlugin {
  return {
    name: 'inlineReplacements',
    requiresRows: true,
    activate: (context) => context.registerInlineReplacementProvider(provide, options),
  }
}
