export const ArrowKey = {
  left: 'ArrowLeft',
  right: 'ArrowRight',
  up: 'ArrowUp',
  down: 'ArrowDown',
} as const

export const DeleteInput = {
  backward: 'deleteContentBackward',
  wordBackward: 'deleteWordBackward',
  wordForward: 'deleteWordForward',
  softLineBackward: 'deleteSoftLineBackward',
  hardLineBackward: 'deleteHardLineBackward',
  softLineForward: 'deleteSoftLineForward',
  hardLineForward: 'deleteHardLineForward',
  forward: 'deleteContentForward',
} as const

export function beforeInputText(event: InputEvent): string | null {
  // A textarea's Enter is insertLineBreak; an EditContext host's is insertParagraph.
  if (event.inputType === 'insertLineBreak') return '\n'
  if (event.inputType === 'insertParagraph') return '\n'
  if (event.inputType === 'insertText') return event.data ?? ''
  if (event.inputType === 'insertFromComposition') return event.data ?? ''
  return null
}
