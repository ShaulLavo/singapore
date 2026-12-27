import './lineNumbers.css'
import type { EditorPlugin } from './types'

export function lineNumbers(): EditorPlugin {
  return {
    name: 'lineNumbers',
    activate(editor) {
      const { content } = editor
      return {
        update() {
          content.toggleAttribute('data-line-numbers', true)
          const digits = String(editor.getTextSnapshot().lineCount).length
          const width = digits + 2 + 'ch'
          if (content.style.getPropertyValue('--sg-line-numbers') !== width)
            content.style.setProperty('--sg-line-numbers', width)
        },
        dispose() {
          content.removeAttribute('data-line-numbers')
          content.style.removeProperty('--sg-line-numbers')
        },
      }
    },
  }
}
