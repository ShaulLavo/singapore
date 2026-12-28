import { createEditorCapabilityToken } from '../../plugins'
import type { EditorPaintSnapshotSupport as ViewPaintSupport } from '../../virtualization/virtualizedTextViewInternals'
import type { EditorPaintCapture, appearanceDifference } from './paintCapture'

export type EditorPaintSnapshotSupport = ViewPaintSupport & {
  readonly Capture: typeof EditorPaintCapture
  readonly appearanceDifference: typeof appearanceDifference
}

export const EDITOR_PAINT_SNAPSHOT_FEATURE_ID = 'editor.paintSnapshot'

export const EDITOR_PAINT_SNAPSHOT_FEATURE =
  createEditorCapabilityToken<EditorPaintSnapshotSupport>(EDITOR_PAINT_SNAPSHOT_FEATURE_ID)
