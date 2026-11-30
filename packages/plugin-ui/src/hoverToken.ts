import { createEditorLanguageFeatureToken } from '@singapore-editor/dom'

import type { EditorHoverParticipant } from './hoverParticipant'

export const EDITOR_HOVER_PARTICIPANT_ID = 'editor.hoverParticipant'

/** Register a provider for this token to load and mount hover in its editor. */
export const EDITOR_HOVER_PARTICIPANT = createEditorLanguageFeatureToken<EditorHoverParticipant>(
  EDITOR_HOVER_PARTICIPANT_ID,
  () => import('./hoverPlugin').then((module) => module.createHoverPlugin),
)
