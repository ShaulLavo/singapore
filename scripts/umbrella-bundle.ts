import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { gzipSync } from 'node:zlib'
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

async function packedBundle(root: string, name: string, lines: readonly string[]) {
  const entry = join(root, name + '-bundle.mjs')
  await writeFile(entry, lines.join('\n'))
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
  assert(!Array.isArray(result) && 'output' in result, `Expected one ${name} build output`)
  const modules = new Set<string>()
  let css = ''
  let size = 0
  let gzipBytes = 0
  for (const output of result.output) {
    assert(!output.fileName.endsWith('.wasm'), `Plain ${name} includes ${output.fileName}`)
    gzipBytes += gzipSync(output.type === 'asset' ? output.source : output.code, {
      level: 9,
    }).byteLength
    if (output.type === 'asset') {
      if (output.fileName.endsWith('.css')) css += output.source.toString()
      continue
    }
    size += Buffer.byteLength(output.code)
    for (const [id, module] of Object.entries(output.modules)) {
      if (module.renderedLength > 0) modules.add(id.split(sep).join('/'))
    }
  }
  const fromPackage = (packageName: string): boolean => {
    const prefix = `/node_modules/${packageName}/`
    return Array.from(modules).some((id) => id.includes(prefix))
  }
  assert(fromPackage('@singapore-editor/dom'), `Packed ${name} must load the DOM editor`)
  assert(!css.includes('.sg-base'), 'A production bundle included fixed-row benchmark styles')
  assert(
    Array.from(modules).some((id) => id.endsWith('/dom/dist/editor/Editor.js')),
    'Missing the shared browser editor',
  )
  return { css, fromPackage, modules, size, gzipBytes }
}

export async function checkPackedRootBundle(root: string): Promise<void> {
  const bare = await packedBundle(root, 'root-bare', [
    "import { Editor } from '@singapore-editor/singapore'",
    'export const mount = (host) => new Editor(host)',
  ])
  const plain = await packedBundle(root, 'root-wrap', [
    "import { Editor } from '@singapore-editor/singapore'",
    'export const mount = (host) => new Editor(host, { wordWrap: true })',
  ])
  const numbered = await packedBundle(root, 'root-numbers', [
    "import { Editor, lineNumbers } from '@singapore-editor/singapore'",
    'export const mount = (host) => new Editor(host, { wordWrap: true, plugins: [lineNumbers()] })',
  ])
  const folded = await packedBundle(root, 'root-folding', [
    "import { Editor, folding } from '@singapore-editor/singapore'",
    'export const mount = (host) => new Editor(host, { plugins: [folding()] })',
  ])
  const setup = await packedBundle(root, 'root-setup', [
    "import { Editor, basicSetup } from '@singapore-editor/singapore'",
    'export const mount = (host) => new Editor(host, { plugins: basicSetup })',
  ])
  assert(setup.gzipBytes > bare.gzipBytes, 'The preset must add optional code')
  assert(
    setup.css.includes('.editor-virtualized-fold-toggle'),
    'The preset must include fold controls',
  )
  assert(
    setup.css.includes('.editor-virtualized-line-number'),
    'The preset must include line labels',
  )
  for (const module of ['multiCursorController', 'columnSelection']) {
    const path = '/editor/input/' + module + '.js'
    for (const build of [bare, plain, numbered, folded])
      assert(!Array.from(build.modules).some((id) => id.endsWith(path)), 'Unexpected ' + module)
    assert(
      Array.from(setup.modules).some((id) => id.endsWith(path)),
      'basicSetup lacks ' + module,
    )
  }
  for (const entry of [bare, plain]) {
    for (const pkg of [
      'gutters',
      'tree-sitter',
      'tree-sitter-languages',
      'find',
      'markdown',
      'diff',
    ])
      assert(!entry.fromPackage('@singapore-editor/' + pkg), 'Plain editor imports ' + pkg)
    assert(
      !entry.css.includes('.editor-virtualized-line-number'),
      'Plain editor includes line number CSS',
    )
    for (const id of entry.modules) {
      assert(!id.endsWith('/editor/view/paintCapture.js'), 'Plain editor includes paint capture')
      assert(!id.endsWith('/editor/language/syntaxController.js'), 'Plain editor includes syntax')
      assert(
        !id.endsWith('/viewportHighlighting.js'),
        'Plain editor includes viewport highlighting',
      )
    }
  }
  assert(numbered.fromPackage('@singapore-editor/gutters'), 'Missing selected gutter')
  assert(numbered.css.includes('.editor-virtualized-line-number'), 'Missing line number CSS')
  assert(
    !numbered.css.includes('.editor-virtualized-fold-toggle'),
    'Line numbers include fold controls',
  )
  const engines = ['/editor/editorFolds.js', '/editor/folding/indentationFoldIndex.js']
  for (const id of engines) {
    for (const entry of [bare, plain, numbered])
      assert(
        !Array.from(entry.modules).some((name) => name.endsWith(id)),
        'Unselected folding includes ' + id,
      )
    assert(
      Array.from(folded.modules).some((name) => name.endsWith(id)),
      'Missing folding module ' + id,
    )
  }
  for (const entry of [bare, plain, numbered])
    assert(
      !entry.css.includes('.editor-virtualized-fold-placeholder'),
      'Unselected folding includes placeholder CSS',
    )
  assert(
    folded.css.includes('.editor-virtualized-fold-placeholder'),
    'Missing folding placeholder CSS',
  )
  assert(folded.css.includes('.editor-virtualized-fold-toggle'), 'Missing folding controls')
  console.log(
    `Packed root, wrapped, numbered, folding and basic setup builds use ${bare.gzipBytes}, ${plain.gzipBytes}, ${numbered.gzipBytes}, ${folded.gzipBytes} and ${setup.gzipBytes} B gzip.`,
  )
}

export async function checkPackedComposerBundle(root: string): Promise<void> {
  const { css, fromPackage, size } = await packedBundle(root, 'composer', [
    "import { Editor } from '@singapore-editor/singapore'",
    "import { composer } from '@singapore-editor/singapore/composer'",
    "export const mount = (host) => new Editor(host, composer({ placeholder: 'Write a reply' }))",
  ])
  assert(fromPackage('@singapore-editor/singapore'), 'Packed composer preset is missing')
  for (const name of COMPOSER_EXCLUSIONS) {
    assert(!fromPackage(name), `Plain composer includes ${name}`)
  }
  assert(css.includes('.editor-virtualized'), 'Packed composer lacks editor CSS')
  assert(css.includes('.editor-composer-placeholder'), 'Packed composer lacks placeholder CSS')
  console.log(
    `Verified packed composer. ${size} B JavaScript and no Markdown, code grammars, diff, find, gutters or minimap.`,
  )
}
