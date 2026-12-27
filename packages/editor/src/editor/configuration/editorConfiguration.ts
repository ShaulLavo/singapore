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
    | 'ariaLabel'
    | 'detectIndentation'
    | 'documentMode'
    | 'editability'
    | 'readOnly'
    | 'folding'
    | 'fontFamily'
    | 'fontSize'
    | 'gutterLeadingInset'
    | 'gutterScroll'
    | 'height'
    | 'hiddenCharacters'
    | 'inputLabel'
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

type Patchable = Omit<
  EditorConfigurationOptions,
  'kit' | 'features' | 'editability' | 'documentMode' | 'languageId' | 'scrollMode' | 'inputLabel'
>

/** Apply only supplied settings. An explicit undefined resets the option to its default. */
export type EditorPatch = {
  readonly [K in keyof Patchable]?: Patchable[K] | undefined
} & { readonly defaultText?: never; readonly session?: never }

export function editorEditability(options: Pick<EditorOptions, 'readOnly' | 'editability'>) {
  if (options.readOnly || options.editability === 'readonly') return 'readonly'
  if (options.readOnly === false) return 'editable'
  return options.editability
}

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
    { value: ViewOption; resetOnRemoval: boolean }
  >()
  private sizing: Pick<EditorOptions, 'height' | 'maxHeight' | 'scrollMode'>

  constructor(options: EditorConfigurationOptions) {
    this.sizing = requestedSizing(options)
    for (const descriptor of VIEW_OPTIONS)
      this.applied.set(descriptor, configurationValue(options, descriptor))
  }

  patch(editor: EditorOptionTarget, patch: EditorPatch): void {
    const resize = Object.hasOwn(patch, 'height') || Object.hasOwn(patch, 'maxHeight')
    if (Object.hasOwn(patch, 'height'))
      this.sizing = { height: patch.height, maxHeight: this.sizing.maxHeight }
    if (Object.hasOwn(patch, 'maxHeight'))
      this.sizing = { ...this.sizing, maxHeight: patch.maxHeight }
    for (const descriptor of VIEW_OPTIONS) {
      const key = descriptor.name === 'editability' ? 'readOnly' : descriptor.name
      if (!Object.hasOwn(patch, key) && !(key === 'height' && resize)) continue
      const input = key === 'height' ? this.sizing : readConfigurationOption(patch, descriptor.name)
      const value = descriptor.validate(input ?? descriptor.defaultValue)
      if (descriptor.applyTo(editor, value))
        this.applied.set(descriptor, { value, resetOnRemoval: key === 'readOnly' })
    }
  }

  apply(editor: EditorOptionTarget, next: EditorConfigurationOptions): void {
    this.sizing = requestedSizing(next)
    for (const descriptor of VIEW_OPTIONS) {
      const previous = this.applied.get(descriptor)
      const current = configurationValue(next, descriptor)
      this.applied.set(descriptor, current)
      if (previous && descriptor.equals(previous.value, current.value)) continue
      if (descriptor.applyTo(editor, current.value)) continue
      if (previous?.resetOnRemoval) descriptor.applyTo(editor, descriptor.defaultValue)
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
  const resetOnRemoval =
    kitDefault || (descriptor.name === 'editability' && options.readOnly !== undefined)
  return { value, resetOnRemoval }
}

function readConfigurationOption(options: EditorConfigurationOptions, name: string): unknown {
  if (name === 'ariaLabel') return options.ariaLabel ?? options.inputLabel
  const value: unknown =
    name === 'editability' ? editorEditability(options) : Reflect.get(options, name)
  if (value !== undefined) return value
  const defaults = options.kit?.defaults
  return defaults ? Reflect.get(defaults, name) : undefined
}

function requestedSizing(options: EditorConfigurationOptions) {
  const defaults = options.kit?.defaults
  return {
    height: options.height ?? defaults?.height,
    maxHeight: options.maxHeight ?? defaults?.maxHeight,
    scrollMode: options.scrollMode ?? defaults?.scrollMode,
  }
}
