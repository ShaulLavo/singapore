/** A cancelable `beforeinput` that types `data`, as the browser sends for a keystroke. */
export function insertTextEvent(data: string): InputEvent {
  return new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    data,
    inputType: 'insertText',
  })
}

/** A cancelable `beforeinput` for Enter. */
export function insertLineBreakEvent(): InputEvent {
  return new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    inputType: 'insertLineBreak',
  })
}
