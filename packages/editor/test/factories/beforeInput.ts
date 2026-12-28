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

/** Happy DOM aliases CompositionEvent to Event, which ignores the data initializer. */
export function createCompositionEvent(type: string, data = ''): CompositionEvent {
  const event = new Event(type, { bubbles: true }) as CompositionEvent
  Object.defineProperty(event, 'data', { configurable: true, value: data })
  return event
}
