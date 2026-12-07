/**
 * Scoped promotion — the I/O around ./manifestPromotion.ts (#1763, ADR-015
 * P6). Invoked by scripts/promote-run-manifest.ts, which documents the
 * flags, env, outputs and exit codes. Kept in-process-callable (env and
 * output streams injected) so the two-bucket shim tests do not pay a `tsx`
 * cold start per case under a loaded suite (lesson from #1748). Only gcloud
 * (or the shim) is spawned, with the injected env.
 */

import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { gunzipSync } from 'node:zlib'
import {
  planTimelineProdRemovals,
  removableTimelineYear,
  stagedTimelineRemovals,
  type TimelineRemovalPlan,
} from './educationTimelineProdRemovals.js'
import { planBucketGapRemovals } from './gapRemovalIo.js'
import {
  MAX_SOURCES_PER_COPY,
  formatPromotionPlan,
  isRevisionIndexPath,
  revisionIndexObjects,
  parseIndexDates,
  parseSnapshotDateListing,
  planManifestPromotion,
  resolveHeldDates,
  type CompletenessVerdict,
  type CopyBatch,
  type PromotionPlan,
  type RevisionIndexCheck,
} from './manifestPromotion.js'
import { parseRunManifest, type RunManifestEntry } from './runManifest.js'

/** One prefix per line; blank lines ignored. Validation is the planner's. */
export function parseDeletesFile(text: string): string[] {
  return text
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
}

export const DEFAULT_COMPLETENESS_GATE_FILE = '/tmp/completeness-gate.json'
const MAX_SUMMARY_LINES = 60

export interface RunnerIo {
  env: Record<string, string | undefined>
  /** The plan (dry run only). */
  out: (s: string) => void
  /** Logs (R4). */
  err: (s: string) => void
}

export async function runPromoteRunManifest(
  argv: readonly string[],
  io: RunnerIo
): Promise<number> {
  const { env } = io
  const gcloud = env.GCLOUD || 'gcloud'
  const log = (msg: string) => io.err(`${msg}\n`)
  const emit = (key: string, value: string | number | boolean) => {
    if (env.GITHUB_OUTPUT)
      appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`)
  }
  const summary = (md: string) => {
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, md)
  }

  /** stdout of a read-only gcloud call, or null on failure. */
  const gcloudRead = (args: string[]): string | null => {
    const r = spawnSync(gcloud, args, { encoding: 'utf-8', env })
    if (r.status !== 0) {
      log(
        `[promote] gcloud ${args.join(' ')} failed: ${(r.stderr ?? '').trim()}`
      )
      return null
    }
    return r.stdout
  }

  const readIndexDates = (staging: string): string[] | null => {
    const dates = gcloudRead([
      'storage',
      'cat',
      `gs://${staging}/v1/dates.json`,
    ])
    const latest = gcloudRead([
      'storage',
      'cat',
      `gs://${staging}/v1/latest.json`,
    ])
    if (dates === null || latest === null) return null
    try {
      return parseIndexDates(dates, latest)
    } catch (e) {
      log(`[promote] staging index unreadable: ${String(e)}`)
      return null
    }
  }

  const readProdDates = (prod: string): Set<string> | null => {
    const ls = gcloudRead(['storage', 'ls', `gs://${prod}/snapshots/`])
    return ls === null ? null : parseSnapshotDateListing(ls)
  }

  const copyBatch = (b: CopyBatch, staging: string, prod: string) =>
    new Promise<boolean>(resolve => {
      const child = spawn(
        gcloud,
        [
          'storage',
          'cp',
          ...b.paths.map(p => `gs://${staging}/${p}`),
          `gs://${prod}/${b.dir}`,
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], env }
      )
      // gcloud's progress is a log: stdout stays for the plan (R4).
      child.stdout.on('data', d => io.err(String(d)))
      child.stderr.on('data', d => io.err(String(d)))
      child.on('error', e => {
        log(`[promote] ${b.dir}: ${String(e)}`)
        resolve(false)
      })
      child.on('close', code => resolve(code === 0))
    })

  /** `rm -r` one prod prefix (#1767); false on failure. */
  const deletePrefix = (prefix: string, prod: string) =>
    new Promise<boolean>(resolve => {
      const child = spawn(
        gcloud,
        ['storage', 'rm', '-r', `gs://${prod}/${prefix}/`],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          env,
        }
      )
      child.stdout.on('data', d => io.err(String(d)))
      child.stderr.on('data', d => io.err(String(d)))
      child.on('error', e => {
        log(`[promote] rm ${prefix}: ${String(e)}`)
        resolve(false)
      })
      child.on('close', code => resolve(code === 0))
    })

  /** `rm` exact prod objects of one date (#2232); false on failure. */
  const removeObjects = (names: readonly string[], date: string, p: string) =>
    new Promise<boolean>(resolve => {
      const child = spawn(
        gcloud,
        [
          'storage',
          'rm',
          ...names.map(n => `gs://${p}/snapshots/${date}/${n}`),
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], env }
      )
      child.stdout.on('data', d => io.err(String(d)))
      child.stderr.on('data', d => io.err(String(d)))
      child.on('error', e => {
        log(`[promote] rm ${date}: ${String(e)}`)
        resolve(false)
      })
      child.on('close', code => resolve(code === 0))
    })

  /** `rm` exact objects (#3350); false on failure. */
  const removeUrls = (urls: readonly string[]) =>
    new Promise<boolean>(resolve => {
      const child = spawn(gcloud, ['storage', 'rm', ...urls], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
      })
      child.stdout.on('data', d => io.err(String(d)))
      child.stderr.on('data', d => io.err(String(d)))
      child.on('error', e => {
        log(`[promote] rm: ${String(e)}`)
        resolve(false)
      })
      child.on('close', code => resolve(code === 0))
    })

  /**
   * `ls` one URL: the object URLs it names (no prefix rows), [] when it
   * matches nothing; throws on any other failure.
   */
  const listUrls = (url: string): string[] => {
    const r = spawnSync(gcloud, ['storage', 'ls', url], {
      encoding: 'utf-8',
      env,
    })
    if (r.status === 0) {
      return (r.stdout ?? '')
        .split('\n')
        .map(l => l.trim())
        .filter(l => l !== '' && !l.endsWith('/'))
    }
    if (/matched no objects/.test(r.stderr ?? '')) return []
    throw new Error(`could not list ${url}: ${(r.stderr ?? '').trim()}`)
  }

  /**
   * The prod removal record (#2856): one line per object or prefix this run
   * removes from prod on purpose, appended BEFORE the removal so a removal
   * that fails part way is still on record. The workflow publishes it to
   * runs/<id>/prod-removed-a<attempt>.jsonl; the restore plan reads it, and a prod
   * deletion that is not in it is unexplained and restorable. A `timeline`
   * line (#3350) also names the backup taken before the removal.
   */
  const recordRemovals = (
    items: ReadonlyArray<{
      path: string
      kind: 'gap' | 'prune' | 'timeline'
      backup?: string
    }>
  ) => {
    const file = env.PROD_REMOVALS_FILE
    if (!file || items.length === 0) return
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(
      file,
      items
        .map(i =>
          JSON.stringify({
            path: i.path,
            kind: i.kind,
            date:
              /^(?:snapshots|raw-csv)\/(\d{4}-\d{2}-\d{2})(?:\/|$)/.exec(
                i.path
              )?.[1] ?? null,
            ...(i.backup ? { backup: i.backup } : {}),
          })
        )
        .join('\n') + '\n'
    )
  }

  /** One phase's batches, `concurrency` at a time; stop at the first failure. */
  const runPhase = async (
    batches: CopyBatch[],
    staging: string,
    prod: string,
    concurrency: number
  ) => {
    let next = 0
    let copied = 0
    let ok = true
    const worker = async () => {
      while (ok && next < batches.length) {
        const b = batches[next++]!
        if (await copyBatch(b, staging, prod)) {
          copied += b.paths.length
        } else {
          ok = false
          log(
            `::error title=Scoped promotion::copy into gs://${prod}/${b.dir} failed`
          )
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker))
    return { ok, copied }
  }

  const args = new Set(argv)
  const execute = args.has('--execute')
  if (execute === args.has('--dry-run')) {
    log(
      'usage: promote-run-manifest.ts --dry-run [--assume-pass] | --execute [--education-rollup | --og-cards | --latest-pointer] [--defer-latest]'
    )
    return 2
  }
  const latestPointer = args.has('--latest-pointer')
  if (
    latestPointer &&
    (args.has('--defer-latest') ||
      args.has('--education-rollup') ||
      args.has('--og-cards'))
  ) {
    log(
      '[promote] --latest-pointer stands alone: it cannot combine with --defer-latest, --education-rollup or --og-cards'
    )
    return 2
  }
  if (execute && args.has('--assume-pass')) {
    log('[promote] --assume-pass is for --dry-run only')
    return 2
  }
  const staging = env.GCS_BUCKET
  const prod = env.GCS_BUCKET_PRODUCTION
  const manifestFile = env.RUN_MANIFEST_FILE
  if (!staging || !prod || !manifestFile) {
    log(
      '[promote] GCS_BUCKET, GCS_BUCKET_PRODUCTION and RUN_MANIFEST_FILE must be set'
    )
    return 2
  }

  let entries: RunManifestEntry[]
  try {
    entries = parseRunManifest(readFileSync(manifestFile, 'utf-8'))
  } catch (e) {
    log(
      `::error title=Scoped promotion::run manifest unusable — nothing promoted: ${String(e)}`
    )
    return 2
  }

  // The prune reconcile's delete manifest (#1767). Set but unreadable is
  // bad input: never promote a reconcile without the deletes it planned.
  let deletes: string[] | undefined
  const deletesFile = env.PROD_DELETES_FILE
  if (deletesFile) {
    try {
      deletes = parseDeletesFile(readFileSync(deletesFile, 'utf-8'))
    } catch (e) {
      log(
        `::error title=Prune reconcile::delete manifest ${deletesFile} unreadable — nothing promoted: ${String(e)}`
      )
      return 2
    }
  }

  const verdict: CompletenessVerdict | null = args.has('--assume-pass')
    ? { promote: true }
    : readVerdict(env.COMPLETENESS_GATE_FILE || DEFAULT_COMPLETENESS_GATE_FILE)
  const held = resolveHeldDates(verdict)

  // The index and listing reads matter only when globals could promote.
  const wroteGlobals = entries.some(e =>
    /^(v1|config|time-series)\//.test(e.path)
  )
  const checkIndex =
    wroteGlobals && !latestPointer && !held.all && held.dates.length === 0
  // --latest-pointer needs the dates this run promoted (#3183).
  const promotedDates = (env.PROMOTED_DATES ?? '')
    .split(',')
    .map(d => d.trim())
    .filter(Boolean)
  if (latestPointer && promotedDates.length === 0) {
    log('[promote] --latest-pointer needs PROMOTED_DATES (comma-separated)')
    return 2
  }
  // The date staging's v1/latest.json names, for --latest-pointer (#3183).
  const latestDate = (): string | null => {
    const text = gcloudRead([
      'storage',
      'cat',
      `gs://${staging}/v1/latest.json`,
    ])
    if (text === null) return null
    try {
      const d = (JSON.parse(text) as { latestSnapshotDate?: unknown })
        .latestSnapshotDate
      return typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null
    } catch {
      return null
    }
  }
  // Each revision index this run wrote (#3495): what staging's index names
  // and what prod holds under its revisions/. The index is uploaded with
  // -Z and `cat` does not inflate, so gzip bytes are inflated here.
  const readRevisionIndexCheck = (indexPath: string): RevisionIndexCheck => {
    let named: string[] | null = null
    const r = spawnSync(
      gcloud,
      ['storage', 'cat', `gs://${staging}/${indexPath}`],
      { env }
    )
    if (r.status !== 0) {
      log(
        `[promote] gcloud storage cat gs://${staging}/${indexPath} failed: ${String(r.stderr ?? '').trim()}`
      )
    } else {
      try {
        const raw = r.stdout as Buffer
        const gz = raw.length > 1 && raw[0] === 0x1f && raw[1] === 0x8b
        named = revisionIndexObjects(
          indexPath,
          (gz ? gunzipSync(raw) : raw).toString('utf-8')
        )
      } catch (e) {
        log(`[promote] staging's ${indexPath} unreadable: ${String(e)}`)
      }
    }
    let prodHas: Set<string> | null = null
    const dir = indexPath.slice(0, indexPath.lastIndexOf('/') + 1)
    try {
      prodHas = new Set(
        listUrls(`gs://${prod}/${dir}**`).map(u =>
          u.slice(`gs://${prod}/`.length)
        )
      )
    } catch (e) {
      log(`[promote] ${String(e)}`)
    }
    return { named, prodHas }
  }
  const revisionIndexChecks = new Map<string, RevisionIndexCheck>()
  if (!latestPointer && !held.all) {
    for (const e of entries) {
      if (isRevisionIndexPath(e.path) && !revisionIndexChecks.has(e.path)) {
        revisionIndexChecks.set(e.path, readRevisionIndexCheck(e.path))
      }
    }
  }

  let plan: PromotionPlan
  try {
    plan = planManifestPromotion({
      revisionIndexChecks,
      entries,
      held,
      indexDates: checkIndex ? readIndexDates(staging) : null,
      prodDates: checkIndex ? readProdDates(prod) : null,
      deletes,
      educationRollup: args.has('--education-rollup'),
      ogCards: args.has('--og-cards'),
      deferLatest: args.has('--defer-latest'),
      latestPointer: latestPointer
        ? { date: latestDate(), promotedDates }
        : undefined,
    })
  } catch (e) {
    log(`::error title=Scoped promotion::${String(e)} — nothing promoted`)
    return 2
  }

  const text = formatPromotionPlan(plan, staging, prod)
  if (!execute) io.out(text)
  log(
    `[promote] ${execute ? 'execute' : 'dry run'}: ${plan.objectCount} object(s); ` +
      `dates ${plan.promotedDates.join(' ') || '(none)'}; held ${plan.heldDates.join(' ') || '(none)'}; ` +
      `globals ${plan.globals.promote ? 'promote' : `held — ${plan.globals.reason}`}`
  )
  summary(
    summaryMarkdown(
      plan,
      text,
      execute ? 'execute' : 'dry run (nothing written)'
    )
  )
  emit('objects_planned', plan.objectCount)
  emit('promoted_dates', plan.promotedDates.join(','))
  emit('held_dates', plan.heldDates.join(','))
  emit('globals_promoted', plan.globals.promote)
  // For the promotion-held alert (#1763 PR 2): why the globals held, if
  // they did. GITHUB_OUTPUT is line-based, so it stays on one line.
  emit(
    'globals_reason',
    plan.globals.promote ? '' : plan.globals.reason.replace(/\s+/g, ' ')
  )
  if (deletesFile) emit('prefixes_planned', plan.deletes.paths.length)
  // A held revision index (#3495): prod keeps its earlier index, which
  // names only files it holds. Loud, because only a person can clear it.
  // A held date's index holds with its date and is reported as that.
  const heldRevisionIndexes = plan.held.filter(
    h =>
      isRevisionIndexPath(h.path) &&
      !plan.heldDates.some(d => h.path.startsWith(`snapshots/${d}/`))
  )
  for (const h of heldRevisionIndexes) {
    log(
      `::error title=Revision index held::${h.path} not promoted: ${h.reason}`
    )
  }
  emit('revision_indexes_held', heldRevisionIndexes.length)
  // For the promotion-held alert (#3491): which index, and the files prod
  // lacks (in the reason). Written even when empty, so an absent file
  // means this promote did not run.
  if (env.REVISION_INDEXES_HELD_FILE) {
    writeFileSync(
      env.REVISION_INDEXES_HELD_FILE,
      JSON.stringify(
        heldRevisionIndexes.map(h => ({ path: h.path, reason: h.reason }))
      )
    )
  }

  // Gap-district removals (#2232), derived from state for every promoted
  // date whose globals land: the date's own staging metadata.json (its
  // #1671 gaps) and what staging no longer holds. Never from a record of
  // this or an earlier run, so a held date, a failed copy, a re-run or a
  // proof run followed by a promote all converge (scripts/lib/gapRemoval.ts).
  const removalDates =
    plan.heldAll || !(plan.globals.paths.length === 0 || plan.globals.promote)
      ? []
      : plan.promotedDates
  const removals: Array<{ date: string; remove: string[] }> = []
  let removalError = false
  for (const date of removalDates) {
    try {
      const p = planBucketGapRemovals(
        { gcloud, env },
        {
          metadataBucket: staging,
          bucket: prod,
          date,
          keepFromBucket: staging,
        }
      )
      for (const k of p.kept) {
        log(
          `::warning title=Gap removal::kept gs://${prod}/snapshots/${date}/${k.path}: ${k.reason}`
        )
      }
      if (p.remove.length > 0) removals.push({ date, remove: p.remove })
    } catch (e) {
      removalError = true
      log(
        `::error title=Gap removal::${date}: ${e instanceof Error ? e.message : String(e)} — its removals did not run; the next promote of it converges`
      )
    }
  }
  const removalsPlanned = removals.reduce((n, r) => n + r.remove.length, 0)
  if (!execute) {
    for (const r of removals) {
      for (const n of r.remove) {
        io.out(`remove\tgs://${prod}/snapshots/${r.date}/${n}\n`)
      }
    }
  }
  emit('removals_planned', removalsPlanned)

  // Education timeline removals (#3350): the files staging's rollup build
  // removed in this run (every attempt's record), checked against both
  // listings and the ceiling (./educationTimelineProdRemovals.ts). A read
  // error removes nothing and fails the step; the copies still run.
  const educationRollup = args.has('--education-rollup')
  const runId = env.GITHUB_RUN_ID ?? ''
  const readTimelineRemovals = (run: string): TimelineRemovalPlan => {
    let text = ''
    for (const url of listUrls(`gs://${staging}/runs/${run}/removed*.jsonl`)) {
      const one = gcloudRead(['storage', 'cat', url])
      if (one === null) throw new Error(`could not read ${url}`)
      text += one.endsWith('\n') || one === '' ? one : `${one}\n`
    }
    const staged = stagedTimelineRemovals(text)
    const years = [
      ...new Set(staged.map(p => removableTimelineYear(p) as string)),
    ]
    const holds = (bucket: string) =>
      new Set(
        years.flatMap(y =>
          listUrls(`gs://${bucket}/derived/education-timeline/${y}/*.json`).map(
            u => u.slice(`gs://${bucket}/`.length)
          )
        )
      )
    return planTimelineProdRemovals({
      staged,
      promoted: entries.map(e => e.path),
      stagingHolds: holds(staging),
      prodHolds: holds(prod),
    })
  }

  let timeline: TimelineRemovalPlan = { remove: [], held: [], refused: null }
  let timelineError = false
  if (educationRollup && !plan.heldAll) {
    if (!runId) {
      log(
        '[promote] GITHUB_RUN_ID is not set: no staging removal record to read, so no education timeline file is removed'
      )
    } else {
      try {
        timeline = readTimelineRemovals(runId)
      } catch (e) {
        timelineError = true
        log(
          `::error title=Education timeline removals::${e instanceof Error ? e.message : String(e)}; none removed from prod`
        )
      }
    }
    if (timeline.refused !== null) {
      log(
        `::error title=Education timeline removals::${timeline.refused}; none removed from prod, Ron decides (#3350): ${timeline.held.join(' ')}`
      )
    }
    if (!execute) {
      for (const p of timeline.remove) io.out(`remove\tgs://${prod}/${p}\n`)
    }
    emit('timeline_removals_planned', timeline.remove.length)
    emit('timeline_removals_refused', timeline.refused !== null)
  }

  if (!execute) return 0
  if (plan.heldAll) {
    // latest.json held back is a clean skip: the held-promotion alert
    // already covers a held date (#3183).
    log(
      `::${latestPointer ? 'warning' : 'error'} title=Scoped promotion::${plan.heldAll}`
    )
    emit('objects_copied', 0)
    emit('objects_removed', 0)
    emit('complete', false)
    if (deletesFile) emit('prefixes_deleted', 0)
    // A verdict that holds everything (the gate errored) is a hold: exit 0
    // so the promotion-held steps still run. No verdict at all means the
    // step ran out of order or the file was lost — fail the step. A prune
    // reconcile has no promotion-held flow: its held deletes fail it (#1767).
    if (verdict === null) return 2
    return plan.deletes.paths.length > 0 ? 1 : 0
  }

  // A removal with nowhere to record it is refused, before any copy: it
  // would read as an unexplained deletion and be restored (#2856), the same
  // rule scripts/pipeline/gcs-remove.sh holds for staging (#2232).
  if (
    !env.PROD_REMOVALS_FILE &&
    ((plan.deletes.promote && plan.deletes.paths.length > 0) ||
      removalsPlanned > 0 ||
      timeline.remove.length > 0)
  ) {
    log(
      '::error title=Prod removals::PROD_REMOVALS_FILE is not set; refusing an unrecorded removal from prod (#2856) — nothing promoted'
    )
    return 2
  }

  const concurrency = Number(env.PROMOTE_CONCURRENCY) || 4
  let copied = 0
  let ok = true
  for (const phase of ['dates', 'globals', 'rollup', 'og', 'entry'] as const) {
    const r = await runPhase(
      plan.batches.filter(b => b.phase === phase),
      staging,
      prod,
      // One call at a time: the shard indexes (#1782), then the two v1/
      // entry points in one call; never race them.
      phase === 'entry' ? 1 : concurrency
    )
    copied += r.copied
    if (!r.ok) {
      ok = false
      break
    }
  }
  // Deletes last (#1767): only after every copy succeeded, so prod's
  // index has stopped naming the dates. One at a time. A failed delete
  // warns and the rest go on, as the old reconcile's `rm || true` did: a
  // leftover directory no index names is swept by the next prune's plan.
  let deleted = 0
  const runDeletes = ok && plan.deletes.promote
  if (runDeletes) {
    recordRemovals(
      plan.deletes.paths.map(prefix => ({ path: `${prefix}/`, kind: 'prune' }))
    )
    for (const prefix of plan.deletes.paths) {
      if (await deletePrefix(prefix, prod)) deleted++
      else
        log(
          `::warning title=Prune reconcile::could not delete gs://${prod}/${prefix}/; the next prune sweeps it`
        )
    }
  }
  const deletesHeld = plan.deletes.paths.length > 0 && !plan.deletes.promote
  if (deletesHeld) {
    log(
      `::error title=Prune reconcile::${plan.deletes.paths.length} prod prefix(es) not deleted — ${plan.deletes.reason}`
    )
  }
  // Gap removals last (#2232), only after every copy succeeded: per date,
  // the analytics, then the district files, so a failure part way leaves
  // the junk witness for the next promote to prove again.
  let removed = 0
  let removalsOk = !removalError
  if (ok) {
    for (const r of removals) {
      recordRemovals(
        r.remove.map(n => ({ path: `snapshots/${r.date}/${n}`, kind: 'gap' }))
      )
      const groups = [
        r.remove.filter(n => n.startsWith('analytics/')),
        r.remove.filter(n => !n.startsWith('analytics/')),
      ]
      let dateOk = true
      for (const group of groups) {
        for (let i = 0; dateOk && i < group.length; i += MAX_SOURCES_PER_COPY) {
          const chunk = group.slice(i, i + MAX_SOURCES_PER_COPY)
          if (await removeObjects(chunk, r.date, prod)) removed += chunk.length
          else dateOk = false
        }
      }
      if (!dateOk) {
        removalsOk = false
        log(
          `::error title=Gap removal::removing ${r.date}'s stale gap-district objects from prod failed; the next promote of it converges`
        )
      }
    }
  } else if (removalsPlanned > 0) {
    removalsOk = false
  }
  // Timeline removals last (#3350), after every copy: each file is backed
  // up into staging's run folder, then recorded, then removed. A failed
  // backup removes nothing; the next run's record no longer names the file,
  // so a person decides (docs/runbooks/data-restore.md).
  let timelineRemoved = 0
  let timelineOk = !timelineError && timeline.refused === null
  const attempt = env.GITHUB_RUN_ATTEMPT ?? ''
  if (ok && timeline.remove.length > 0 && !attempt) {
    timelineOk = false
    log(
      '::error title=Education timeline removals::GITHUB_RUN_ATTEMPT is not set, so the backups cannot be named; none removed from prod'
    )
  } else if (ok && timeline.remove.length > 0) {
    const backupOf = (p: string) =>
      `gs://${staging}/runs/${runId}/prod-backup-a${attempt}/${p}`
    let backedUp = true
    for (const p of timeline.remove) {
      const r = spawnSync(
        gcloud,
        ['storage', 'cp', `gs://${prod}/${p}`, backupOf(p)],
        { encoding: 'utf-8', env }
      )
      if (r.status !== 0) {
        backedUp = false
        log(
          `::error title=Education timeline removals::could not back up gs://${prod}/${p} (${(r.stderr ?? '').trim()}); none removed from prod`
        )
        break
      }
    }
    if (!backedUp) {
      timelineOk = false
    } else {
      recordRemovals(
        timeline.remove.map(p => ({
          path: p,
          kind: 'timeline' as const,
          backup: backupOf(p),
        }))
      )
      if (await removeUrls(timeline.remove.map(p => `gs://${prod}/${p}`))) {
        timelineRemoved = timeline.remove.length
      } else {
        timelineOk = false
        log(
          `::error title=Education timeline removals::removing ${timeline.remove.length} file(s) from prod failed; each is recorded and backed up`
        )
      }
    }
  } else if (timeline.remove.length > 0) {
    timelineOk = false
  }
  if (educationRollup) emit('timeline_removed', timelineRemoved)

  const complete =
    ok &&
    plan.heldDates.length === 0 &&
    (plan.globals.paths.length === 0 || plan.globals.promote) &&
    !deletesHeld &&
    deleted === (runDeletes ? plan.deletes.paths.length : 0) &&
    removalsOk
  emit('objects_copied', copied)
  emit('objects_removed', removed)
  emit('complete', complete)
  if (deletesFile) emit('prefixes_deleted', deleted)
  log(
    `[promote] copied ${copied} of ${plan.objectCount}` +
      (deletesFile
        ? `; deleted ${deleted} of ${plan.deletes.paths.length} prefix(es)`
        : '') +
      `; removed ${removed} of ${removalsPlanned} gap-district object(s)` +
      `; complete=${complete}`
  )
  summary(
    `- **Copied**: ${copied} of ${plan.objectCount}${ok ? '' : ' — ❌ a copy failed; later phases not run'}\n` +
      (deletesFile
        ? `- **Prod prefixes deleted (#1767)**: ${deleted} of ${plan.deletes.paths.length}${deletesHeld ? ` — ❌ held: ${plan.deletes.reason}` : ''}\n`
        : '') +
      (removalsPlanned > 0 || removalError
        ? `- **Stale #1671 gap-district objects removed (#2232)**: ${removed} of ${removalsPlanned}${removalsOk ? '' : ' — ❌ not all; the next promote of the date converges'}\n`
        : '') +
      (timeline.remove.length > 0 || !timelineOk
        ? `- **Education timeline files removed (#3350)**: ${timelineRemoved} of ${timeline.remove.length}${timeline.refused ? ` — ❌ refused: ${timeline.refused}; Ron decides` : timelineOk ? '' : ' — ❌ see the step log'}\n`
        : '')
  )
  if (!ok) return 1
  if (!removalsOk) return 1
  if (!timelineOk) return 1
  // A reconcile that could not delete is a failed reconcile: prod keeps
  // dates staging pruned, and the next daily's count gate would freeze.
  return deletesHeld ? 1 : 0
}

function readVerdict(file: string): CompletenessVerdict | null {
  try {
    const v = JSON.parse(readFileSync(file, 'utf-8')) as CompletenessVerdict
    return typeof v?.promote === 'boolean' ? v : null
  } catch {
    return null
  }
}

function summaryMarkdown(
  plan: PromotionPlan,
  text: string,
  mode: string
): string {
  const copies = text.split('\n').filter(l => l.startsWith('copy\t'))
  const globals =
    plan.globals.paths.length === 0
      ? 'none written'
      : plan.globals.promote
        ? 'promote'
        : `HELD — ${plan.globals.reason}`
  const md = [
    `## 📦 Scoped promotion (#1763) — ${mode}`,
    `- **Objects to copy**: ${plan.objectCount} (dates: ${plan.promotedDates.join(', ') || 'none'})`,
    `- **Held dates**: ${plan.heldDates.join(', ') || 'none'}`,
    `- **Globals (v1/, config/, time-series/)**: ${globals}`,
    `- **Never promoted (internal)**: ${plan.excluded.length}`,
    plan.deletes.paths.length > 0
      ? `- **Prod prefixes to delete (#1767)**: ${plan.deletes.paths.length} — ${plan.deletes.promote ? 'after the entry points' : `HELD — ${plan.deletes.reason}`}`
      : '',
    plan.deferred.length > 0
      ? `- **Left for promote-reports (#3183)**: ${plan.deferred.map(d => d.path).join(', ')}`
      : '',
    plan.heldAll ? `- ⚠️ ${plan.heldAll}` : '',
    '',
    copies.length > 0 ? '```' : '',
    ...copies
      .slice(0, MAX_SUMMARY_LINES)
      .map(l => l.split('\t').slice(1).join('  ')),
    copies.length > MAX_SUMMARY_LINES
      ? `… ${copies.length - MAX_SUMMARY_LINES} more (full plan in the step log)`
      : '',
    copies.length > 0 ? '```' : '',
    '',
  ]
  return md.filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n') + '\n'
}
