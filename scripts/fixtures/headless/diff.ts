import * as diff from '@singapore-editor/diff'

const {
  createDiffProjectionController,
  createDiffRegionStore,
  createSplitProjection,
  createStackedProjection,
  createTextDiff,
  parseGitPatch,
  prepareDiffSyntax,
  projectDiffSyntaxTokens,
} = diff

if (Reflect.has(globalThis, 'document')) throw new Error('Run this probe without a DOM')
for (const name of [
  'createDiffPlugin',
  'createDiffEditorOptions',
  'updateDiffPlugin',
  'DIFF_PLUGIN_NAME',
  'diffRowAtEvent',
]) {
  if (Reflect.has(diff, name)) throw new Error(`Browser export on the portable root: ${name}`)
}

const file = createTextDiff({
  contextLines: 0,
  oldFile: { path: 'note.txt', text: 'same\nbefore\n' },
  newFile: { path: 'note.txt', text: 'same\nafter\n' },
})
const regions = createDiffRegionStore()
const collapsed = createStackedProjection(file)
const key = collapsed.rows[0]?.expandKey
if (!key || createSplitProjection(file).rightRows[1]?.newLineNumber !== 2) {
  throw new Error('The collapsed diff lost its source mapping')
}
const controller = createDiffProjectionController(file, regions)
try {
  regions.toggleRegion(key)
  const rows = controller.getStackedProjection().rows
  if (rows[1]?.text !== 'same' || rows[1].newLineNumber !== 1) {
    throw new Error('Expansion lost the source mapping')
  }
  const tokens = projectDiffSyntaxTokens({
    rows,
    side: 'stacked',
    sources: [
      {
        lineStarts: [0, 5],
        side: 'new',
        tokens: [{ start: 0, end: 4, style: { color: 'red' } }],
      },
    ],
  })
  if (tokens.length !== 1 || tokens[0]?.start !== rows[0]?.text.length + 1) {
    throw new Error('Source colors did not move to their expanded row')
  }
  if (createStackedProjection(file).rows.length !== collapsed.rows.length) {
    throw new Error('The pure projection picked up the store expansion')
  }
  controller.dispose()
  regions.toggleRegion(key)
  if (controller.getStackedProjection().rows !== rows) {
    throw new Error('The disposed controller still observes the store')
  }
} finally {
  controller.dispose()
}

const [patchFile] = parseGitPatch(
  'diff --git a/note.txt b/note.txt\n--- a/note.txt\n+++ b/note.txt\n@@ -1 +1 @@\n-before\n+after\n',
)
if (!patchFile?.isPartial || (await prepareDiffSyntax(patchFile)).length !== 0) {
  throw new Error('A patch was treated as a full source')
}
