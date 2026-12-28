import { Editor, definePlugin, textInput, type EditorPlugin } from '@singapore-editor/dom'

declare const host: HTMLElement

const count = definePlugin<{ target: HTMLElement; formatter?: (length: number) => string }>({
  name: 'counter',
  setup(scope, options) {
    const target = options.get('target')
    scope.watch(textInput, (text) => {
      target.textContent = options.get('formatter')?.(text.length) ?? String(text.length)
    })
    options.watch('target', (element) => element.focus())
    // @ts-expect-error Settings are owned by the application.
    scope.editor.update({ fontSize: 14 })
    // @ts-expect-error Option names come from the definition.
    options.get('missing')
  },
})
const request: EditorPlugin = count({ target: host })
const editor = new Editor(host, { plugins: [request] })
editor.add(count({ target: host, formatter: (length) => length.toFixed(0) }))

// @ts-expect-error Required options must be supplied.
count()
// @ts-expect-error A string is not a counter target.
count({ target: 'counter' })

const badge = definePlugin({ name: 'badge', setup() {} })
editor.add(badge())
