import { readFile, readdir, mkdir, writeFile, access, stat } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync, brotliCompressSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { build } from 'vite'
import { buildTargets, lexicalEditors, lexicalMode } from './protocol.mjs'
import { fullDocumentTransform } from './full-document.mjs'
import { sourceIdentity } from './provenance.mjs'

export const root = dirname(fileURLToPath(import.meta.url))
export const output = resolve(root, 'dist')

async function aliases() {
  const result = []
  for (const folder of [
    'core',
    'editor',
    'lexical',
    'textbuffer',
    'tree-sitter',
    'tree-sitter-languages',
  ]) {
    const directory = resolve(root, '../../packages', folder)
    const manifest = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8'))
    for (const [key, target] of Object.entries(manifest.exports)) {
      const runtime = typeof target === 'string' ? target : target.import
      if (!runtime.startsWith('./dist/')) continue
      let source = runtime.replace('./dist/', './src/').replace(/\.js$/, '.ts')
      if (source.endsWith('.ts') && !source.includes('*')) {
        try {
          await access(resolve(directory, source))
        } catch {
          source += 'x'
        }
      }
      result.push({
        find: new RegExp(
          '^' +
            (manifest.name + (key === '.' ? '' : key.slice(1)))
              .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
              .replace('\\*', '(.*)') +
            '$',
        ),
        replacement: resolve(directory, source.replace('*', '$1')),
      })
    }
  }
  return result.sort((a, b) => b.find.source.length - a.find.source.length)
}

function syntaxModule(editor, highlighted, fullDocument) {
  if (!highlighted) return 'export const plugins = () => []'
  const lexer = `import { createLexicalHighlighter, typescript } from '@singapore-editor/lexical/languages'
    const lexer = createLexicalHighlighter([typescript])`
  if (editor === lexicalMode.standalone)
    return lexer + '\nexport const plugins = () => [lexer.plugin()]'
  const preview = editor === lexicalMode.preview
  const languages = fullDocument
    ? `
    import { html } from '@singapore-editor/tree-sitter-languages/html'
    import { markdown } from '@singapore-editor/tree-sitter-languages/markdown'
    const languagePlugin = { typescript: typeScript, html, markdown }`
    : ''
  return `import { typeScript } from '@singapore-editor/tree-sitter-languages/typescript'
    ${preview ? lexer : ''}
    ${languages}
    export const plugins = (language, options) => [
      ${preview ? "lexer.plugin({ mode: 'preview' })," : ''}
      ${fullDocument ? 'languagePlugin[language]' : 'typeScript'}(options)
    ]`
}

function initialFiles(chunks) {
  const byName = new Map(chunks.map((file) => [file.fileName, file]))
  const files = new Set()
  function visit(name) {
    if (files.has(name)) return
    files.add(name)
    const chunk = byName.get(name)
    for (const child of chunk?.imports ?? []) visit(child)
    for (const css of chunk?.viteMetadata?.importedCss ?? []) files.add(css)
  }
  visit('entry.js')
  return files
}

function totals(files) {
  return Object.fromEntries(
    ['bytes', 'gzip', 'brotli'].map((key) => [
      key,
      files.reduce((sum, file) => sum + file[key], 0),
    ]),
  )
}

function minimalEntry(editor, variant) {
  const highlighted = variant === 'typescript'
  if (variant === 'base' || variant === 'setup') {
    const setup = variant === 'setup'
    if (editor === 'singapore')
      return `import { FixedRowEditor${setup ? ', basicSetup' : ''} } from ${JSON.stringify(resolve(root, '../../packages/editor/bench/fixedRows/index.ts'))};
        new FixedRowEditor(document.body${setup ? ', { plugins: basicSetup }' : ''});`
    return `import { EditorView } from '@codemirror/view';
      import { EditorState } from '@codemirror/state';
      ${setup ? "import { basicSetup } from 'codemirror';" : ''}
      new EditorView({ parent: document.body, state: EditorState.create({ extensions: ${setup ? 'basicSetup' : '[]'} }) });`
  }
  const entries = {
    singapore: `import { Editor } from '@singapore-editor/dom';
      import { plugins } from 'virtual:syntax'
      const editor = new Editor(document.body, { plugins: plugins('typescript') });
      ${highlighted ? "editor.setText('', { languageId: 'typescript' });" : ''}`,
    codemirror: `import { EditorView } from '@codemirror/view'; import { EditorState } from '@codemirror/state';
      ${highlighted ? "import { basicSetup } from 'codemirror'; import { javascript } from '@codemirror/lang-javascript';" : ''}
      new EditorView({ parent: document.body, state: EditorState.create({ extensions: [${highlighted ? 'basicSetup, javascript({ typescript: true })' : ''}] }) });`,
    monaco: `import * as monaco from 'monaco-editor/editor/editor.api';
      import Worker from 'monaco-editor/editor/editor.worker?worker';
      ${highlighted ? "import 'monaco-editor/languages/definitions/typescript/register';" : ''}
      self.MonacoEnvironment = { getWorker: () => new Worker() };
      monaco.editor.create(document.body, { language: '${highlighted ? 'typescript' : 'plaintext'}' });`,
  }
  return entries[lexicalEditors.includes(editor) ? 'singapore' : editor]
}

export async function buildAll({ fullDocument = false, modular = false } = {}) {
  if (fullDocument && modular) throw new RangeError('Full-document profiles require TypeScript')
  const sourceSha256 = await sourceIdentity(root)
  const sizes = []
  const template = await readFile(resolve(root, 'page.html'), 'utf8')
  const page = await readFile(resolve(root, 'page.js'), 'utf8')
  for (const { editor, variant } of buildTargets(modular)) {
    const highlighted = variant === 'typescript'
    const configured = variant === 'setup'
    const baseActor = lexicalEditors.includes(editor) ? 'singapore' : editor
    const actor = editor === 'singapore' && modular ? 'singapore-base' : baseActor
    let initial
    const id = `${editor}-${variant}`
    const outDir = resolve(output, id)
    for (const minimal of [true, false]) {
      const destination = minimal ? resolve(output, `bundle-${id}`) : outDir
      const result = await build({
        root,
        configFile: false,
        logLevel: 'warn',
        base: './',
        define: {
          'import.meta.env.COMPARE_SETUP': JSON.stringify(configured),
          'import.meta.env.COMPARE_SYNTAX': JSON.stringify(highlighted),
          'import.meta.env.COMPARE_FULL_DOCUMENT': JSON.stringify(fullDocument),
        },
        publicDir: false,
        resolve: { alias: await aliases() },
        plugins: [
          {
            name: 'compare-entry',
            enforce: 'pre',
            resolveId(id) {
              if (id === 'virtual:syntax') return '\0syntax'
              if (id === 'virtual:compare') return '\0compare'
            },
            load(id) {
              if (id === '\0syntax') return syntaxModule(editor, highlighted, fullDocument)
              if (id === '\0compare')
                return (minimal ? minimalEntry(editor, variant) : page)
                  .replace("'ACTOR'", JSON.stringify(resolve(root, `${actor}.js`)))
                  .replace("'FIXTURE'", JSON.stringify(resolve(root, 'fixture.mjs')))
                  .replace(
                    "'./output-proof.mjs'",
                    JSON.stringify(resolve(root, 'output-proof.mjs')),
                  )
                  .replace("'./retention.mjs'", JSON.stringify(resolve(root, 'retention.mjs')))
                  .replaceAll('HIGHLIGHTED', JSON.stringify(highlighted))
            },
            transform(code, id) {
              if (fullDocument) {
                const transformed = fullDocumentTransform(code, id)
                if (transformed !== undefined) return transformed
              }
              if (highlighted || editor !== 'monaco' || !id.endsWith('monaco.js')) return
              return code.replace(/^import .*typescript\/register.*\n/gm, '')
            },
          },
        ],
        build: {
          outDir: destination,
          emptyOutDir: true,
          assetsInlineLimit: 0,
          target: 'es2023',
          rollupOptions: { input: 'virtual:compare', output: { entryFileNames: 'entry.js' } },
        },
        worker: {
          format: 'es',
          plugins: () =>
            fullDocument
              ? [
                  {
                    name: 'full-document-worker-probe',
                    enforce: 'pre',
                    transform: fullDocumentTransform,
                  },
                ]
              : [],
        },
      })
      if (minimal) initial = initialFiles(result.output)
    }
    const files = []
    for (const file of (
      await readdir(resolve(output, `bundle-${id}`), { recursive: true })
    ).sort()) {
      if (!(await stat(resolve(output, `bundle-${id}`, file))).isFile() || file.endsWith('.map'))
        continue
      const bytes = await readFile(resolve(output, `bundle-${id}`, file))
      files.push({
        file,
        initial: initial.has(file),
        kind: file.split('.').at(-1),
        bytes: bytes.length,
        gzip: gzipSync(bytes, { level: 9 }).length,
        brotli: brotliCompressSync(bytes).length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      })
    }
    const styles = (await readdir(outDir, { recursive: true }))
      .filter((file) => file.endsWith('.css'))
      .map((file) => `<link rel="stylesheet" href="./${file}">`)
      .join('\n')
    await writeFile(
      resolve(outDir, 'index.html'),
      template.replace('<div id="editor">', `${styles}\n<div id="editor">`),
    )
    sizes.push({
      id,
      files,
      initial: totals(files.filter((file) => file.initial)),
      totals: totals(files),
    })
  }
  if (sourceSha256 !== (await sourceIdentity(root)))
    throw new RangeError('Benchmark sources changed during build')
  await mkdir(output, { recursive: true })
  await writeFile(
    resolve(output, 'mode.json'),
    JSON.stringify({ fullDocument, modular, sourceSha256 }),
  )
  await writeFile(resolve(output, 'bundles.json'), JSON.stringify(sizes, null, 2))
  return sizes
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  await buildAll({
    fullDocument: process.argv.includes('--full-document'),
    modular: process.argv.includes('--modular'),
  })
