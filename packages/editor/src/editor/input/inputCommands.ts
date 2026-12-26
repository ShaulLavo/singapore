/** Clipboard commands the editor routes from keys, menus and touch actions. */
export const ClipboardCommand = { copy: 'copy', cut: 'cut', paste: 'paste' } as const
export type ClipboardCommand = (typeof ClipboardCommand)[keyof typeof ClipboardCommand]

export const HistoryCommand = { undo: 'undo', redo: 'redo' } as const
export type HistoryCommand = (typeof HistoryCommand)[keyof typeof HistoryCommand]
