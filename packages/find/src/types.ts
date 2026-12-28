/** Search actions for one installed view. Retrieve them with `editor.get(find)`. */
export interface FindControls {
  open(): boolean
  toggle(): boolean
  openReplace(): boolean
  close(): boolean
  next(): boolean
  previous(): boolean
  replaceOne(): boolean
  replaceAll(): boolean
  selectAllMatches(): boolean
}

export type EditorFindOptions = {
  readonly loop?: boolean
  readonly seedSearchStringFromSelection?: 'never' | 'always' | 'selection'
  readonly findOnType?: boolean
  readonly cursorMoveOnType?: boolean
  readonly autoFindInSelection?: 'never' | 'always' | 'multiline'
}
