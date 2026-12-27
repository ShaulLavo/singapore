import { mountEditor } from './framework.mjs'

const host = document.querySelector('main')
const scenario = new URL(location.href).searchParams.get('scenario')
const { update, dispose } = scenario === 'basicSetup' ? {} : mountEditor(host)

Object.assign(window, { umbrellaFixture: { dispose } })

switch (scenario) {
  case 'basicSetup':
    await mountBasicSetup()
    break
  case 'code':
  case 'grammar':
    await mountCode()
    break
  case 'typescript':
    await mountTypeScript()
    break
  case 'markdown':
    await mountMarkdown()
    break
  case 'composer':
    await mountComposer()
    break
  case 'snapshot':
  case 'patch':
    await mountReadOnlyDiff()
    break
  case 'live':
    await mountLiveDiff()
    break
  default:
    throw new Error(`Unknown scenario ${scenario}`)
}

async function mountBasicSetup() {
  const { Editor, basicSetup } = await import('@singapore-editor/singapore')
  const editor = new Editor(host)
  editor.setText('head\n  nested\ntail')
  editor.update({ plugins: basicSetup })
  editor.setSelection(4)
  editor.focus()
  window.umbrellaFixture.dispose = () => editor.dispose()
}

async function mountCode() {
  const { codeEditor } = await import('@singapore-editor/singapore/code')
  const code = codeEditor()
  const plugins = [code.plugins]
  if (scenario === 'grammar') {
    const { javaScript } = await import('@singapore-editor/tree-sitter-languages/javascript')
    plugins.push(javaScript())
  }
  update({
    ...code,
    plugins,
    defaultValue: 'const answer = "yes";\n',
  })
}

async function mountTypeScript() {
  const { codeEditor } = await import('@singapore-editor/singapore/code')
  const { typescript } = await import('@singapore-editor/tree-sitter-languages/typescript')
  const { minimap } = await import('@singapore-editor/minimap')
  const { typescriptLsp } = await import('@singapore-editor/typescript-lsp')
  const code = codeEditor()
  const state = { connections: 0, codes: [], errors: [] }
  const language = typescript()
  const service = typescriptLsp({
    uri: 'file:///src/main.ts',
    diagnosticDelayMs: 0,
    onConnectionCreated() {
      state.connections++
    },
    onDiagnostics(summary) {
      state.codes = summary.diagnostics.map((diagnostic) => diagnostic.code)
      state.freshness = summary.freshness
    },
    onError: (error) => state.errors.push(String(error)),
  })
  const render = (value, overview) =>
    update({
      ...code,
      value,
      onChange: (next) => render(next, overview),
      onDiagnostic: (report) => state.errors.push(report.code),
      onStateChange: (snapshot) => {
        state.language = snapshot.languageId
        state.syntax = snapshot.syntaxStatus
      },
      theme: { type: 'dark' },
      plugins: [code.plugins, language, overview && minimap(), service],
    })
  window.umbrellaFixture.typescript = state
  window.umbrellaFixture.correct = () => render('const answer: number = 42', false)
  render('const answer: number = "42"', true)
}

async function mountMarkdown() {
  const { markdownEditor } = await import('@singapore-editor/singapore/markdown')
  const base = { defaultValue: '# Hello Singapore\n\n[Visit](https://example.com)' }
  window.umbrellaFixture.setMode = (mode) => update({ ...base, ...markdownEditor({ mode }) })
  window.umbrellaFixture.setMode('preview')
}

async function mountComposer() {
  const { composer } = await import('@singapore-editor/singapore/composer')
  host.setAttribute('data-composer', '')
  const submissions = []
  window.umbrellaFixture.submissions = submissions
  update({
    defaultValue: '',
    ...composer({
      placeholder: 'Write a reply',
      onSubmit: (text, { intent }) => submissions.push({ text, intent }),
    }),
  })
}

async function mountReadOnlyDiff() {
  const { diff } = await import('@singapore-editor/singapore/diff')
  const source =
    scenario === 'patch'
      ? await patchSource()
      : { kind: 'snapshot', original: 'before\n', modified: 'after\n' }
  update({ ...diff({ source }), defaultValue: '' })
}

async function patchSource() {
  const { parseGitPatch } = await import('@singapore-editor/diff')
  const [file] = parseGitPatch(`--- a/note.txt
+++ b/note.txt
@@ -4 +4 @@
-before
+after
`)
  if (!file) throw new Error('Expected a patch')
  return { kind: 'patch', file }
}

async function mountLiveDiff() {
  const { codeEditor } = await import('@singapore-editor/singapore/code')
  const { diffPlugin } = await import('@singapore-editor/singapore/diff')
  const source = { kind: 'live', original: 'before\n' }
  const code = codeEditor()
  window.umbrellaFixture.setMode = (mode) =>
    update({
      defaultValue: 'after\n',
      ...code,
      plugins: [code.plugins, mode && diffPlugin({ source, mode })],
    })
  window.umbrellaFixture.setMode('unified')
}
