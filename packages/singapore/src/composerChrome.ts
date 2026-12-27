import {
  createPlugin,
  textInput,
  type Editor,
  type EditorPlugin,
  type EditorViewScope,
} from '@singapore-editor/dom'
import './composer.css'

export type ComposerSubmitIntent = 'newline' | 'handled' | 'submit' | 'alternate'

export interface ComposerEnterContext {
  readonly event: KeyboardEvent
  readonly editor: Editor
  readonly touchKeyboard: boolean
  acceptSuggestion(): boolean
}

export type ComposerSubmitPolicy = (context: ComposerEnterContext) => ComposerSubmitIntent

export interface ComposerSubmitContext extends ComposerEnterContext {
  readonly intent: 'submit' | 'alternate'
}

export interface ComposerChromeOptions {
  readonly placeholder?: string
  /** The submitted text is copied once when the host handles a submission. */
  readonly onSubmit?: (text: string, context: ComposerSubmitContext) => void
  readonly acceptSuggestion?: (editor: Editor) => boolean
  readonly submitPolicy?: ComposerSubmitPolicy
}

interface MountedComposer {
  options: ComposerChromeOptions
  updatePlaceholder?: () => void
}

export const COMPOSER_CHROME_NAME = 'singapore.composer'

const composers = new WeakMap<EditorPlugin, MountedComposer>()

export function defaultComposerSubmitPolicy(context: ComposerEnterContext): ComposerSubmitIntent {
  if (context.event.shiftKey) return 'newline'
  if (context.acceptSuggestion()) return 'handled'
  if (context.touchKeyboard) return 'newline'
  return 'submit'
}

export function createComposerChrome(options: ComposerChromeOptions): EditorPlugin {
  const composer: MountedComposer = { options }
  const plugin = createPlugin({
    name: COMPOSER_CHROME_NAME,
    view: (scope) => mountComposerChrome(scope, composer),
  })
  composers.set(plugin, composer)
  return plugin
}

export function reconfigureComposerChrome(
  active: EditorPlugin,
  options: ComposerChromeOptions,
): boolean {
  const composer = composers.get(active)
  if (!composer) return false
  composer.options = options
  composer.updatePlaceholder?.()
  return true
}

function mountComposerChrome(scope: EditorViewScope, composer: MountedComposer): void {
  const { editor, view } = scope
  const input = editor.getInputElement()
  const placeholder = input.ownerDocument.createElement('span')
  placeholder.className = 'editor-composer-placeholder'
  placeholder.setAttribute('aria-hidden', 'true')
  view.viewportOverlayElement.append(placeholder)

  const updatePlaceholder = (): void => {
    const text = composer.options.placeholder ?? ''
    if (placeholder.textContent !== text) placeholder.textContent = text
    placeholder.hidden = text.length === 0 || scope.read(textInput).length > 0
    if (text.length > 0) input.setAttribute('aria-placeholder', text)
    else input.removeAttribute('aria-placeholder')
  }
  composer.updatePlaceholder = updatePlaceholder
  scope.watch(textInput, updatePlaceholder)

  const onKeydown = (event: KeyboardEvent): void => {
    handleComposerEnter(event, editor, composer.options)
  }
  input.addEventListener('keydown', onKeydown)
  scope.onDispose(() => {
    composer.updatePlaceholder = undefined
    input.removeEventListener('keydown', onKeydown)
    input.removeAttribute('aria-placeholder')
    placeholder.remove()
  })
}

function handleComposerEnter(
  event: KeyboardEvent,
  editor: Editor,
  options: ComposerChromeOptions,
): void {
  if (event.key !== 'Enter' || event.defaultPrevented || event.cancelBubble) return
  if (event.isComposing || event.keyCode === 229 || !editor.getKeymapContext().writable) return

  const context: ComposerEnterContext = {
    event,
    editor,
    touchKeyboard:
      editor
        .getInputElement()
        .ownerDocument.defaultView?.matchMedia('(pointer: coarse) and (hover: none)').matches ??
      false,
    acceptSuggestion: () => options.acceptSuggestion?.(editor) === true,
  }
  const policy = options.submitPolicy ?? defaultComposerSubmitPolicy
  const intent = policy(context)
  if (intent === 'newline') return
  if (intent !== 'handled' && !options.onSubmit) return

  event.preventDefault()
  event.stopPropagation()
  if (intent !== 'handled') options.onSubmit?.(editor.getText(), { ...context, intent })
}
