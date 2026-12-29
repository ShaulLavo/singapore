import { type MemoryFileSystem, useAll as wasiFeatures, WASI, WASIProcExit } from 'uwasi'
import { commandInput } from './commandInput'

type CommandOptions = {
  files: MemoryFileSystem
  cwd: string
  stdin: ReadableStream<Uint8Array>
  stdout(data: Uint8Array): void
  stderr(data: Uint8Array): void
}

const PREVIEW = 'wasi_snapshot_preview1'
const SUCCESS = 0

// JSPI is available in supporting engines before it is in lib.dom.
type PromiseIntegration = {
  Suspending: new (fn: ReturnType<typeof commandInput>['read']) => WebAssembly.ImportValue
  promising(start: WebAssembly.ExportValue): () => Promise<void>
}

function promiseIntegration(): PromiseIntegration {
  const wasm = globalThis.WebAssembly as typeof WebAssembly & PromiseIntegration
  if (typeof wasm?.Suspending !== 'function' || typeof wasm.promising !== 'function') {
    throw new Error(
      'The tsrs engine for TypeScript 7 requires WebAssembly JavaScript Promise Integration (JSPI). Choose ts-rust or TypeScript 6 in this browser.',
    )
  }
  return wasm
}

export function assertCommandSupport(): void {
  promiseIntegration()
}

// uwasi reads the buffer length after the callback. Sinks must leave the buffer attached.
function binaryOutput(write: CommandOptions['stdout']) {
  return (data: Uint8Array | string) => {
    if (typeof data === 'string') throw new Error('Expected binary WASI output')
    write(data)
  }
}

function commandFeatures(
  module: WebAssembly.Module,
  options: CommandOptions,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  jspi: PromiseIntegration,
): ReturnType<typeof wasiFeatures> {
  const provide = wasiFeatures({
    withFileSystem: options.files,
    withStdio: {
      outputBuffers: true,
      stdout: binaryOutput(options.stdout),
      stderr: binaryOutput(options.stderr),
    },
  })
  return (config, abi, view) => {
    const imports = provide(config, abi, view)
    // Check the provider before uwasi fills missing imports with ENOSYS stubs.
    for (const entry of WebAssembly.Module.imports(module)) {
      if (entry.module === PREVIEW && Object.hasOwn(imports, entry.name)) continue
      throw new Error(`Unsupported WASI import ${entry.module}.${entry.name}`)
    }
    const readFile = imports.fd_read
    if (typeof readFile !== 'function') throw new Error('Missing WASI fd_read')
    const input = commandInput(reader, abi, view, (fd, iovs, count, result) =>
      readFile(fd, iovs, count, result),
    )
    imports.fd_read = new jspi.Suspending(input.read)
    imports.poll_oneoff = new jspi.Suspending(input.poll)
    return imports
  }
}

export async function runCommand(
  module: WebAssembly.Module,
  options: CommandOptions,
): Promise<number> {
  const jspi = promiseIntegration()
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let started = false
  try {
    reader = options.stdin.getReader()
    const wasi = new WASI({
      env: { PWD: options.cwd },
      features: [commandFeatures(module, options, reader, jspi)],
    })
    const instance = await WebAssembly.instantiate(module, { [PREVIEW]: wasi.wasiImport })
    const { memory, _start } = instance.exports
    if (!(memory instanceof WebAssembly.Memory)) throw new Error('Missing WASI memory export')
    if (typeof _start !== 'function') throw new Error('Missing WASI _start export')
    wasi.setInstance(instance)
    const start = jspi.promising(_start)
    started = true
    await start()
    return SUCCESS
  } catch (cause) {
    if (cause instanceof WASIProcExit) return cause.code
    const detail = cause instanceof Error ? cause.message : 'unknown error'
    const action = started ? 'trapped' : 'failed to start'
    throw new Error(`TypeScript 7 WASI command ${action}: ${detail}`, { cause })
  } finally {
    // End an outstanding read even after a clock wake. A failing source cannot
    // replace the command's exit status or trap with a cancellation error.
    void reader?.cancel().catch(() => {})
    reader?.releaseLock()
  }
}
