import type { Editor } from '@singapore-editor/core/editor'
import type { EditorPlugin } from '@singapore-editor/core/extensions'
import { editorThemeFromVscodeTheme } from '@singapore-editor/core/rendering'
import { createHighlightingPlugin, createHighlightingService } from '@singapore-editor/highlighting'
import { createShikiHighlighterPlugin, createShikiWorkerOwner } from '@singapore-editor/shiki'
import { createEditorFindPlugin } from '@singapore-editor/find'
import { createMinimapPlugin } from '@singapore-editor/minimap'
import { createInputProductTree } from '../input-product-tree.mjs'
import { minimapRenderAccepted } from '../input-worker-proof.mjs'
import { TREE_SITTER_LANGUAGE_CONTRIBUTIONS } from '@singapore-editor/tree-sitter-languages/catalog'
import { typeScript } from '@singapore-editor/tree-sitter-languages/typescript'
import typescript from '@shikijs/langs/typescript'
import githubDark from '@shikijs/themes/github-dark'
import lightPlus from '@shikijs/themes/light-plus'
import {
  inputConsumerConfiguration,
  type InputConsumerConfiguration,
} from '../input-configurations.mjs'
import { inputPlatformPlugins } from './inputPlatformPlugins.ts'
import {
  awaitInputStage,
  inputReadinessTimeoutMs,
  inputReadyDelay,
  waitForInputReady,
} from './inputReadiness.ts'

export function createInputConsumers(id: string, fixture: string, length: number) {
  const configuration = inputConsumerConfiguration(id, fixture, length)
  const plugins: EditorPlugin[] = []
  const tree = configuration.treeSitter && id !== 'native' ? createInputTree(configuration) : null
  const shiki = configuration.shiki ? createShikiWorkerOwner() : null
  if (tree) plugins.push(tree.plugin)
  if (id === 'native' && configuration.treeSitter) plugins.push(typeScript())
  if (shiki)
    plugins.push(
      createShikiHighlighterPlugin({
        workerOwner: shiki,
        resolveLanguage: async () => typescript,
        resolveTheme: async () => ({ ...githubDark, name: 'github-dark' }),
      }),
    )
  if (configuration.minimap) plugins.push(createMinimapPlugin())
  if (configuration.find) plugins.push(createEditorFindPlugin())
  if (configuration.platform) plugins.push(...inputPlatformPlugins(configuration.analysis))
  return {
    configuration,
    plugins,
    editorTheme: configuration.platform ? platformEditorTheme : undefined,
    async settle(editors: readonly Editor[]) {
      const startedAt = performance.now()
      const deadline = startedAt + inputReadinessTimeoutMs
      const syntax = configuration.treeSitter || configuration.shiki
      // A line over Shiki's limit is plain by policy, so live tokens cannot be required for it.
      const tokensLive = () =>
        !syntax ||
        (shiki ? (shikiSnapshot(shiki).untokenizedLines ?? 0) > 0 : false) ||
        [...CSS.highlights].some(
          ([name, ranges]) => name.startsWith('editor-shared-token-') && ranges.size > 0,
        )
      const observe = () => ({
        treePending: tree?.inspect()?.pendingRequests ?? 0,
        shikiPending: shiki?.inspect().pendingRequests ?? 0,
        initialHighlights: editors.map((editor) => editor.getState().initialHighlightStatus),
        minimapReady: minimapRendersAccepted(),
        tokensLive: tokensLive(),
      })
      const quiet = () =>
        (tree?.inspect()?.pendingRequests ?? 0) === 0 &&
        (shiki?.inspect().pendingRequests ?? 0) === 0 &&
        tokensLive() &&
        (!configuration.minimap || minimapRendersAccepted())
      // Syntax sessions start lazily; a fence taken before they start resolves with nothing done.
      await waitForInputReady(
        'initial highlights',
        deadline,
        () => editors.every((editor) => editor.getState().initialHighlightStatus !== 'loading'),
        observe,
      )
      do {
        if (tree)
          await awaitInputStage('Tree-sitter idle fence', deadline, observe, () => tree.awaitIdle())
        if (shiki)
          await awaitInputStage('Shiki idle fence', deadline, observe, () => shiki.awaitIdleFence())
        if (configuration.minimap)
          await waitForInputReady(
            'minimap render acceptance',
            deadline,
            minimapRendersAccepted,
            observe,
          )
        // Fences resolve before follow-up syntax requests start; readiness yields and checks again.
        if (configuration.id !== 'disabled')
          await awaitInputStage('follow-up syntax readiness', deadline, observe, () =>
            inputReadyDelay(50),
          )
      } while (!quiet())
      return {
        configuration,
        settleMs: performance.now() - startedAt,
        tree: tree?.inspect() ?? null,
        shiki: shiki ? shikiSnapshot(shiki) : null,
        plugins: plugins.map((plugin) => plugin.name ?? 'unnamed'),
        views: editors.map((editor, index) => {
          const host = document.getElementById(`view-${index}`)
          return {
            initialHighlightStatus: editor.getState().initialHighlightStatus,
            visible: host?.checkVisibility() ?? false,
            gutterElements:
              host?.querySelectorAll(
                '.editor-virtualized-gutter-label, .editor-virtualized-fold-gutter-cell',
              ).length ?? 0,
            minimapElements: host?.querySelectorAll('[class*="minimap"]').length ?? 0,
          }
        }),
      }
    },
    async dispose() {
      const deadline = performance.now() + 30_000
      const observe = () => ({
        treePending: tree?.inspect()?.pendingRequests ?? 0,
        shikiPending: shiki?.inspect().pendingRequests ?? 0,
      })
      await Promise.all([
        tree && awaitInputStage('Tree-sitter disposal', deadline, observe, () => tree.dispose()),
        shiki && awaitInputStage('Shiki disposal', deadline, observe, () => shiki.dispose()),
      ])
    },
  }
}

const platformEditorTheme = editorThemeFromVscodeTheme(lightPlus)

function createInputTree({ platform, theme }: InputConsumerConfiguration) {
  if (platform) {
    const service = createHighlightingService({
      resolveTheme: async () => lightPlus,
      maxTokenizationLineLength: () => 20_000,
    })
    return {
      plugin: createHighlightingPlugin({
        name: 'platform.syntax',
        service,
        theme: { format: 'vscode', id: theme },
      }),
      inspect: () => service.inspect().treeSitter,
      awaitIdle: () => service.awaitIdle(),
      dispose: () => service.dispose(),
    }
  }
  const tree = createInputProductTree()
  for (const contribution of TREE_SITTER_LANGUAGE_CONTRIBUTIONS)
    tree.registerLanguage(contribution, { replace: true })
  return {
    plugin: tree.plugin(),
    inspect: () => tree.owner.inspect(),
    awaitIdle: () => tree.owner.awaitIdleFence(),
    dispose: () => tree.owner.dispose(),
  }
}

export function inputConsumersForFixture(
  previous: ReturnType<typeof createInputConsumers> | null,
  fixture: string,
  length: number,
) {
  if (!previous) return null
  const configuration = inputConsumerConfiguration(previous.configuration.id, fixture, length)
  if (JSON.stringify(configuration) === JSON.stringify(previous.configuration)) return previous
  return createInputConsumers(configuration.id, fixture, length)
}

type WorkerProof = Parameters<typeof minimapRenderAccepted>[0]

// Minimap renders arrive after the syntax fences; readiness checks the latest requested frame.
function minimapRendersAccepted() {
  const workers =
    (globalThis as { __inputWorkerProof?: readonly WorkerProof[] }).__inputWorkerProof ?? []
  return workers.every((worker) =>
    minimapRenderAccepted(
      worker,
      workers,
      worker.viewId ? (document.getElementById(worker.viewId)?.checkVisibility() ?? null) : null,
    ),
  )
}

// Plain-line fields exist only in packages with the tokenization line limit; older sets report null.
function shikiSnapshot(owner: ReturnType<typeof createShikiWorkerOwner>) {
  const snapshot: ReturnType<typeof owner.inspect> & {
    readonly maxTokenizationLineLength?: number
    readonly untokenizedLines?: number
  } = owner.inspect()
  return {
    ...snapshot,
    maxTokenizationLineLength: snapshot.maxTokenizationLineLength ?? null,
    untokenizedLines: snapshot.untokenizedLines ?? null,
  }
}
