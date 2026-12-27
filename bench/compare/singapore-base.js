import { FixedRowEditor, basicSetup } from '../../packages/editor/bench/fixedRows/index.ts'

export function mount(host, text) {
  const editor = new FixedRowEditor(host, {
    fontSize: 14,
    fontFamily: 'monospace',
    lineHeight: 20,
    plugins: import.meta.env.COMPARE_SETUP ? basicSetup : [],
  })
  editor.setText(text)
  return {
    slice: (from, to) => editor.getTextSnapshot().readRange(from, to),
    length: () => editor.getState().length,
    position(offset) {
      editor.setSelection(offset, offset, { reveal: true })
      editor.focus()
    },
    scroll(top) {
      editor.setScrollPosition({ top })
    },
    scrollTop: () => editor.getScrollPosition().top,
    viewport: () => editor.scrollElement,
    rowCount: () => editor.content.querySelectorAll('.sg-base-line').length,
    facts: () => ({
      ...editor.getState(),
      language: 'plain',
      basicSetup: !['none', 'normal', '""'].includes(
        getComputedStyle(editor.content.firstElementChild, '::before').content,
      ),
    }),
    dispose: () => editor.dispose(),
  }
}
