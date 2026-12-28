import type { Editor } from '../Editor'
import type { EditorDocumentOptionSync } from '../documentOptionSync'

export type EditorBindingCommands = Pick<
  Editor,
  | 'focus'
  | 'openDocument'
  | 'setText'
  | 'edit'
  | 'insertText'
  | 'replaceText'
  | 'undo'
  | 'redo'
  | 'setLanguage'
  | 'setSelection'
  | 'setSelections'
  | 'setScrollPosition'
  | 'dispatchCommand'
  | 'openFind'
  | 'openFindReplace'
  | 'closeFind'
  | 'findNext'
  | 'findPrevious'
  | 'replaceOne'
  | 'replaceAll'
  | 'selectAllMatches'
>

/** Both framework controllers forward calls to the currently mounted view. */
export function createEditorBindingCommands(
  editor: () => Editor | null,
  documentState: EditorDocumentOptionSync,
): EditorBindingCommands {
  return {
    focus: () => editor()?.focus(),
    openDocument: (document) => {
      documentState.openImperatively(document)
      editor()?.openDocument(document)
    },
    setText: (text, options) => editor()?.setText(text, options),
    edit: (editOrEdits, options) => editor()?.edit(editOrEdits, options) ?? false,
    insertText: (text) => editor()?.insertText(text) ?? false,
    replaceText: (text) => editor()?.replaceText(text) ?? false,
    undo: () => editor()?.undo() ?? false,
    redo: () => editor()?.redo() ?? false,
    setLanguage: (languageId) => editor()?.setLanguage(languageId),
    setSelection: (anchor, head, options) => editor()?.setSelection(anchor, head, options),
    setSelections: (selections, options) => editor()?.setSelections(selections, options),
    setScrollPosition: (scrollPosition) => editor()?.setScrollPosition(scrollPosition),
    dispatchCommand: (command, context) => editor()?.dispatchCommand(command, context) ?? false,
    openFind: () => editor()?.openFind() ?? false,
    openFindReplace: () => editor()?.openFindReplace() ?? false,
    closeFind: () => editor()?.closeFind() ?? false,
    findNext: () => editor()?.findNext() ?? false,
    findPrevious: () => editor()?.findPrevious() ?? false,
    replaceOne: () => editor()?.replaceOne() ?? false,
    replaceAll: () => editor()?.replaceAll() ?? false,
    selectAllMatches: () => editor()?.selectAllMatches() ?? false,
  }
}
