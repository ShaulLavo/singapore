import { readPreState } from '@changesets/pre'
import { readChangesets } from '@changesets/read'

export async function releaseMode(directory: string): Promise<'version' | 'publish'> {
  const [preState, changesets] = await Promise.all([
    readPreState(directory),
    readChangesets(directory),
  ])
  const pending = changesets.some(({ id }) => preState?.mode !== 'pre' || !id.startsWith('pre/'))
  return pending ? 'version' : 'publish'
}

if (import.meta.main) console.log(await releaseMode(process.cwd()))
