/**
 * #3593: the census that runs after a restore writes to prod. A restore can
 * put back a file from before the street rewrite, and the planner has no
 * content check, so the published files are counted afterwards.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { spawnSync } from 'node:child_process'
import { writeStubExecutable } from './stubExecutable.js'
import type { CensusObject } from '../locationCensus.js'
import type { RestorePlan } from '../dataRestorePlan.js'
import { restoreCensus, restoredDates } from '../restoreCensus.js'
import {
  FORWARD_ROUNDING_MERGED,
  POST_RESTORE_CHECK_SINCE,
  parseStreetArgs,
  runStreetRewrite,
  type StreetGate,
} from '../streetRewrite.js'

const STREET = 'SENTINEL-12-Hidden-Lane'

const obj = (name: string, body: unknown): CensusObject => {
  const bytes = Buffer.from(JSON.stringify(body))
  return { name, size: bytes.length, read: async () => bytes }
}

const file = (date: string) => `snapshots/${date}/district_61.json`
const withStreet = { a: { address: { street: STREET } } }
const longPoint = { a: { coordinates: { lat: 45.12345, lng: -75.5 } } }
const clean = { a: { address: { city: 'Ottawa' } } }

const rerun = (date: string) =>
  `gh workflow run street-rewrite.yml --ref main -f target=prod -f from=${date} -f to=${date} -f dry_run=false -f confirm="remove street in prod" -f round_coordinates=true -f confirm_rounding="round coordinates in prod"`

const run = (objects: CensusObject[], dates: string[], on = true) =>
  restoreCensus(objects, dates, { on, log: () => {} })

describe('the switch (#3593)', () => {
  const base = ['--out-dir', 'o']
  const stamp = ['--backup-stamp', '20261222T120000Z']
  const prodWrite = [
    ...base,
    '--execute',
    '--confirm',
    'remove street in prod',
    ...stamp,
    '--round-coordinates',
    '--confirm-rounding',
    'round coordinates in prod',
  ]
  const live: StreetGate = {
    forwardRoundingMerged: true,
    checkSince: '2026-12-01',
    autoRestore: 'execute',
    today: '2026-12-21',
  }
  const ok = (argv: string[], gate: Partial<StreetGate> = {}) =>
    parseStreetArgs(argv, { ...live, ...gate }).ok

  it('is off today, and cannot be on before forward rounding', () => {
    expect(POST_RESTORE_CHECK_SINCE).toBeNull()
    expect(POST_RESTORE_CHECK_SINCE === null || FORWARD_ROUNDING_MERGED).toBe(
      true
    )
  })

  it('allows a prod write only when every condition holds', () => {
    expect(ok(prodWrite)).toBe(true)
    expect(ok(prodWrite, { checkSince: null })).toBe(false)
    expect(ok(prodWrite, { forwardRoundingMerged: false })).toBe(false)
  })

  // Later checks would also refuse these, so the reason is what is pinned.
  it.each([
    [{ forwardRoundingMerged: false }, 'FORWARD_ROUNDING_MERGED'],
    [{ checkSince: null }, 'post-restore check is off'],
  ])('says why it refuses %j', (gate, reason) => {
    const argv = prodWrite.slice(0, prodWrite.indexOf('--round-coordinates'))
    const parsed = parseStreetArgs(argv, { ...live, ...gate })
    expect(!parsed.ok && parsed.usage).toContain(reason)
  })

  it('makes a prod write round coordinates in the same pass', () => {
    expect(
      ok(prodWrite.slice(0, prodWrite.indexOf('--round-coordinates')))
    ).toBe(false)
  })

  it.each(['execute', undefined, '', 'Dry-Run'])(
    'waits more than 13 days while DATA_AUTO_RESTORE is %j',
    autoRestore => {
      expect(ok(prodWrite, { autoRestore, checkSince: '2026-12-08' })).toBe(
        false
      )
      expect(ok(prodWrite, { autoRestore, checkSince: '2026-12-07' })).toBe(
        true
      )
    }
  )

  it.each(['off', 'dry-run'])(
    'does not wait while DATA_AUTO_RESTORE is %s',
    autoRestore => {
      expect(ok(prodWrite, { autoRestore, checkSince: '2026-12-21' })).toBe(
        true
      )
    }
  )

  it('refuses a go-live date that is in the future or not a date', () => {
    for (const checkSince of ['2026-12-22', '2026-13-01', 'yes']) {
      expect(
        ok(prodWrite, { checkSince, autoRestore: 'off' }),
        checkSince
      ).toBe(false)
    }
  })

  it('allows dry runs and staging writes with the check off', () => {
    const off = { checkSince: null, forwardRoundingMerged: false }
    expect(ok(base, off)).toBe(true)
    expect(
      ok(
        [
          ...base,
          '--bucket',
          'staging',
          '--no-backup',
          '--execute',
          '--confirm',
          'remove street in staging',
        ],
        off
      )
    ).toBe(true)
  })
})

describe('restoredDates (#3593)', () => {
  it('takes the snapshot dates the plan restores, and nothing else', () => {
    const entry = (name: string, action: string) => ({
      name,
      action,
      liveGeneration: '2',
      reason: '',
    })
    const plan = {
      entries: [
        entry(file('2026-10-14'), 'restore'),
        entry('snapshots/2026-10-14/manifest.json', 'restore'),
        entry(file('2026-09-30'), 'restore'),
        entry(file('2026-10-15'), 'delete'),
        entry(file('2026-10-16'), 'noop'),
        entry('v1/latest.json', 'restore'),
      ],
    } as unknown as RestorePlan
    expect(restoredDates(plan)).toEqual(['2026-09-30', '2026-10-14'])
  })
})

describe('restoreCensus (#3593)', () => {
  it('passes clean restored dates and ignores other dates', async () => {
    const result = await run(
      [obj(file('2026-10-14'), clean), obj(file('2026-10-15'), withStreet)],
      ['2026-10-14']
    )
    expect(result.ok).toBe(true)
  })

  it.each([
    ['a street', withStreet],
    ['a coordinate over 3 decimals', longPoint],
    ['an unrecognised street key', { Address: { Street: STREET } }],
  ])(
    'fails %s when the switch is on, and passes it when off',
    async (_l, b) => {
      const objects = [obj(file('2026-10-14'), b)]
      expect((await run(objects, ['2026-10-14'])).ok).toBe(false)
      expect((await run(objects, ['2026-10-14'], false)).ok).toBe(true)
    }
  )

  it.each([true, false])(
    'fails when it reads no file or cannot read one (switch %s)',
    async on => {
      expect((await run([], ['2026-10-14'], on)).ok).toBe(false)
      const broken: CensusObject = {
        name: file('2026-10-14'),
        size: 1,
        read: async () => {
          throw new Error(STREET)
        },
      }
      expect((await run([broken], ['2026-10-14'], on)).ok).toBe(false)
    }
  )

  it.each([true, false])(
    'fails when one restored date has no file (switch %s)',
    async on => {
      const result = await run(
        [obj(file('2026-10-14'), clean)],
        ['2026-09-30', '2026-10-14'],
        on
      )
      expect(result.ok).toBe(false)
      expect(result.markdown).toContain('No file read for 2026-09-30')
    }
  )

  it('passes a restore with no snapshot date, saying so', async () => {
    const result = await run([], [])
    expect(result.ok).toBe(true)
    expect(result.markdown).toContain('No snapshot date was restored')
  })

  it('gives one rerun per restored date, with rounding, and the purge', async () => {
    const result = await run(
      [
        obj(file('2026-09-30'), withStreet),
        obj(file('2026-10-14'), withStreet),
      ],
      ['2026-09-30', '2026-10-14']
    )
    for (const date of ['2026-09-30', '2026-10-14']) {
      expect(result.markdown).toContain(rerun(date))
    }
    expect(result.markdown).not.toContain('from=2026-09-30 -f to=2026-10-14')
    expect(result.markdown).toContain('one at a time')
    expect(result.markdown).toContain(
      "gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-url-map --path '/*'"
    )
    expect(result.markdown).toContain('owner')
    expect(result.markdown).not.toContain('SENTINEL')
  })
})

describe('the restore runbook (#3593)', () => {
  const text = fs.readFileSync(
    path.join(process.cwd(), 'docs/runbooks/data-restore.md'),
    'utf-8'
  )

  it('requires the census in the manual command sequence', () => {
    expect(text).toContain(
      'npx tsx scripts/restore-census.ts --plan "$WORK/plan.json"'
    )
  })

  it('says a hand-run restore has no guard', () => {
    expect(text).toContain(
      'A hand-run `gcloud storage restore` has no guard for the 30-day soft-delete window.'
    )
  })

  it('has the rerun command, one restored date at a time', () => {
    expect(text).toContain(rerun('YYYY-MM-DD'))
    expect(text).toContain('One command per restored date')
  })

  it.each([
    'FORWARD_ROUNDING_MERGED',
    'POST_RESTORE_CHECK_SINCE',
    'DATA_AUTO_RESTORE',
    '#3584',
    'staging rewrite',
    'objectCreator',
    'restore test',
  ])('lists %s before the first prod write', condition => {
    const section = text.split('### Before the first prod write')[1] ?? ''
    expect(section.split('\n### ')[0]).toContain(condition)
  })

  it('gives the prod census counts to compare a dry run with', () => {
    // The formatter pads table cells.
    const cells = text.replace(/ +/g, ' ')
    for (const row of [
      '| snapshot:district | 10,456 |',
      '| snapshot:analytics | 10,456 |',
      '| revisions | 940 |',
      '| snapshot:clubs-by-region | 0 | 1,768 |',
      '| All | 23,544 | 25,312 |',
    ]) {
      expect(cells).toContain(row)
    }
    expect(text).toContain('before #3615 is live')
  })

  it('puts back every backup copy, by the columns the CSV really has', async () => {
    const header = (
      await runStreetRewrite(
        {
          list: async () => [],
        } as unknown as Parameters<typeof runStreetRewrite>[0],
        {
          from: null,
          to: null,
          families: 'all',
          dryRun: true,
          backupStamp: null,
          roundCoordinates: false,
          log: () => {},
        }
      )
    ).objectsCsv
      .trim()
      .split(',')
    const column = (name: string) => `$${header.indexOf(name) + 1}`
    expect(text).toContain(
      `awk -F, 'NR>1 && ${column('newGeneration')}!="" {print ${column('backupObject')}, ${column('path')}, ${column('newGeneration')}}' street-rewrite-objects.csv`
    )
    expect(text).toContain('--if-generation-match="$2"')
  })

  const street = () =>
    text.split('## Street rewrite (#3593)')[1]!.replace(/\s+/g, ' ')

  it.each([
    'Do not set `DATA_AUTO_RESTORE` to `execute` until more than 13 days after `POST_RESTORE_CHECK_SINCE`',
    'checks that date against the merge date',
    'Start a new run instead of re-running failed jobs',
    '05:00 Toronto time',
    '258,000 objects',
    '30-minute limit',
    'value(md5_hash,content_encoding,cache_control)',
    '--if-generation-match="$generation"',
  ])('says: %s', sentence => {
    expect(street()).toContain(sentence)
  })

  it('has no bulk copy that ignores generations', () => {
    expect(text).not.toContain('gcloud storage cp -r')
  })

  it('undoes a killed run through the planner, then purges', () => {
    const killed = street().split('#### A run that left no CSV')[1] ?? ''
    for (const needed of [
      '/prod/**',
      'scripts/plan-data-restore.ts',
      '--since',
      '--until',
      'invalidate-cdn-cache',
    ]) {
      expect(killed).toContain(needed)
    }
  })

  // zsh, the default shell on a Mac, ties these names to PATH and friends
  // (status is read-only), so setting one breaks the rest of a pasted block.
  it('sets no variable that zsh reserves, in any shell block', () => {
    const name = '(?:path|cdpath|fpath|manpath|status)'
    const sets = new RegExp(
      [
        `(?:^|[;&|({]|\\b(?:do|then)\\b)\\s*(?:(?:export|local|typeset|declare|readonly)\\s+)?${name}\\+?=`,
        `\\bread\\b[^;&|<)]*\\s${name}(?![\\w-])`,
        `\\bfor\\s+${name}\\s+in\\b`,
      ].join('|')
    )
    const lines = [
      ...text.matchAll(
        /^[ \t]*```(?:bash|sh|zsh|shell)\n([\s\S]*?)^[ \t]*```/gm
      ),
    ]
      .flatMap(match => match[1]!.split('\n'))
      .filter(line => !line.trim().startsWith('#'))
    expect(lines.length).toBeGreaterThan(100)
    expect(lines.filter(line => sets.test(line))).toEqual([])
  })

  /** The first fenced bash block after `heading`. */
  const block = (heading: string): string =>
    (text.split(heading)[1] ?? '').split('```bash\n')[1]?.split('\n```')[0] ??
    'exit 99'

  // Runs a runbook block in a scratch folder with a stand-in gcloud.
  const runBlock = (script: string, gcloud: string, csv: string[]) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runbook-3593-'))
    writeStubExecutable(path.join(dir, 'gcloud'), gcloud)
    fs.writeFileSync(
      path.join(dir, 'street-rewrite-objects.csv'),
      [
        'path,family,action,reason,streets,coordinates,bytes,oldGeneration,oldMd5,newGeneration,backupObject',
        ...csv,
        '',
      ].join('\n')
    )
    // The block does not start unless `gcloud` is the stand-in. The test
    // setup (noCloudSignIns.ts) also leaves no sign-in in reach.
    const stub = path.join(dir, 'gcloud')
    const run = spawnSync(
      '/bin/bash',
      ['-c', `[ "$(command -v gcloud)" = "$STUB" ] || exit 98\n${script}`],
      {
        cwd: dir,
        env: { PATH: `${dir}:/usr/bin:/bin`, STUB: stub },
      }
    )
    expect(run.status).not.toBe(98)
    return (file: string): string[] =>
      fs.existsSync(path.join(dir, file))
        ? fs
            .readFileSync(path.join(dir, file), 'utf-8')
            .split('\n')
            .filter(Boolean)
            .sort()
        : []
  }

  const row = (name: string, newGeneration: string) =>
    `${name},district,rewritten,,1,0,9,1,MD5,${newGeneration},backup/${name}`

  it('counts every failed put-back, however noisy gcloud is', () => {
    const names = Array.from({ length: 40 }, (_, i) => `p${i}`)
    const read = runBlock(
      block('### Put every backup copy back'),
      'printf "Copying %s\\n....." "$3" >&2\ncase "$4" in *[13579]) exit 1 ;; esac\n',
      names.map(n => row(n, '2'))
    )
    expect(read('restore-failed.txt')).toEqual(
      names.filter(n => /[13579]$/.test(n)).sort()
    )
  })

  it('lists a write with a lost response that did change the file', () => {
    const read = runBlock(
      block('#### Rows with no new generation'),
      'case "$4" in */changed) echo "7 OTHER" ;; *) echo "1 MD5" ;; esac\n',
      [row('changed', ''), row('untouched', ''), row('written', '2')]
    )
    expect(read('unconfirmed.txt')).toEqual(['backup/changed changed 7'])
  })

  it('plans a killed run one date at a time, never one object at a time', () => {
    const killed = text.split('#### A run that left no CSV')[1] ?? ''
    expect(killed).toContain('ls --json "$PROD/snapshots/$1/**"')
    expect(killed).toContain('ls --soft-deleted --json "$PROD/snapshots/$1/**"')
    expect(killed).not.toContain('urls.txt')
    expect(killed).not.toContain('Then follow step 2')
  })

  it('gives the staging dry run before the staging write', () => {
    const dry = '-f target=staging -f dry_run=true -f round_coordinates=true'
    const write = '-f target=staging -f dry_run=false'
    expect(text).toContain(dry)
    expect(text.indexOf(dry)).toBeLessThan(text.indexOf(write))
  })

  it.each(['1,768 more files', 'holds promotion', 'watch the first daily'])(
    'warns about the staging-to-prod gap: %s',
    phrase => {
      expect(street()).toContain(phrase)
    }
  )
})
