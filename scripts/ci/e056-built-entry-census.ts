import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript-api'

type ExportTarget = string | { types?: string; import?: string; default?: string; bun?: string }
type Manifest = { name: string; exports: Readonly<Record<string, ExportTarget>> }

const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ['lib.es2024.d.ts'],
  types: [],
  strict: true,
  skipLibCheck: false,
  noEmit: true,
  noUncheckedSideEffectImports: true,
}

function inspectDeclarations(root: string, entry: string) {
  const program = ts.createProgram([entry], options)
  const files = program.getSourceFiles()
  return {
    files: files
      .filter((file) => !program.isSourceFileDefaultLibrary(file))
      .map(({ fileName }) => relative(root, fileName))
      .sort(),
    libraries: files
      .filter((file) => program.isSourceFileDefaultLibrary(file))
      .map(({ fileName }) => fileName.split('/').at(-1))
      .sort(),
    diagnostics: ts.getPreEmitDiagnostics(program).map((diagnostic) => {
      const { file, start, code, messageText } = diagnostic
      const message = ts.flattenDiagnosticMessageText(messageText, ' ')
      const line = file?.getLineAndCharacterOfPosition(start ?? 0).line
      const location = file ? `${relative(root, file.fileName)}:${(line ?? 0) + 1}` : null
      return { code, location, message }
    }),
  }
}

function importInNode(file: string) {
  const result = spawnSync(
    'node',
    ['--input-type=module', '-e', 'await import(process.argv[1])', pathToFileURL(file).href],
    { encoding: 'utf8' },
  )
  if (result.error) throw result.error
  return { exit: result.status, signal: result.signal, failure: result.stderr.trim() || null }
}

function inspectEntry(root: string, input: string) {
  const [directory, subpath = '.'] = input.split(':', 2)
  if (!directory || !/^[\w-]+$/u.test(directory)) throw new Error(`Invalid package: ${input}`)
  const directoryPath = join(root, directory)
  const manifest: Manifest = JSON.parse(readFileSync(join(directoryPath, 'package.json'), 'utf8'))
  const target = manifest.exports[subpath]
  if (!target) throw new Error(`Unknown export ${input}`)
  const declaration = typeof target === 'string' ? undefined : target.types
  const runtime = typeof target === 'string' ? target : (target.import ?? target.default)
  return {
    package: manifest.name,
    subpath,
    declarations: declaration ? inspectDeclarations(root, join(directoryPath, declaration)) : null,
    node: runtime ? importInNode(join(directoryPath, runtime)) : null,
  }
}

const root = process.argv[2]
const entries = process.argv.slice(3)
if (!root || entries.length === 0)
  throw new Error(
    'Usage: bun e056-built-entry-census.ts <built packages directory> <package[:subpath]> [...]',
  )
const packageRoot = resolve(root)
console.log(
  JSON.stringify(
    entries.map((entry) => inspectEntry(packageRoot, entry)),
    null,
    2,
  ),
)
