import { readPreState } from '@changesets/pre'
import { readChangesets } from '@changesets/read'
import { readPackageInfos, releaseVersionsIntroduced } from './release-tarballs'

export async function hasPendingChangesets(directory: string): Promise<boolean> {
  const [preState, changesets] = await Promise.all([
    readPreState(directory),
    readChangesets(directory),
  ])
  return changesets.some(({ id }) => preState?.mode !== 'pre' || !id.startsWith('pre/'))
}

async function main(): Promise<void> {
  const packages = (await readPackageInfos()).map(({ manifest }) => manifest)
  const [version, introduced] = await Promise.all([
    hasPendingChangesets(process.cwd()),
    releaseVersionsIntroduced(packages),
  ])
  console.log(`version=${version}\npublish=${introduced.length > 0}`)
}

if (import.meta.main) await main()
