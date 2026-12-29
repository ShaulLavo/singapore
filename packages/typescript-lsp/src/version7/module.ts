export async function loadModule(url: string) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`TypeScript 7 failed to load (HTTP ${response.status}).`)
  return response.headers.get('Content-Type') === 'application/wasm'
    ? WebAssembly.compileStreaming(response)
    : WebAssembly.compile(await response.arrayBuffer())
}
