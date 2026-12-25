/**
 * Workflow contract: the promotion path of the Distinguished correction
 * (#3650). Owner started, between daily runs, through the daily's gates, with
 * the value gate in reviewed mode. The actor guard is pinned by
 * prodWorkflowActorGuard.test.ts.
 */

import { describe, it, expect, afterAll } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { parse } from 'yaml'
import { EXPECTED, PIPELINE } from '../gcpIdentityMap.js'
import { writeStubExecutable } from './stubExecutable.js'

interface Step {
  name?: string
  id?: string
  if?: string
  run?: string
  env?: Record<string, string>
}
interface Job {
  environment?: unknown
  needs?: string
  'timeout-minutes'?: number
  permissions?: Record<string, string>
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean }
  steps: Step[]
}

const source = fs.readFileSync(
  path.join(process.cwd(), '.github/workflows/distinguished-promotion.yml'),
  'utf-8'
)
const wf = parse(source) as {
  on: {
    workflow_dispatch: {
      inputs: Record<string, { options?: string[]; default?: unknown }>
    }
  }
  permissions: unknown
  jobs: Record<string, Job>
}
const job = wf.jobs['promotion']!
const steps = job.steps
const at = (name: string) => {
  const i = steps.findIndex(s => s.name === name)
  expect(i, name).toBeGreaterThan(-1)
  return i
}
const named = (name: string) => steps[at(name)]!
const AUTH = 'Authenticate to GCP'

/** Every workflow with a workflow or job level group of `data-pipeline`. */
function groupWorkflows(): string[] {
  const dir = path.join(process.cwd(), '.github/workflows')
  type Group = string | { group?: string } | undefined
  const joins = (c: Group) =>
    /(^|')data-pipeline($|')/.test(typeof c === 'string' ? c : (c?.group ?? ''))
  return fs
    .readdirSync(dir)
    .filter(file => /\.ya?ml$/.test(file))
    .filter(file => {
      const w = parse(fs.readFileSync(path.join(dir, file), 'utf-8')) as {
        concurrency?: Group
        jobs?: Record<string, { concurrency?: Group }>
      }
      return (
        joins(w.concurrency) ||
        Object.values(w.jobs ?? {}).some(j => joins(j.concurrency))
      )
    })
    .sort()
}

const stubs = fs.mkdtempSync(path.join(os.tmpdir(), '3650-stubs-'))
afterAll(() => fs.rmSync(stubs, { recursive: true, force: true }))

/** Run one step's script; `hour` stubs what `date` answers. */
function run(name: string, env: Record<string, string>, hour = '14') {
  writeStubExecutable(path.join(stubs, 'date'), `echo ${hour}\n`)
  return spawnSync('bash', ['-euo', 'pipefail', '-c', named(name).run!], {
    env: { PATH: `${stubs}:${process.env['PATH']}`, ...env },
    encoding: 'utf8',
  }).status
}

describe('distinguished-promotion.yml (#3650)', () => {
  it('is started by hand only, one step at a time', () => {
    expect(Object.keys(wf.on)).toEqual(['workflow_dispatch'])
    expect(wf.on.workflow_dispatch.inputs['step']!.options).toEqual([
      'write',
      'promote',
      'restore-production',
      'restore-staging',
    ])
  })

  it('is in the data-pipeline group, joined only after a queue check', () => {
    expect(job.concurrency).toEqual({
      group: 'data-pipeline',
      'cancel-in-progress': false,
    })
    expect(job.needs).toBe('preflight')
    const check =
      'Refuse while a data-pipeline group run is queued or in progress'
    const preflight = wf.jobs['preflight']!
    expect(preflight.concurrency).toBeUndefined()
    expect(preflight.steps.map(s => s.name)).toEqual([check])
    expect(named(check).run).toBe(preflight.steps[0]!.run)
    expect(at(check)).toBeLessThan(at(AUTH))
  })

  // Joining a group cancels any other run waiting in it, so the check has to
  // know every workflow of the group, not only the daily.
  describe('the queue check', () => {
    const script = () => wf.jobs['preflight']!.steps[0]!.run!
    const asked = path.join(stubs, 'asked')

    /** Run the check with `gh` answering `ids` for one workflow. */
    function check(busy = '', ids = '', ghStatus = 0) {
      fs.writeFileSync(asked, '')
      writeStubExecutable(
        path.join(stubs, 'gh'),
        [
          'for a in "$@"; do [ "$p" = --workflow ] && w="$a"; p="$a"; done',
          'echo "$w" >> "$ASKED"',
          '[ "$w" = "$BUSY_WORKFLOW" ] && printf "%s\\n" $IDS',
          `exit ${ghStatus}`,
          '',
        ].join('\n')
      )
      return spawnSync('bash', ['-e', '-c', script()], {
        env: {
          PATH: `${stubs}:${process.env['PATH']}`,
          GITHUB_REPOSITORY: 'o/r',
          GITHUB_RUN_ID: '555',
          ASKED: asked,
          BUSY_WORKFLOW: busy,
          IDS: ids,
        },
        encoding: 'utf8',
      }).status
    }

    it('lets a start through when nothing of the group is running', () => {
      expect(check()).toBe(0)
    })

    it.each(groupWorkflows())('refuses while %s has a run', file => {
      expect(check(file, '556')).toBe(1)
    })

    it('asks about exactly the workflows of the data-pipeline group', () => {
      check()
      expect(fs.readFileSync(asked, 'utf8').trim().split('\n').sort()).toEqual(
        groupWorkflows()
      )
    })

    it('does not count this run', () => {
      expect(check('distinguished-promotion.yml', '555')).toBe(0)
      expect(check('distinguished-promotion.yml', '555 556')).toBe(1)
    })

    it('fails when the runs cannot be listed', () => {
      expect(check('', '', 1)).not.toBe(0)
    })
  })

  it('uses the pipeline identity with no new permission', () => {
    expect(EXPECTED['distinguished-promotion.yml::promotion']).toBe(PIPELINE)
    expect(wf.permissions).toEqual({ contents: 'read' })
    expect(job.permissions).toEqual({
      actions: 'read',
      contents: 'read',
      'id-token': 'write',
    })
    expect(job.environment).toBeUndefined()
    expect(source).not.toContain('toast-stats-backups-ca')
  })

  it.each([
    'Refuse any ref but main',
    'Require the inputs for this step',
    'Refuse near the daily run',
  ])('%s comes before sign-in', name => {
    expect(at(name)).toBeLessThan(at(AUTH))
  })

  const inputs = {
    STEP: 'write',
    REPORT_RUN_ID: '1',
    REPORT_SHA256: 'a'.repeat(64),
    WRITE_RUN_ID: '2',
    PROMOTE_RUN_ID: '3',
    CONFIRM: 'write corrected counts to staging',
  }

  it.each([
    ['write', 'write corrected counts to staging'],
    ['promote', 'promote corrected counts to production'],
    ['restore-production', 'restore production from the backup'],
    ['restore-staging', 'restore staging from production'],
  ])('%s needs its own phrase', (STEP, CONFIRM) => {
    const name = 'Require the inputs for this step'
    expect(run(name, { ...inputs, STEP, CONFIRM })).toBe(0)
    expect(run(name, { ...inputs, STEP, CONFIRM: 'yes' })).toBe(1)
  })

  it.each([
    ['write', 'REPORT_RUN_ID'],
    ['write', 'REPORT_SHA256'],
    ['promote', 'WRITE_RUN_ID'],
    ['promote', 'REPORT_SHA256'],
    ['restore-production', 'PROMOTE_RUN_ID'],
    ['restore-staging', 'WRITE_RUN_ID'],
  ])('%s needs %s', (STEP, missing) => {
    const CONFIRM = {
      write: 'write corrected counts to staging',
      promote: 'promote corrected counts to production',
      'restore-production': 'restore production from the backup',
      'restore-staging': 'restore staging from production',
    }[STEP]!
    expect(
      run('Require the inputs for this step', {
        ...inputs,
        STEP,
        CONFIRM,
        [missing]: '',
      })
    ).toBe(1)
  })

  // America/Toronto hours. The daily starts at 05:00; a write must leave time
  // to promote before it.
  it.each([
    ['write', '06', 0],
    ['write', '21', 0],
    ['write', '22', 1],
    ['write', '05', 1],
    // Ends at 22:59 every night, so that a failed promote leaves hours to
    // start restore-production, the spring clock change included.
    ['promote', '22', 0],
    ['promote', '23', 1],
    ['promote', '00', 1],
    ['promote', '01', 1],
    ['promote', '02', 1],
    ['promote', '03', 1],
    ['restore-production', '02', 0],
    ['promote', '05', 1],
    ['promote', '06', 0],
    ['restore-staging', '04', 1],
  ])('%s at %s:00 Toronto exits %i', (STEP, hour, status) => {
    expect(run('Refuse near the daily run', { STEP }, hour)).toBe(status)
  })

  it('reads the clock in the zone the daily is scheduled in', () => {
    expect(named('Refuse near the daily run').run).toContain(
      'TZ=America/Toronto date +%H'
    )
    execFileSync('bash', ['-n', '-c', named('Refuse near the daily run').run!])
  })

  it('never allows value changes wholesale', () => {
    expect(source).not.toMatch(/allow-value-changes|ALLOW_VALUE_CHANGES/)
    expect(named('Value diff staging vs production').run).toContain(
      '--reviewed-changes'
    )
  })

  it('backs up, gates, checks the plan and rechecks before promoting', () => {
    const order = [
      'Check staged files against the reviewed report',
      'Back up production',
      'Value diff staging vs production',
      'Content gate staging objects',
      'Completeness gate touched dates',
      'Stop unless every gate passed',
      'Plan scoped promotion and check it is the manifest',
      'Check nothing moved since the backup',
      'Promote run manifest to production',
      'Check production holds the promoted files',
    ].map(at)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    const promote = named('Promote run manifest to production')
    for (const gate of [
      "steps.valuediff.outputs.value_promote == 'true'",
      "steps.contentgate.outputs.content_promote == 'true'",
      "steps.completenessgate.outputs.completeness_promote == 'true'",
      "inputs.step == 'promote'",
    ]) {
      expect(promote.if).toContain(gate)
    }
    expect(promote.if).not.toMatch(/always|failure|cancelled/)
    expect(promote.run).toContain('promote-run-manifest.ts --execute')
    // Unset, the promoter refuses any removal before it copies anything.
    expect(source).not.toContain('PROD_REMOVALS_FILE')
  })

  it('stops when a gate did not pass', () => {
    const name = 'Stop unless every gate passed'
    const pass = { VALUE: 'true', CONTENT: 'true', COMPLETENESS: 'true' }
    expect(run(name, pass)).toBe(0)
    for (const gate of Object.keys(pass)) {
      expect(run(name, { ...pass, [gate]: 'false' })).toBe(1)
      expect(run(name, { ...pass, [gate]: '' })).toBe(1)
    }
  })

  it('says to restore production when a promotion does not finish', () => {
    const name = 'Say how to undo an unfinished promotion'
    const step = named(name)
    for (const part of [
      'failure() || cancelled()',
      "steps.actor.outcome == 'success'",
      "steps.promote.outcome == 'success'",
      "steps.promote.outcome == 'failure'",
      "steps.promote.outcome == 'cancelled'",
    ]) {
      expect(step.if).toContain(part)
    }
    expect(at(name)).toBe(steps.length - 1)
    const said = (PROMOTE: string, VERIFIED: string) => {
      const summary = path.join(stubs, `summary-${PROMOTE}-${VERIFIED}`)
      const out = spawnSync('bash', ['-e', '-c', step.run!], {
        env: {
          GITHUB_RUN_ID: '777',
          GITHUB_STEP_SUMMARY: summary,
          PROMOTE,
          VERIFIED,
        },
        encoding: 'utf8',
      })
      expect(out.status).toBe(0)
      return [out.stdout, fs.readFileSync(summary, 'utf8')]
    }
    for (const [promote, verified] of [
      ['failure', 'skipped'],
      ['cancelled', 'skipped'],
      ['success', 'failure'],
      ['success', 'cancelled'],
      ['success', 'skipped'],
    ]) {
      for (const text of said(promote!, verified!)) {
        expect(text).toContain('restore-production with promote_run_id 777')
        expect(text).toContain('before the next daily run')
        expect(text).toContain('Do not run restore-staging')
      }
    }
    // Only a step after the check of production failed: the purge.
    for (const text of said('success', 'success')) {
      expect(text).toContain('The promotion is good')
      expect(text).toContain('do not undo it')
      expect(text).toContain(
        "gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-url-map --path '/*'"
      )
      expect(text).not.toContain('restore-production')
    }
    expect(step.env).toEqual({
      PROMOTE: '${{ steps.promote.outcome }}',
      VERIFIED: '${{ steps.verifyproduction.outcome }}',
    })
    expect(named('Check production holds the promoted files').id).toBe(
      'verifyproduction'
    )
  })

  it('purges the edge after anything that wrote, even part way', () => {
    const purge = named('Purge the CDN edge')
    expect(purge.if).toContain('!cancelled()')
    expect(purge.if).toContain("steps.actor.outcome == 'success'")
    expect(purge.run).toContain('toast-stats-cdn-url-map')
    expect(purge.run).toContain('toast-stats-cdn-staging-url-map')
  })
})

// The steps' own scripts, run as Actions runs them (`bash -e`), with the
// commands they call stubbed.
describe('distinguished-promotion.yml steps, run (#3650)', () => {
  const calls = path.join(stubs, 'calls')

  function runStubbed(
    name: string,
    commands: Record<string, string[]>,
    env: Record<string, string> = {}
  ) {
    fs.writeFileSync(calls, '')
    for (const [command, body] of Object.entries(commands)) {
      writeStubExecutable(
        path.join(stubs, command),
        [`echo "${command} $*" >> "$CALLS"`, ...body, ''].join('\n')
      )
    }
    const temp = fs.mkdtempSync(path.join(stubs, 'runner-'))
    fs.mkdirSync(path.join(temp, 'promotion'))
    const output = path.join(temp, 'output')
    fs.writeFileSync(output, '')
    const { status } = spawnSync('bash', ['-e', '-c', named(name).run!], {
      env: {
        PATH: `${stubs}:${process.env['PATH']}`,
        RUNNER_TEMP: temp,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: path.join(temp, 'summary'),
        GITHUB_REPOSITORY: 'o/r',
        CALLS: calls,
        ...env,
      },
      encoding: 'utf8',
    })
    return {
      status,
      temp,
      calls: fs.readFileSync(calls, 'utf8'),
      output: fs.readFileSync(output, 'utf8'),
    }
  }

  it('refuses any ref but main', () => {
    const name = 'Refuse any ref but main'
    expect(runStubbed(name, {}, { REF: 'refs/heads/main' }).status).toBe(0)
    expect(runStubbed(name, {}, { REF: 'refs/heads/other' }).status).toBe(1)
    expect(runStubbed(name, {}, { REF: 'refs/tags/v1' }).status).toBe(1)
  })

  const fetch = (found: string) =>
    runStubbed(
      'Fetch the reviewed report',
      { gh: ['[ "$2" = view ] && echo "$FOUND"', 'exit 0'] },
      { FOUND: found, REPORT_RUN_ID: '12' }
    )

  it('takes the report of a successful dry run on main', () => {
    const ran = fetch('Correct Distinguished|main|success')
    expect(ran.status).toBe(0)
    expect(ran.calls).toContain('gh run view 12 --repo o/r')
    expect(ran.calls).toContain('gh run download 12 --repo o/r')
  })

  it.each([
    'Data Pipeline|main|success',
    'Correct Distinguished|some-branch|success',
    'Correct Distinguished|main|failure',
    '',
  ])('downloads nothing from a run that is "%s"', found => {
    const ran = fetch(found)
    expect(ran.status).toBe(1)
    expect(ran.calls).not.toContain('gh run download')
  })

  const valueDiff = (decision: string) =>
    runStubbed(
      'Value diff staging vs production',
      {
        gcloud: [`[ "$2" = cat ] && echo '{"dates":["2025-03-31"]}'`, 'exit 0'],
        npx: ['echo "$DECISION"'],
      },
      {
        DECISION: decision,
        GCS_BUCKET: 'staging',
        GCS_BUCKET_PRODUCTION: 'prod',
      }
    )

  it.each(['true', 'false'])(
    'passes on what the value gate decided: %s',
    promote => {
      const ran = valueDiff(
        `{"promote":${promote},"report":{"changed":[]},"reasons":[]}`
      )
      expect(ran.status).toBe(0)
      expect(ran.output).toBe(`value_promote=${promote}\n`)
      expect(ran.calls).toContain('--no-closing-auto-allow')
      expect(ran.calls).toContain(
        `--reviewed-changes ${ran.temp}/promotion/reviewed-changes.json`
      )
    }
  )

  it('passes no verdict when the value gate printed none', () => {
    const ran = valueDiff('boom')
    expect(ran.status).not.toBe(0)
    expect(ran.output).toBe('')
  })

  const plan = (checkStatus: string) =>
    runStubbed(
      'Plan scoped promotion and check it is the manifest',
      {
        npx: [
          'case "$*" in',
          '  *check-plan*) exit "$CHECK_STATUS" ;;',
          '  *) echo "the plan" ;;',
          'esac',
        ],
      },
      { CHECK_STATUS: checkStatus }
    )

  it('plans without writing, and fails when the plan is refused', () => {
    const ran = plan('0')
    expect(ran.status).toBe(0)
    expect(ran.calls).toContain('promote-run-manifest.ts --dry-run')
    expect(ran.calls).toContain(
      `check-plan --plan ${ran.temp}/promotion/plan.tsv --manifest ${ran.temp}/promotion/written.jsonl`
    )
    expect(
      fs.readFileSync(path.join(ran.temp, 'promotion/plan.tsv'), 'utf8')
    ).toBe('the plan\n')
    expect(plan('1').status).toBe(1)
  })

  it('rechecks production against the backup of this run', () => {
    const ran = runStubbed(
      'Check nothing moved since the backup',
      { npx: ['exit 0'] },
      { REPORT_SHA256: 'abc', WRITE_RUN_ID: '2', GITHUB_RUN_ID: '999' }
    )
    expect(ran.status).toBe(0)
    expect(ran.calls).toContain('distinguished-promotion.ts verify ')
    expect(ran.calls).toContain('--report-sha256 abc --write-run-id 2')
    expect(ran.calls).toContain('--promote-run-id 999')
  })

  it.each([
    ['write', ['toast-stats-cdn-staging-url-map']],
    ['restore-staging', ['toast-stats-cdn-staging-url-map']],
    ['promote', ['toast-stats-cdn-url-map']],
    [
      'restore-production',
      ['toast-stats-cdn-url-map', 'toast-stats-cdn-staging-url-map'],
    ],
  ])('%s purges its own edges', (STEP, maps) => {
    const ran = runStubbed(
      'Purge the CDN edge',
      { gcloud: ['exit 0'] },
      { STEP }
    )
    expect(ran.status).toBe(0)
    expect(ran.calls).toBe(
      maps
        .map(
          m =>
            `gcloud compute url-maps invalidate-cdn-cache ${m} --path /* --async\n`
        )
        .join('')
    )
    // --async: the step has only asked for the purge.
    const summary = fs.readFileSync(path.join(ran.temp, 'summary'), 'utf8')
    expect(summary).toBe(
      maps
        .map(m => `Requested a purge of the CDN edge (${m}, path /*).\n`)
        .join('')
    )
  })

  it.each([
    [
      'Write the reviewed correction to staging',
      (t: string) =>
        `write --report ${t}/report/correct-distinguished.json --report-sha256 abc --run-id 999`,
    ],
    [
      'Restore staging from production',
      () => 'restore-staging --write-run-id 2',
    ],
    [
      'Restore production from the backup',
      () => 'restore-production --promote-run-id 3',
    ],
  ])('%s runs its own command and no other', (name, command) => {
    const ran = runStubbed(
      name,
      { npx: ['exit 0'] },
      {
        REPORT_SHA256: 'abc',
        WRITE_RUN_ID: '2',
        PROMOTE_RUN_ID: '3',
        GITHUB_RUN_ID: '999',
      }
    )
    expect(ran.status).toBe(0)
    expect(ran.calls).toBe(
      `npx tsx scripts/distinguished-promotion.ts ${command(ran.temp)}\n`
    )
  })

  // A refusal or a failed check has to fail its step, or the steps after it
  // run as if it had passed.
  it.each([
    'Write the reviewed correction to staging',
    'Check staged files against the reviewed report',
    'Back up production',
    'Check nothing moved since the backup',
    'Promote run manifest to production',
    'Check production holds the promoted files',
    'Restore staging from production',
    'Restore production from the backup',
  ])('%s fails when its command does', name => {
    expect(runStubbed(name, { npx: ['exit 1'] }).status).not.toBe(0)
  })

  // A condition that never holds would drop a check without failing the run.
  it.each([
    ['Write the reviewed correction to staging', 'write'],
    ['Check staged files against the reviewed report', 'promote'],
    ['Back up production', 'promote'],
    ['Value diff staging vs production', 'promote'],
    ['Content gate staging objects', 'promote'],
    ['Completeness gate touched dates', 'promote'],
    ['Stop unless every gate passed', 'promote'],
    ['Plan scoped promotion and check it is the manifest', 'promote'],
    ['Check nothing moved since the backup', 'promote'],
    ['Check production holds the promoted files', 'promote'],
    ['Restore staging from production', 'restore-staging'],
    ['Restore production from the backup', 'restore-production'],
  ])('%s runs for %s and no other step', (name, value) => {
    expect(named(name).if).toBe(`inputs.step == '${value}'`)
  })

  it('downloads the report for the two steps that read it', () => {
    expect(named('Fetch the reviewed report').if).toBe(
      "inputs.step == 'write' || inputs.step == 'promote'"
    )
  })

  it('lets no step of the promotion job fail quietly', () => {
    for (const step of steps) {
      expect(step, step.name).not.toHaveProperty('continue-on-error')
    }
    expect(job).not.toHaveProperty('continue-on-error')
  })

  // The workflow sees a refusal only as the wrapper's exit status.
  it('the wrapper exits 1 on a refusal', () => {
    const dir = fs.mkdtempSync(path.join(stubs, 'exit-'))
    const manifest = path.join(dir, 'written.jsonl')
    const plan = path.join(dir, 'plan.tsv')
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        path: 'v1/rank-history/91.json',
        sha256: 'a'.repeat(64),
        date: null,
        stage: 'correct-distinguished',
      }) + '\n'
    )
    fs.writeFileSync(plan, '')
    const out = spawnSync(
      path.join(process.cwd(), 'node_modules/.bin/tsx'),
      [
        'scripts/distinguished-promotion.ts',
        'check-plan',
        '--plan',
        plan,
        '--manifest',
        manifest,
      ],
      { encoding: 'utf8' }
    )
    expect(out.stderr).toContain('leaves out part of the manifest')
    expect(out.status).toBe(1)
  })

  // The window for starting a step assumes a job ends within this.
  it('ends a promotion job after 90 minutes', () => {
    expect(job['timeout-minutes']).toBe(90)
  })
})

// What the gate tests in distinguishedPromotion.test.ts show, in the owner's
// words.
describe('the runbook of the Distinguished correction (#3650)', () => {
  const runbook = fs.readFileSync(
    path.join(process.cwd(), 'docs/runbooks/data-restore.md'),
    'utf-8'
  )
  const start = runbook.indexOf('## Distinguished correction (#3650)')
  const section = runbook.slice(start, runbook.indexOf('\n## ', start + 3))

  it.each([
    ['the window that ends at 22:59', '06:00 to 22:59'],
    ['the best time', 'outside a month-end close'],
    ['a held date production lacks', '-f mode=rebuild -f dates=<held date>'],
    ['a held date during a close', '-f mode=daily'],
    ['a held date after a close', '-f allow_value_changes=true'],
    ['no rewrite meanwhile', 'Do not rebuild, rescrape or prune'],
    ['the way out by generation', '--soft-deleted'],
    ['the way out from the backup', 'prod-backup-a1/'],
    ['a purge that failed alone', 'purge again'],
    ['rank histories left in place', 'wait for the next daily'],
  ])('states %s', (_what, text) => {
    expect(section).toContain(text)
  })
})

describe('the runbook commands for production (#3650)', () => {
  const runbook = fs.readFileSync(
    path.join(process.cwd(), 'docs/runbooks/data-restore.md'),
    'utf-8'
  )
  const start = runbook.indexOf('## Distinguished correction (#3650)')
  const section = runbook.slice(start, runbook.indexOf('\n## ', start + 3))
  // One space between words, so that wrapped or indented lines still match.
  const words = section.replace(/\s+/g, ' ')

  it('restores a generation only over the live one it names', () => {
    const restores = section.match(/^\s*gcloud storage restore .*$/gm) ?? []
    expect(restores.length).toBeGreaterThan(0)
    for (const line of restores) {
      expect(line).toContain(
        '--if-generation-match=<live generation, or 0 if the file is gone>'
      )
    }
  })

  it('copies over production only over the live generation it names', () => {
    const copies =
      section.match(
        /^\s*gcloud storage cp .*gs:\/\/toast-stats-data-ca.*$/gm
      ) ?? []
    expect(copies.length).toBeGreaterThan(0)
    for (const line of copies) expect(line).toContain('--if-generation-match=')
  })

  it.each([
    [
      'how to read the live generation',
      "gcloud storage objects describe gs://toast-stats-data-ca/<path> --format='value(generation)'",
    ],
    ['that the restore form is unproven', 'unproven until the staging drill'],
    ['every held date in both rebuilds', 'every held date in both rebuilds'],
    ['that the override is blanket', 'accepts every changed date'],
    ['that nothing starts between', 'Start nothing between the two rebuilds'],
    ['that the lists are compared', 'Compare the second run'],
    [
      'the check for a date production has',
      'values of the held month end changed in production',
    ],
    ['every file of a pruned date', 'every file of that date in the backup'],
    ['that the names repeat', 'until none is named'],
    ['the late write', 'leaves only `restore-staging`'],
  ])('states %s', (_what, text) => {
    expect(words).toContain(text)
  })

  it('keeps both close recoveries under the date production has', () => {
    const has = section.indexOf('- **Production already has the date**')
    const after = section.indexOf('  - After the close')
    expect(after).toBeGreaterThan(has)
    // Every line between them is blank or indented into the list item.
    const between = section.slice(has, after).split('\n').slice(1)
    expect(between.filter(l => l !== '' && !l.startsWith('  '))).toEqual([])
  })
})
