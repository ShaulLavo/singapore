import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { build, version } from 'vite'

const repository = fileURLToPath(new URL('../../', import.meta.url))
const root = resolve(repository, 'packages/singapore')
const entry = resolve(root, 'editor-api-consumer.js')
const control = resolve(repository, 'packages/editor/bench/fixedRows/index.ts')
const pkg = '@singapore-editor/singapore'

function preset(path, name, options = '') {
  return `import { Editor } from '${pkg}'
    import { ${name} } from '${pkg}/${path}'
    new Editor(document.body, ${name}(${options}))`
}

function plugin(name) {
  return `import { Editor, ${name} } from '${pkg}'
    new Editor(document.body, { plugins: [${name}()] })`
}

const setups = {
  fixedRows: `import { FixedRowEditor } from ${JSON.stringify(control)}
    new FixedRowEditor(document.body)`,
  bare: `import { Editor } from '${pkg}'
    new Editor(document.body)`,
  wrapped: `import { Editor } from '${pkg}'
    new Editor(document.body, { wordWrap: true })`,
  numbers: plugin('lineNumbers'),
  folding: plugin('folding'),
  cursors: plugin('multiCursor'),
  basicSetup: `import { Editor, basicSetup } from '${pkg}'
    new Editor(document.body, { plugins: basicSetup })`,
  code: preset('code', 'codeEditor'),
  typescript: `import { Editor } from '${pkg}'
    import { codeEditor } from '${pkg}/code'
    import { typescript } from '@singapore-editor/tree-sitter-languages/typescript'
    const code = codeEditor()
    new Editor(document.body, { ...code, plugins: [code.plugins, typescript()] })`,
  markdown: preset('markdown', 'markdownEditor', "{ mode: 'reveal' }"),
  composer: preset('composer', 'composer', "{ placeholder: 'Write a reply' }"),
}

function bytes(file) {
  const data = Buffer.from(file.type === 'asset' ? file.source : file.code)
  return {
    file: file.fileName,
    raw: data.byteLength,
    gzip: gzipSync(data, { level: 9 }).byteLength,
    brotli: brotliCompressSync(data).byteLength,
  }
}

async function measure(source) {
  const { output } = await build({
    root,
    configFile: false,
    base: './',
    publicDir: false,
    logLevel: 'error',
    plugins: [
      {
        name: 'editor-api-consumer',
        resolveId: (id) => (id === 'virtual:editor-api' ? entry : undefined),
        load: (id) => (id === entry ? source : undefined),
      },
    ],
    build: {
      write: false,
      target: 'es2023',
      assetsInlineLimit: 0,
      rollupOptions: { input: 'virtual:editor-api', output: { entryFileNames: 'entry.js' } },
    },
    worker: { format: 'es' },
  })
  const files = output.map(bytes)
  const sum = (key) => files.reduce((total, file) => total + file[key], 0)
  const modules = output
    .filter((file) => file.type === 'chunk')
    .flatMap((file) => Object.entries(file.modules))
    .filter(([, module]) => module.renderedLength > 0)
    .map(([path, module]) => [relative(repository, path), module.renderedLength])
    .sort((a, b) => b[1] - a[1])
  return {
    totals: { raw: sum('raw'), gzip: sum('gzip'), brotli: sum('brotli') },
    files,
    renderedLengths: Object.fromEntries(modules),
  }
}

const results = {}
for (const [name, source] of Object.entries(setups)) results[name] = await measure(source)
console.log(JSON.stringify({ node: process.version, vite: version, results }, null, 2))
