import { normalizeEditorEditability } from './editorDocument'
import { editorSizing, type EditorSizing } from '../virtualization/viewport/editorHeight'
import {
  applyInputKind,
  normalizeGutterLeadingInset,
  normalizeRowGap,
  normalizeRowHeight,
} from '../virtualization/virtualizedTextViewHelpers'
import { normalizeHiddenCharactersMode } from '../virtualization/virtualizedTextViewHiddenCharacters'
import {
  type EditorSuspiciousCharactersOptions,
  normalizeSuspiciousCharactersOptions,
  sameSuspiciousCharactersOptions,
} from '../unicode/unicodeHighlight'
import type { EditorKeymapOptions } from '../keymap/presets'
import type { EditorSetSelectionOptions } from './view/selectionReveal'
import type {
  EditorEditability,
  EditorGutterScroll,
  EditorRangeDecoration,
  EditorScrollPosition,
} from './types'
import { SelectionAffinity, type EditorTheme } from '@singapore-editor/core'
import type {
  EditorInputKind,
  EditorWrapBreak,
  HiddenCharactersMode,
} from '../virtualization/virtualizedTextViewTypes'
import { RevealBlock } from '../virtualization/revealBlock'
import { GutterScrollMode } from '../virtualization/virtualizedTextViewTypes'

/**
 * React and Solid compare selection fields by value. Rebuilding the same range
 * on render leaves the caret alone. Call `setSelection` to select it again.
 */
export type EditorControlledSelection = EditorSetSelectionOptions & {
  readonly anchor: number
  readonly head?: number
}

type EditorControlledOptions = {
  readonly ariaLabel: string
  readonly inputKind: EditorInputKind
  readonly wordWrapBreak: EditorWrapBreak
  readonly detectIndentation?: boolean
  readonly editability?: EditorEditability
  readonly folding?: boolean
  readonly fontFamily?: string
  readonly fontSize?: number
  readonly gutterLeadingInset: number
  readonly gutterScroll?: EditorGutterScroll
  readonly hiddenCharacters?: HiddenCharactersMode
  readonly height: EditorSizing
  readonly keymap?: EditorKeymapOptions
  readonly lineHeight?: number
  readonly rangeDecorations?: readonly EditorRangeDecoration[]
  readonly rowGap?: number
  readonly scrollPosition?: EditorScrollPosition | null
  readonly selection?: EditorControlledSelection | null
  readonly suspiciousCharacters?: EditorSuspiciousCharactersOptions
  readonly tabMovesFocus?: boolean
  readonly tabSize?: number
  readonly theme?: EditorTheme | null
  readonly wordWrap?: boolean
}

export type EditorControlledOptionName = keyof EditorControlledOptions
type EditorControlledInputName = EditorControlledOptionName | 'maxHeight' | 'scrollMode'

type EditorControlledOptionValue = EditorControlledOptions[EditorControlledOptionName]

// Internal to the DOM package. All public writes to these settings go through update.
export const VIEW_SETTINGS = Symbol('view settings')

export type ViewSettings = {
  setWordWrapBreak(value: EditorWrapBreak): void
  setDetectIndentation(value: boolean): void
  setFontFamily(value: string | undefined): void
  setFontSize(value: number | undefined): void
  setGutterLeadingInset(value: number): void
  setGutterScroll(value: EditorGutterScroll): void
  setHeight(height: EditorSizing['height'], maxHeight?: number): void
  setHiddenCharacters(value: HiddenCharactersMode): void
  setLineHeight(value: number | undefined): void
  setRowGap(value: number): void
  setSuspiciousCharacters(value: EditorSuspiciousCharactersOptions): void
  setTabMovesFocus(value: boolean): void
  setTabSize(value: number | undefined): void
  setTheme(value: EditorTheme | null | undefined): void
  setWordWrap(value: boolean): boolean
}

export type EditorOptionTarget = {
  readonly [VIEW_SETTINGS]: ViewSettings
  getInputElement(): HTMLElement
  getTextSnapshot?(): { readonly length: number }
  setEditability(value: EditorEditability): void
  setFolding(value: boolean): void
  setKeymap(value: EditorKeymapOptions | undefined): void
  setRangeDecorations(value: readonly EditorRangeDecoration[]): void
  setScrollPosition(value: EditorScrollPosition): void
  setSelection(anchor: number, head?: number, options?: EditorSetSelectionOptions): void
}

type EditorOptionDefinition<K extends EditorControlledOptionName> = {
  readonly name: K
  // Read by nothing on the way to the editor: it stands next to the validator that has to
  // produce it, so the validator can be held to it.
  readonly defaultValue: EditorControlledOptions[K]
  // Whatever comes back reaches the editor unfiltered, so input the option cannot use has to
  // leave here as a value the option can live with rather than as a failure.
  validate(input: unknown): EditorControlledOptions[K]
  /**
   * Guards the setter call. Object identity is enough for the options whose setters already
   * compare contents before doing work; the ones a host rebuilds inline on every update compare
   * field by field, so an unchanged value never re-enters the editor and overrides the user.
   */
  equals(left: EditorControlledOptions[K], right: EditorControlledOptions[K]): boolean
  /**
   * `undefined` arrives here rather than being filtered out earlier, because its meaning is
   * per-option: where the setter is also the reset path it asks for the editor default, and
   * everywhere else it says this host does not control the option at all.
   *
   * Reports whether the value reached the editor, which is the only thing the change tracker can
   * safely remember: a value it turned away left the editor on whatever it had before.
   */
  applyTo(editor: EditorOptionTarget, value: EditorControlledOptions[K]): boolean
}

export type EditorOptionDescriptor<
  K extends EditorControlledOptionName = EditorControlledOptionName,
> = EditorOptionDefinition<K> & {
  // Handed out by position when the registry below is built, so it means nothing away from that
  // array — which is what lets change tracking keep its per-option state in a plain dense list.
  readonly id: number
  readInput(read: (name: EditorControlledInputName) => unknown): unknown
}

export type EditorOptionSync = {
  apply(editor: EditorOptionTarget | null, descriptor: EditorOptionDescriptor, input: unknown): void
  reset(): void
}

type OptionRequest = {
  readonly value: EditorControlledOptionValue
  state: 'queued' | 'unresolved' | 'applied' | 'consumed'
}

/**
 * Every option a host binding keeps in sync with a live editor.
 *
 * Bindings apply options by iterating this array instead of naming options one at a time: a list
 * written out by hand inside a binding drifts from the next binding's list without anything
 * noticing, because nothing relates the two.
 */
export const EDITOR_OPTION_DESCRIPTORS: readonly EditorOptionDescriptor[] = [
  defineOption({
    name: 'ariaLabel',
    defaultValue: 'Editor input',
    validate: (input) => (typeof input === 'string' ? input : 'Editor input'),
    equals: Object.is,
    applyTo: (editor, value) => {
      editor.getInputElement().setAttribute('aria-label', value)
      return true
    },
  }),
  defineOption({
    name: 'inputKind',
    defaultValue: 'code',
    validate: (input) => (input === 'prose' ? 'prose' : 'code'),
    equals: Object.is,
    applyTo: (editor, kind) => {
      applyInputKind(editor.getInputElement(), kind)
      return true
    },
  }),
  defineOption({
    name: 'wordWrapBreak',
    defaultValue: 'character',
    validate: (input) => (input === 'word' ? 'word' : 'character'),
    equals: Object.is,
    applyTo: (editor, value) => {
      editor[VIEW_SETTINGS].setWordWrapBreak(value)
      return true
    },
  }),
  defineOption({
    name: 'detectIndentation',
    defaultValue: true,
    validate: (input) => (typeof input === 'boolean' ? input : undefined),
    equals: Object.is,
    applyTo: (editor, enabled) => {
      if (enabled === undefined) return false
      editor[VIEW_SETTINGS].setDetectIndentation(enabled)
      return true
    },
  }),
  defineOption({
    name: 'folding',
    defaultValue: true,
    validate: (input) => (typeof input === 'boolean' ? input : undefined),
    equals: Object.is,
    applyTo: (editor, enabled) => {
      if (enabled === undefined) return false
      editor.setFolding(enabled)
      return true
    },
  }),
  defineOption({
    name: 'editability',
    defaultValue: 'editable',
    validate: (input) =>
      input === undefined ? undefined : normalizeEditorEditability(input as EditorEditability),
    equals: Object.is,
    applyTo: (editor, editability) => {
      if (editability === undefined) return false

      editor.setEditability(editability)
      return true
    },
  }),
  // Undefined is a value here, not "not controlled": it hands the font back to the stylesheet, so
  // a host that stops passing one does not leave the editor on the last size it was given.
  defineOption({
    name: 'fontFamily',
    defaultValue: undefined,
    validate: (input) => (typeof input === 'string' ? input : undefined),
    equals: Object.is,
    applyTo: (editor, fontFamily) => {
      editor[VIEW_SETTINGS].setFontFamily(fontFamily)
      return true
    },
  }),
  defineOption({
    name: 'fontSize',
    defaultValue: undefined,
    validate: (input) =>
      typeof input === 'number' && Number.isFinite(input) && input > 0 ? input : undefined,
    equals: Object.is,
    applyTo: (editor, fontSize) => {
      editor[VIEW_SETTINGS].setFontSize(fontSize)
      return true
    },
  }),
  // Undefined resets to no inset, so a host that stops passing one gets the flush gutter back.
  defineOption({
    name: 'gutterLeadingInset',
    defaultValue: 0,
    validate: (input) => normalizeGutterLeadingInset(typeof input === 'number' ? input : undefined),
    equals: Object.is,
    applyTo: (editor, inset) => {
      editor[VIEW_SETTINGS].setGutterLeadingInset(inset)
      return true
    },
  }),
  defineOption({
    name: 'gutterScroll',
    defaultValue: 'fixed',
    validate: (input) => (input === GutterScrollMode.content ? 'content' : 'fixed'),
    equals: Object.is,
    applyTo: (editor, mode) => {
      editor[VIEW_SETTINGS].setGutterScroll(mode ?? 'fixed')
      return true
    },
  }),
  defineOption({
    name: 'hiddenCharacters',
    defaultValue: 'show-on-selection',
    validate: (input) =>
      input === undefined
        ? undefined
        : normalizeHiddenCharactersMode(input as HiddenCharactersMode),
    equals: Object.is,
    applyTo: (editor, hiddenCharacters) => {
      if (hiddenCharacters === undefined) return false

      editor[VIEW_SETTINGS].setHiddenCharacters(hiddenCharacters)
      return true
    },
  }),
  defineOption({
    name: 'keymap',
    defaultValue: undefined,
    validate: (input) => (isRecord(input) ? (input as EditorKeymapOptions) : undefined),
    equals: Object.is,
    applyTo: (editor, keymap) => {
      editor.setKeymap(keymap)
      return true
    },
  }),
  // No default of its own: a host that names no row height gets the one the editor measures from
  // the font it was given, which is a number nothing here could have written down.
  defineOption({
    name: 'lineHeight',
    defaultValue: undefined,
    validate: (input) => (input === undefined ? undefined : normalizeRowHeight(input as number)),
    equals: Object.is,
    applyTo: (editor, lineHeight) => {
      editor[VIEW_SETTINGS].setLineHeight(lineHeight)
      return true
    },
  }),
  defineOption({
    name: 'rangeDecorations',
    defaultValue: [],
    validate: (input) => {
      if (input === undefined) return undefined

      return Array.isArray(input) ? (input as readonly EditorRangeDecoration[]) : []
    },
    equals: Object.is,
    applyTo: (editor, rangeDecorations) => {
      if (rangeDecorations === undefined) return false

      editor.setRangeDecorations(rangeDecorations)
      return true
    },
  }),
  defineOption({
    name: 'rowGap',
    defaultValue: 0,
    validate: (input) => (input === undefined ? undefined : normalizeRowGap(input as number)),
    equals: Object.is,
    applyTo: (editor, rowGap) => {
      if (rowGap === undefined) return false

      editor[VIEW_SETTINGS].setRowGap(rowGap)
      return true
    },
  }),
  defineOption({
    name: 'height',
    defaultValue: { height: 'container' },
    validate: (input) => {
      if (!isRecord(input)) return editorSizing(input)
      return editorSizing(input.height, input.maxHeight, input.scrollMode)
    },
    equals: (left, right) => left.height === right.height && left.maxHeight === right.maxHeight,
    applyTo: (editor, sizing) => {
      editor[VIEW_SETTINGS].setHeight(sizing.height, sizing.maxHeight)
      return true
    },
  }),
  defineOption({
    name: 'selection',
    defaultValue: null,
    validate: (input) => validateSelection(input),
    equals: (left, right) => selectionsEqual(left, right),
    applyTo: (editor, selection) => {
      if (!selection) return false
      // An async load may supply an empty controlled value before the file.
      // Leave the range unapplied so the next value can try it again.
      const length = editor.getTextSnapshot?.().length
      if (length !== undefined && !selectionFits(selection, length)) return false

      editor.setSelection(selection.anchor, selection.head, {
        affinity: selection.affinity,
        reveal: selection.reveal,
        revealBlock: selection.revealBlock,
        revealOffset: selection.revealOffset,
      })
      return true
    },
  }),
  // After the selection, whose reveal scrolls: a host driving both wants the position it asked
  // for, not the one the caret implied.
  defineOption({
    name: 'scrollPosition',
    defaultValue: null,
    validate: (input) => validateScrollPosition(input),
    equals: (left, right) => scrollPositionsEqual(left, right),
    applyTo: (editor, scrollPosition) => {
      if (!scrollPosition) return false

      editor.setScrollPosition(scrollPosition)
      return true
    },
  }),
  defineOption({
    name: 'suspiciousCharacters',
    defaultValue: normalizeSuspiciousCharactersOptions(undefined),
    validate: (input) =>
      isRecord(input)
        ? normalizeSuspiciousCharactersOptions(input as EditorSuspiciousCharactersOptions)
        : undefined,
    equals: sameSuspiciousCharactersOptions,
    applyTo: (editor, suspiciousCharacters) => {
      if (suspiciousCharacters === undefined) return false

      editor[VIEW_SETTINGS].setSuspiciousCharacters(suspiciousCharacters)
      return true
    },
  }),
  // Undefined resets to the default width rather than meaning "not controlled", for the same
  // reason as the font options.
  defineOption({
    name: 'tabSize',
    defaultValue: undefined,
    validate: (input) =>
      typeof input === 'number' && Number.isFinite(input) && input > 0 ? input : undefined,
    equals: Object.is,
    applyTo: (editor, tabSize) => {
      editor[VIEW_SETTINGS].setTabSize(tabSize)
      return true
    },
  }),
  defineOption({
    name: 'tabMovesFocus',
    defaultValue: false,
    validate: (input) => (typeof input === 'boolean' ? input : undefined),
    equals: Object.is,
    applyTo: (editor, tabMovesFocus) => {
      if (tabMovesFocus === undefined) return false

      editor[VIEW_SETTINGS].setTabMovesFocus(tabMovesFocus)
      return true
    },
  }),
  defineOption({
    name: 'theme',
    defaultValue: null,
    validate: (input) => (isRecord(input) ? (input as EditorTheme) : null),
    equals: Object.is,
    applyTo: (editor, theme) => {
      editor[VIEW_SETTINGS].setTheme(theme)
      return true
    },
  }),
  defineOption({
    name: 'wordWrap',
    defaultValue: false,
    validate: (input) => (typeof input === 'boolean' ? input : undefined),
    equals: Object.is,
    applyTo: (editor, wordWrap) => {
      if (wordWrap === undefined) return false

      editor[VIEW_SETTINGS].setWordWrap(wordWrap)
      return true
    },
  }),
].map((definition, id): EditorOptionDescriptor => ({
  ...definition,
  id,
  readInput: (read) =>
    definition.name === 'height'
      ? { height: read('height'), maxHeight: read('maxHeight'), scrollMode: read('scrollMode') }
      : read(definition.name),
}))

export function createEditorOptionSync(): EditorOptionSync {
  const { apply, reset } = createEditorOptionTracker()
  return { apply, reset }
}

/** A delayed write remains valid only until the host requests that option again. */
export function createEditorOptionTracker() {
  const latest: (OptionRequest | undefined)[] = []
  const selectionOption = EDITOR_OPTION_DESCRIPTORS.find((item) => item.name === 'selection')
  let settingSelection = false

  function write(
    editor: EditorOptionTarget,
    descriptor: EditorOptionDescriptor,
    value: EditorControlledOptionValue,
  ) {
    if (descriptor !== selectionOption) return descriptor.applyTo(editor, value)
    const previous = settingSelection
    settingSelection = true
    try {
      return descriptor.applyTo(editor, value)
    } finally {
      settingSelection = previous
    }
  }

  function prepare(descriptor: EditorOptionDescriptor, input: unknown, onNewRequest?: () => void) {
    const value = descriptor.validate(input)
    const previous = latest[descriptor.id]
    const same = previous && descriptor.equals(previous.value, value)
    const request: OptionRequest = {
      value,
      state: same ? previous.state : 'queued',
    }
    latest[descriptor.id] = request
    if (!same) onNewRequest?.()

    return (editor: EditorOptionTarget) => {
      if (request !== latest[descriptor.id]) return
      const before = request.state
      if (before === 'applied' || before === 'consumed') return
      const accepted = write(editor, descriptor, value)
      if (request.state === before) request.state = accepted ? 'applied' : 'unresolved'
    }
  }

  function apply(
    editor: EditorOptionTarget | null,
    descriptor: EditorOptionDescriptor,
    input: unknown,
  ) {
    if (editor) prepare(descriptor, input)(editor)
  }

  function reset() {
    latest.length = 0
  }

  function selectionRequest() {
    return selectionOption && latest[selectionOption.id]
  }

  // A pristine draft already has its only possible caret. A synchronous store
  // subscriber can render the first edit before its change event reaches us.
  function recordDraftSelection(input: unknown) {
    if (!selectionOption) return
    latest[selectionOption.id] = { value: selectionOption.validate(input), state: 'consumed' }
  }

  function caretMoved() {
    // The binding receives its own selection event before the setter returns.
    // A further move from the change listener belongs to the caller.
    if (settingSelection) {
      settingSelection = false
      return
    }
    consumeSelection()
  }

  function consumeSelection() {
    const request = selectionRequest()
    if (request) request.state = 'consumed'
  }

  function consumeInheritedSelection() {
    if (selectionRequest()?.state !== 'queued') consumeSelection()
  }

  function invalidateMissingRange(length: number) {
    const request = selectionRequest()
    if (request?.state !== 'applied') return
    const selection = validateSelection(request.value)
    if (selection && !selectionFits(selection, length)) request.state = 'unresolved'
  }

  return {
    apply,
    prepare,
    reset,
    caretMoved,
    recordDraftSelection,
    consumeSelection,
    consumeInheritedSelection,
    invalidateMissingRange,
  }
}

function selectionFits(selection: EditorControlledSelection, length: number): boolean {
  return Math.max(selection.anchor, selection.head ?? 0) <= length
}

function defineOption<K extends EditorControlledOptionName>(
  definition: EditorOptionDefinition<K>,
): EditorOptionDefinition<K> {
  return definition
}

function validateSelection(input: unknown): EditorControlledSelection | null {
  if (!isRecord(input)) return null

  const anchor = validateOffset(input.anchor)
  if (anchor === undefined) return null

  return {
    affinity: validateSelectionAffinity(input.affinity),
    anchor,
    head: validateOffset(input.head),
    reveal: typeof input.reveal === 'boolean' ? input.reveal : undefined,
    revealBlock: validateRevealBlock(input.revealBlock),
    revealOffset: validateOffset(input.revealOffset),
  }
}

function selectionsEqual(
  left: EditorControlledSelection | null | undefined,
  right: EditorControlledSelection | null | undefined,
): boolean {
  if (!left || !right) return left === right

  return (
    left.affinity === right.affinity &&
    left.anchor === right.anchor &&
    left.head === right.head &&
    left.reveal === right.reveal &&
    left.revealBlock === right.revealBlock &&
    left.revealOffset === right.revealOffset
  )
}

function validateRevealBlock(input: unknown): EditorControlledSelection['revealBlock'] {
  if (input === RevealBlock.nearest || input === RevealBlock.center || input === RevealBlock.end)
    return input
  if (input === RevealBlock.centerIfOutside) return input
  return undefined
}

function validateSelectionAffinity(input: unknown): EditorControlledSelection['affinity'] {
  if (input === SelectionAffinity.before || input === SelectionAffinity.after) return input
  return undefined
}

function validateScrollPosition(input: unknown): EditorScrollPosition | null {
  if (!isRecord(input)) return null

  const top = validateOffset(input.top)
  const left = validateOffset(input.left)
  if (top === undefined && left === undefined) return null

  return { top, left }
}

function scrollPositionsEqual(
  left: EditorScrollPosition | null | undefined,
  right: EditorScrollPosition | null | undefined,
): boolean {
  if (!left || !right) return left === right

  return left.top === right.top && left.left === right.left
}

function validateOffset(input: unknown): number | undefined {
  return typeof input === 'number' && Number.isFinite(input) ? input : undefined
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null
}
