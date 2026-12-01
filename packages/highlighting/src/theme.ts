import type { EditorTheme, VscodeTheme, VscodeThemeTokenSetting } from '@singapore-editor/core'
import {
  computeCanonicalContentDigest,
  computeVscodeThemeRevision,
} from '@singapore-editor/tree-sitter'

/** Theme data for a highlight: an Editor palette or an imported VS Code theme. */
export type HighlightTheme =
  | { readonly format: 'editor'; readonly definition: EditorTheme; readonly name?: string }
  | { readonly format: 'vscode'; readonly definition: VscodeTheme }

/** A worker theme name that changes whenever `content` does. */
export function revisionName(name: string, content: unknown): string {
  return `${name}@${computeCanonicalContentDigest(content)}`
}

/** A collision-safe worker revision for a normalized VS Code theme registration. */
export function vscodeThemeRevisionName(name: string, registration: VscodeTheme): string {
  return `${name}@${computeVscodeThemeRevision(registration)}`
}

/** A normalized registration with owned arrays and no undefined color entries. */
export function workerThemeRegistration(
  registration: VscodeTheme,
  name = registration.name,
): VscodeTheme & { readonly name: string } {
  if (!name) throw new Error('Highlight themes require a name')

  return {
    ...registration,
    name,
    colors: definedColors(registration.colors),
    settings: registration.settings?.map(copyThemeSetting),
    tokenColors: registration.tokenColors?.map(copyThemeSetting),
  }
}

function copyThemeSetting(setting: VscodeThemeTokenSetting): VscodeThemeTokenSetting {
  return {
    ...setting,
    scope: typeof setting.scope === 'string' ? setting.scope : setting.scope?.slice(),
    settings: setting.settings ? { ...setting.settings } : undefined,
  }
}

function definedColors(source: VscodeTheme['colors']): Record<string, string> {
  const colors: Record<string, string> = {}
  for (const [name, color] of Object.entries(source ?? {})) {
    if (color === undefined) continue
    colors[name] = color
  }
  return colors
}
