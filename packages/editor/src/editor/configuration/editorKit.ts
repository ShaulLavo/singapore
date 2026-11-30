import type { EditorPlugin } from '../../plugins'
import type { EditorFeature } from '../types'

type FeatureDefinition<TOptions> = {
  readonly name: string
  readonly options: TOptions
  readonly equals?: (a: TOptions, b: TOptions) => boolean
  readonly create: (options: TOptions) => EditorPlugin
  readonly reconfigure?: (active: EditorPlugin, next: TOptions, prev: TOptions) => boolean
}

const definitions = new WeakMap<
  EditorFeature,
  { readonly create: unknown; readonly options: unknown }
>()

/**
 * Describes one plugin without creating it. Keep the factory stable across
 * descriptors with the same options type. Give its plugin the same name and
 * acquire editor resources in the plugin's lifecycle.
 * Options are immutable. Compare inline option objects with `equals`.
 */
export function defineEditorFeature<TOptions>(spec: FeatureDefinition<TOptions>): EditorFeature {
  const { name, options, create, equals = Object.is, reconfigure } = spec
  const feature: EditorFeature = {
    name,
    create: () => create(options),
    reconfigure(active, previous) {
      const definition = definitions.get(previous)
      if (definition?.create !== create) return false

      // The shared factory is the private key for this option contract.
      const prev = definition.options as TOptions
      return equals(options, prev) || (reconfigure?.(active, options, prev) ?? false)
    },
  }
  definitions.set(feature, { create, options })
  return feature
}
