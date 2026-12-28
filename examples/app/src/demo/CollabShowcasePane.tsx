import { useEffect, useEffectEvent, useRef, useState, useLayoutEffect } from 'react'
import { SplitPane } from '@shaulavo/workbench'
import { CollaborationSession } from '@singapore-editor/collaboration'
import { createCollaborationPlugin } from '@singapore-editor/collaboration/editor'
import { InMemoryTransport } from '@singapore-editor/collaboration/transports'
import type { EditorTheme } from '@singapore-editor/core'
import { Editor } from '@singapore-editor/dom'
import { createLineGutterPlugin } from '@singapore-editor/gutters'
import {
  createHighlightingPlugin,
  type HighlightingService,
  type HighlightingThemeSource,
} from '@singapore-editor/highlighting'
import { demoPreview } from '../lexicalPreview.ts'
import type { EditorCursorInfo } from './CodeEditorPane.tsx'
import type { DemoWorkspaceStore } from './workspace.ts'

export type CollabShowcasePaneProps = {
  readonly path: string
  readonly workspace: DemoWorkspaceStore
  readonly editorTheme: EditorTheme
  readonly highlightingService: HighlightingService
  readonly highlightingTheme: HighlightingThemeSource
  readonly isNarrow: boolean
  readonly onEditorReady: (editor: Editor | null) => void
  readonly onCursorChange: (info: EditorCursorInfo) => void
}

const MONO_FONT =
  '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace'

type MountedPeers = {
  readonly peerA: Editor
  readonly peerB: Editor
  readonly sessionA: CollaborationSession
  readonly sessionB: CollaborationSession
}

export function CollabShowcasePane({
  path,
  workspace,
  editorTheme,
  highlightingService,
  highlightingTheme,
  isNarrow,
  onEditorReady,
  onCursorChange,
}: CollabShowcasePaneProps) {
  const hostARef = useRef<HTMLDivElement | null>(null)
  const hostBRef = useRef<HTMLDivElement | null>(null)
  const mountedRef = useRef<MountedPeers | null>(null)
  const themeRef = useRef(editorTheme)
  useLayoutEffect(() => {
    themeRef.current = editorTheme
  })
  const [syncCount, setSyncCount] = useState(0)

  const emitEditorReady = useEffectEvent((editor: Editor | null) => {
    onEditorReady(editor)
  })
  const emitCursor = useEffectEvent((info: EditorCursorInfo) => {
    onCursorChange(info)
  })

  useEffect(() => {
    const hostA = hostARef.current
    const hostB = hostBRef.current
    if (!hostA || !hostB) return

    const initialText = workspace.getText(path)
    const transport = new InMemoryTransport()
    const room = `singapore-demo-${path}`

    const sessionA = new CollaborationSession({
      peer: 'peer-alice',
      room,
      document: path,
      epoch: room,
      text: initialText,
      transport: (router) => transport.connect(router),
    })

    const sessionB = new CollaborationSession({
      peer: 'peer-bob',
      room,
      document: path,
      epoch: room,
      text: initialText,
      transport: (router) => transport.connect(router),
    })

    const fontSize = isNarrow ? 12.5 : 13
    const lineHeight = isNarrow ? 19 : 21

    let peerA: Editor | null = null
    let peerB: Editor | null = null

    peerA = new Editor(hostA, {
      defaultText: initialText,
      languageId: 'typescript',
      theme: themeRef.current,
      fontFamily: MONO_FONT,
      fontSize,
      lineHeight,
      wordWrap: true,
      wordWrapBreak: 'word',
      scrollPastEnd: false,
      inputLabel: 'Collaboration peer A (Alice)',
      plugins: [
        demoPreview(highlightingTheme),
        createHighlightingPlugin({
          name: 'demo.collab.a.highlighting',
          service: highlightingService,
          theme: highlightingTheme,
        }),
        createLineGutterPlugin(),
        createCollaborationPlugin({
          host: sessionA,
          presence: { displayName: 'Alice', colour: '#3fb950' },
        }),
      ],
      onChange(state) {
        if (!peerA) return
        const snap = peerA.getTextSnapshot()
        emitCursor({
          line: state.cursor.row + 1,
          column: state.cursor.column + 1,
          lineCount: snap.lineCount,
        })
        workspace.updateText(path, peerA.materializeFullText())
        setSyncCount((count) => count + 1)
      },
    })

    peerB = new Editor(hostB, {
      defaultText: initialText,
      languageId: 'typescript',
      theme: themeRef.current,
      fontFamily: MONO_FONT,
      fontSize,
      lineHeight,
      wordWrap: true,
      wordWrapBreak: 'word',
      scrollPastEnd: false,
      inputLabel: 'Collaboration peer B (Bob)',
      plugins: [
        demoPreview(highlightingTheme),
        createHighlightingPlugin({
          name: 'demo.collab.b.highlighting',
          service: highlightingService,
          theme: highlightingTheme,
        }),
        createLineGutterPlugin(),
        createCollaborationPlugin({
          host: sessionB,
          presence: { displayName: 'Bob', colour: '#58a6ff' },
        }),
      ],
      onChange(state) {
        if (!peerB) return
        const snap = peerB.getTextSnapshot()
        emitCursor({
          line: state.cursor.row + 1,
          column: state.cursor.column + 1,
          lineCount: snap.lineCount,
        })
      },
    })

    const mountedA = peerA
    const mountedB = peerB
    mountedRef.current = { peerA: mountedA, peerB: mountedB, sessionA, sessionB }
    emitEditorReady(mountedA)

    return () => {
      mountedRef.current = null
      emitEditorReady(null)
      mountedA.dispose()
      mountedB.dispose()
      void sessionA.dispose()
      void sessionB.dispose()
    }
  }, [path, workspace, highlightingService, highlightingTheme, isNarrow])

  useEffect(() => {
    const mounted = mountedRef.current
    if (!mounted) return
    mounted.peerA.update({ theme: editorTheme })
    mounted.peerB.update({ theme: editorTheme })
  }, [editorTheme])

  function simulateConcurrentEdit(): void {
    const mounted = mountedRef.current
    if (!mounted) return
    const snapA = mounted.peerA.getTextSnapshot()
    const firstLineEnd = snapA.lineRange(0).end
    mounted.peerA.edit({ from: 0, to: 0, text: '// Alice synced concurrently\n' })
    mounted.peerB.edit({
      from: firstLineEnd,
      to: firstLineEnd,
      text: '\n// Bob synced concurrently',
    })
  }

  return (
    <div className='demo-collab-pane' data-demo-pane='collab' data-demo-path={path}>
      <div className='demo-subbanner demo-collab-bar'>
        <span>
          Alice and Bob edit the same document locally. Alice orders the edits. Each peer can undo
          their own changes.
        </span>
        <div className='demo-collab-actions'>
          <span className='demo-collab-counter' data-testid='demo-collab-sync-count'>
            {syncCount} synced {syncCount === 1 ? 'update' : 'updates'}
          </span>
          <button
            type='button'
            className='wb-button'
            data-testid='demo-collab-concurrent'
            onClick={simulateConcurrentEdit}
          >
            Simulate concurrent edit
          </button>
        </div>
      </div>

      <SplitPane
        className='demo-collab-split'
        label='Resize collaboration panes'
        axis={isNarrow ? 'vertical' : 'horizontal'}
        first={
          <section className='demo-collab-peer' aria-label='Peer A (Alice)'>
            <header className='demo-collab-peer-head'>
              <span className='demo-peer-dot' style={{ backgroundColor: '#3fb950' }} />
              <strong>Peer A · Alice</strong>
              <span className='demo-peer-role'>Ordering host</span>
            </header>
            <div ref={hostARef} className='demo-collab-host' data-testid='demo-collab-peer-a' />
          </section>
        }
        second={
          <section className='demo-collab-peer' aria-label='Peer B (Bob)'>
            <header className='demo-collab-peer-head'>
              <span className='demo-peer-dot' style={{ backgroundColor: '#58a6ff' }} />
              <strong>Peer B · Bob</strong>
              <span className='demo-peer-role'>Participant</span>
            </header>
            <div ref={hostBRef} className='demo-collab-host' data-testid='demo-collab-peer-b' />
          </section>
        }
      />
    </div>
  )
}
