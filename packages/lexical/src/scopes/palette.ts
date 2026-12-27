import { LanguageId } from '../context'
import type { EditorTokenStyle, VscodeTheme, VscodeThemeTokenSetting } from '@singapore-editor/core'

// Each entry is a short scope stack, from enclosing to most specific. Resolve
// the rules once per language, never while walking characters in a viewport.
const scopes = {
  source: '',
  keyword: 'keyword.control',
  import: 'keyword.control.import',
  other: 'keyword.other',
  operator: 'keyword.operator',
  logical: 'keyword.operator.logical',
  assignment: 'keyword.operator.assignment',
  comparison: 'keyword.operator.comparison',
  arithmetic: 'keyword.operator.arithmetic',
  typeOperator: 'keyword.operator.type',
  annotation: 'keyword.operator.type.annotation',
  conditional: 'keyword.operator.ternary',
  new: 'keyword.operator.new',
  expression: 'keyword.operator.expression',
  typeof: 'keyword.operator.expression.typeof',
  keyof: 'keyword.operator.expression.keyof',
  of: 'keyword.operator.expression.of',
  in: 'keyword.operator.expression.in',
  delete: 'keyword.operator.expression.delete',
  instanceof: 'keyword.operator.expression.instanceof',
  spread: 'keyword.operator.spread',
  storage: 'storage.type',
  numericType: 'entity.name.type storage.type.numeric',
  stringType: 'entity.name.type storage.type.string',
  modifier: 'storage.modifier',
  functionKeyword: 'storage.type.function',
  arrow: 'storage.type.function.arrow',
  fn: 'entity.name.function',
  macro: 'entity.name.function.macro',
  supportFunction: 'support.function.builtin',
  genericCall: 'meta.function-call.generic',
  importPath: 'string.quoted.double entity.name.import',
  supportType: 'support.type',
  className: 'entity.name.type.class',
  decoratorName: 'meta.function.decorator entity.name.function.decorator',
  call: 'meta.function-call',
  decorator: 'entity.name.function.decorator punctuation.definition.decorator',
  type: 'entity.name.type',
  generic: 'meta.type.parameters entity.name.type',
  literalType: 'support.type.builtin',
  inherited: 'entity.other.inherited-class',
  primitive: 'support.type.primitive',
  builtinType: 'support.type.primitive support.type',
  namespace: 'entity.name.namespace',
  module: 'variable.other.readwrite entity.name.namespace',
  tag: 'entity.name.tag',
  component: 'entity.name.tag support.class.component',
  attribute: 'entity.other.attribute-name',
  variable: 'variable.other.readwrite',
  receiver: 'variable.other.object',
  path: 'variable.other.object.property',
  importName: 'meta.import variable.other.readwrite',
  alias: 'meta.import variable.other.readwrite.alias',
  constantName: 'variable.other.constant',
  builtin: 'variable.language',
  self: 'variable.language.self',
  parameter: 'variable.parameter',
  namedParameter: 'variable.other.readwrite variable.parameter',
  selfParameter: 'variable.parameter.function.language.special.self',
  property: 'variable.other.property',
  supportProperty: 'support.variable.property',
  promise: 'meta.function-call support.class.promise',
  field: 'variable.object.property',
  key: 'meta.object-literal.key',
  propertyName: 'support.type.property-name',
  propertyQuote:
    'string.quoted.double support.type.property-name punctuation.definition.string.begin',
  jsonSeparator: 'punctuation.separator.dictionary.key-value',
  propertyValue: 'support.constant.property-value',
  cssClass: 'entity.other.attribute-name.class',
  cssDot: 'entity.other.attribute-name.class punctuation.definition.entity',
  cssVariable: 'variable',
  cssPseudo: 'entity.other.attribute-name.pseudo-element',
  cssFunction: 'support.function.misc',
  cssTerminator: 'punctuation.terminator.rule',
  hex: 'constant.other.color.rgb-value.hex',
  colorSign: 'constant.other.color.rgb-value.hex punctuation.definition.constant',
  unit: 'keyword.other.unit',
  number: 'constant.numeric.decimal',
  constant: 'constant.language',
  undefined: 'constant.language.undefined',
  null: 'constant.language.null',
  caps: 'constant.other.caps',
  namedConstant: 'variable.other.readwrite constant',
  typeConstant: 'entity.name.type constant',
  rawConstant: 'constant',
  escape: 'constant.character.escape',
  character: 'constant.character',
  punctuation: 'punctuation',
  terminator: 'punctuation.terminator.statement',
  payload: 'keyword.operator punctuation.section',
  attributePunctuation: 'meta.attribute punctuation',
  separator: 'punctuation.separator',
  colon: 'punctuation.separator.key-value',
  keySeparator: 'meta.object-literal.key punctuation.separator.key-value',
  expressionBrace: 'punctuation.section.embedded.begin',
  expressionEnd: 'punctuation.section.embedded.end',
  stringBrace: 'string.quoted punctuation.section',
  stringName: 'string.quoted variable.other.readwrite',
  resultArrow: 'punctuation.separator.annotation.result',
  accessor: 'punctuation.accessor',
  parameters: 'punctuation.definition.parameters',
  angle: 'punctuation.definition.typeparameters',
  delimiter: 'punctuation.definition.tag',
  square: 'meta.brace.square',
  round: 'meta.brace.round',
  callSquare: 'meta.function-call meta.brace.square',
  callRound: 'meta.function-call meta.brace.round',
  callKey: 'meta.function-call meta.object-literal.key',
  string: 'string.quoted.double',
  single: 'string.quoted.single',
  template: 'string.template',
  regex: 'string.regexp',
  quote: 'string.quoted.double punctuation.definition.string',
  quoteBegin: 'string.quoted.double punctuation.definition.string.begin',
  quoteEnd: 'string.quoted.double punctuation.definition.string.end',
  regexQuote: 'string.regexp punctuation.definition.string.begin',
  charQuote: 'string.quoted.single.char punctuation.definition.char',
  interpolation: 'string.template punctuation.definition.template-expression.begin',
  interpolationEnd: 'string.template punctuation.definition.template-expression.end',
  templateExpression: 'string.template meta.embedded.line',
  templateRound: 'string.template meta.embedded.line meta.brace.round',
  templateReceiver: 'string.template meta.embedded.line variable.other.object',
  templateAccessor: 'string.template meta.embedded.line punctuation.accessor',
  templateProperty: 'string.template meta.embedded.line support.variable.property',
  comment: 'comment.line.double-slash',
  rawComment: 'comment',
  blockComment: 'comment.block',
  doc: 'comment.block.documentation',
  commentMark: 'comment punctuation.definition.comment',
} as const
export type Role = keyof typeof scopes | 'plain'
export type Palette = Record<Role, number>
type Setting = NonNullable<VscodeThemeTokenSetting['settings']>
type Rule = { parents: string[]; settings: Setting }
type Rules = Map<string, Rule[]>

function selectors(setting: VscodeThemeTokenSetting) {
  const value = setting.scope ?? ''
  const list = typeof value === 'string' ? [value] : value
  return list.flatMap((scope) => scope.split(',')).map((s) => s.trim())
}

function selectorParts(selector: string, suffixes: Set<string>) {
  const parts = selector.split(/\s+/)
  for (const part of parts) suffixes.add(part.slice(part.lastIndexOf('.') + 1))
  return parts
}

function compileRules(theme: VscodeTheme, suffixes: Set<string>): Rules {
  const rules: Rules = new Map()
  for (const item of theme.tokenColors ?? theme.settings ?? []) {
    if (!item.settings) continue
    for (const selector of selectors(item)) {
      const parents = selectorParts(selector, suffixes)
      const leaf = parents.pop()!
      const entries = rules.get(leaf) ?? []
      entries.push({ parents, settings: item.settings })
      rules.set(leaf, entries)
    }
  }
  for (const entries of rules.values()) entries.sort((a, b) => a.parents.length - b.parents.length)
  return rules
}

function matches(parents: string[], stack: string[]) {
  let next = 0
  for (const scope of stack) {
    if (next === parents.length) return true
    if (scope === parents[next] || scope.startsWith(parents[next] + '.')) next++
  }
  return next === parents.length
}

function applyScope(rules: Rules, scope: string, stack: string[], result: Setting) {
  let end = 0
  while (end < scope.length) {
    const dot = scope.indexOf('.', end + 1)
    end = dot < 0 ? scope.length : dot
    const entries = rules.get(scope.slice(0, end))
    if (!entries) continue
    for (const rule of entries) {
      if (matches(rule.parents, stack)) Object.assign(result, rule.settings)
    }
  }
  stack.push(scope)
}

function style({ foreground, background, fontStyle }: Setting): EditorTokenStyle {
  const result: EditorTokenStyle = {}
  if (foreground) result.color = foreground
  if (background) result.backgroundColor = background
  if (!fontStyle) return result
  const flags = fontStyle.split(/\s+/)
  if (flags.includes('bold')) result.fontWeight = 700
  if (flags.includes('italic')) result.fontStyle = 'italic'
  const decorations = []
  if (flags.includes('underline')) decorations.push('underline')
  if (flags.includes('strikethrough')) decorations.push('line-through')
  if (decorations.length) result.textDecoration = decorations.join(' ')
  return result
}

function resolvePalette(
  rules: Rules,
  root: string,
  suffix: string,
  foreground: string | undefined,
) {
  const styles: EditorTokenStyle[] = []
  const ids = new Map<string, number>([['{}', -1]])
  // The editor already paints this foreground. Avoid creating a DOM range
  // for it, while retaining styles that also change background or emphasis.
  if (foreground) ids.set(JSON.stringify({ color: foreground }), -1)
  const palette = { plain: -1 } as Palette
  const base: Setting = {}
  applyScope(rules, root, [], base)
  for (const [role, target] of Object.entries(scopes)) {
    const stack = [root]
    const settings: Setting = { ...base }
    if (target)
      for (const scope of target.split(' ')) applyScope(rules, scope + suffix, stack, settings)
    const resolved = style(settings)
    const key = JSON.stringify(resolved)
    const id = ids.get(key) ?? styles.push(resolved) - 1
    ids.set(key, id)
    palette[role as Role] = id
  }
  return { palette, styles }
}

// These match the worker's pack and fallback metadata without importing a grammar.
const languageSuffix: Record<string, string> = {
  typescript: 'ts',
  javascript: 'js',
  [LanguageId.jsx]: 'js',
  [LanguageId.csharp]: 'cs',
  [LanguageId.jsonc]: 'json',
}

/** Reuse one palette for languages with no language-specific selectors. */
export function compilePalette(theme: VscodeTheme) {
  const suffixes = new Set<string>()
  const rules = compileRules(theme, suffixes)
  const cache = new Map<string, ReturnType<typeof resolvePalette>>()
  const foreground = theme.fg ?? theme.colors?.['editor.foreground']
  return (id: string) => {
    const name = languageSuffix[id] ?? id
    const comments = id === LanguageId.jsonc && suffixes.has('comments')
    let suffix = suffixes.has(name) || comments ? '.' + name : ''
    if (id === LanguageId.jsx && suffixes.has('jsx')) suffix = '.js.jsx'
    const root = comments ? 'source.json.comments' : 'source' + suffix
    const cached = cache.get(root)
    if (cached) return cached
    const result = resolvePalette(rules, root, suffix, foreground)
    cache.set(root, result)
    return result
  }
}
