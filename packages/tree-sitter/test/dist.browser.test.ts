import { browserPollTimeout } from '../../../scripts/browser-test-timeouts.ts'
import { expect, it } from 'vitest'
import { createEditorBufferSession, createEditorTextBuffer } from '@singapore-editor/core'
import {
  createEditorDocumentAnalysis,
  createEditorHighlighterOperation,
} from '@singapore-editor/core/internals'
import {
  createEditorPreparedDocument,
  Editor,
  type EditorInitialPaintEvent,
  type EditorPlugin,
} from '@singapore-editor/dom'
// Package exports exercise the built distribution and its emitted worker.
import {
  TreeSitterWorkerOwner,
  createTreeSitterSyntaxProvider,
  createTreeSitterSyntaxPlugin,
  resolveTreeSitterLanguageContribution,
  type TreeSitterSyntaxProvider,
} from '@singapore-editor/tree-sitter'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '../../tree-sitter-languages/dist/catalog.generated.js'
import {
  JAVASCRIPT_TREE_SITTER_LANGUAGE,
  javaScript,
} from '../../tree-sitter-languages/dist/javascript.js'
import { typeScript } from '../../tree-sitter-languages/dist/typescript.js'
import { MARKDOWN_TREE_SITTER_LANGUAGE } from '../../tree-sitter-languages/dist/markdown.js'
import { JSON_TREE_SITTER_LANGUAGE } from '../../tree-sitter-languages/dist/json.js'
import { TYPESCRIPT_TREE_SITTER_LANGUAGE } from '../../tree-sitter-languages/dist/typescript.js'

function hasPaintedSyntax(host: HTMLElement): boolean {
  return Array.from(CSS.highlights.values()).some((group) =>
    Array.from(group).some((range) => host.contains(range.startContainer) && range.toString()),
  )
}

// Installing or removing a grammar reloads it in the worker and repaints; under a loaded browser
// suite that takes longer than expect.poll's 1s default, so each poll gets a hang cap instead. The
// test deadline sits above all three caps, so a stalled transition fails its own poll and reports
// its last state rather than the whole test timing out.
const GRAMMAR_SWAP = { timeout: browserPollTimeout }
const GRAMMAR_SWAP_TEST_TIMEOUT = 3 * GRAMMAR_SWAP.timeout + 10_000

it(
  'replaces the live syntax operation when a second grammar is installed or removed',
  async () => {
    const host = mountHost()
    const editor = new Editor(host, { plugins: [typeScript()] })
    try {
      editor.setText('const value = 1;', { languageId: 'javascript' })
      await expect
        .poll(() => editor.getState().initialHighlightStatus, GRAMMAR_SWAP)
        .toBe('degraded')
      expect(hasPaintedSyntax(host)).toBe(false)

      const registration = editor.addPlugin(javaScript())
      await expect
        .poll(() => editor.getState().initialHighlightStatus, GRAMMAR_SWAP)
        .toBe('painted')
      expect(hasPaintedSyntax(host)).toBe(true)

      registration.dispose()
      await expect
        .poll(() => editor.getState().initialHighlightStatus, GRAMMAR_SWAP)
        .toBe('degraded')
    } finally {
      editor.dispose()
      host.remove()
    }
  },
  GRAMMAR_SWAP_TEST_TIMEOUT,
)

it('does not use a removed grammar for injections in a fresh managed session', async () => {
  const owner = new TreeSitterWorkerOwner()
  const provider = createTreeSitterSyntaxProvider({ workerOwner: owner })
  provider.registerLanguage(MARKDOWN_TREE_SITTER_LANGUAGE)
  const javascript = provider.registerLanguage(JAVASCRIPT_TREE_SITTER_LANGUAGE)
  const buffer = createEditorTextBuffer('~~~javascript\nconst answer = 42;\n~~~\n')
  const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'fences.md' })
  const injectedLanguages = async () => {
    const session = analysis.borrowStructural({
      provider,
      languageId: 'markdown',
      includeCaptures: true,
      includeHighlights: true,
      syntaxMode: 'full',
    })!
    try {
      const result = await session.refresh(buffer.getTextSnapshot())
      return result.injections.map(({ languageId }) => languageId)
    } finally {
      session.dispose()
    }
  }
  try {
    expect(await injectedLanguages()).toContain('javascript')
    javascript.dispose()
    expect(await injectedLanguages()).not.toContain('javascript')
  } finally {
    analysis.dispose()
    await provider.dispose()
    await owner.dispose()
  }
})

async function readManagedSyntax(
  provider: TreeSitterSyntaxProvider,
  text: string,
  languageId: string,
) {
  const buffer = createEditorTextBuffer(text)
  const analysis = createEditorDocumentAnalysis({ buffer, documentId: 'scoped-injections' })
  const session = analysis.borrowStructural({
    provider,
    languageId,
    includeCaptures: true,
    includeHighlights: true,
    syntaxMode: 'full',
  })!
  try {
    return await session.refresh(buffer.getTextSnapshot())
  } finally {
    session.dispose()
    analysis.dispose()
  }
}

it('loads replaced injection queries even when the worker already has the language id', async () => {
  const owner = new TreeSitterWorkerOwner()
  const provider = createTreeSitterSyntaxProvider({ workerOwner: owner })
  const text = '~~~javascript\nconst answer = 42;\n~~~\n'
  const javascript = await resolveTreeSitterLanguageContribution(JAVASCRIPT_TREE_SITTER_LANGUAGE)
  try {
    provider.registerLanguage(MARKDOWN_TREE_SITTER_LANGUAGE)
    provider.registerLanguage({
      ...javascript,
      highlightQuerySource: '(identifier) @review.original',
    })
    const before = await readManagedSyntax(provider, text, 'markdown')
    expect(before.captures.map(({ captureName }) => captureName)).toContain('review.original')

    provider.registerLanguage(
      { ...javascript, highlightQuerySource: '(identifier) @review.replacement' },
      { replace: true },
    )
    const after = await readManagedSyntax(provider, text, 'markdown')
    expect(after.captures.map(({ captureName }) => captureName)).toContain('review.replacement')
    expect(after.captures.map(({ captureName }) => captureName)).not.toContain('review.original')
  } finally {
    await provider.dispose()
    await owner.dispose()
  }
})

it('loads a reassigned injection alias instead of using the cached raw language id', async () => {
  const owner = new TreeSitterWorkerOwner()
  const provider = createTreeSitterSyntaxProvider({ workerOwner: owner })
  const text = 'const data = json`{"answer": 42}`;'
  const json = await resolveTreeSitterLanguageContribution(JSON_TREE_SITTER_LANGUAGE)
  try {
    provider.registerLanguage(TYPESCRIPT_TREE_SITTER_LANGUAGE)
    provider.registerLanguage(json)
    const before = await readManagedSyntax(provider, text, 'typescript')
    expect(before.injections.map(({ languageId }) => languageId)).toContain('json')

    provider.registerLanguage({ ...json, id: 'review-json', aliases: ['json'] })
    const after = await readManagedSyntax(provider, text, 'typescript')
    expect(after.injections.map(({ languageId }) => languageId)).toContain('review-json')
    expect(after.injections.map(({ languageId }) => languageId)).not.toContain('json')
  } finally {
    await provider.dispose()
    await owner.dispose()
  }
})

it('keeps equivalent injected grammars available to both scopes on a shared worker', async () => {
  const owner = new TreeSitterWorkerOwner()
  const providers = Array.from({ length: 2 }, () =>
    createTreeSitterSyntaxProvider({ workerOwner: owner }),
  )
  try {
    for (const provider of providers) {
      provider.registerLanguage(MARKDOWN_TREE_SITTER_LANGUAGE)
      provider.registerLanguage(JAVASCRIPT_TREE_SITTER_LANGUAGE)
    }
    const text = '~~~javascript\nconst answer = 42;\n~~~\n'
    const results = await Promise.all(
      providers.map((provider) => readManagedSyntax(provider, text, 'markdown')),
    )
    for (const result of results) {
      expect(result.injections.map(({ languageId }) => languageId)).toContain('javascript')
    }
  } finally {
    await Promise.all(providers.map((provider) => provider.dispose()))
    await owner.dispose()
  }
})

it.each([
  ['typescript', 'const value = reviewTag`{"answer": 42}`;', TYPESCRIPT_TREE_SITTER_LANGUAGE],
  ['markdown', '~~~reviewTag\n{"answer": 42}\n~~~\n', MARKDOWN_TREE_SITTER_LANGUAGE],
] as const)(
  'loads the exact injected id in %s when its name is also an alias',
  async (languageId, text, parent) => {
    const owner = new TreeSitterWorkerOwner()
    const provider = createTreeSitterSyntaxProvider({ workerOwner: owner })
    const json = await resolveTreeSitterLanguageContribution(JSON_TREE_SITTER_LANGUAGE)
    try {
      provider.registerLanguage(parent)
      provider.registerLanguage({ ...json, id: 'review-json-first', aliases: ['reviewTag'] })
      provider.registerLanguage({
        ...json,
        id: 'review-json-second',
        aliases: ['review-json-first'],
      })
      const result = await readManagedSyntax(provider, text, languageId)
      expect(result.injections.map(({ languageId }) => languageId)).toEqual(['review-json-first'])
    } finally {
      await provider.dispose()
      await owner.dispose()
    }
  },
)

async function hasCurrentSource(
  owner: TreeSitterWorkerOwner,
  languageId: string,
  sourceUnits: number,
): Promise<boolean> {
  const retention = await owner.inspectRetention()
  return (
    retention?.documents.some((document) =>
      document.snapshots.some(
        (snapshot) =>
          snapshot.languageId === languageId &&
          snapshot.sourceUnits === sourceUnits &&
          (snapshot.treeCount > 0 || snapshot.markdownDocumentCount > 0),
      ),
    ) ?? false
  )
}

it.each([
  { languageId: 'typescript', text: 'const value = 1;\n' },
  { languageId: 'markdown', text: '# שלום 🪐\n\nA **bold** [link](/x).\n' },
])(
  'executes the built $languageId worker through the simple Editor API',
  async ({ languageId, text }) => {
    const host = mountHost()
    const owner = new TreeSitterWorkerOwner()
    const paints: EditorInitialPaintEvent[] = []
    let editor: Editor | undefined
    try {
      const provider = createTreeSitterSyntaxProvider({ workerOwner: owner })
      for (const contribution of TREE_SITTER_LANGUAGE_CONTRIBUTIONS)
        provider.registerLanguage(contribution)
      editor = new Editor(host, {
        plugins: [createTreeSitterSyntaxPlugin(provider)],
        onInitialPaint: (event) => paints.push(event),
      })
      editor.setText(text, { languageId })
      await expect
        .poll(
          async () =>
            (await hasCurrentSource(owner, languageId, text.length)) && hasPaintedSyntax(host),
          { timeout: browserPollTimeout },
        )
        .toBe(true)
      expect(paints.map(paintOutcome)).toEqual(['text', 'painted'])
      const view = host.querySelector('.editor')
      if (!view) throw new Error('Editor view was not mounted')
      expect(getComputedStyle(view).getPropertyValue('--editor-syntax-keyword')).toBe('#0000ff')
      const edited = '// 漢字 🦀\n' + text
      editor.setText(edited, { languageId })
      await expect
        .poll(
          async () =>
            (await hasCurrentSource(owner, languageId, edited.length)) &&
            host.textContent?.includes('漢字') === true &&
            hasPaintedSyntax(host),
          { timeout: browserPollTimeout },
        )
        .toBe(true)
    } finally {
      editor?.dispose()
      await owner.dispose()
      host.remove()
    }
  },
)

it('paints a plain editor after adding the built JavaScript grammar plugin', async () => {
  const host = mountHost()
  const paints: EditorInitialPaintEvent[] = []
  const editor = new Editor(host, { onInitialPaint: (event) => paints.push(event) })
  try {
    editor.setText('const answer = "yes";\n', { languageId: 'javascript' })
    await expect.poll(() => paints.map(paintOutcome)).toEqual(['text', 'plain'])
    expect(hasPaintedSyntax(host)).toBe(false)
    editor.addPlugin(javaScript())
    await expect.poll(() => hasPaintedSyntax(host)).toBe(true)
    expect(paints.map(paintOutcome)).toEqual(['text', 'plain', 'painted'])
  } finally {
    editor.dispose()
    host.remove()
  }
})

it('paints with a later provider after a lazy controller factory throws', async () => {
  const host = mountHost()
  const paints: EditorInitialPaintEvent[] = []
  const failures: string[] = []
  let attempts = 0
  const broken: EditorPlugin = {
    activate: (context) =>
      context.registerHighlighter(
        { operation: createEditorHighlighterOperation(() => null) },
        {
          load: async () => () => {
            attempts += 1
            throw new Error('controller construction failed')
          },
        },
      ),
  }
  const editor = new Editor(host, {
    plugins: [
      {
        activate: (context) =>
          context.registerLogger((event) => {
            if (event.action === 'editor.syntax.controller_load_failed' && event.error)
              failures.push(event.error.message)
          }),
      },
    ],
    onInitialPaint: (event) => paints.push(event),
  })
  try {
    editor.setText('const answer = "yes";\n', { languageId: 'javascript' })
    await expect.poll(() => paints.map(paintOutcome)).toEqual(['text', 'plain'])
    editor.addPlugin(broken)
    await expect.poll(() => failures).toEqual(['controller construction failed'])
    editor.removePlugin(broken)
    editor.addPlugin(javaScript())
    await expect.poll(() => hasPaintedSyntax(host)).toBe(true)
    expect(attempts).toBe(1)
    expect(paints.map(paintOutcome).filter((phase) => phase === 'text')).toEqual(['text'])
    expect(paints.at(-1)).toMatchObject({ phase: 'highlight-settled', status: 'painted' })
  } finally {
    editor.dispose()
    host.remove()
  }
})

it('keeps a shared built worker through one view closing, then retires it on the last close', async () => {
  const provider = createTreeSitterSyntaxProvider({ idleTimeoutMs: 0 })
  provider.registerLanguage(JAVASCRIPT_TREE_SITTER_LANGUAGE)
  const plugin = createTreeSitterSyntaxPlugin(provider)
  const leftHost = mountHost()
  const rightHost = mountHost()
  const left = new Editor(leftHost, { plugins: [plugin] })
  const right = new Editor(rightHost, { plugins: [plugin] })
  const lease = provider.acquireWorker()
  if (!lease) throw new Error('Expected a shared worker')
  const owner = lease.workerOwner
  lease.dispose()

  try {
    left.setText('const left = 1;', { languageId: 'javascript' })
    right.setText('const right = 2;', { languageId: 'javascript' })
    await expect.poll(() => hasPaintedSyntax(leftHost) && hasPaintedSyntax(rightHost)).toBe(true)
    expect(owner.inspect()).toMatchObject({ lifecycle: 'ready', workerGeneration: 1 })

    left.dispose()
    const surviving = 'const surviving = 42;'
    right.setText(surviving, { languageId: 'javascript' })
    await expect.poll(() => hasCurrentSource(owner, 'javascript', surviving.length)).toBe(true)
    expect(owner.inspect()).toMatchObject({ lifecycle: 'ready', workerGeneration: 1 })

    right.dispose()
    await expect.poll(() => owner.inspect().lifecycle).toBe('disposed')
    const remount = new Editor(rightHost, { plugins: [plugin] })
    try {
      remount.setText('const mounted = 3;', { languageId: 'javascript' })
      await expect.poll(() => hasPaintedSyntax(rightHost)).toBe(true)
      const fresh = provider.acquireWorker()
      expect(fresh?.workerOwner).not.toBe(owner)
      fresh?.dispose()
    } finally {
      remount.dispose()
    }
  } finally {
    left.dispose()
    right.dispose()
    await provider.dispose()
    leftHost.remove()
    rightHost.remove()
  }
})

it('adopts prepared syntax immediately from the built JavaScript provider', async () => {
  const host = mountHost()
  const text = 'const answer = "yes";\n'
  const buffer = createEditorTextBuffer(text)
  const documentId = 'answer.js'
  const languageId = 'javascript'
  const analysis = createEditorDocumentAnalysis({ buffer, documentId })
  const owner = new TreeSitterWorkerOwner()
  const provider = createTreeSitterSyntaxProvider({ workerOwner: owner })
  provider.registerLanguage(JAVASCRIPT_TREE_SITTER_LANGUAGE)
  const prepared = createEditorPreparedDocument({
    analysis,
    buffer,
    documentId,
    languageId,
    configuredTabSize: 4,
    tabSizePolicy: 'detect-indentation',
    documentConfigurationTag: [],
  })
  let editor: Editor | undefined
  try {
    expect(
      await prepared.startStage({
        family: 'structural',
        provider,
        configuration: { includeCaptures: false, includeHighlights: true, syntaxMode: 'range' },
        configurationTag: [],
        range: { startIndex: 0, endIndex: text.length },
        abortSignal: new AbortController().signal,
      }),
    ).toBe('ready')
    const paints: EditorInitialPaintEvent[] = []
    editor = new Editor(host, {
      plugins: [createTreeSitterSyntaxPlugin(provider)],
      onInitialPaint: (event) => paints.push(event),
    })
    editor.attachSession(createEditorBufferSession(buffer), {
      documentId,
      languageId,
      preparedDocument: prepared,
    })
    expect(editor.getState().initialHighlightStatus).toBe('painted')
    expect(paints.map(paintOutcome)).toEqual(['text', 'painted'])
    expect(hasPaintedSyntax(host)).toBe(true)
  } finally {
    editor?.dispose()
    prepared.dispose()
    analysis.dispose()
    await owner.dispose()
    host.remove()
  }
})

function mountHost(): HTMLDivElement {
  const host = document.createElement('div')
  host.style.height = '300px'
  host.style.width = '700px'
  document.body.append(host)
  return host
}

function paintOutcome(event: EditorInitialPaintEvent): string {
  return event.phase === 'text' ? 'text' : event.status
}
