import ts from 'typescript-api'
import { libraryFileName } from './libraries'

export type ProjectConfig = {
  readonly compilerOptions: ts.CompilerOptions
  readonly fileNames: string[]
}

function defaultCompilerOptions(): ts.CompilerOptions {
  return {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    strict: true,
    noEmit: true,
    allowJs: true,
    checkJs: false,
    allowImportingTsExtensions: true,
    esModuleInterop: true,
    skipLibCheck: true,
    resolveJsonModule: true,
  }
}

/** A `lib` given as `ES2024` in initialization options reaches the program as `lib.es2024.d.ts`. */
export function resolvedCompilerOptions(
  projectConfig: ProjectConfig | null,
  override: ts.CompilerOptions,
): ts.CompilerOptions {
  const options = {
    ...defaultCompilerOptions(),
    ...projectConfig?.compilerOptions,
    ...override,
  }
  if (!options.lib) return options
  return { ...options, lib: options.lib.map(libraryFileName) }
}

/** Files that decide options, roots or package mirrors: changing one rebuilds the project. */
export function isProjectShapeFile(fileName: string): boolean {
  const base = fileName.slice(fileName.lastIndexOf('/') + 1)
  return base === 'package.json' || /^[tj]sconfig(\..*)?\.json$/.test(base)
}
