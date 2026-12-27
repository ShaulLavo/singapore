import { mountEditor } from './framework.mjs'

const host = document.querySelector('main')
const scenario = new URL(location.href).searchParams.get('scenario')
const { update, dispose } = scenario === 'base' ? {} : mountEditor(host)

Object.assign(window, { umbrellaFixture: { dispose } })

switch (scenario) {
  case 'base':
    await mountBase()
    break
  case 'code':
  case 'grammar':
    await mountCode()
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

async function mountBase() {
  const { Editor, basicSetup } = await import('@singapore-editor/singapore/base')
  const editor = new Editor(host)
  editor.setText('head\n  nested\ntail')
  editor.setPlugins(basicSetup)
  window.umbrellaFixture.dispose = () => editor.dispose()
}

async function mountCode() {
  const { codeEditor } = await import('@singapore-editor/singapore/code')
  const options = {}
  if (scenario === 'grammar') {
    const { JAVASCRIPT_TREE_SITTER_LANGUAGE } =
      await import('@singapore-editor/tree-sitter-languages/javascript')
    options.languages = [JAVASCRIPT_TREE_SITTER_LANGUAGE]
  }
  update({
    kit: codeEditor(options),
    languageId: 'javascript',
    defaultValue: 'const answer = "yes";\n',
  })
}

async function mountMarkdown() {
  const { markdownEditor } = await import('@singapore-editor/singapore/markdown')
  const base = { defaultValue: '# Hello Singapore\n\n[Visit](https://example.com)' }
  window.umbrellaFixture.setMode = (mode) => update({ ...base, kit: markdownEditor({ mode }) })
  window.umbrellaFixture.setMode('preview')
}

async function mountComposer() {
  const { composer } = await import('@singapore-editor/singapore/composer')
  host.setAttribute('data-composer', '')
  const submissions = []
  window.umbrellaFixture.submissions = submissions
  update({
    defaultValue: '',
    kit: composer({
      placeholder: 'Write a reply',
      onSubmit: (intent) => submissions.push(intent),
    }),
  })
}

async function mountReadOnlyDiff() {
  const { diff } = await import('@singapore-editor/singapore/diff')
  const source =
    scenario === 'patch'
      ? await patchSource()
      : { kind: 'snapshot', original: 'before\n', modified: 'after\n' }
  update({ kit: diff({ source }), defaultValue: '' })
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
  const source = { kind: 'live', original: 'before\n' }
  window.umbrellaFixture.setMode = (mode) =>
    update({
      defaultValue: 'after\n',
      kit: codeEditor({ diff: mode ? { source, mode } : false }),
    })
  window.umbrellaFixture.setMode('unified')
}
