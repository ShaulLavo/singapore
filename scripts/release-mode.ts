import { readPreState } from '@changesets/pre'
import { readChangesets } from '@changesets/read'
import {
  readPackageInfos,
  releaseVersionsIntroduced,
  stagedReleaseWorkspaces,
} from './release-tarballs'

export async function hasPendingChangesets(directory: string): Promise<boolean> {
  const [preState, changesets] = await Promise.all([
    readPreState(directory),
    readChangesets(directory),
  ])
  return changesets.some(({ id }) => preState?.mode !== 'pre' || !id.startsWith('pre/'))
}

export async function versionBranchIsCurrent(
  directory: string,
  ref: string,
  commit: string,
): Promise<boolean> {
  if (!ref.startsWith('refs/heads/')) return false
  const process = Bun.spawn(['git', 'ls-remote', '--exit-code', 'origin', ref], {
    cwd: directory,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [exit, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ])
  if (exit !== 0) throw new Error(`Could not verify the version source ${ref}: ${stderr.trim()}`)
  return stdout.split(/\s/u, 1)[0] === commit
}

export async function releaseCanAdvanceLatest(
  directory: string,
  ref: string,
  latestTag: string | null,
  commit: string,
): Promise<boolean> {
  if (ref !== 'refs/heads/main') return false
  if (latestTag === null) return true
  const process = Bun.spawn(
    ['git', 'merge-base', '--is-ancestor', `refs/tags/${latestTag}^{commit}`, commit],
    {
      cwd: directory,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  )
  const [exit, stderr] = await Promise.all([process.exited, new Response(process.stderr).text()])
  if (exit === 0 || exit === 1) return exit === 0
  throw new Error(`Could not compare latest release ${latestTag}: ${stderr.trim()}`)
}

async function main(): Promise<void> {
  if (Bun.argv.includes('--version-head')) {
    const current = await versionBranchIsCurrent(
      process.cwd(),
      process.env.GITHUB_REF ?? '',
      process.env.GITHUB_SHA ?? '',
    )
    console.log(`current=${current}`)
    return
  }
  const packages = (await readPackageInfos()).map(({ manifest }) => manifest)
  const [pending, staged] = await Promise.all([
    hasPendingChangesets(process.cwd()),
    stagedReleaseWorkspaces(),
  ])
  const unstaged = staged.length === 0
  const publish = unstaged && (await releaseVersionsIntroduced(packages)).length > 0
  console.log(`version=${unstaged && pending}\npublish=${publish}`)
}

if (import.meta.main) await main()
