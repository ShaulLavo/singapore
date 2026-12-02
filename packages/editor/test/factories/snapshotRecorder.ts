import type { EditorPlugin, EditorViewSnapshot } from '../../src/plugins'

/** A plugin that keeps every view snapshot the editor publishes, in order. */
export function snapshotRecorder(): {
  readonly plugin: EditorPlugin
  readonly snapshots: EditorViewSnapshot[]
} {
  const snapshots: EditorViewSnapshot[] = []
  const plugin: EditorPlugin = {
    activate: (context) =>
      context.registerViewContribution({
        createContribution: () => ({
          update: (snapshot) => snapshots.push(snapshot),
          dispose: () => undefined,
        }),
      }),
  }
  return { plugin, snapshots }
}
