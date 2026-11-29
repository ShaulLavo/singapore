import { type EditorColorId, type EditorTheme, type EditorThemeType } from '@singapore-editor/core'
import {
  compileEditorColorValue,
  EDITOR_THEME_COLORS,
  EDITOR_SYNTAX_THEME_COLORS,
  editorColorVariable,
  editorColorDefault,
  editorColorRegistrations,
  isEditorColorRegistered,
  onEditorColorRegistration,
  type RegisteredEditorColor,
} from '@singapore-editor/core/internals'
import { SharedStyleRules } from './style-utils'

const EDITOR_THEME_TYPE_ATTRIBUTE = 'data-editor-theme-type'
// Defaults are declared on the themed element rather than on the document root because a transform
// reads its inputs where its own declaration sits: on the host, a reference resolves against the
// package stylesheet and against the theme's own values, both of which land on that same element.
const EDITOR_COLORS_ATTRIBUTE = 'data-editor-colors'

const EDITOR_THEME_TYPES = [
  'light',
  'dark',
  'highContrast',
] as const satisfies ReadonlyArray<EditorThemeType>

const EDITOR_THEME_TYPE_ATTRIBUTE_VALUES = {
  light: 'light',
  dark: 'dark',
  highContrast: 'high-contrast',
} as const satisfies Record<EditorThemeType, string>

const editorColorRulesByDocument = new WeakMap<Document, SharedStyleRules>()
// The variables a theme wrote for ids the registry did not know, so clearing that theme can find
// them again — the registry walk cannot, and an id that is still unregistered by then would
// otherwise leave its value behind for the next theme to inherit.
const unregisteredEditorColorVariables = new WeakMap<HTMLElement, readonly string[]>()
// A colour can be registered long after a document has been themed, so the sheets already built have
// to be reachable from here — but only for as long as their documents are. A sheet holds its
// document, so holding the sheet strongly would pin every document an editor was ever themed in:
// harmless for a host with one, a detached tree per pop-out for a host that prints or opens windows.
const liveEditorColorRules = new Set<WeakRef<SharedStyleRules>>()
const collectedEditorColorRules = new FinalizationRegistry<WeakRef<SharedStyleRules>>((ref) => {
  liveEditorColorRules.delete(ref)
})

onEditorColorRegistration((registered) => {
  for (const ref of liveEditorColorRules) {
    // Collection is what normally drops an entry; deref covers the window between the sheet dying
    // and the registry getting round to saying so.
    const rules = ref.deref()
    if (!rules) {
      liveEditorColorRules.delete(ref)
      continue
    }

    acquireEditorColorRule(rules, registered)
    rules.flush()
  }
})

export function applyEditorTheme(
  element: HTMLElement,
  theme: EditorTheme | null | undefined,
): void {
  ensureEditorColorRules(element.ownerDocument)
  clearEditorTheme(element)
  element.setAttribute(EDITOR_COLORS_ATTRIBUTE, '')
  if (!theme) return

  for (const { key, id } of EDITOR_THEME_COLORS) {
    setOptionalEditorColor(element, id, theme[key])
  }

  for (const { key, id } of EDITOR_SYNTAX_THEME_COLORS) {
    setOptionalEditorColor(element, id, theme.syntax?.[key])
  }

  // A contributed id is themed by name, often before the package that registers it has finished
  // loading, so the value is written whether or not the id is known yet — both sides derive the
  // variable from the id the same way, so a registration that lands later finds the value already
  // sitting on the element. Registration is only needed for clearing, which walks the registry, so
  // the variables written for ids it has never heard of are remembered against the element instead.
  if (theme.colors) {
    const unregistered: string[] = []
    for (const [id, value] of Object.entries(theme.colors)) {
      setOptionalEditorColor(element, id, value)
      if (!isEditorColorRegistered(id)) unregistered.push(editorColorVariable(id))
    }
    if (unregistered.length > 0) unregisteredEditorColorVariables.set(element, unregistered)
  }

  if (theme.type) {
    element.setAttribute(
      EDITOR_THEME_TYPE_ATTRIBUTE,
      EDITOR_THEME_TYPE_ATTRIBUTE_VALUES[theme.type],
    )
  }
}

function clearEditorTheme(element: HTMLElement): void {
  for (const { variable } of editorColorRegistrations()) element.style.removeProperty(variable)

  const unregistered = unregisteredEditorColorVariables.get(element)
  if (unregistered) {
    for (const variable of unregistered) element.style.removeProperty(variable)
    unregisteredEditorColorVariables.delete(element)
  }

  element.removeAttribute(EDITOR_THEME_TYPE_ATTRIBUTE)
}

function setOptionalEditorColor(
  element: HTMLElement,
  id: EditorColorId,
  value: string | undefined,
): void {
  if (value === undefined) return
  element.style.setProperty(editorColorVariable(id), value)
}

// Registration happens while a package is still being imported, long before there is a document to
// write to, so each document picks up the registry as it is when its first editor is themed and
// stays on the list to be topped up by whatever registers after that.
function ensureEditorColorRules(doc: Document): void {
  const existing = editorColorRulesByDocument.get(doc)
  if (existing) {
    // Theming is the one moment this module is certain to run against a live document, so it is
    // where a sheet a host has torn out of the head is written back. Settling for the pending batch
    // would leave it gone until some unrelated registration happened to dirty the set again.
    existing.restore()
    return
  }

  const rules = new SharedStyleRules(doc)
  editorColorRulesByDocument.set(doc, rules)
  const ref = new WeakRef(rules)
  liveEditorColorRules.add(ref)
  collectedEditorColorRules.register(rules, ref)
  for (const registered of editorColorRegistrations()) acquireEditorColorRule(rules, registered)
  rules.flush()
}

function acquireEditorColorRule(rules: SharedStyleRules, registered: RegisteredEditorColor): void {
  const text = editorColorDefaultRules(registered)
  if (text.length === 0) return

  rules.acquire(registered.id, text)
}

/**
 * Emits a registered colour's defaults as CSS rather than resolving them in TypeScript, so a
 * transform re-derives itself when the colour it reads is overridden — the engine recomputes
 * `color-mix` and `var` fallbacks on its own, with no recompute path of ours to keep correct.
 *
 * Every theme type is emitted at once: first the unconditional light fallback, then high contrast
 * under forced colours, then the same values keyed by declared type, so a theme that names its type
 * wins for its own editor. That order is the whole mechanism: the selectors weigh the same, so the
 * ones written last are the ones that win.
 */
function editorColorDefaultRules(registered: RegisteredEditorColor): string {
  const fallbackRules: string[] = []
  const preferenceRules: string[] = []
  const attributeRules: string[] = []

  for (const type of EDITOR_THEME_TYPES) {
    const value = editorColorDefault(registered.defaults, type)
    if (value === undefined) continue

    const declaration = `${registered.variable}: ${compileEditorColorValue(value)};`
    const rule = `[${EDITOR_COLORS_ATTRIBUTE}] { ${declaration} }`
    if (type === 'light') fallbackRules.push(rule)
    else if (type === 'highContrast')
      preferenceRules.push(`@media (forced-colors: active) { ${rule} }`)
    attributeRules.push(
      `[${EDITOR_THEME_TYPE_ATTRIBUTE}='${EDITOR_THEME_TYPE_ATTRIBUTE_VALUES[type]}'] { ${declaration} }`,
    )
  }

  return fallbackRules.concat(preferenceRules, attributeRules).join('\n')
}
