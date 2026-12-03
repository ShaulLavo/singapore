/**
 * Runs `callback` with the document's native caret hit tests replaced by throwing stubs, so a test
 * proves the view resolved a point through its own geometry rather than asking the browser.
 */
export function withThrowingNativeCaretApis(document: Document, callback: () => void): void {
  const caretPosition = Object.getOwnPropertyDescriptor(document, 'caretPositionFromPoint')
  const caretRange = Object.getOwnPropertyDescriptor(document, 'caretRangeFromPoint')
  Object.defineProperty(document, 'caretPositionFromPoint', {
    configurable: true,
    value: () => {
      throw new Error('unexpected native caretPositionFromPoint')
    },
  })
  Object.defineProperty(document, 'caretRangeFromPoint', {
    configurable: true,
    value: () => {
      throw new Error('unexpected native caretRangeFromPoint')
    },
  })

  try {
    callback()
  } finally {
    restoreDocumentProperty(document, 'caretPositionFromPoint', caretPosition)
    restoreDocumentProperty(document, 'caretRangeFromPoint', caretRange)
  }
}

function restoreDocumentProperty(
  document: Document,
  property: 'caretPositionFromPoint' | 'caretRangeFromPoint',
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor) {
    Object.defineProperty(document, property, descriptor)
    return
  }

  Reflect.deleteProperty(document, property)
}
