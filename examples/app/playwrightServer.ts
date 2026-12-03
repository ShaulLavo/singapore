import { createServer, type AddressInfo } from 'node:net'

const HOST = '127.0.0.1'

export type PlaywrightAppServer = {
  readonly host: string
  readonly port: number
  readonly origin: string
  /** The line the launched Vite server prints once it is listening on `port` itself. */
  readonly readyOutput: RegExp
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, HOST, () => {
      const { port } = server.address() as AddressInfo
      server.close(() => resolve(port))
    })
  })
}

/**
 * The app server one Playwright run starts for itself, on a port nothing else is using. A fixed
 * port let a run attach to a server another checkout had started and test that checkout's code
 * until its owner shut it down. The runner picks the port once; Playwright evaluates the config
 * again in each worker, and the workers inherit it through `portVariable`.
 *
 * The port is free when it is picked, not when Vite binds it. Readiness therefore comes from the
 * launched process announcing that port, never from probing the URL, which another listener
 * could answer; with `--strictPort` a lost race ends the run instead of moving to another port.
 */
export async function playwrightAppServer(portVariable: string): Promise<PlaywrightAppServer> {
  process.env[portVariable] ??= String(await freePort())
  const port = Number(process.env[portVariable])
  const origin = `http://${HOST}:${port}`
  return {
    host: HOST,
    port,
    origin,
    readyOutput: new RegExp(`Local:\\s+${origin.replaceAll('.', '\\.')}/`),
  }
}
