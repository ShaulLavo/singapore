import type { EditorSyntaxControllerFactory } from './syntaxController'

type SyntaxControllerLoader = {
  load(): Promise<EditorSyntaxControllerFactory>
}

// Cache resolved lazy syntax controller loaders so subsequent editors in the same process install
// the syntax controller synchronously and can adopt ready retained analysis on their first render.
const resolvedSyntaxControllerFactories = new WeakMap<
  SyntaxControllerLoader,
  EditorSyntaxControllerFactory
>()

export function checkSyntaxControllerBinding(binding: unknown): void {
  if (typeof binding === 'function') return
  if (
    typeof binding === 'object' &&
    binding !== null &&
    'load' in binding &&
    typeof binding.load === 'function'
  )
    return
  throw new TypeError(
    'Pass createEditorSyntaxController when registering a syntax or highlighter provider',
  )
}

export function resolveSyntaxControllerSync(
  binding: EditorSyntaxControllerFactory | SyntaxControllerLoader,
): EditorSyntaxControllerFactory | undefined {
  return typeof binding === 'function' ? binding : resolvedSyntaxControllerFactories.get(binding)
}

export function cacheSyntaxControllerFactory(
  binding: SyntaxControllerLoader,
  factory: EditorSyntaxControllerFactory,
): void {
  resolvedSyntaxControllerFactories.set(binding, factory)
}

export async function loadSyntaxControllerFactory(
  binding: SyntaxControllerLoader,
): Promise<EditorSyntaxControllerFactory> {
  const create = await binding.load()
  if (typeof create !== 'function') throw new TypeError('Invalid syntax controller factory')
  return create
}
