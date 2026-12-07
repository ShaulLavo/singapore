import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  afterEach,
  describe,
  expect,
  it,
} from '../../packages/editor/node_modules/vitest/dist/index.js'

const REPO_ROOT = resolve(import.meta.dirname, '../..')
const RECORDER = join(REPO_ROOT, '.github/scripts/record-gate.sh')
const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function readRecords(reportDir: string): Array<Record<string, unknown>> {
  return readdirSync(reportDir)
    .filter((entry) => entry.endsWith('.json'))
    .toSorted()
    .map(
      (entry) =>
        JSON.parse(readFileSync(join(reportDir, entry), 'utf8')) as Record<string, unknown>,
    )
}

function makeFailingRmBin(sandbox: string): string {
  const fakeBin = join(sandbox, 'bin')
  mkdirSync(fakeBin, { recursive: true })
  const rmPath = join(fakeBin, 'rm')
  writeFileSync(
    rmPath,
    '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$FAKE_RM_LOG"\nexit 1\n',
    'utf8',
  )
  chmodSync(rmPath, 0o755)
  return fakeBin
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

describe('record-gate.sh logging resilience', () => {
  it('runs the wrapped command and preserves its exit code when temp log creation fails', () => {
    const sandbox = makeTempDir('singapore-record-gate-mktemp-')
    const reportDir = join(sandbox, 'reports')
    const markerFile = join(sandbox, 'ran.txt')
    const missingTempDir = join(sandbox, 'missing-runner-temp')

    const result = spawnSync(
      'bash',
      [
        RECORDER,
        'sample-gate',
        'sample passed',
        '--',
        'bash',
        '-c',
        `printf ran > "$1"; exit 23`,
        '_',
        markerFile,
      ],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          STANDARDS_REPORT_DIR: reportDir,
          RUNNER_TEMP: missingTempDir,
        },
        encoding: 'utf8',
      },
    )

    expect(result.status).toBe(23)
    expect(existsSync(markerFile)).toBe(true)
    expect(readFileSync(markerFile, 'utf8')).toBe('ran')
    const records = readRecords(reportDir)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      gate: 'sample-gate',
      status: 'failed',
      exitCode: 23,
    })
  })

  it('preserves the original exit code and records the failed row when excerpt capture cannot write', () => {
    const sandbox = makeTempDir('singapore-record-gate-excerpt-')
    const reportDir = join(sandbox, 'reports')
    const logFile = join(sandbox, 'gate.log')
    writeFileSync(logFile, 'first line\nsecond line\n')
    // Occupy `${logFile}.excerpt` with a directory so redirection to it fails.
    mkdirSync(`${logFile}.excerpt`)

    const result = spawnSync(
      'bash',
      [RECORDER, '--record', 'excerpt-gate', '37', String(Date.now()), 'passed', logFile],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          STANDARDS_REPORT_DIR: reportDir,
        },
        encoding: 'utf8',
      },
    )

    expect(result.status).toBe(37)
    const records = readRecords(reportDir)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      gate: 'excerpt-gate',
      status: 'failed',
      exitCode: 37,
    })
    expect(records[0]?.excerpt).toBeUndefined()
  })

  it.each([
    { gate: 'cleanup-pass', exitCode: 0, expectedStatus: 'pass' },
    { gate: 'cleanup-fail', exitCode: 23, expectedStatus: 'failed' },
  ])(
    'preserves exit code $exitCode when temp log cleanup fails',
    ({ gate, exitCode, expectedStatus }) => {
      const sandbox = makeTempDir(`singapore-record-gate-${gate}-`)
      const reportDir = join(sandbox, 'reports')
      const runnerTemp = join(sandbox, 'runner-temp')
      const rmCallsFile = join(sandbox, 'rm-calls.log')
      mkdirSync(runnerTemp, { recursive: true })
      const fakeBin = makeFailingRmBin(sandbox)

      const result = spawnSync(
        'bash',
        [RECORDER, gate, 'cleanup passed', '--', 'bash', '-c', `printf output; exit ${exitCode}`],
        {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
            FAKE_RM_LOG: rmCallsFile,
            STANDARDS_REPORT_DIR: reportDir,
            RUNNER_TEMP: runnerTemp,
          },
          encoding: 'utf8',
        },
      )

      expect(result.status).toBe(exitCode)
      expect(existsSync(rmCallsFile)).toBe(true)
      const rmCalls = readFileSync(rmCallsFile, 'utf8')
      expect(rmCalls).toContain(`standards-gate-${gate}.`)
      expect(rmCalls).toContain('.log')
      const records = readRecords(reportDir)
      expect(records).toHaveLength(1)
      expect(records[0]).toMatchObject({
        gate,
        status: expectedStatus,
        exitCode,
      })
    },
  )
})
