/**
 * #3593: the census that runs after a restore writes to prod.
 *
 * A restore can put back a file published before the street rewrite
 * (./streetRewrite.ts): the planner picks a generation, not its content. This
 * counts the restored snapshot dates and, once POST_RESTORE_CHECK_SINCE, fails
 * on a street or a coordinate with more than 3 decimals. A census that cannot
 * run, or reads no file for a restored date, fails whatever the switch says.
 * Counts, paths and commands only; no value is ever written.
 */

import { familyOf, runCensus, type CensusObject } from './locationCensus.js'
import type { RestorePlan } from './dataRestorePlan.js'

const SNAPSHOT = /^snapshots\/(\d{4}-\d{2}-\d{2})\//

/** The snapshot dates a plan restores a file under. */
export function restoredDates(plan: RestorePlan): string[] {
  const dates = new Set<string>()
  for (const e of plan.entries) {
    const date = e.action === 'restore' ? SNAPSHOT.exec(e.name)?.[1] : undefined
    if (date) dates.add(date)
  }
  return [...dates].sort()
}

/** A comment holds 65,536 characters; each command is about 230. */
const MAX_COMMANDS = 100

function fixSteps(dates: readonly string[]): string[] {
  const command = (date: string) =>
    `gh workflow run street-rewrite.yml --ref main -f target=prod -f from=${date} -f to=${date} -f dry_run=false -f confirm="remove street in prod" -f round_coordinates=true -f confirm_rounding="round coordinates in prod"`
  const rest = dates.length - MAX_COMMANDS
  return [
    '',
    'The owner starts the rewrite, one command per restored date, one at a time: wait for each run to finish, because a second waiting run cancels the first. Use `-f dry_run=true` to see counts first.',
    '',
    '```',
    ...dates.slice(0, MAX_COMMANDS).map(command),
    '```',
    ...(rest > 0
      ? ['', `Then the same command for the other ${rest} dates listed above.`]
      : []),
    '',
    'Each run purges the CDN itself. To purge again by hand:',
    '',
    '```',
    "gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-url-map --path '/*'",
    '```',
  ]
}

export async function restoreCensus(
  objects: CensusObject[],
  dates: readonly string[],
  opts: { on: boolean; log: (line: string) => void }
): Promise<{ ok: boolean; markdown: string; objectsCsv: string }> {
  const title = '## Census of the restored dates (#3593)'
  const wanted = new Set(dates)
  const result = await runCensus(
    objects.filter(o => wanted.has(SNAPSHOT.exec(o.name)?.[1] ?? '')),
    {
      bucket: 'toast-stats-data-ca',
      scope: 'all',
      from: null,
      to: null,
      concurrency: 32,
      log: opts.log,
    }
  )
  if (dates.length === 0) {
    return {
      ok: true,
      markdown: `${title}\n\nNo snapshot date was restored, so there is nothing to count.\n`,
      objectsCsv: result.objectsCsv,
    }
  }
  const { summary } = result
  const read = new Set(
    objects
      .filter(o => familyOf(o.name, 'all') !== null)
      .map(o => SNAPSHOT.exec(o.name)?.[1])
  )
  const missing = dates.filter(d => !read.has(d))
  const unread = missing.length > 0 || summary.errors > 0
  const found = Object.entries(summary.families)
    .map(([family, t]) => ({
      family,
      street: t.objectsWithStreet,
      long: t.objectsWithCoordinatesOver3dp,
      unrecognised: t.unrecognisedStreet + t.unrecognisedCoordinate,
    }))
    .filter(f => f.street + f.long + f.unrecognised > 0)
  const ok = !unread && (!opts.on || found.length === 0)
  const lines = [
    title,
    '',
    `Restored snapshot dates: ${dates.join(', ')}. ${summary.objectsInScope} files read, ${summary.errors} failed.`,
  ]
  if (unread) {
    lines.push(
      '',
      '**The census could not check the restore.** A restored date had no file to read, or a read failed. Run it again before treating the restore as clean.'
    )
    if (missing.length > 0) {
      lines.push('', `No file read for ${missing.join(', ')}.`)
    }
  }
  if (!opts.on) {
    lines.push(
      '',
      'The street and coordinate check is off until past files are rewritten, so these counts do not fail the run.'
    )
  }
  if (found.length === 0) {
    lines.push(
      '',
      'No street and no coordinate over 3 decimals in the files read.'
    )
  } else {
    lines.push(
      '',
      '| Family | Files with a street | Files with a coordinate over 3 decimals | Unrecognised keys |',
      '|---|---|---|---|',
      ...found.map(
        f => `| ${f.family} | ${f.street} | ${f.long} | ${f.unrecognised} |`
      )
    )
    if (opts.on) lines.push(...fixSteps(dates))
  }
  return {
    ok,
    markdown: lines.join('\n') + '\n',
    objectsCsv: result.objectsCsv,
  }
}
