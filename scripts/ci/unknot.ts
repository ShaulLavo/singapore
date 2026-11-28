import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const baselinePath = 'scripts/ci/unknot-baseline.json'

type Finding = {
  readonly rule: string
  readonly key: string
  readonly title: string
  readonly at: string
}

type Baseline = Readonly<Record<string, { readonly lines: number; readonly reason: string }>>

function rejectConfigurationOverrides(): void {
  for (const root of ['.', 'packages']) {
    for (const name of ['.unknot.json', '.unknot.allow']) {
      const path = join(root, name)
      if (lstatSync(path, { throwIfNoEntry: false })) throw new Error(`Remove ${path}.`)
    }
  }
}

function runUnknot(): { readonly files: number; readonly findings: readonly Finding[] } {
  const cli = fileURLToPath(import.meta.resolve('unknot/bin/unknot.mjs'))
  const result = spawnSync('node', [cli, 'packages', '--all', '--json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  if (result.error) throw result.error
  if (result.status !== 0 && result.status !== 1)
    throw new Error(`unknot failed with ${result.signal ?? result.status}.`)
  return JSON.parse(result.stdout)
}

function readBaseline(contents: string): Baseline {
  const baseline: Baseline = JSON.parse(contents)
  if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline)) {
    throw new Error('The long-file baseline must be an object.')
  }
  for (const [path, entry] of Object.entries(baseline)) {
    if (Number.isInteger(entry.lines) && entry.lines > 1500 && entry.reason.trim()) continue
    throw new Error(`Invalid long-file baseline for ${path}.`)
  }
  return baseline
}

function checkBaselineGrowth(baseline: Baseline, base: string): string[] {
  const paths = execFileSync('git', ['ls-tree', '--name-only', base, '--', baselinePath], {
    encoding: 'utf8',
  }).trim()
  if (!paths) return []
  const previous = readBaseline(
    execFileSync('git', ['show', `${base}:${baselinePath}`], { encoding: 'utf8' }),
  )
  return Object.entries(baseline).flatMap(([path, entry]) => {
    const old = previous[path]
    if (old && entry.lines <= old.lines) return []
    return [`Long-file baseline grew at ${path}.`]
  })
}

function checkFindings(findings: readonly Finding[], baseline: Baseline): string[] {
  const remaining = new Set(Object.keys(baseline))
  const errors: string[] = []
  for (const finding of findings) {
    const entry = Object.hasOwn(baseline, finding.key) ? baseline[finding.key] : undefined
    if (finding.rule !== 'long-file' || !entry) {
      errors.push(`${finding.at}: ${finding.rule}: ${finding.title}`)
      continue
    }
    remaining.delete(finding.key)
    const lines = Number(/ it has (\d+) lines, more than 1500$/.exec(finding.title)?.[1])
    if (lines !== entry.lines) {
      errors.push(`${finding.at}: ${finding.title}. Baseline has ${entry.lines} lines.`)
    }
  }
  for (const path of remaining) errors.push(`Remove fixed long-file baseline at ${path}.`)
  return errors
}

rejectConfigurationOverrides()
const baseline = readBaseline(readFileSync(baselinePath, 'utf8'))
const base = process.env.UNKNOT_BASE
const { files, findings } = runUnknot()
const errors = checkFindings(findings, baseline).concat(
  base ? checkBaselineGrowth(baseline, base) : [],
)
if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else {
  console.log(`unknot checked ${files} files with ${findings.length} recorded long-file findings.`)
}
