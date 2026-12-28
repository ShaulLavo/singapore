import { afterEach, expect, test } from 'vitest'
import { userEvent } from 'vitest/browser'
import { createPaintSnapshotPlugin, Editor } from '@singapore-editor/dom'
import { toEditorTokenStore } from '@singapore-editor/core'
import { createDiffRegionStore, parseGitPatch } from '../src'
import {
  createDiffEditorOptions,
  createDiffPlugin,
  diffRowAtEvent,
  updateDiffPlugin,
  type DiffOptions,
} from '../src/editor'
import type { DiffSyntaxSourceReader } from '../src'

const cleanup: (() => void)[] = []

afterEach(() => {
  for (const dispose of cleanup.splice(0).toReversed()) dispose()
})

function mount(options: DiffOptions, liveText?: string) {
  const host = document.createElement('div')
  host.style.cssText = 'width: 640px; height: 240px'
  document.body.append(host)
  cleanup.push(() => host.remove())
  const diff = createDiffPlugin(options)
  const editor = new Editor(host, {
    ...(options.source.kind === 'live' ? {} : createDiffEditorOptions()),
    plugins: [diff],
  })
  cleanup.push(() => editor.dispose())
  if (liveText !== undefined) editor.setText(liveText)
  return { editor, diff, host }
}

function copy(editor: Editor): string {
  const transfer = new DataTransfer()
  editor.getInputElement().dispatchEvent(
    new ClipboardEvent('copy', {
      bubbles: true,
      cancelable: true,
      clipboardData: transfer,
    }),
  )
  return transfer.getData('text/plain')
}

const original = Array.from({ length: 28 }, (_, index) => `line ${index + 1}`).join('\n')
const modified = original.replace('line 12\n', 'replacement\n').replace('line 22\n', 'added\n')
const snapshot = {
  kind: 'snapshot',
  original,
  modified,
  path: 'example.txt',
  contextLines: 1,
} as const

test('keeps the host read-only when its snapshot diff is removed', () => {
  const { editor } = mount({ source: { kind: 'live', original } }, modified)
  editor.update({ plugins: [] })
  editor.update({ readOnly: false, plugins: [createDiffPlugin({ source: snapshot })] })
  expect(editor.getState().editability).toBe('readonly')
  editor.update({ readOnly: true, plugins: [] })
  editor.openDocument({ text: 'protected' })
  editor.edit({ from: 0, to: 0, text: 'changed ' })
  expect(editor.getState().editability).toBe('readonly')
  expect(editor.materializeFullText()).toBe('protected')
  editor.update({ readOnly: false })
  editor.edit({ from: 0, to: 0, text: 'changed ' })
  expect(editor.materializeFullText()).toBe('changed protected')
})

test('closes a split removed from its own mount notification', () => {
  const { editor, host } = mount({ source: { kind: 'live', original } }, modified)
  editor.update({ plugins: [] })
  const states: ('mounted' | 'closed')[] = []
  const plugin = createDiffPlugin({
    source: { kind: 'live', original },
    mode: 'split',
    splitLayout: {
      onPaneStateChange(state) {
        states.push(state ? 'mounted' : 'closed')
        if (state) editor.update({ plugins: [] })
      },
    },
  })
  editor.update({ plugins: [plugin] })
  expect(states).toEqual(['mounted', 'closed'])
  expect(host.querySelector('[data-diff-pane]')).toBeNull()
  expect(editor.materializeFullText()).toBe(modified)
})

test('disposes both panes when the editor is disposed from the initial split callback', () => {
  const host = document.createElement('div')
  document.body.append(host)
  cleanup.push(() => host.remove())
  const changes: ('mounted' | 'closed')[] = []
  const diff = createDiffPlugin({
    source: { kind: 'live', original },
    mode: 'split',
    splitLayout: {
      onPaneStateChange(state) {
        changes.push(state ? 'mounted' : 'closed')
        state?.modified.dispose()
      },
    },
  })
  const editor = new Editor(host, { defaultText: modified, plugins: [diff] })
  cleanup.push(() => editor.dispose())

  expect(changes).toEqual(['mounted', 'closed'])
  expect(diff.originalEditor).toBeNull()
  expect(host.childNodes).toHaveLength(0)
})

test.each(['configure', 'add'] as const)(
  'cancels a custom layout when renderPanes disposes the editor during %s',
  (entry) => {
    const source = { kind: 'live', original } as const
    const { editor, host, diff: existing } = mount({ source }, modified)
    const wrapper = document.createElement('div')
    const paneStates: unknown[] = []
    let renders = 0
    const options: DiffOptions = {
      source,
      mode: 'split',
      splitLayout: {
        renderPanes({ original, modified }) {
          renders += 1
          wrapper.append(original, modified)
          editor.dispose()
          return wrapper
        },
        onPaneStateChange: (state) => paneStates.push(state),
      },
    }
    const diff = entry === 'configure' ? existing : createDiffPlugin(options)
    if (entry === 'configure') {
      expect(diff.configure(options)).toBe(true)
    } else {
      editor.update({ plugins: [] })
      editor.add(diff)
    }

    expect(renders).toBe(1)
    expect(paneStates).toEqual([])
    expect(diff.originalEditor).toBeNull()
    expect(wrapper.childNodes).toHaveLength(0)
    expect(host.childNodes).toHaveLength(0)
  },
)

test('preserves attached host content when a custom split wrapper is invalid', () => {
  const source = { kind: 'live', original } as const
  const { diff, host } = mount({ source }, modified)
  const wrapper = document.createElement('section')
  const content = document.createElement('p')
  content.textContent = 'Host content'
  wrapper.append(content)
  host.append(wrapper)

  expect(() =>
    diff.configure({
      source,
      mode: 'split',
      splitLayout: {
        renderPanes({ original }) {
          wrapper.append(original)
          return wrapper
        },
      },
    }),
  ).toThrow('Diff split layout must contain both pane elements')
  expect(wrapper.parentNode).toBe(host)
  expect(Array.from(wrapper.children)).toEqual([content])
  expect(diff.originalEditor).toBeNull()
  expect(host.querySelector('[data-diff-pane]')).toBeNull()
})

test('applies the unified request from renderPanes without publishing a split', () => {
  const source = { kind: 'live', original } as const
  const { editor, diff, host } = mount({ source }, modified)
  const wrapper = document.createElement('section')
  const states: string[] = []
  editor.update({ wordWrap: true })

  expect(
    diff.configure({
      source,
      mode: 'split',
      splitLayout: {
        renderPanes({ original, modified }) {
          wrapper.append(original, modified)
          expect(diff.configure({ source, mode: 'unified' })).toBe(true)
          return wrapper
        },
        onPaneStateChange: (state) => states.push(state ? 'mounted' : 'closed'),
      },
    }),
  ).toBe(true)
  expect(states).toEqual([])
  expect(diff.getProjection()?.mode).toBe('unified')
  expect(diff.getPaneProjection('original')).toBeNull()
  expect(diff.originalEditor).toBeNull()
  expect(host.querySelector('[data-diff-pane]')).toBeNull()
  expect(editor.isWordWrapEnabled()).toBe(true)
  expect(editor.materializeFullText()).toBe(modified)
})

test('applies the accepted mode change before rethrowing a publication error', () => {
  const source = { kind: 'live', original } as const
  const { diff, host } = mount({ source }, modified)
  const failure = new Error('Host rejected publication')
  let accepted = false
  const states: string[] = []

  expect(() =>
    diff.configure({
      source,
      mode: 'split',
      splitLayout: { onPaneStateChange: (state) => states.push(state ? 'mounted' : 'closed') },
      onProjectionChange(projection) {
        if (projection.mode !== 'split') return
        accepted = diff.configure({ source, mode: 'unified' })
        throw failure
      },
    }),
  ).toThrow(failure)
  expect(states).toEqual(['mounted', 'closed'])
  expect(accepted).toBe(true)
  expect(diff.getProjection()?.mode).toBe('unified')
  expect(diff.originalEditor).toBeNull()
  expect(host.querySelector('[data-diff-pane]')).toBeNull()
})

test('keeps live diff mounted when an edit notification throws', () => {
  const source = { kind: 'live', original: 'base' } as const
  const { editor, diff } = mount({ source }, 'first')
  let accepted = false
  expect(
    diff.configure({
      source,
      mode: 'split',
      onProjectionChange(projection) {
        if (projection.modified.text !== 'second') return
        accepted = diff.configure({ source, mode: 'unified' })
        throw new Error('Host notification failed')
      },
    }),
  ).toBe(true)

  editor.edit({ from: 0, to: 5, text: 'second' })
  expect(accepted).toBe(true)
  expect(diff.getProjection()?.mode).toBe('unified')
  expect(diff.getPaneProjection('modified')?.text).toBe('second')
  editor.edit({ from: 0, to: 6, text: 'third' })
  expect(diff.getPaneProjection('modified')?.text).toBe('third')
})

test('publishes only committed rows when split teardown changes tokens', () => {
  const source = { kind: 'live', original: 'base' } as const
  const { editor, diff } = mount({ source }, 'first')
  class SplitWithTokens extends HTMLElement {
    disconnectedCallback() {
      editor.setTokens([{ start: 0, end: 1, style: { color: 'red' } }])
    }
  }
  customElements.define('test-split-with-tokens', SplitWithTokens)
  diff.configure({
    source,
    mode: 'split',
    splitLayout: {
      renderPanes({ original, modified }) {
        const wrapper = document.createElement('test-split-with-tokens')
        wrapper.append(original, modified)
        return wrapper
      },
    },
  })
  const published: string[][] = []
  diff.configure({
    source: { ...source, original: 'changed base' },
    onProjectionChange: (projection) => {
      published.push(projection.modified.rows.map((row) => row.text))
    },
  })
  expect(published).toEqual([['changed base', 'first']])
})

test('publishes fresh rows after the close callback edits the live document', () => {
  const source = { kind: 'live', original: 'base' } as const
  const { editor, diff } = mount({ source }, 'first')
  diff.configure({
    source,
    mode: 'split',
    splitLayout: {
      onPaneStateChange(state) {
        if (!state) editor.edit({ from: 0, to: 5, text: 'second' })
      },
    },
  })
  const published: string[] = []
  diff.configure({
    source,
    onProjectionChange: (projection) => published.push(projection.modified.text),
  })
  expect(published).toEqual(['second'])
})

test('keeps live diff mounted after a callback throws an unprintable value', () => {
  const source = { kind: 'live', original: 'base' } as const
  const { editor, diff } = mount({ source }, 'first')
  diff.configure({
    source,
    onProjectionChange(projection) {
      if (projection.modified.text === 'second') throw Object.create(null)
    },
  })
  editor.edit({ from: 0, to: 5, text: 'second' })
  expect(diff.getPaneProjection('modified')?.text).toBe('second')
  editor.edit({ from: 0, to: 6, text: 'third' })
  expect(diff.getPaneProjection('modified')?.text).toBe('third')
})

test('preserves expanded regions when a proposed snapshot is rejected', () => {
  const regions = createDiffRegionStore()
  const { diff } = mount({ source: snapshot, regions })
  const other = mount({ source: snapshot, regions })
  const key = diff.getPaneProjection('modified')?.rows.find((row) => row.expandable)?.expandKey
  if (!key) throw new Error('Expected a collapsible region')
  diff.toggleRegion(key)
  expect(regions.isExpanded(key)).toBe(true)
  const expanded = diff.getProjection()!
  const otherRows = other.diff.getPaneProjection('modified')?.rows
  const otherText = other.editor.materializeFullText()
  const failure = new Error('Host region listener failed')
  const listener = regions.onDidChange(() => {
    throw failure
  })
  try {
    expect(() =>
      diff.configure({ source: { ...snapshot, modified: 'replacement' }, regions }),
    ).toThrow(failure)
    expect(regions.isExpanded(key)).toBe(true)
    expect(diff.getProjection()?.file).toBe(expanded.file)
    expect(diff.getPaneProjection('modified')?.rows).toEqual(expanded.modified.rows)
    expect(other.diff.getPaneProjection('modified')?.rows).toEqual(otherRows)
    expect(other.editor.materializeFullText()).toBe(otherText)
  } finally {
    listener.dispose()
  }
})

test('restores an editor whose region subscription changes during the rejected switch', () => {
  const regions = createDiffRegionStore()
  const { diff } = mount({ source: snapshot, regions })
  let onProjectionChange: (() => void) | undefined
  const other = mount({
    source: snapshot,
    regions,
    onProjectionChange: () => onProjectionChange?.(),
  })
  const key = diff.getPaneProjection('modified')?.rows.find((row) => row.expandable)?.expandKey
  if (!key) throw new Error('Expected a collapsible region')
  diff.toggleRegion(key)
  const expandedRows = other.diff.getPaneProjection('modified')!.rows.length
  const proposed: DiffOptions = {
    source: { ...snapshot, modified: modified.replace('replacement', 'updated') },
    regions,
  }
  let switched = false
  onProjectionChange = () => {
    if (regions.isExpanded(key) || switched) return
    switched = true
    expect(other.diff.configure(proposed)).toBe(true)
  }
  const failure = new Error('Host region listener failed')
  const listener = regions.onDidChange(() => {
    throw failure
  })
  try {
    expect(() => diff.configure(proposed)).toThrow(failure)
    expect(switched).toBe(true)
    expect(regions.isExpanded(key)).toBe(true)
    const pane = other.diff.getPaneProjection('modified')!
    expect(pane.rows).toHaveLength(expandedRows)
    expect(pane.text).toContain('updated')
    expect(other.editor.materializeFullText()).toBe(pane.text)
  } finally {
    listener.dispose()
  }
})

test('bounds setup retries when a listener reparses the same patch', () => {
  const regions = createDiffRegionStore()
  const { diff } = mount({
    source: { kind: 'snapshot', path: 'note.txt', original: 'base', modified: 'first' },
    regions,
  })
  const patch = `--- a/note.txt
+++ b/note.txt
@@ -1 +1 @@
-base
+second
`
  const options = (): DiffOptions => {
    const [file] = parseGitPatch(patch)
    if (!file) throw new Error('Expected a patch')
    return { source: { kind: 'patch', file }, regions }
  }
  const failure = new Error('Host region listener failed')
  let attempts = 0
  const previousExpansion = regions.getExpandedRegions()
  const listener = regions.onDidChange(() => {
    if (regions.getExpandedRegions() === previousExpansion) return
    attempts += 1
    if (attempts < 4) diff.configure(options())
    throw failure
  })
  try {
    expect(() => diff.configure(options())).toThrow(failure)
    expect(attempts).toBe(2)
    expect(diff.getPaneProjection('modified')?.text).toBe('base\nfirst')
  } finally {
    listener.dispose()
  }
  expect(diff.configure(options())).toBe(true)
  expect(diff.getPaneProjection('modified')?.text).toBe('base\nsecond')
})

test.each(['none', 'once', 'repeated'] as const)(
  'retries snapshot setup after a region listener throws (queued=%s)',
  (queued) => {
    const regions = createDiffRegionStore()
    const source = { kind: 'snapshot', original: 'base', modified: 'first' } as const
    const { diff } = mount({ source, regions })
    const options: DiffOptions = { source: { ...source, modified: 'second' }, regions }
    const failure = new Error('Host region listener failed')
    let accepted = false
    let failed = false
    const previousExpansion = regions.getExpandedRegions()
    const listener = regions.onDidChange(() => {
      if (regions.getExpandedRegions() === previousExpansion) return
      if (failed && queued === 'once') return
      failed = true
      if (queued !== 'none') accepted = diff.configure(options)
      throw failure
    })
    try {
      expect(() => diff.configure(options)).toThrow(failure)
      expect(accepted).toBe(queued !== 'none')
      expect(diff.getPaneProjection('modified')?.text).toBe(
        queued === 'once' ? 'base\nsecond' : 'base\nfirst',
      )
    } finally {
      listener.dispose()
    }
    expect(diff.configure(options)).toBe(true)
    expect(diff.getPaneProjection('modified')?.text).toBe('base\nsecond')
  },
)

test('mounts the split request renewed during layout rollback', () => {
  const source = { kind: 'live', original } as const
  const { diff, host } = mount({ source }, modified)
  const responses: boolean[] = []
  let cancelOnce = true
  let restoreOnDetach = false
  class ReentrantDiffLayout extends HTMLElement {
    connectedCallback() {
      if (!cancelOnce) return
      cancelOnce = false
      restoreOnDetach = true
      responses.push(diff.configure({ source, mode: 'unified' }))
    }

    disconnectedCallback() {
      if (!restoreOnDetach) return
      restoreOnDetach = false
      responses.push(diff.configure(options))
    }
  }
  customElements.define('test-reentrant-diff-layout', ReentrantDiffLayout)
  const options: DiffOptions = {
    source,
    mode: 'split',
    splitLayout: {
      renderPanes({ original, modified }) {
        const wrapper = document.createElement('test-reentrant-diff-layout')
        wrapper.append(original, modified)
        return wrapper
      },
    },
  }

  expect(diff.configure(options)).toBe(true)
  expect(responses).toEqual([true, true])
  expect(diff.getProjection()?.mode).toBe('split')
  expect(diff.originalEditor).not.toBeNull()
  expect(host.querySelectorAll('[data-diff-pane]')).toHaveLength(2)
})

test('publishes matching rows after a syntax borrower edits during a live split render', () => {
  const source = { kind: 'live', original: 'old' } as const
  const { editor, diff } = mount({ source }, 'first')
  let borrowed = false
  const visibleAtMount: (string | undefined)[] = []
  const published: { file: string; pane: string; row: string | undefined }[] = []

  expect(
    diff.configure({
      source,
      mode: 'split',
      splitLayout: {
        onPaneStateChange(state) {
          if (state) visibleAtMount.push(diff.getProjection()?.modified.text)
        },
      },
      borrowPreparedSyntax() {
        if (!borrowed) {
          borrowed = true
          editor.edit({ from: 0, to: 5, text: 'second' })
        }
        return null
      },
      onProjectionChange(projection) {
        published.push({
          file: projection.file.newLines.join('\n'),
          pane: projection.modified.text,
          row: projection.modified.rows.find((row) => row.newLineNumber === 1)?.text,
        })
      },
    }),
  ).toBe(true)

  expect(borrowed).toBe(true)
  expect(visibleAtMount).toEqual(['second'])
  expect(editor.materializeFullText()).toBe('second')
  expect(diff.getPaneProjection('modified')?.text).toBe('second')
  expect(published).toEqual([{ file: 'second', pane: 'second', row: 'second' }])
})

test.each([true, false])('aligns split rows and restores a wrap preference of %s', (wrap) => {
  const text = `${'x'.repeat(180)}\nmarker`
  const { editor, diff } = mount({ source: { kind: 'live', original: text } }, text)
  editor.update({ wordWrap: true })
  expect(editor.isWordWrapEnabled()).toBe(true)

  diff.configure({ source: { kind: 'live', original: text }, mode: 'split' })
  const originalEditor = diff.originalEditor!
  const markerY = (pane: Editor) => {
    const scroll = pane.getInputElement().closest<HTMLElement>('.editor')!
    const marker = Array.from(scroll.querySelectorAll('.editor-virtualized-row')).find((row) =>
      row.textContent?.includes('marker'),
    )
    expect(marker).toBeDefined()
    return marker!.getBoundingClientRect().top - scroll.getBoundingClientRect().top
  }
  expect(markerY(editor)).toBe(markerY(originalEditor))
  expect(editor.isWordWrapEnabled()).toBe(false)
  if (wrap) editor.update({ wordWrap: true })
  else expect(editor.dispatchCommand('editor.action.toggleWordWrap')).toBe(true)
  expect(editor.isWordWrapEnabled()).toBe(false)
  diff.configure({ source: { kind: 'live', original: text } })
  expect(editor.isWordWrapEnabled()).toBe(wrap)
})

test('persists wrap on a document replaced during a split', () => {
  const source = { kind: 'live', original } as const
  const { editor, diff } = mount({ source }, modified)
  editor.update({ wordWrap: true })
  diff.configure({ source, mode: 'split' })
  editor.openDocument({ text: 'replacement' })
  expect(editor.isWordWrapEnabled()).toBe(false)

  const session = editor.getBufferSession()
  if (!session) throw new Error('Expected the replacement buffer and view')
  editor.update({ plugins: [] })
  expect(editor.isWordWrapEnabled()).toBe(true)
  editor.detachSession()

  const nextHost = document.createElement('div')
  document.body.append(nextHost)
  cleanup.push(() => nextHost.remove())
  const reopened = new Editor(nextHost)
  cleanup.push(() => reopened.dispose())
  reopened.attachSession(session)
  expect(reopened.materializeFullText()).toBe('replacement')
  expect(reopened.isWordWrapEnabled()).toBe(true)
})

test.each(['unified', 'split'] as const)(
  'expands a %s snapshot and publishes navigation, syntax and copy together',
  async (mode) => {
    const regions = createDiffRegionStore()
    const publications: string[] = []
    const released: string[] = []
    const loans: string[] = []
    const borrowPreparedSyntax: DiffOptions['borrowPreparedSyntax'] = ({ file, side, signal }) => {
      loans.push(side)
      signal.addEventListener('abort', () => released.push(`abort:${side}`))
      const reader = (name: 'old' | 'new'): DiffSyntaxSourceReader => {
        let offset = 0
        const lines = name === 'old' ? file.oldLines : file.newLines
        const lineStarts = lines.map((line) => {
          const start = offset
          offset += line.length + 1
          return start
        })
        const tokens = toEditorTokenStore(
          lineStarts.map((start) => ({
            start,
            end: start + 1,
            style: { color: name === 'old' ? 'red' : 'blue' },
          })),
        )
        return {
          side: name,
          lineStarts,
          tokens,
          onDidChangeTokens: () => () => {},
          dispose: () => released.push(name),
        }
      }

      return side === 'stacked' ? [reader('old'), reader('new')] : [reader(side)]
    }
    const options: DiffOptions = {
      mode,
      source: snapshot,
      regions,
      borrowPreparedSyntax,
      onProjectionChange: ({ modified }) => publications.push(modified.text),
    }
    const { editor, diff, host } = mount(options)
    const initial = diff.getProjection()!
    expect(initial.modified.text).toBe(editor.materializeFullText())
    expect(initial.modified.text).not.toContain('unmodified')
    expect(initial.modified.offsetAtSource({ side: 'modified', line: 1, column: 1 })).toBeNull()
    expect(initial.modified.mappings[0]?.buffer).toBeNull()
    const separator = host.querySelector<HTMLElement>('.editor-diff-row-hunk')!
    const rect = separator.getBoundingClientRect()
    const click = new MouseEvent('click', {
      bubbles: true,
      clientX: rect.left + 10,
      clientY: rect.top + 5,
    })
    let hit: ReturnType<typeof diffRowAtEvent> = null
    separator.addEventListener(
      'click',
      (event) => {
        hit = diffRowAtEvent(event)
      },
      { once: true },
    )
    separator.dispatchEvent(click)
    expect(hit).toMatchObject({ mapping: { row: { type: 'hunk' }, buffer: null } })
    expect(publications).toHaveLength(2)
    expect(loans).toHaveLength(mode === 'split' ? 2 : 1)
    expect(released).toEqual([])

    const expanded = diff.getProjection()!
    const offset = expanded.modified.offsetAtSource({ side: 'modified', line: 1, column: 1 })
    expect(offset).toBe(1)
    expect(expanded.modified.sourceAtOffset(offset!)).toMatchObject({
      side: 'modified',
      path: 'example.txt',
      line: 1,
      column: 1,
      offset: 1,
    })
    const oldProjection = expanded.original ?? expanded.modified
    const oldOffset = oldProjection.offsetAtSource({ side: 'original', line: 12, column: 2 })!
    expect(oldProjection.sourceAtOffset(oldOffset, 'original')?.offset).toBe(
      original.indexOf('line 12') + 2,
    )
    expect(expanded.modified.tokens[0]).toMatchObject({ start: 0, end: 1 })
    expect(expanded.modified.text).toBe(editor.materializeFullText())
    expect(host.querySelector('.editor-diff-row-hunk')?.textContent).toContain('Hide')

    editor.focus()
    editor.setSelection(0, expanded.modified.text.length)
    expect(copy(editor)).toBe(expanded.modified.text)
    expect(copy(editor)).not.toContain('unmodified')
    if (diff.originalEditor) {
      const left = diff.originalEditor
      left.focus()
      left.setSelection(0, oldProjection.text.length)
      expect(copy(left)).toBe(oldProjection.text)
    }
    editor.update({ plugins: [] })
    expect(diff.getProjection()).toBeNull()
    expect(released.filter((value) => value.startsWith('abort:'))).toHaveLength(loans.length)
    expect(released.filter((value) => value === 'old' || value === 'new')).toHaveLength(2)
  },
)

test('keeps patch gaps in chrome until full source text is supplied', () => {
  const [file] = parseGitPatch(`--- a/note.txt
+++ b/note.txt
@@ -4 +4 @@
-before
+after
`)
  if (!file) throw new Error('Expected a patch')
  const seen: string[] = []
  const options: DiffOptions = {
    source: { kind: 'patch', file },
    borrowPreparedSyntax: ({ side }) => {
      seen.push(side)
      return null
    },
  }
  const { editor, diff, host } = mount(options)
  expect(host.querySelector('.editor-diff-row-hunk')?.textContent).toBe('3 unmodified lines')
  const projected = diff.getPaneProjection('modified')!
  expect(projected.text).toBe('before\nafter')
  expect(projected.sourceAtOffset(1)).toMatchObject({
    side: 'original',
    line: 4,
    column: 1,
    offset: null,
  })
  const gap = projected.rows[0]!
  expect(gap.expandable).toBe(false)
  diff.toggleRegion(gap.expandKey!)
  expect(diff.getPaneProjection('modified')).toBe(projected)
  expect(seen).toEqual([])
  editor.focus()
  editor.setSelection(0, projected.text.length)
  expect(copy(editor)).toBe('before\nafter')

  diff.configure({
    ...options,
    source: { kind: 'patch', file, originalText: 'one\ntwo\nthree\nbefore' },
  })
  const oneSide = diff.getPaneProjection('modified')!
  expect(oneSide.sourceAtOffset(1)?.offset).toBe(15)
  expect(oneSide.rows[0]?.expandable).toBe(false)
  expect(seen).toEqual([])

  diff.configure({
    ...options,
    source: {
      kind: 'patch',
      file,
      originalText: 'one\ntwo\nthree\nbefore',
      modifiedText: 'one\ntwo\nthree\nafter',
    },
  })
  expect(seen).toEqual(['stacked'])
  diff.toggleRegion(gap.expandKey!)
  expect(editor.materializeFullText()).toBe('one\ntwo\nthree\nbefore\nafter')
})

test('an old split configuration cannot override a host font or theme', () => {
  const { editor, diff, host } = mount({ source: { kind: 'live', original } }, modified)
  editor.update({ fontSize: 16, fontFamily: 'monospace', theme: { type: 'dark' } })
  const layout = { paneOptions: { original: { fontSize: 11 } } }
  // JavaScript consumers may still supply the old right-pane override.
  Object.assign(layout.paneOptions, {
    modified: { fontSize: 14, fontFamily: 'serif', theme: { type: 'light' } },
  })
  const source = { kind: 'live', original } as const
  updateDiffPlugin(diff, { source, mode: 'split', splitLayout: layout })
  const right = host.querySelector<HTMLElement>('[data-diff-pane="modified"] .editor')!
  expect(editor.inspect('fontSize')).toMatchObject({ requested: 16, effective: 16 })
  expect(right.style.getPropertyValue('--editor-font-family')).toBe('monospace')
  expect(right.dataset.editorThemeType).toBe('dark')
  expect(diff.originalEditor!.inspect('fontSize').effective).toBe(11)
  editor.update({ fontSize: 19 })
  expect(diff.originalEditor!.inspect('fontSize').effective).toBe(11)
  updateDiffPlugin(diff, { source })
  expect(editor.inspect('fontSize').effective).toBe(19)
})

test('the original pane follows live typography without remounting either editor', () => {
  const source = { kind: 'live', original } as const
  const { editor, diff, host } = mount({ source }, modified)
  editor.update({ fontSize: 16, fontFamily: 'monospace', lineHeight: 24, theme: { type: 'dark' } })
  updateDiffPlugin(diff, { source, mode: 'split' })
  const left = diff.originalEditor!
  const view = host.querySelector<HTMLElement>('[data-diff-pane="original"] .editor')!
  expect(left.inspect('fontSize').effective).toBe(16)
  expect(view.dataset.editorThemeType).toBe('dark')
  const snapshot = editor.getTextSnapshot()
  editor.update({ fontSize: 20, fontFamily: 'serif', lineHeight: 28, theme: { type: 'light' } })
  expect(diff.originalEditor).toBe(left)
  expect(editor.getTextSnapshot()).toBe(snapshot)
  expect(left.inspect('fontSize').effective).toBe(20)
  expect(view.style.getPropertyValue('--editor-font-family')).toBe('serif')
  expect(view.dataset.editorThemeType).toBe('light')
  expect(getComputedStyle(view).lineHeight).toBe('28px')
  editor.update({ fontSize: undefined, fontFamily: undefined })
  expect(left.inspect('fontSize').requested).toBeUndefined()
  expect(view.style.getPropertyValue('--editor-font-family')).toBe('')
  updateDiffPlugin(diff, { source })
  editor.update({ fontSize: 18 })
  expect(editor.inspect('fontSize').effective).toBe(18)
})

test('keeps the live editor and undo across custom split, unified and removal', async () => {
  const source = { kind: 'live', original: 'head\nremoved\ntail\nlast' } as const
  const { editor, diff, host } = mount({ source }, 'head\ntail\nlast')
  const input = editor.getInputElement()
  const container = input.closest<HTMLElement>('.editor')
  const originalFont = container?.style.getPropertyValue('--editor-font-size')
  editor.focus()
  editor.setSelection(5, 9)
  expect(copy(editor)).toBe('tail')
  const states: (Editor | null)[] = []
  const wrapper = document.createElement('section')
  const divider = document.createElement('button')
  divider.textContent = 'Resize'
  let renders = 0
  const splitLayout: DiffOptions['splitLayout'] = {
    renderPanes({ original, modified }) {
      renders++
      wrapper.className = 'editor-diff-layout'
      wrapper.style.gridTemplateColumns = 'minmax(0, 1fr) 24px minmax(0, 1fr)'
      wrapper.append(original, divider, modified)
      return wrapper
    },
    onPaneStateChange: (state) => states.push(state?.original ?? null),
    paneOptions: { original: { ariaLabel: 'Before', fontSize: 17 } },
  }
  expect(updateDiffPlugin(diff, { source, mode: 'split', splitLayout })).toBe(true)
  const left = diff.originalEditor!
  expect(left.materializeFullText()).toBe(source.original)
  expect(left.getState().editability).toBe('readonly')
  expect(editor.getState().editability).toBe('editable')
  expect(wrapper.contains(container)).toBe(true)
  expect(container?.style.getPropertyValue('--editor-font-size')).toBe(originalFont)
  expect(left.inspect('fontSize').effective).toBe(17)
  expect(left.getInputElement().getAttribute('aria-label')).toBe('Before')
  expect(document.activeElement).toBe(input)
  expect(copy(editor)).toBe('tail')
  await userEvent.keyboard('T')
  expect(editor.materializeFullText()).toBe('head\nT\nlast')
  expect(diff.getPaneProjection('modified')?.text).toBe('head\nT\nlast')
  expect(renders).toBe(1)
  expect(diff.originalEditor).toBe(left)

  const snapshot = editor.getTextSnapshot()
  const selection = editor.getSelections()
  expect(updateDiffPlugin(diff, { source })).toBe(true)
  expect(wrapper.isConnected).toBe(false)
  expect(host.contains(container)).toBe(true)
  expect(container?.style.getPropertyValue('--editor-font-size')).toBe(originalFont)
  expect(states).toEqual([left, null])
  expect(diff.originalEditor).toBeNull()
  expect(editor.getInputElement()).toBe(input)
  expect(editor.getTextSnapshot()).toBe(snapshot)
  expect(editor.getSelections()).toEqual(selection)
  expect(editor.dispatchCommand('undo')).toBe(true)
  expect(editor.materializeFullText()).toBe('head\ntail\nlast')
  expect(host.querySelector('.editor-diff-row-deletion')?.textContent).toContain('removed')
  editor.update({ plugins: [] })
  expect(diff.getProjection()).toBeNull()
  expect(host.querySelector('.editor-diff-row-deletion')).toBeNull()
  expect(editor.dispatchCommand('redo')).toBe(true)
  expect(editor.materializeFullText()).toBe('head\nT\nlast')
})

test('a live split aligns inserted rows and synchronizes native vertical scrolling', async () => {
  const original = Array.from({ length: 220 }, (_, index) => `line ${index + 1}`).join('\n')
  const modified = original.replace('line 110\n', 'line 110\nnew line\n')
  const { diff, editor, host } = mount(
    { source: { kind: 'live', original }, mode: 'split' },
    modified,
  )
  const left = diff.originalEditor!
  const leftHost = host.querySelector<HTMLElement>('[data-diff-pane="original"]')!
  const rightHost = host.querySelector<HTMLElement>('[data-diff-pane="modified"]')!
  const leftScroll = left.getInputElement().closest<HTMLElement>('.editor')!
  const rightScroll = editor.getInputElement().closest<HTMLElement>('.editor')!
  const findRow = (pane: HTMLElement, text: string) =>
    Array.from(pane.querySelectorAll<HTMLElement>('[data-editor-virtual-row]')).find(
      (row) => row.textContent === text,
    )

  rightScroll.scrollTop = 110 * 24
  await expect.poll(() => leftScroll.scrollTop).toBe(rightScroll.scrollTop)
  const before = findRow(leftHost, 'line 111')
  const after = findRow(rightHost, 'line 111')
  expect(before?.dataset.editorVirtualRow).toBe(after?.dataset.editorVirtualRow)
  expect(before?.getBoundingClientRect().top).toBe(after?.getBoundingClientRect().top)
  expect(leftHost.querySelector('.editor-diff-row-placeholder')).not.toBeNull()

  leftScroll.scrollTop = 40 * 24
  await expect.poll(() => rightScroll.scrollTop).toBe(leftScroll.scrollTop)
  expect(copyTextWithSelection(left)).toBe(original)
  expect(copyTextWithSelection(editor)).toBe(modified)
})

function copyTextWithSelection(editor: Editor): string {
  editor.focus()
  editor.setSelection(0, editor.getTextSnapshot().length)
  return copy(editor)
}

test('unified source mappings account for a byte order mark held on only one side', () => {
  const { diff } = mount({
    source: {
      kind: 'snapshot',
      original: '\uFEFFkeep\nthen',
      modified: 'new first line\n\uFEFFkeep\nthen',
    },
  })
  const projected = diff.getPaneProjection('modified')!
  const before = projected.offsetAtSource({ side: 'original', line: 1, column: 0 })
  const after = projected.offsetAtSource({ side: 'modified', line: 2, column: 0 })
  expect(before).toBe(after! + 1)
  expect(projected.sourceAtOffset(before!, 'original')).toMatchObject({
    line: 1,
    column: 0,
    offset: 0,
  })
  expect(projected.sourceAtOffset(after!, 'original')).toBeNull()
})

test('captures inline diff tint from the same readonly viewport paint', () => {
  const host = document.createElement('div')
  host.style.cssText = 'width: 640px; height: 240px'
  document.body.append(host)
  cleanup.push(() => host.remove())
  const diff = createDiffPlugin({
    source: { kind: 'snapshot', original: 'const value = 1', modified: 'const value = 2' },
  })
  const editor = new Editor(host, { plugins: [diff, createPaintSnapshotPlugin()] })
  cleanup.push(() => editor.dispose())
  expect(editor.getState()).toMatchObject({ editability: 'readonly', documentMode: 'static' })

  const captured = editor.captureSnapshot()
  expect(captured).not.toBeNull()
  if (!captured) return
  const decoded: unknown = JSON.parse(captured.paint)
  expect(decoded).toMatchObject({
    layers: expect.arrayContaining([
      expect.objectContaining({
        id: 'diff-inline-stacked',
        rectangles: expect.arrayContaining([
          expect.objectContaining({ width: expect.any(Number) }),
        ]),
      }),
    ]),
  })
})

test('captures inline tints in document coordinates before scroll reconciliation', async () => {
  const host = document.createElement('div')
  host.style.cssText = 'display:flex;width:640px;height:240px'
  document.body.append(host)
  cleanup.push(() => host.remove())
  const tail = '\nunchanged'.repeat(100)
  const diff = createDiffPlugin({
    source: {
      kind: 'snapshot',
      contextLines: 100,
      original: 'const value = 1' + tail,
      modified: 'const value = 2' + tail,
    },
  })
  const editor = new Editor(host, { plugins: [diff, createPaintSnapshotPlugin()] })
  cleanup.push(() => editor.dispose())
  const scroll = host.querySelector<HTMLElement>('.editor-virtualized')!
  await expect.poll(() => scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight)
  scroll.scrollTop = 96
  const captured = editor.captureSnapshot()
  expect(captured).not.toBeNull()
  const layers = JSON.parse(captured!.paint).layers as {
    id: string
    rectangles: { top: number }[]
  }[]
  const tint = layers.find((layer) => layer.id === 'diff-inline-stacked')!
  expect(tint.rectangles.length).toBeGreaterThan(0)
  expect(tint.rectangles[0]!.top).toBeGreaterThanOrEqual(0)
})
