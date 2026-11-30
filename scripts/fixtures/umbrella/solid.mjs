import { createComponent, createSignal, mergeProps } from 'solid-js'
import { render } from 'solid-js/web'
import { Editor } from '@singapore-editor/singapore/solid'

export function mountEditor(host) {
  const [props, setProps] = createSignal({})
  let unmount
  return {
    update(next) {
      setProps(next)
      unmount ??= render(() => createComponent(Editor, mergeProps(props)), host)
    },
    dispose: () => unmount?.(),
  }
}
