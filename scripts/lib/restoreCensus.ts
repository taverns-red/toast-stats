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

import { runCensus, type CensusObject } from './locationCensus.js'
import type { RestorePlan } from './dataRestorePlan.js'
import { FORWARD_ROUNDING_MERGED } from './streetRewrite.js'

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

function fixSteps(dates: readonly string[]): string[] {
  const range = `-f from=${dates[0]} -f to=${dates.at(-1)}`
  const rounding = FORWARD_ROUNDING_MERGED
    ? ' -f round_coordinates=true -f confirm_rounding="round coordinates in prod"'
    : ''
  const run = `gh workflow run street-rewrite.yml --ref main -f target=prod ${range}`
  return [
    '',
    'The owner starts the rewrite for the restored dates. Dry run first, then the write:',
    '',
    '```',
    `${run} -f dry_run=true`,
    `${run} -f dry_run=false -f confirm="remove street in prod"${rounding}`,
    '```',
    '',
    'The write run purges the CDN itself. To purge again by hand:',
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
  const unread = summary.objectsInScope === 0 || summary.errors > 0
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
      '**The census could not check the restore.** It read no file, or failed to read one. Run it again before treating the restore as clean.'
    )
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
