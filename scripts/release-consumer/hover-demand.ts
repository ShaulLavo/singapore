import { Editor, type EditorOptions, type EditorPlugin } from '@singapore-editor/dom'
import { EDITOR_HOVER_PARTICIPANT } from '@singapore-editor/plugin-ui/hover-participant'

const hoverColor = 'rgb(11, 82, 153)'
const hoverCommand = 'editor.action.showHover'
const theme = { colors: { 'hover.foreground': hoverColor } }

export async function qualifyHoverDemand() {
  const later = mount()
  try {
    check(dialogs().length === 0, 'The idle editor mounted hover')
    check(hoverChunkRequests().length === 0, 'Hover renderer loaded before demand')
    return await qualifyParticipants(later.editor)
  } finally {
    later.dispose()
  }
}

async function qualifyParticipants(later: Editor) {
  const first = mount({ plugins: [participant('First participant')] })
  try {
    await showHover(first.editor, 'First participant')
    check(dialogs().length === 1, 'Initial demand did not mount exactly one hover')
    check(!later.dispatchCommand(hoverCommand), 'Hover leaked into the idle editor')
    check(
      getComputedStyle(dialogs()[0]).color === hoverColor,
      'The first hover did not apply the registered hover color',
    )

    const extra = first.editor.addPlugin(participant('Another participant'))
    const late = later.addPlugin(participant('Later participant'))
    await showHover(later, 'Later participant')
    check(dialogs().length === 2, 'Multiple participants must share one hover per editor')
    first.editor.setPlugins([])
    check(dialogs().length === 2, 'Removing one participant removed its editor hover')
    extra.dispose()
    check(dialogs().length === 1, 'The last participant did not remove its editor hover')
    check(
      !first.editor.dispatchCommand(hoverCommand),
      'The hover command survived its last provider',
    )
    check(later.dispatchCommand(hoverCommand), 'Removing one editor hover affected another')
    late.dispose()
    check(dialogs().length === 0, 'An editor hover survived its last participant')

    const readded = later.addPlugin(participant('Readded participant'))
    await showHover(later, 'Readded participant')
    later.dispose()
    readded.dispose()
    check(dialogs().length === 0, 'A hover survived editor teardown')
  } finally {
    first.dispose()
  }

  const chunks = hoverChunkRequests()
  check(chunks.length === 1, 'The hover renderer must be fetched as one lazy chunk')
  return { editors: 2, mounts: 3, lazyChunkRequests: chunks.length, firstHoverColor: hoverColor }
}

function mount(options?: EditorOptions) {
  const host = document.createElement('div')
  host.style.cssText = 'height:160px;width:500px;padding-top:24px'
  document.body.append(host)
  const editor = new Editor(host, { theme, ...options })
  editor.setText('value')
  return {
    editor,
    dispose() {
      editor.dispose()
      host.remove()
    },
  }
}

function participant(markdown: string): EditorPlugin {
  return {
    name: markdown,
    activate: (plugin) =>
      plugin.registerViewContribution({
        createContribution: (scope) => {
          const registration = scope.registerProvider(
            EDITOR_HOVER_PARTICIPANT,
            { language: '*' },
            {
              computeSync: ({ anchor }) => [{ ordinal: 0, range: anchor.range, markdown }],
            },
          )
          return { update() {}, dispose: () => registration.dispose() }
        },
      }),
  }
}

async function showHover(editor: Editor, text: string): Promise<void> {
  const deadline = AbortSignal.timeout(15_000)
  while (!deadline.aborted) {
    if (
      editor.dispatchCommand(hoverCommand) &&
      dialogs().some((dialog) => !dialog.hidden && dialog.textContent?.includes(text))
    )
      return
    await new Promise(requestAnimationFrame)
  }
  throw new Error('Editor hover did not show ' + text)
}

function dialogs(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[role="dialog"][aria-label="Editor hover"]'),
  )
}

function hoverChunkRequests(): PerformanceEntry[] {
  return performance
    .getEntriesByType('resource')
    .filter((entry) => /\/hoverPlugin-[\w-]+\.js$/.test(entry.name))
}

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}
