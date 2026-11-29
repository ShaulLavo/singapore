export function checkSyntaxControllerBinding(binding: unknown): void {
  if (typeof binding === 'function') return
  if (
    typeof binding === 'object' &&
    binding !== null &&
    'load' in binding &&
    typeof binding.load === 'function'
  )
    return
  throw new TypeError(
    'Pass createEditorSyntaxController when registering a syntax or highlighter provider',
  )
}
