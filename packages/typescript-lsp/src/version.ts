/** The TypeScript major to run in a browser worker. */
export const TypeScriptVersion = {
  Six: 6,
  Seven: 7,
} as const
export type TypeScriptVersion = (typeof TypeScriptVersion)[keyof typeof TypeScriptVersion]

export const defaultTypeScriptVersion = TypeScriptVersion.Seven

/** Which bundled worker runs TypeScript 7. */
export const TypeScript7Engine = {
  Tsrs: 'tsrs',
  TsRust: 'ts-rust',
} as const
export type TypeScript7Engine = (typeof TypeScript7Engine)[keyof typeof TypeScript7Engine]

export const defaultTypeScript7Engine = TypeScript7Engine.TsRust

export type TypeScript6Selection = {
  readonly version: typeof TypeScriptVersion.Six
  readonly engine?: never
}

export type TypeScript7Selection = {
  /** TypeScript 7 reads project settings from configuration files and bundles its libraries. */
  readonly version?: typeof TypeScriptVersion.Seven
  /** Selects the built-in worker. A custom worker factory receives only the major version. */
  readonly engine?: TypeScript7Engine
}

export type TypeScriptSelection = TypeScript6Selection | TypeScript7Selection

export const LibrarySource = {
  Bundled: 'bundled',
  Cdn: 'cdn',
  Host: 'host',
} as const

type ProjectOptions = {
  readonly compilerOptions?: unknown
  readonly diagnosticDelayMs?: unknown
  readonly libraryFiles?: unknown
}

export function resolveVersion(options: TypeScriptSelection & ProjectOptions): TypeScriptVersion {
  const { version = defaultTypeScriptVersion, engine } = options
  if (version === TypeScriptVersion.Six) {
    if (engine !== undefined) throw new TypeError('Only TypeScript 7 accepts an engine option.')
    return version
  }
  if (version !== TypeScriptVersion.Seven)
    throw new RangeError(`Unsupported TypeScript version: ${version}`)
  assertTypeScript7Options(options)
  return version
}

/** Check plugin options and raw initialize requests before starting a service. */
export function assertTypeScript7Options(options: ProjectOptions & { readonly engine?: unknown }) {
  const { engine } = options
  if (
    engine !== undefined &&
    engine !== TypeScript7Engine.Tsrs &&
    engine !== TypeScript7Engine.TsRust
  )
    throw new RangeError('Unsupported TypeScript 7 engine.')
  if (options.compilerOptions !== undefined || options.diagnosticDelayMs !== undefined)
    throw new TypeError(
      'TypeScript 7 reads project settings from configuration files and controls its own diagnostic timing. Select TypeScript 6 to override either.',
    )
  if (options.libraryFiles !== undefined && options.libraryFiles !== LibrarySource.Bundled)
    throw new TypeError(
      'TypeScript 7 uses its bundled standard library. Select TypeScript 6 for other library sources.',
    )
}
