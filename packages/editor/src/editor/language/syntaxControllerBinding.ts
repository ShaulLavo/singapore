import type { EditorDisposable } from '@singapore-editor/core'
import { notifyRegistrationAdded } from '../../runtime/disposables'

export type SyntaxControllerInstaller<Factory> = {
  isInstalled(): boolean
  install(create: Factory, isActive: () => boolean): boolean
}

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

function cacheSyntaxControllerFactory<Factory extends (...args: never[]) => unknown>(
  binding: SyntaxControllerLoader<Factory>,
  factory: Factory,
): void {
  resolvedSyntaxControllerFactories.set(binding, factory)
}

function assertSyntaxControllerFactory<Factory extends (...args: never[]) => unknown>(
  factory: unknown,
): asserts factory is Factory {
  if (typeof factory !== 'function') throw new TypeError('Invalid syntax controller factory')
}

export async function loadSyntaxController<Factory extends (...args: never[]) => unknown>(
  installer: SyntaxControllerInstaller<Factory> | undefined,
  binding: SyntaxControllerLoader<Factory>,
  isActive: () => boolean,
  registration: EditorDisposable,
  onInstalled: () => void,
): Promise<void> {
  await Promise.resolve()
  if (!installer || !isActive() || installer.isInstalled()) return

  let create: Factory
  try {
    create = await binding.load()
    assertSyntaxControllerFactory(create)
  } catch (error) {
    if (!isActive() || installer.isInstalled()) return
    registration.dispose()
    throw error
  }

  if (!isActive() || installer.isInstalled()) return
  notifyRegistrationAdded(registration, () => {
    if (!installer.install(create, isActive)) return
    cacheSyntaxControllerFactory(binding, create)
    onInstalled()
  })
}
