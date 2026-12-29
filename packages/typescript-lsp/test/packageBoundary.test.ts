import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

type PackageJson = {
  readonly exports: Record<string, Record<string, string>>
  readonly dependencies?: Record<string, string>
}

const TYPE_SCRIPT_SPECIALIZATION_FILES = [
  'index.ts',
  'paths.ts',
  'plugin.ts',
  'pluginOptions.ts',
  'pluginWithWorker.ts',
  'server.ts',
  'tsDiagnostics.ts',
  'types.ts',
  'typescriptLsp.worker.ts',
  'typescript7.worker.ts',
  'typescriptRust.worker.ts',
  'version.ts',
  'workspacePackages.ts',
  'workerOwner.ts',
  'workspace.ts',
] as const

const SHARED_LSP_PLUGIN_FILES = [
  'completion.ts',
  'completionController.ts',
  'definitionNavigation.ts',
  'diagnosticProjection.ts',
  'diagnostics.ts',
  'diagnosticsPresenter.ts',
  'definitionLinkController.ts',
  'documentSync.ts',
  'hoverParticipant.ts',
  'lspConnection.ts',
  'plugin.styles.ts',
  'pluginTypes.ts',
] as const

describe('@singapore-editor/typescript-lsp package boundary', () => {
  it('keeps the browser command byte-identical to its release checksum', () => {
    const file = 'tsrs-lsp.wasm'
    const path = join(process.cwd(), 'assets', file)
    const hash = createHash('sha256').update(readFileSync(path)).digest('hex')
    expect(readFileSync(path + '.sha256', 'utf8')).toBe(`${hash}  ${file}\n`)
  })

  it('keeps generic LSP implementation files owned by @singapore-editor/lsp', () => {
    const files = sourceFiles()

    expect([...files].toSorted()).toEqual(TYPE_SCRIPT_SPECIALIZATION_FILES.toSorted())
    for (const file of SHARED_LSP_PLUGIN_FILES) {
      expect(files.has(file), `${file} belongs in @singapore-editor/lsp`).toBe(false)
    }
  })

  it('exports only TypeScript specialization entrypoints', () => {
    const packageJson = readPackageJson()

    const distEntry = (name: string) => ({
      types: `./dist/${name}.d.ts`,
      import: `./dist/${name}.js`,
      default: `./dist/${name}.js`,
    })
    expect(packageJson.exports).toEqual({
      '.': distEntry('index'),
      './server': distEntry('server'),
      './ts-diagnostics': distEntry('tsDiagnostics'),
    })
    expect(packageJson.dependencies).toMatchObject({
      '@singapore-editor/lsp': 'workspace:*',
    })
    expect(packageJson.dependencies).not.toHaveProperty('unified')
    expect(packageJson.dependencies).not.toHaveProperty('remark-parse')
    expect(packageJson.dependencies).not.toHaveProperty('remark-stringify')
    expect(packageJson.dependencies).not.toHaveProperty('remark-gfm')
  })
})

function sourceFiles(): ReadonlySet<string> {
  return new Set(readdirSync(join(process.cwd(), 'src')).filter((file) => file.endsWith('.ts')))
}

function readPackageJson(): PackageJson {
  const text = readFileSync(join(process.cwd(), 'package.json'), 'utf8')
  return JSON.parse(text) as PackageJson
}
