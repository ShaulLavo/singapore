import { createStringTextSnapshot } from '@singapore-editor/core/document'
import { runFindSearch, type RegexWorkerInput, type RegexWorkerOutput } from './findSearchRequest'
import { findTextSourceFromSnapshot } from './search'

const worker = self
type Search = Extract<RegexWorkerInput, { readonly type: 'search' }>

let search: Search | null = null
const chunks: string[] = []
let offset = 0

worker.addEventListener('message', (event: MessageEvent<RegexWorkerInput>) => {
  const message = event.data
  if (message.type === 'search') {
    search = message
    requestTextOrSearch(message)
    return
  }
  if (!search) return
  chunks.push(message.text)
  offset += message.text.length
  requestTextOrSearch(search)
})

function requestTextOrSearch({ length, request }: Search): void {
  if (offset < length) {
    post({ type: 'read', offset })
    return
  }
  const source = findTextSourceFromSnapshot(createStringTextSnapshot(chunks.join('')))
  chunks.length = 0
  post({ type: 'matches', matches: runFindSearch(source, request) })
}

function post(message: RegexWorkerOutput): void {
  worker.postMessage(message)
}
