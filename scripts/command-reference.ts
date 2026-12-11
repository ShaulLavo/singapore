// Writes docs/commands.md from the command catalog; `--check` fails when the file is out of date.
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { EDITOR_COMMANDS } from '@singapore-editor/core'

// Format with the oxfmt that @shaulavo/standards pins, so this file matches `standards oxfmt`.
const standardsRequire = createRequire(
  createRequire(import.meta.url).resolve('@shaulavo/standards/package.json'),
)
type FormatResult = { readonly code: string; readonly errors: readonly unknown[] }
const { format } = (await import(standardsRequire.resolve('oxfmt'))) as {
  format(path: string, text: string, options: { printWidth: number }): Promise<FormatResult>
}

const target = resolve(import.meta.dir, '../docs/commands.md')
const check = process.argv.includes('--check')

const rows = EDITOR_COMMANDS.map((command) => {
  const vscode = command.vscodeCommandIds?.map((id) => `\`${id}\``).join(', ') ?? ''
  return `| \`${command.id}\` | ${command.title} | ${command.category} | ${command.mutates ? 'yes' : 'no'} | ${vscode} |`
})
const text = [
  '# Editor commands',
  '',
  'Generated from `packages/core/src/editor/commandCatalog.ts` by `bun run commands:reference`;',
  'edit the catalog, not this file. A plugin adds its own commands through `createPlugin({ commands })`,',
  'each id starting with the plugin name and a dot.',
  '',
  '| Id | Title | Category | Changes the document | VS Code |',
  '| --- | --- | --- | --- | --- |',
]
  .concat(rows, [''])
  .join('\n')
const formatted = await format(target, text, { printWidth: 100 })
if (formatted.errors.length > 0) {
  console.error(formatted.errors)
  process.exit(1)
}

const current = await readFile(target, 'utf8').catch(() => '')
if (check) {
  if (current !== formatted.code) {
    console.error('docs/commands.md is out of date: run bun run commands:reference')
    process.exit(1)
  }
  console.log('command reference: ok')
} else {
  await writeFile(target, formatted.code)
  console.log(`wrote ${target}`)
}
