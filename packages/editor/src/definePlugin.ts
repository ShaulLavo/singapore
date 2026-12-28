import type { EditorDisposable } from '@singapore-editor/core'
import { createScopedPlugin, type EditorViewScope } from './createPlugin'
import { createPluginFactory, type PluginFactory } from './editor/configuration/pluginRequests'
import type { EditorPlugin } from './plugins'

export type PluginScope = Omit<EditorViewScope, 'editor'>

export interface PluginOptions<Options extends object> {
  get<K extends keyof Options>(key: K): Options[K]
  /** Run now and when the field changes. The view owns this subscription. */
  watch<K extends keyof Options>(key: K, listener: (value: Options[K]) => void): EditorDisposable
}

type Comparators<Options extends object> = {
  readonly [K in keyof Options]?: (left: Options[K], right: Options[K]) => boolean
}

export type PluginDefinition<Options extends object> = {
  readonly name: string
  readonly equals?: Comparators<Options>
  readonly restartOn?: readonly (keyof Options)[]
  readonly requiresRows?: boolean
  /** Hold this view read-only while requested, including during setup failure or conflict. */
  readonly requiresReadOnly?: boolean | ((options: Readonly<Options>) => boolean)
  setup(scope: PluginScope, options: PluginOptions<Options>): void | (() => void)
}

function equalField<T extends object, K extends keyof T>(
  comparators: Comparators<T> | undefined,
  key: K,
  left: T,
  right: T,
) {
  const equals = comparators?.[key] ?? Object.is
  return equals(left[key], right[key])
}

class LiveOptions<T extends object> implements PluginOptions<T> {
  private readonly listeners = new Set<{ key: keyof T; run: () => void }>()

  constructor(private current: T) {}

  get<K extends keyof T>(key: K): T[K] {
    return this.current[key]
  }

  watch<K extends keyof T>(key: K, listener: (value: T[K]) => void): EditorDisposable {
    const entry = { key, run: () => listener(this.get(key)) }
    this.listeners.add(entry)
    entry.run()
    return { dispose: () => this.listeners.delete(entry) }
  }

  update(next: T, equals: Comparators<T> | undefined): void {
    const previous = this.current
    this.current = next
    for (const entry of Array.from(this.listeners)) {
      if (this.listeners.has(entry) && !equalField(equals, entry.key, next, previous)) entry.run()
    }
  }

  bind(scope: PluginScope): PluginOptions<T> {
    let active = true
    scope.onDispose(() => {
      active = false
      this.listeners.clear()
    })
    return {
      get: (key) => this.get(key),
      watch: (key, listener) => (active ? this.watch(key, listener) : { dispose() {} }),
    }
  }
}

/** Define a factory once. Setup and options belong to each mounted view independently. */
export function definePlugin<Options extends object = Record<never, never>>(
  definition: PluginDefinition<Options>,
): PluginFactory<Options> {
  const { name, requiresRows, setup, equals, restartOn } = definition
  const instances = new WeakMap<EditorPlugin, LiveOptions<Options>>()
  return createPluginFactory<Options>({
    name,
    requiresReadOnly: definition.requiresReadOnly,
    equals(left, right) {
      const keys = Object.keys(left) as (keyof Options)[]
      return (
        keys.length === Object.keys(right).length &&
        keys.every((key) => Object.hasOwn(right, key) && equalField(equals, key, left, right))
      )
    },
    create(initial, onFailure) {
      const options = new LiveOptions(initial)
      const plugin = createScopedPlugin(
        {
          name,
          requiresRows,
          view: (scope) => mount(scope, options, setup, onFailure),
        },
        (error) => onFailure('update', error),
      )
      instances.set(plugin, options)
      return plugin
    },
    restart: (next, previous) =>
      restartOn?.some((key) => !equalField(equals, key, next, previous)) ?? false,
    reconfigure(plugin, next) {
      const options = instances.get(plugin)
      if (!options) return false
      options.update(next, equals)
      return true
    },
  })
}

// Initial views can start after the host has already activated the plugin.
function mount<T extends object>(
  { editor: _editor, ...scope }: EditorViewScope,
  options: LiveOptions<T>,
  setup: PluginDefinition<T>['setup'],
  onSetupFailure: () => void,
) {
  try {
    const cleanup = setup(scope, options.bind(scope))
    if (cleanup) scope.onDispose(cleanup)
  } catch (error) {
    onSetupFailure()
    throw error
  }
}
