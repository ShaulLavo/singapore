/** The TypeScript major to run in a browser worker. */
export const TypeScriptVersion = {
  Six: 6,
  Seven: 7,
} as const
export type TypeScriptVersion = (typeof TypeScriptVersion)[keyof typeof TypeScriptVersion]

export const defaultTypeScriptVersion = TypeScriptVersion.Seven

export const LibrarySource = {
  Bundled: 'bundled',
  Cdn: 'cdn',
  Host: 'host',
} as const

export function resolveVersion(
  value: TypeScriptVersion = defaultTypeScriptVersion,
): TypeScriptVersion {
  if (value === TypeScriptVersion.Six || value === TypeScriptVersion.Seven) return value
  throw new RangeError(`Unsupported TypeScript version: ${value}`)
}

/** Check plugin options and raw initialize requests before either can start a command. */
export function assertTypeScript7Options(options: {
  readonly compilerOptions?: unknown
  readonly diagnosticDelayMs?: unknown
  readonly libraryFiles?: unknown
}) {
  if (options.compilerOptions !== undefined || options.diagnosticDelayMs !== undefined)
    throw new TypeError(
      'TypeScript 7 reads project settings from configuration files and controls its own diagnostic timing. Select TypeScript 6 to override either.',
    )
  if (options.libraryFiles !== undefined && options.libraryFiles !== LibrarySource.Bundled)
    throw new TypeError(
      'TypeScript 7 uses its bundled standard library. Select TypeScript 6 for other library sources.',
    )
}
