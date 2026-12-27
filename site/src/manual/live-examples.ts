import type { ExampleEditor } from './example-editor'
import type { ExampleCapture } from './examples'
import runtimeUrl from 'virtual:example-editor-url'
import { installPaintSnapshotCopy } from '@singapore-editor/dom'
import { onThemeChange } from './theme-toggle'

// Static examples copy with their line breaks, and so do selections that run into them from the page.
installPaintSnapshotCopy(document)

type Source = ExampleCapture & { text: string; language: string }
type Preparation = {
  host: HTMLElement
  mounted: Promise<ExampleEditor>
  ready: Promise<ExampleEditor>
  editor?: ExampleEditor
}
const states = new Map<HTMLElement, Preparation>()
let runtime: Promise<typeof import('./example-editor')> | undefined
let failedLoads = 0
const load = () => {
  if (runtime) return runtime
  const request: Promise<typeof import('./example-editor')> = failedLoads
    ? import(/* @vite-ignore */ `${runtimeUrl}?retry=${failedLoads}`)
    : import('./example-editor')
  runtime = request.catch((error: unknown) => {
    runtime = undefined
    failedLoads++
    throw error
  })
  return runtime
}
function exampleFontChosen() {
  const root = document.documentElement
  if (root.dataset.exampleFont !== 'pending') return Promise.resolve()
  return new Promise<void>((resolve) => {
    const observer = new MutationObserver(() => {
      if (root.dataset.exampleFont === 'pending') return
      observer.disconnect()
      resolve()
    })
    observer.observe(root, { attributes: true, attributeFilter: ['data-example-font'] })
  })
}

function prepare(example: HTMLElement) {
  const previous = states.get(example)
  if (previous) return previous
  const source = JSON.parse(example.querySelector('[data-example-source]')!.textContent!) as Source
  const stage = example.querySelector<HTMLElement>('.example-stage')!
  const host = document.createElement('div')
  host.className = 'example-prepared'
  host.inert = true
  stage.append(host)
  const mounted = load().then(async ({ mountExample }) => {
    await exampleFontChosen()
    const fallbackFont = document.documentElement.dataset.exampleFont !== 'mono'
    const theme = example.querySelector<HTMLElement>('[data-example-theme="dark"]')!
    const dark = getComputedStyle(theme).display !== 'none'
    return mountExample(host, {
      text: source.text,
      language: source.language,
      label: `${source.language || 'Text'} example editor`,
      snapshot: source[dark ? 'dark' : 'light'].paint,
      fallbackFont,
      maxHeight: exampleHeightLimit(stage),
    })
  })
  const state: Preparation = {
    host,
    mounted,
    ready: mounted.then(async (editor) => {
      state.editor = editor
      await editor.ready()
      example.dataset.exampleReady = ''
      return editor
    }),
  }
  states.set(example, state)
  // A failed idle preparation is retried on a deliberate request.
  void state.ready.catch(() => {
    if (example.hasAttribute('data-example-live')) return
    state.editor?.dispose()
    host.remove()
    states.delete(example)
  })
  return state
}

function exampleHeightLimit(stage: HTMLElement): number {
  let height = 480
  // Preserve the original example at every responsive width.
  for (const paint of stage.querySelectorAll<HTMLElement>(
    '.example-static [data-editor-document-paint]',
  ))
    height = Math.max(height, Number.parseFloat(paint.style.height) || 0)
  return height
}

async function earlyEditor(state: Preparation) {
  const editor = await state.mounted
  if (!editor.preview) return state.ready
  // Only a deliberate activation can give up the captured paint early.
  editor.editor.setSnapshot(null, null)
  return editor
}

function reveal(example: HTMLElement, state: Preparation, editor: ExampleEditor) {
  const y = window.scrollY
  state.host.inert = false
  example.dataset.exampleLive = ''
  // The inert editor already has its initial caret and painted spans.
  // Keep the prepared frame intact through focus.
  editor.element.querySelector<HTMLTextAreaElement>('textarea')?.focus({ preventScroll: true })
  window.scrollTo({ top: y, behavior: 'instant' })
}
const examples = Array.from(document.querySelectorAll<HTMLElement>('[data-example]'))
for (const [index, example] of examples.entries()) {
  const button = example.querySelector<HTMLButtonElement>('.make-live')!
  button.hidden = false
  button.setAttribute(
    'aria-label',
    `Edit ${example.getAttribute('aria-label')}, example ${index + 1}`,
  )
  // makeLive reports its own failures in the example's status line.
  button.addEventListener('click', () => void makeLive(example, button))
}
async function makeLive(example: HTMLElement, button: HTMLButtonElement): Promise<void> {
  const status = example.querySelector<HTMLElement>('.example-status')!
  if (button.getAttribute('aria-disabled') === 'true') return
  button.setAttribute('aria-disabled', 'true')
  const alreadyReady = example.hasAttribute('data-example-ready')
  if (!alreadyReady) {
    button.focus({ preventScroll: true })
    status.textContent = 'Preparing editor…'
  }
  try {
    const state = prepare(example)
    const editor = alreadyReady && state.editor ? state.editor : await earlyEditor(state)
    reveal(example, state, editor)
    button.hidden = true
    status.textContent = 'Editable example'
  } catch (error) {
    console.error('Example preparation failed', error)
    status.textContent = 'Editor could not load. Try again.'
    button.removeAttribute('aria-disabled')
  }
}
const idle = () => {
  void load().catch(() => {})
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const example = entry.target as HTMLElement
        prepare(example)
        observer.unobserve(entry.target)
      }
    },
    { rootMargin: '600px' },
  )
  for (const example of examples) observer.observe(example)
}
if (examples.length > 0) {
  if ('requestIdleCallback' in window) requestIdleCallback(idle)
  else setTimeout(idle, 0)
}
onThemeChange(() => {
  for (const state of states.values()) state.editor?.refreshTheme()
})
