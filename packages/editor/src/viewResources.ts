import { type EditorDisposable, EditorDisposableStore } from '@singapore-editor/core'
import { completeDocumentCleanup } from '@singapore-editor/core/internals'

type ViewResourceFactory<TContext, T extends EditorDisposable> = (context: TContext) => T

export type EditorViewResourceLease<T extends EditorDisposable> = EditorDisposable & {
  readonly value: T
}

type ViewResource = {
  readonly value: EditorDisposable
  readonly dispose: () => void
  references: number
}

export class EditorViewResources<TContext> {
  private readonly resources = new Map<
    ViewResourceFactory<TContext, EditorDisposable>,
    ViewResource | null
  >()

  constructor(private readonly createContext: (registrations: EditorDisposableStore) => TContext) {}

  acquire<T extends EditorDisposable>(
    create: ViewResourceFactory<TContext, T>,
  ): EditorViewResourceLease<T> {
    const existing = this.resources.get(create)
    if (existing === null) throw new Error('Editor view resource is already being created')
    const resource = existing ?? this.create(create)
    resource.references++
    let released = false
    return {
      // The factory is the key, so each entry holds the return type of that factory.
      value: resource.value as T,
      dispose: () => {
        if (released) return
        released = true
        if (--resource.references > 0) return
        this.resources.delete(create)
        resource.dispose()
      },
    }
  }

  private create(create: ViewResourceFactory<TContext, EditorDisposable>): ViewResource {
    const registrations = new EditorDisposableStore()
    this.resources.set(create, null)
    try {
      const value = create(this.createContext(registrations))
      const resource = {
        value,
        dispose: () =>
          completeDocumentCleanup([() => registrations.dispose(), () => value.dispose()]),
        references: 0,
      }
      this.resources.set(create, resource)
      return resource
    } catch (error) {
      this.resources.delete(create)
      try {
        registrations.dispose()
      } catch {
        // Report the factory error even if rollback also fails.
      }
      throw error
    }
  }
}
