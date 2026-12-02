export type SyntaxControllerLoader<Factory extends (...args: never[]) => unknown> = {
  load(): Promise<Factory>
}

// Cache resolved lazy syntax controller loaders so subsequent editors in the same process install
// the syntax controller synchronously and can adopt ready retained analysis on their first render.
const resolvedSyntaxControllerFactories = new WeakMap<object, (...args: never[]) => unknown>()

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

export function resolveSyntaxControllerSync<Factory extends (...args: never[]) => unknown>(
  binding: Factory | SyntaxControllerLoader<Factory>,
): Factory | undefined {
  if (typeof binding === 'function') return binding
  return resolvedSyntaxControllerFactories.get(binding) as Factory | undefined
}

export function cacheSyntaxControllerFactory<Factory extends (...args: never[]) => unknown>(
  binding: SyntaxControllerLoader<Factory>,
  factory: Factory,
): void {
  resolvedSyntaxControllerFactories.set(binding, factory)
}

export function assertSyntaxControllerFactory<Factory extends (...args: never[]) => unknown>(
  factory: unknown,
): asserts factory is Factory {
  if (typeof factory !== 'function') throw new TypeError('Invalid syntax controller factory')
}
