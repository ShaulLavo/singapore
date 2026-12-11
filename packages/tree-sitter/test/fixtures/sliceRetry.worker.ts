import '../../src/treeSitter/treeSitter.worker'

const fetchAsset = globalThis.fetch
let failed = false
globalThis.fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input)
  if (!failed && url.endsWith('#slice-retry-fixture')) {
    failed = true
    return Promise.resolve(new Response('Try again', { status: 503 }))
  }
  return fetchAsset(input, init)
}
