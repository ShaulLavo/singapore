import {
  EDITOR_OPTION_DESCRIPTORS,
  type EditorOptionDescriptor,
  type EditorOptionTarget,
} from '../optionDescriptors'
import type { EditorOptions } from '../types'

const DOCUMENT_OPTIONS = new Set(['rangeDecorations', 'selection', 'scrollPosition'])

type EditorFeatureOptions = Pick<EditorOptions, 'kit' | 'features' | 'plugins'>

export type EditorConfigurationOptions = EditorFeatureOptions &
  Pick<
    EditorOptions,
    | 'detectIndentation'
    | 'documentMode'
    | 'editability'
    | 'folding'
    | 'fontFamily'
    | 'fontSize'
    | 'gutterLeadingInset'
    | 'gutterScroll'
    | 'height'
    | 'hiddenCharacters'
    | 'keymap'
    | 'languageId'
    | 'lineHeight'
    | 'maxHeight'
    | 'rowGap'
    | 'scrollMode'
    | 'suspiciousCharacters'
    | 'theme'
    | 'tabMovesFocus'
    | 'tabSize'
    | 'wordWrap'
  >

export function editorOptionsWithKitDefaults(options: EditorOptions): EditorOptions {
  if (!options.kit?.defaults) return options
  const defaults = options.kit.defaults
  const effective = { ...defaults, ...options }
  for (const [key, value] of Object.entries(defaults)) {
    if (Reflect.get(effective, key) === undefined) Reflect.set(effective, key, value)
  }
  return { ...effective, kit: options.kit, features: options.features, plugins: options.plugins }
}

export function editorDocumentDefaults(options: EditorConfigurationOptions) {
  const defaults = options.kit?.defaults
  return {
    documentMode: options.documentMode ?? defaults?.documentMode,
    languageId: options.languageId === undefined ? defaults?.languageId : options.languageId,
  }
}

type ViewOption = ReturnType<EditorOptionDescriptor['validate']>

const VIEW_OPTIONS = EDITOR_OPTION_DESCRIPTORS.filter(({ name }) => !DOCUMENT_OPTIONS.has(name))

export class EditorConfiguration {
  private readonly applied = new Map<
    EditorOptionDescriptor,
    { value: ViewOption; kitDefault: boolean }
  >()

  constructor(options: EditorConfigurationOptions) {
    for (const descriptor of VIEW_OPTIONS)
      this.applied.set(descriptor, configurationValue(options, descriptor))
  }

  apply(editor: EditorOptionTarget, next: EditorConfigurationOptions): void {
    for (const descriptor of VIEW_OPTIONS) {
      const previous = this.applied.get(descriptor)
      const current = configurationValue(next, descriptor)
      this.applied.set(descriptor, current)
      if (previous && descriptor.equals(previous.value, current.value)) continue
      if (descriptor.applyTo(editor, current.value)) continue
      if (previous?.kitDefault) descriptor.applyTo(editor, descriptor.defaultValue)
    }
  }
}

function configurationValue(
  options: EditorConfigurationOptions,
  descriptor: EditorOptionDescriptor,
) {
  const value = descriptor.validate(
    descriptor.readInput((key) => readConfigurationOption(options, key)),
  )
  const defaults = options.kit?.defaults
  const kitDefault = defaults !== undefined && Reflect.get(defaults, descriptor.name) !== undefined
  return { value, kitDefault }
}

function readConfigurationOption(options: EditorConfigurationOptions, name: string): unknown {
  const value: unknown = Reflect.get(options, name)
  if (value !== undefined) return value
  const defaults = options.kit?.defaults
  return defaults ? Reflect.get(defaults, name) : undefined
}
