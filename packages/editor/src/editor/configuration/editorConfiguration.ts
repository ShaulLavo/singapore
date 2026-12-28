import {
  EDITOR_OPTION_DESCRIPTORS,
  type EditorOptionDescriptor,
  type EditorOptionTarget,
} from '../optionDescriptors'
import type { EditorOptions } from '../types'

const DOCUMENT_OPTIONS = new Set(['rangeDecorations', 'selection', 'scrollPosition'])

/** Framework renders supply the complete controlled option set, including removals. */
export const APPLY_BINDING_OPTIONS = Symbol('apply binding options')

export type EditorConfigurationOptions = Pick<
  EditorOptions,
  | 'plugins'
  | 'inputKind'
  | 'wordWrapBreak'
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

type Patchable = Omit<EditorConfigurationOptions, 'editability' | 'scrollMode' | 'inputLabel'>

/** Apply only supplied settings. An explicit undefined resets the option to its default. */
export type EditorPatch = {
  readonly [K in keyof Patchable]?: Patchable[K] | undefined
} & { readonly defaultText?: never; readonly session?: never }

export function editorEditability(options: Pick<EditorOptions, 'readOnly' | 'editability'>) {
  if (options.readOnly || options.editability === 'readonly') return 'readonly'
  if (options.readOnly === false) return 'editable'
  return options.editability
}

export function validateEditorOptions(options: EditorConfigurationOptions): void {
  if (Object.hasOwn(options, 'kit') || Object.hasOwn(options, 'features'))
    throw new TypeError(
      'Pass a preset directly to new Editor(host, preset) or spread it into your options and use plugins.',
    )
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
  const resetOnRemoval =
    (descriptor.name === 'editability' && options.readOnly !== undefined) ||
    (descriptor.name === 'wordWrap' && options.wordWrap !== undefined)
  return { value, resetOnRemoval }
}

function readConfigurationOption(options: EditorConfigurationOptions, name: string): unknown {
  if (name === 'ariaLabel') return options.ariaLabel ?? options.inputLabel
  if (name === 'editability') return editorEditability(options)
  return Reflect.get(options, name)
}

function requestedSizing({ height, maxHeight, scrollMode }: EditorConfigurationOptions) {
  return { height, maxHeight, scrollMode }
}
