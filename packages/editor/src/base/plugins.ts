import type {
  EditorPluginContext,
  EditorOptions,
  EditorPlugin,
  EditorPluginView,
  EditorRowMap,
  EditorUpdate,
} from './types'

type Installed = { readonly plugin: EditorPlugin; readonly view: EditorPluginView }

export class PluginSet {
  private active: readonly Installed[] = []
  private changing = false
  private disposed = false

  constructor(
    private readonly editor: EditorPluginContext,
    private readonly onError: EditorOptions['onPluginError'],
  ) {}

  get rowMap(): EditorRowMap | undefined {
    return this.active.find(({ view }) => view.rowMap)?.view.rowMap
  }

  get multipleSelections(): boolean {
    return this.active.some(({ view }) => view.multipleSelections)
  }

  add(plugin: EditorPlugin) {
    if (this.disposed || this.active.some((item) => item.plugin === plugin)) return { dispose() {} }
    this.set(this.active.map((item) => item.plugin).concat(plugin))
    const installed = this.active.at(-1)
    return {
      dispose: () => {
        if (installed && this.active.includes(installed)) this.remove(plugin)
      },
    }
  }

  remove(plugin: EditorPlugin): boolean {
    const keep = this.active.filter((item) => item.plugin !== plugin)
    if (keep.length === this.active.length) return false
    this.set(keep.map((item) => item.plugin))
    return true
  }

  set(plugins: readonly EditorPlugin[]): void {
    if (this.disposed) return
    if (this.changing) throw new Error('Cannot reconfigure plugins during activation')
    this.changing = true
    try {
      this.replace(plugins)
    } finally {
      this.changing = false
      // Removal and rollback may both touch attributes owned by a retained plugin.
      this.editor.requestLayout()
    }
  }

  private replace(plugins: readonly EditorPlugin[]): void {
    const previous = new Map(this.active.map((item) => [item.plugin, item]))
    const next: Installed[] = []
    const added: Installed[] = []
    try {
      for (const plugin of new Set(plugins)) {
        const item = previous.get(plugin) ?? { plugin, view: plugin.activate(this.editor) }
        if (!previous.delete(plugin)) added.push(item)
        next.push(item)
      }
      if (next.filter(({ view }) => view.rowMap).length > 1)
        throw new Error('Only one plugin can map editor rows')
    } catch (error) {
      release(added)
      throw error
    }
    if (this.disposed) return release(added)
    this.active = next
    release(Array.from(previous.values()))
  }

  dispatch(command: string): boolean {
    for (const { view } of this.active) {
      const handlers = view.commands
      if (handlers && Object.hasOwn(handlers, command) && handlers[command]!()) return true
    }
    return false
  }

  keydown(event: KeyboardEvent): boolean {
    return this.active.some(({ view }) => view.keydown?.(event))
  }

  pointerdown(event: PointerEvent): boolean {
    return this.active.some(({ view }) => view.pointerdown?.(event))
  }

  update(update: EditorUpdate): void {
    for (const item of this.active) {
      if (!this.active.includes(item)) continue
      try {
        item.view.update?.(update)
      } catch (error) {
        this.report(error, item.plugin)
      }
    }
  }

  private report(error: unknown, plugin: EditorPlugin): void {
    if (!this.onError) return reportFailure(error)
    try {
      this.onError(error, plugin)
    } catch (failure) {
      reportFailure(failure)
    }
  }

  dispose(): void {
    this.disposed = true
    const previous = this.active
    this.active = []
    release(previous)
  }
}

function reportFailure(error: unknown): void {
  if (typeof globalThis.reportError === 'function') return globalThis.reportError(error)
  console.error(error)
}

function release(items: readonly Installed[]): void {
  let failure: unknown
  for (const { view } of items.toReversed()) {
    try {
      view.dispose?.()
    } catch (error) {
      failure ??= error
    }
  }
  if (failure) throw failure
}
