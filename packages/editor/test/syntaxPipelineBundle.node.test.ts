// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const domDist = fileURLToPath(new URL('../dist/', import.meta.url))
const reference = fileURLToPath(new URL('../bench/fixedRows/', import.meta.url))
const domSource = fileURLToPath(new URL('../src/', import.meta.url))
const coreDist = fileURLToPath(new URL('../../core/dist/', import.meta.url))

type ConsumerChunk = {
  readonly entry: boolean
  /** Package modules in the chunk, as paths under `dist/`. */
  readonly modules: readonly string[]
  /** Chunks this one imports statically, which load with it. */
  readonly imports: readonly string[]
  readonly fileName: string
}

/** The chunks of a minified consumer of `source`, which may import the package's `dist/`. */
function consumerChunks(source: string): readonly ConsumerChunk[] {
  const script = `
    import { build } from 'vite';
    const entry = '\\0syntax-pipeline-consumer';
    const result = await build({
      configFile: false,
      logLevel: 'silent',
      plugins: [{
        name: 'syntax-pipeline-consumer',
        resolveId(id) { if (id === entry) return id; },
        load(id) { if (id === entry) return ${JSON.stringify(source)}; }
      }],
      build: { write: false, minify: true, rollupOptions: {
        input: entry, preserveEntrySignatures: 'strict'
      } }
    });
    const chunks = (Array.isArray(result) ? result : [result])
      .flatMap(build => build.output)
      .filter(output => output.type === 'chunk')
      .map(chunk => ({
        entry: chunk.isEntry,
        fileName: chunk.fileName,
        imports: chunk.imports,
        modules: Object.keys(chunk.modules),
      }));
    console.log(JSON.stringify(chunks));
  `
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
  return (JSON.parse(output) as ConsumerChunk[]).map((chunk) => ({
    ...chunk,
    modules: chunk.modules.flatMap((id) => {
      if (id.startsWith(reference)) return ['reference/' + id.slice(reference.length)]
      if (id.startsWith(domSource)) return ['source/' + id.slice(domSource.length)]
      if (id.startsWith(domDist)) return [id.slice(domDist.length)]
      if (id.startsWith(coreDist)) return ['core/' + id.slice(coreDist.length)]
      return []
    }),
  }))
}

/** Every package module that loads with the entry: its own and those of the chunks it imports. */
function loadedAtStart(chunks: readonly ConsumerChunk[]): readonly string[] {
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]))
  const loaded = new Set<ConsumerChunk>()
  const visit = (chunk: ConsumerChunk | undefined): void => {
    if (!chunk || loaded.has(chunk)) return
    loaded.add(chunk)
    for (const name of chunk.imports) visit(byName.get(name))
  }
  for (const chunk of chunks) if (chunk.entry) visit(chunk)
  return Array.from(loaded).flatMap((chunk) => chunk.modules)
}

const CONTROLLER = 'editor/language/syntaxController.js'

it('keeps the fixed-row benchmark independent of features and the production editor', () => {
  const chunks = consumerChunks(`
    import { FixedRowEditor } from ${JSON.stringify(reference + 'index.ts')};
    export function mount(element, plugins) {
      const editor = new FixedRowEditor(element, { plugins });
      editor.setText('editable');
      return editor;
    }
  `)
  const modules = chunks.flatMap((chunk) => chunk.modules)
  expect(modules).toContain('reference/plugins.ts')
  expect(modules).toContain('source/virtualization/viewport/fixedRowVirtualizer.ts')
  expect(modules).toContain('core/document/model/documentSession.js')
  expect(modules).not.toContain('editor/Editor.js')
  expect(modules).not.toContain('core/document/analysis/documentAnalysis.js')
  for (const name of ['folding', 'multiCursor', 'lineNumbers', 'shortcuts', 'basicSetup'])
    expect(modules).not.toContain('reference/' + name + '.ts')
})

it('measures only the selected benchmark plugins', () => {
  const modulesFor = (names: string, plugins: string) =>
    loadedAtStart(
      consumerChunks(`
    import { FixedRowEditor, ${names} } from ${JSON.stringify(reference + 'index.ts')};
    export const editor = new FixedRowEditor(document.body, { plugins: ${plugins} });
  `),
    )
  const single = modulesFor('folding', '[folding()]')
  expect(single).toContain('reference/folding.ts')
  expect(single).not.toContain('reference/multiCursor.ts')
  expect(single).not.toContain('reference/shortcuts.ts')
  const all = modulesFor('basicSetup', 'basicSetup')
  for (const name of ['folding', 'multiCursor', 'lineNumbers', 'shortcuts', 'basicSetup'])
    expect(all).toContain('reference/' + name + '.ts')
})

it('leaves the syntax controller out of an editor given only text', () => {
  const chunks = consumerChunks(`
    import { Editor } from '@singapore-editor/dom';
    export function mount(element) {
      const editor = new Editor(element);
      editor.setText('const value = 1');
      editor.setTokens([{ start: 0, end: 5, style: { color: 'red' } }]);
      return editor;
    }
  `)
  const atStart = loadedAtStart(chunks)

  expect(atStart).toContain('editor/Editor.js')
  expect(atStart).toContain('editor/language/syntaxPipeline.js')
  // Document analysis stays: every buffer-backed document has a contribution receiver.
  expect(atStart).toContain('core/document/analysis/documentAnalysis.js')
  const modules = chunks.flatMap((chunk) => chunk.modules)
  expect(modules).not.toContain(CONTROLLER)
  expect(modules).not.toContain('editor/view/paintCapture.js')
  expect(modules).not.toContain('viewportHighlighting.js')
  expect(modules).not.toContain('editor/input/multiCursorController.js')
  expect(modules).not.toContain('editor/input/columnSelection.js')
  expect(modules).not.toContain('editor/editing/occurrences.js')
  expect(modules).not.toContain('editor/editorFolds.js')
  expect(modules).not.toContain('editor/folding/indentationFoldIndex.js')
  expect(modules).not.toContain('paintSnapshotPlugin.js')
  expect(modules).not.toContain('core/document/analysis/highlighter.js')
  expect(modules).not.toContain('core/editor/language/syntaxRangeProjection.js')
})

it('loads the column and occurrence actions through the multi-cursor plugin', () => {
  const modules = loadedAtStart(
    consumerChunks(`
    import { Editor, multiCursor } from '@singapore-editor/dom';
    export const mount = (element) => new Editor(element, { plugins: [multiCursor()] });
  `),
  )
  expect(modules).toContain('editor/input/multiCursorController.js')
  expect(modules).toContain('editor/input/columnSelection.js')
  expect(modules).toContain('editor/editing/occurrences.js')
  expect(modules).not.toContain('editor/editorFolds.js')
})

it('loads a viewport highlighter without a second renderer or syntax controller', () => {
  const chunks = consumerChunks(`
    import { Editor, syntaxHighlighting } from '@singapore-editor/dom';
    export const mount = (element, service) => new Editor(element, {
      plugins: [syntaxHighlighting({ service, language: 'typescript' })],
    });
  `)
  const modules = chunks.flatMap((chunk) => chunk.modules)
  expect(modules).toContain('viewportHighlighting.js')
  expect(modules).not.toContain(CONTROLLER)
  expect(modules.some((id) => id.startsWith('reference/'))).toBe(false)
})

it('brings in the folding controller and indentation index through the folding plugin', () => {
  const chunks = consumerChunks(`
    import { Editor, createFoldingPlugin } from '@singapore-editor/dom';
    export const editor = new Editor(document.body, { plugins: [createFoldingPlugin()] });
  `)
  expect(loadedAtStart(chunks)).toContain('editor/editorFolds.js')
  expect(loadedAtStart(chunks)).toContain('editor/folding/indentationFoldIndex.js')
})

it('loads paint capture only when the application imports the snapshot plugin', () => {
  const chunks = consumerChunks(`
    import { Editor, createPaintSnapshotPlugin } from '@singapore-editor/dom';
    export const editor = new Editor(document.body, { plugins: [createPaintSnapshotPlugin()] });
  `)
  expect(loadedAtStart(chunks)).toContain('editor/view/paintCapture.js')
  expect(loadedAtStart(chunks)).toContain('paintSnapshotPlugin.js')
})

it('loads the syntax controller with an explicit highlighter binding', () => {
  const chunks = consumerChunks(`
    import { Editor, createEditorSyntaxController } from '@singapore-editor/dom';
    import { createEditorHighlighterOperation } from '@singapore-editor/core/internals';
    export function mount(element) {
      const operation = createEditorHighlighterOperation(() => null);
      return new Editor(element, {
        plugins: [{ activate: (context) => [context.registerHighlighter({ operation }, createEditorSyntaxController)] }],
      });
    }
  `)

  expect(loadedAtStart(chunks)).toContain(CONTROLLER)
  expect(loadedAtStart(chunks)).toContain('core/document/analysis/highlighter.js')
})

it('keeps the browser controller out of the worker operations bundle', () => {
  const chunks = consumerChunks(`
    import { DocumentWorkerReader, defineStructuralOperation } from '@singapore-editor/core/internals';
    export const operation = defineStructuralOperation(() => null);
    export const reader = new DocumentWorkerReader();
  `)
  expect(loadedAtStart(chunks)).toContain('core/document/analysis/workerReader.js')
  expect(chunks.flatMap((chunk) => chunk.modules)).not.toContain(CONTROLLER)
})
