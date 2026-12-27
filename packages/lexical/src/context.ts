// Persisted stack markers and previous words are shared by tokenization and
// scope classification. A marker describes a frame, not the text that opened it.
export const Frame = {
  arguments: 'args',
  attribute: 'attr',
  chain: 'chain',
  class: 'class',
  enum: 'enum',
  generic: 'generic',
  imports: 'imports',
  macro: 'macro',
  parameters: 'params',
  tuple: 'tuple',
  type: 'type',
} as const

export const Word = {
  class: 'class',
  const: 'const',
  def: 'def',
  enum: 'enum',
  export: 'export',
  false: 'false',
  function: 'function',
  import: 'import',
  is: 'is',
  new: 'new',
  null: 'null',
  self: 'self',
  static: 'static',
  struct: 'struct',
  super: 'super',
  true: 'true',
  type: 'type',
} as const

export const LanguageId = {
  csharp: 'csharp',
  jsonc: 'jsonc',
  javascript: 'javascript',
  jsx: 'jsx',
  typescript: 'typescript',
  tsx: 'tsx',
} as const
