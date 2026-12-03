import { TreeSitterWorkerClient } from '../../src/treeSitter/workerClient'

const clients = new Set<TreeSitterWorkerClient>()

/** A client backed by a real tree-sitter worker, released by `disposeWorkerClients`. */
export function createWorkerClient(): TreeSitterWorkerClient {
  const client = new TreeSitterWorkerClient()
  clients.add(client)
  return client
}

export async function disposeWorkerClients(): Promise<void> {
  for (const client of clients) await client.dispose()
  clients.clear()
}
