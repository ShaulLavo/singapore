import type { VscodeThemeTokenSetting } from '@singapore-editor/core'

/**
 * Foregrounds for the ten code-token groups that the demo app and the landing page style the same
 * way. Each app keeps its own colour values; only the scope groups and the rule order are shared.
 */
export type CodeTokenColors = {
  readonly comment: string
  readonly keyword: string
  readonly storage: string
  readonly string: string
  readonly constant: string
  readonly function: string
  readonly type: string
  readonly property: string
  readonly variable: string
  readonly punctuation: string
}

type CodeTokenScopes = { readonly [Group in keyof CodeTokenColors]: readonly string[] }

const RULE_ORDER: readonly (keyof CodeTokenColors)[] = [
  'comment',
  'keyword',
  'storage',
  'string',
  'constant',
  'function',
  'type',
  'property',
  'variable',
  'punctuation',
]

const COMMON_SCOPES = {
  comment: ['comment', 'punctuation.definition.comment'],
  string: ['string'],
  constant: ['constant', 'constant.numeric', 'constant.language'],
  function: ['entity.name.function', 'support.function', 'meta.function-call'],
  type: [
    'entity.name.type',
    'support.type',
    'entity.name.class',
    'entity.name.tag',
    'support.class.component',
  ],
  property: ['variable.other.property', 'meta.property-name', 'entity.other.attribute-name'],
  variable: ['variable', 'variable.other'],
  punctuation: ['punctuation'],
} as const

const GRUVBOX_SCOPES: CodeTokenScopes = {
  ...COMMON_SCOPES,
  keyword: ['keyword', 'storage'],
  storage: ['storage.type', 'storage.modifier'],
}

const EVERFOREST_SCOPES: CodeTokenScopes = {
  ...COMMON_SCOPES,
  keyword: ['keyword', 'keyword.control', 'storage.type.function'],
  storage: ['storage', 'keyword.operator'],
}

function codeTokenRules(
  scopes: CodeTokenScopes,
  colors: CodeTokenColors,
): VscodeThemeTokenSetting[] {
  return RULE_ORDER.map((group) => ({
    scope: scopes[group],
    settings: { foreground: colors[group] },
  }))
}

/** Gruvbox's code-token rules, in theme order, painted with `colors`. */
export function gruvboxTokenRules(colors: CodeTokenColors): VscodeThemeTokenSetting[] {
  return codeTokenRules(GRUVBOX_SCOPES, colors)
}

/** Everforest's code-token rules, in theme order, painted with `colors`. */
export function everforestTokenRules(colors: CodeTokenColors): VscodeThemeTokenSetting[] {
  return codeTokenRules(EVERFOREST_SCOPES, colors)
}
