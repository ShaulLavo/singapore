export { observeEditorMountTiming, resetEditorInstanceCount, setHighlightRegistry } from '../editor'
export { EditorPluginHost } from '../plugins'
export type { EditorPluginHostEvents } from '../plugins'
export {
  createTestBrackets,
  createTestCapabilityContributionContext,
  createTestEditContributionContext,
  createTestLineStarts,
  createTestLineStartsView,
  createTestPluginContext,
  createTestViewContributionContext,
  createTestViewSnapshot,
  createTestViewSnapshotSource,
  createTestVisibleRows,
} from '../testContexts'
export { createTestKeymap } from '../testKeymap'
export type { TestKeymap } from '../testKeymap'
export { reclaimPieceTableText } from '@singapore-editor/textbuffer/internals'
// Tests that reach into an editor's own text view need the concrete class to narrow it.
export { VirtualizedTextView } from '../virtualization'
