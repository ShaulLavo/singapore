import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { build } from 'vite'

const COMPOSER_EXCLUSIONS = [
  'tree-sitter-md',
  '@singapore-editor/diff',
  '@singapore-editor/find',
  '@singapore-editor/gutters',
  '@singapore-editor/markdown',
  '@singapore-editor/minimap',
  '@singapore-editor/tree-sitter-languages',
]

export async function checkPackedComposerBundle(root: string): Promise<void> {
  const entry = join(root, 'composer-bundle.mjs')
  await writeFile(
    entry,
    [
      "import { Editor } from '@singapore-editor/singapore'",
      "import { composer } from '@singapore-editor/singapore/composer'",
      "export const mount = (host) => new Editor(host, { kit: composer({ placeholder: 'Write a reply' }) })",
    ].join('\n'),
  )
  const result = await build({
    root,
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: true,
      rollupOptions: { input: entry, preserveEntrySignatures: 'strict' },
    },
  })
  assert(!Array.isArray(result) && 'output' in result, 'Expected one composer build output')
  const modules = new Set<string>()
  let css = ''
  let size = 0
  for (const output of result.output) {
    assert(!output.fileName.endsWith('.wasm'), `Plain composer includes ${output.fileName}`)
    if (output.type === 'asset') {
      if (output.fileName.endsWith('.css')) css += output.source.toString()
      continue
    }
    size += Buffer.byteLength(output.code)
    for (const [id, module] of Object.entries(output.modules)) {
      if (module.renderedLength > 0) modules.add(id.split(sep).join('/'))
    }
  }
  const fromPackage = (name: string): boolean => {
    const prefix = `/node_modules/${name}/`
    return Array.from(modules).some((id) => id.includes(prefix))
  }
  assert(fromPackage('@singapore-editor/dom'), 'Packed composer must load the DOM editor')
  assert(fromPackage('@singapore-editor/singapore'), 'Packed composer kit is missing')
  for (const name of COMPOSER_EXCLUSIONS) {
    assert(!fromPackage(name), `Plain composer includes ${name}`)
  }
  assert(css.includes('.editor-virtualized'), 'Packed composer lacks editor CSS')
  assert(css.includes('.editor-composer-placeholder'), 'Packed composer lacks placeholder CSS')
  console.log(
    `Verified packed composer. ${size} B JavaScript and no Markdown, code grammars, diff, find, gutters or minimap.`,
  )
}
