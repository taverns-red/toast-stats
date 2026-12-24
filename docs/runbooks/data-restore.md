# Runbook — Data restore after a bad publish (#2492)

The data half of #2492. A daily (or rebuild) run that promotes bad objects
to the production bucket `toast-stats-data-ca` is put back by restoring the
previous **generation** of every object it wrote, from GCS soft delete. This
runbook covers what a bad publish can damage, how to spot it, the backup to
take first, the restore, and the staging drill. The Hosting half is
[hosting-auto-rollback.md](hosting-auto-rollback.md).

Status: **manual procedure; drill designed, not yet run.** No step below is
automated yet. #2492's acceptance criterion (a broken data publish restored
with no human action) needs the follow-ups at the end.

Every command marked **WRITE** changes a bucket or the CDN. Run none of them
without Ron's approval for that drill or incident (for prod, a separate
approval from the staging drill). Everything else is a read.

## Why soft delete is the restore mechanism

Neither bucket has Object Versioning. Both have soft delete, which keeps
**overwritten** generations as well as deleted ones:

| Bucket                     | Soft delete | `retentionDurationSeconds` | Since      |
| -------------------------- | ----------- | -------------------------- | ---------- |
| `toast-stats-data-ca`      | 30 days     | 2592000                    | 2026-11-19 |
| `toast-stats-data-staging` | 7 days      | 604800                     | 2026-10-04 |

Prod went from 14 to 30 days on 2026-11-19 (#3076, COO-approved in place of
scheduled backups). The change is not retroactive: a copy soft-deleted before
2026-11-19 keeps the 14 days it had, so the last of those expire by
2026-12-03. Check the current policy with:

```text
$ gcloud storage buckets describe gs://toast-stats-data-ca \
    --format="json(versioning_enabled,soft_delete_policy)"
"soft_delete_policy": {"effectiveTime": "…",
                       "retentionDurationSeconds": "2592000"},   # 30 days
"versioning_enabled": false

$ gcloud storage buckets describe gs://toast-stats-data-staging ...
"soft_delete_policy": {"effectiveTime": "2026-10-04T18:26:07.379000+00:00",
                       "retentionDurationSeconds": "604800"}     # 7 days
(no versioning field: off)
```

(Staging read 2026-11-08. Before 2026-11-19, prod read `1209600`, 14 days,
effective 2026-11-05T02:33:34Z.)

- Google: soft delete "preserves objects and buckets that get deleted or
  overwritten by retaining them in a soft-deleted state", and "When you
  restore an object, Cloud Storage generates a new version of the object.
  … If a live object with the same name … already exists …, the restored
  object will overwrite the existing live version. The overwritten object
  that was formerly live is then automatically soft-deleted."
  ([Soft delete](https://docs.cloud.google.com/storage/docs/soft-delete))
- Commands: `gcloud storage ls gs://BUCKET/OBJECT --soft-deleted`,
  `gcloud storage restore gs://BUCKET/OBJECT#GENERATION`, bulk
  `gcloud storage restore gs://BUCKET/** --async --deleted-after-time=…
--deleted-before-time=…` (`--allow-overwrite` to replace live objects).
  ([Use soft-deleted objects](https://docs.cloud.google.com/storage/docs/use-soft-deleted-objects);
  flags from `gcloud storage restore --help`, SDK 592.0.0.)
- Seen in prod: each daily's overwrite of `v1/latest.json` left the
  previous generation soft-deleted, and a generation's `soft_delete_time`
  equals the `creation_time` of the generation that replaced it:

  ```text
  $ gcloud storage objects list gs://toast-stats-data-ca/v1/latest.json --soft-deleted \
      --format="table(generation,creation_time,soft_delete_time,hard_delete_time)"
  GENERATION        CREATION_TIME             SOFT_DELETE_TIME          HARD_DELETE_TIME
  1791548547852996  2026-10-09T12:22:27+0000  2026-10-09T21:35:17+0000  2026-11-08T21:35:17+0000
  1791581717953053  2026-10-09T21:35:17+0000  2026-10-10T14:04:13+0000  2026-11-09T14:04:13+0000
  …
  ```

  (Those entries, read 2026-11-08, show a 30-day hard delete: they were
  soft-deleted under an earlier 30-day policy. Copies soft-deleted between
  2026-11-05 and 2026-11-18 keep 14 days. From 2026-11-19, prod copies keep
  30 days and staging copies 7.)

So the window to restore a bad prod publish is **30 days** from the
overwrite, for anything overwritten on or after 2026-11-19. A restore is
itself reversible for 30 days: the bad generation it displaces is
soft-deleted in turn. Until 2026-12-19 the restore planner still refuses a
window more than 13 days old (step 2), so a restore past day 13 is done by
hand until then.

Permissions: per-object restore needs `storage.objects.restore` (and
`storage.objects.delete` when it overwrites); bulk restore also needs
`storage.buckets.restore`. The CI deploy identity and the project owners
already hold these, and so does the restore identity (below), so no new IAM
is needed.

## What a bad publish can damage

Production is written by one mechanism, `scripts/promote-run-manifest.ts
--execute` (`data-pipeline.yml`, step _Promote run manifest to production_),
which server-side copies the objects in the run manifest
(`gs://toast-stats-data-staging/runs/<run_id>/written.jsonl`) that fall
under the promoted prefixes. Order: dates, then globals, then the v1/ entry
points last (`scripts/lib/manifestPromotion.ts`).

| Layer                 | Paths in `toast-stats-data-ca`                                                                                                         | Written by                                    | Cache-Control                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------- |
| Entry points          | `v1/latest.json`, `v1/dates.json`                                                                                                      | promote (entry phase, last)                   | 300 s / 900 s                |
| Rankings              | `v1/rankings.json`, `v1/rank-history/<id>.json`                                                                                        | promote (globals)                             | 300 s                        |
| Per-date snapshots    | `snapshots/<date>/**` (district files, `analytics/`, `metadata.json`, `all-districts-rankings.json`, `global-totals.json`, …)          | promote (dates)                               | 3600 s, must-revalidate      |
| Reconciliation        | `snapshots/<monthEnd>/revisions/**` + `revisions/index.json`                                                                           | promote (index in entry phase)                | as staged                    |
| Time series           | `time-series/**`                                                                                                                       | promote (globals)                             | as staged (gzip-encoded)     |
| Config / indexes      | `config/**` (`district-snapshot-index.json`, `club-district-history/` shards + `index.json`)                                           | promote (globals; shard index in entry phase) | as staged                    |
| Report sidecars       | `snapshots/<date>/district_<id>_reports.json`, `derived/education-rollup/**`                                                           | `promote-reports` job (`--education-rollup`)  | as staged                    |
| Share cards           | `og/v1/district/<id>.png`                                                                                                              | `og-cards` job (`--og-cards`)                 | 3600 s                       |
| Removals (not copies) | gap-district objects of a promoted date (#2232); prune reconcile deletes whole `snapshots/<date>/`, `raw-csv/<date>/` prefixes (#1767) | promote (after entry points); prune mode      | — (soft-deleted, restorable) |

Never promoted, so not damaged in prod by a publish: `raw-csv/`, `raw-fac/`,
`club-trends/`, `club-race/`, `derived/` (except the education rollup),
`runs/`. `basemap-build.yml` and `videos-publish.yml` write prod separately;
they are out of scope here.

### The offsite copy of `raw-csv/` (#3478)

The daily raw CSVs can't be re-fetched: Toastmasters serves only today and
the month-end closes. Besides staging, they are kept in
`gs://toast-stats-raw-csv-offsite/raw-csv/<date>/`, same key. rt-control
will pull that bucket weekly to `/mnt/backup/toast-stats/raw-csv/` (#3478
step 4, not set up yet).

- The daily copies each date it wrote right after the staging raw upload
  (`scripts/pipeline/offsite-raw-csv.sh`). Both happen before compute, so a
  daily that fails later still keeps its raw in both places (#3480). A copy that fails, or runs past
  `OFFSITE_RAW_CSV_TIMEOUT` (300 s), shows as a warning and an "Offsite
  raw-csv copy" line in the run summary; the daily stays green.
- After a date's copy checks out against staging, the daily writes
  `raw-csv-manifests/<date>.json` in the same bucket (#3080). The quarterly
  restore drill reads those; see "Raw-CSV restore drill (#3080)" below.
- To catch up, run the backfill. It is safe to repeat; try `--dry-run`
  first:

  ```bash
  scripts/pipeline/backfill-raw-csv-offsite.sh --dry-run toast-stats-data-staging
  ```

- The bucket is **append-only at the IAM level**: the pipeline's identity
  has object create and view on it, and no delete, so it can neither remove
  nor overwrite an object. The scripts also copy with `--no-clobber`, and a
  test fails on any repo line that would delete there. Prune, rebuild and
  rescrape delete in staging only. A rescrape that replaces a date in
  staging leaves the first copy offsite.
- To restore a lost staging date (a **WRITE**, needs approval), copy it back
  and rebuild it:

  ```bash
  gcloud storage rsync -r --no-clobber \
    gs://toast-stats-raw-csv-offsite/raw-csv/<date>/ \
    gs://toast-stats-data-staging/raw-csv/<date>/
  ```

  **Check which copy is newer before you copy back over a date staging
  still has.** The offsite copy is the first version saved for that date.
  A later rescrape that corrected staging is not reflected offsite. Compare
  the `timestamp` field (epoch milliseconds) in the two `metadata.json`
  files and keep the newer copy, unless staging's copy is the damaged one:

  ```bash
  gcloud storage cat gs://toast-stats-raw-csv-offsite/raw-csv/<date>/metadata.json
  gcloud storage cat gs://toast-stats-data-staging/raw-csv/<date>/metadata.json
  ```

A daily run's manifest is about 1,600 objects; roughly 1,000 sit under
promoted prefixes (run 42469518307: 166 `v1/`, 283 `config/`, 189
`time-series/`, ~400 `snapshots/`).

### Failure shapes

1. **Bad values** in a date or a global (wrong counts, missing districts):
   the objects parse, so only the gates or a person notice.
2. **Broken shape** (unparseable JSON, double gzip as in #1702, schema
   break): consumers fail.
3. **Bad entry point** (`latest.json` names a date prod lacks, or a bad
   date): the whole app is affected.
4. **Wrong removals** (gap-district removal or prune reconcile deleting too
   much).

### Detection

- `scripts/hosting-smoke.ts` probe `cdn-data`: `v1/latest.json` parses with
  a `latestSnapshotDate`. Runs after every Hosting deploy, not after a data
  publish.
- **CDN Schema Canary** (`cdn-schema-canary.yml`, daily 15:30 UTC): the
  mcp-server's read validation against what the prod CDN serves, plus
  `config/district-snapshot-index.json` and time-series decode + freshness.
  Run it on demand: `CDN_BASE_URL=https://cdn.taverns.red npx tsx scripts/check-cdn-schema.ts`.
  `CDN_BASE_URL` is required (or `--base URL`); the script refuses to run
  without one and has no default (#2974).
- **Freshness monitor** (`pipeline-freshness-monitor.yml`, daily 14:00 UTC):
  `generatedAt` older than 26 h.
- The run's own summary (gate verdicts, objects copied) and user reports.

Shapes 2–3 trip the canary or the smoke; shape 1 does not, and needs a
person comparing against TI's dashboard (`validate-vs-ceo-report.yml`).

## Procedure

### 0. Stop the next publish (no write)

A restore is undone by the next promote of the same bad staging state.
Before restoring, make sure no data-pipeline run is in progress and the next
one won't promote the bad state:

```bash
gh run list --workflow data-pipeline.yml --status in_progress
gh run list --workflow data-pipeline.yml --limit 5
```

Hold the 05:00 America/Toronto launchd trigger
([local-daily-pipeline-trigger.md](local-daily-pipeline-trigger.md)) until
the cause is fixed on main, or accept that the next daily re-promotes the
bad state.

### 1. Identify the bad promotion (read)

```bash
RUN=<run id of the bad data-pipeline run>
PROD=gs://toast-stats-data-ca
STAGING=gs://toast-stats-data-staging
WORK=$(mktemp -d)

# The run manifest (kept 90 days in staging; never promoted).
gcloud storage cp "$STAGING/runs/$RUN/written.jsonl" "$WORK/written.jsonl"
# Prod paths the promote could have written: the promoted prefixes
# (scripts/lib/promotionContentGate.ts PROMOTED_PREFIXES), the education
# rollup and share cards.
jq -r '.path' "$WORK/written.jsonl" \
  | grep -E '^(v1|snapshots|time-series|config)/|^derived/education-rollup/|^og/v1/district/' \
  | sort -u > "$WORK/paths.txt"
wc -l "$WORK/paths.txt"
```

The promote time is in the run log (step _Promote run manifest to
production_). Confirm the live generation of an entry point was written by
that run:

```bash
gcloud storage objects describe "$PROD/v1/latest.json" \
  --format="value(generation,creation_time)"
```

If a later run has promoted again since, the generation to restore is the
one live **before** the bad run, not the one immediately before now: walk
back the `soft_delete_time` chain below to the bad run's promote time.

### 2. Plan the restore (read)

For each path: the generation the bad run displaced is the soft-deleted one
whose `softDeleteTime` equals the live object's `timeCreated`.
`scripts/plan-data-restore.ts` (logic and tests in
`scripts/lib/dataRestorePlan.ts`, #2539) applies that rule to two saved
listings and prints a plan. It makes no GCS call itself. Any ambiguity
refuses; a wrong delete is far worse than a refuse. The exact rule, walking
back from the live object (each step matches by exact millisecond, no
tolerance):

- **restore**: the walk reaches a copy created before `--since`.
- **delete**: only if (a) the object has no soft-deleted copies at all, was
  created between `--since` and `--until`, and the soft-deleted listing is
  not empty overall; or (b) every soft-deleted copy of the object was consumed
  by the walk, which ends at the oldest existing copy, itself created after
  `--since`.
- **noop**: live object created before `--since`.
- **refuse**: anything else. In particular any soft-deleted copy the walk did
  not consume (a missing or hard-deleted generation, a timestamp mismatch), two
  copies matching one step, a loop, or a live object created after `--until`.

`--since` and `--until` are when the bad run began and finished promoting
(from `gh run view $RUN`). Both are required and need an explicit `Z` or
offset; a time without one is refused, never read as local time. `--paths` is
required: nothing else limits the deletes.

**Before any production use: the staging drill (#2492) must confirm that a
replaced generation's `softDeleteTime` equals the replacing generation's
`timeCreated` to the millisecond.** Google's documentation does not promise
that. The planner keeps the exact match on purpose and has no tolerance, so if
the equality does not hold, every overwritten object refuses and nothing is
executed. Do not loosen it to make a plan pass.

```bash
SINCE=<ISO time the bad run began, with Z or offset, e.g. 2026-11-08T10:00:00Z>
UNTIL=<ISO time the bad run ended, with Z or offset>
# Reads. One `ls` per object, because `gcloud storage ls -I` stops at the
# first URL that matches nothing and never lists the rest (list_urls() in the
# SDK raises on the first empty URL). An object new in the run has no
# soft-deleted copy, so "matched no objects" is expected for it; the exit
# code is ignored and stderr is what gets checked. Quiet gcloud's update
# notice, which would also land in stderr and be refused.
export CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK=1
sed "s#^#$PROD/#" "$WORK/paths.txt" > "$WORK/urls.txt"
: > "$WORK/live.cat"; : > "$WORK/soft.cat"; : > "$WORK/live.err"; : > "$WORK/soft.err"
while read -r U; do
  gcloud storage ls --json "$U" >> "$WORK/live.cat" 2>> "$WORK/live.err" || true
  gcloud storage ls --soft-deleted --json "$U" >> "$WORK/soft.cat" 2>> "$WORK/soft.err" || true
done < "$WORK/urls.txt"
jq -s 'add // []' "$WORK/live.cat" > "$WORK/live.json"
jq -s 'add // []' "$WORK/soft.cat" > "$WORK/soft.json"
npx tsx scripts/plan-data-restore.ts --live "$WORK/live.json" \
  --soft-deleted "$WORK/soft.json" --live-errors "$WORK/live.err" \
  --soft-errors "$WORK/soft.err" --since "$SINCE" --until "$UNTIL" \
  --paths "$WORK/paths.txt" --out "$WORK/plan.json"
```

**Both `--live-errors` and `--soft-errors` are required.** Every non-blank
line in them must be exactly gcloud's `ERROR: (gcloud.storage.ls) One or more
URLs matched no objects.` (from `list_util.py` in the Cloud SDK; the public docs
do not quote it, so it is matched exactly). Any other line (a transient
error, quota, a notice) refuses the whole plan, because a listing that failed
for one object would make an overwritten object look new, and the planner
would delete it. Re-run the reads and plan again.

**The plan also refuses every restore and delete once more than 13 days have
passed since `--since`.** The guard was set for 14-day soft delete: after 14
days the copy from before the run may be hard-deleted while later copies
remain, which would make an overwritten object look new. Reason: soft-delete
retention. Past the window, restore by hand from the backup or CDN history.

Prod soft delete is 30 days from 2026-11-19, but the 13-day guard in
`scripts/lib/dataRestorePlan.ts` stays unchanged until 2026-12-19. Copies
soft-deleted before 2026-11-19 keep 14 days (the last expire by 2026-12-03),
and a window can reach back up to 30 days, so the guard is safe to raise
only once every copy a 30-day window could need was deleted under the 30-day
policy. A follow-up issue will raise it after 2026-12-19.

The listing fields are those of the Cloud Storage JSON API object resource
(`name`, `bucket`, `generation`, `timeCreated`, `softDeleteTime`,
`hardDeleteTime`), nested under `metadata` in each `gcloud storage ls --json`
entry ([Objects](https://docs.cloud.google.com/storage/docs/json_api/v1/objects)).
stdout is the plan as JSON, stderr a count per action; exit 1 means at least
one object was refused. Review `plan.json` by hand: `delete` entries should
be only objects the bad run created (typically one `snapshots/<date>/`
directory), and every `restore` names its generation and why. Copies soft-deleted
under the earlier 30-day policy match like any other. A refused plan cannot
be executed: fix the cause (or restore that object by hand) and re-plan.
For **wrong removals** (shape 4) there is no live object: list them with
`gcloud storage ls "$PROD/snapshots/<date>/**" --soft-deleted` and restore
by generation, or use the bulk restore with the promote's time window.

### 3. Back up the live state (WRITE, backup bucket)

Soft delete already keeps what a restore displaces for 30 days in prod. The backup
is a second, independent copy that survives a mistaken purge and needs no
soft-delete knowledge to read back. Copy the objects about to change into
the dedicated backup bucket `gs://toast-stats-backups-ca` (#2541): same
region as prod, private, 7-day soft delete, and a lifecycle rule that
deletes every object after 90 days
(`infra/gcs-lifecycle/toast-stats-backups-ca.json`). Server-side copy keeps
`Content-Encoding` and `Cache-Control`.

```bash
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
BACKUPS=gs://toast-stats-backups-ca
BACKUP="$BACKUPS/restore-2492-$STAMP/prod"
# WRITE — needs approval
jq -r '.entries[] | select(.action == "restore" or .action == "delete") | .name' \
  "$WORK/plan.json" > "$WORK/changing.txt"
while read -r P; do gcloud storage cp "$PROD/$P" "$BACKUP/$P"; done < "$WORK/changing.txt"
gcloud storage ls -r "$BACKUP/**" | wc -l   # equals: wc -l < "$WORK/changing.txt"
```

Record `$BACKUP` in the incident issue: `$STAMP` is empty in a new shell,
and the put-back below needs it.

To put the backup back:
`gcloud storage cp "$BACKUPS/restore-2492-$STAMP/prod/<path>" "$PROD/<path>"`
per object (WRITE).

Backups are taken by hand by a project owner, who already has write access
to the bucket. Doing it from CI would need a new IAM grant for the CI
identity, which is Ron's call (see Follow-ups).

### 4. Restore (WRITE, production)

Reverse of the promote's order, so prod never names an object it lacks:
**entry points first** (the frontend goes back to the previous date list),
then globals and dates, then remove what the bad run created.

```bash
# WRITE — needs approval. Applies the reviewed plan: restores (entry points
# first), then deletes. Re-lists, re-plans and refuses unless the fresh plan
# equals plan.json (an object changed since you reviewed it, or a refused
# entry is in it), and then runs nothing.
# Redo the step 2 read loop (same commands, same stderr files), then:
npx tsx scripts/plan-data-restore.ts --execute --plan "$WORK/plan.json" \
  --live "$WORK/live.json" --soft-deleted "$WORK/soft.json" \
  --live-errors "$WORK/live.err" --soft-errors "$WORK/soft.err"
date -u +%FT%TZ   # all restored at
```

Each restore is
`gcloud storage restore --if-generation-match=LIVE_GENERATION gs://…#GENERATION`
(no `--allow-overwrite`: it is a bulk-only flag, and a synchronous restore
rejects it with "Synchronous execution does not support flag:
allow_overwrite", gcloud SDK 588.0.0 `surface/storage/restore.py` L40-41 and
L381) and each delete `gcloud storage rm gs://…#LIVE_GENERATION` (the exact
generation the plan saw). For restore, `--if-generation-match` makes the
call fail if the live object changed since the plan (JSON API
[objects.restore](https://docs.cloud.google.com/storage/docs/json_api/v1/objects/restore):
`ifGenerationMatch` is conditional on a live version with that generation;
`gcloud storage restore` lists the flag at
[its reference](https://docs.cloud.google.com/sdk/gcloud/reference/storage/restore)).
The gcloud page does not show the flag combined with a `#generation` URL, so
the staging drill must also confirm that exact invocation works, including
that `--if-generation-match` without `--allow-overwrite` replaces a live
object.

**Unproven against real GCS (#2977):** a restore of a name the run deleted
(nothing live) uses `--if-generation-match=0`. A unit test checks the command
the plan builds, but no drill has run it. Until one does, treat that path as
unproven and check the first such restore by hand. The bulk-only flag list
(`BULK_ONLY_RESTORE_FLAGS` in `scripts/lib/dataRestorePlan.ts`) was copied from
SDK 588.0.0 by hand: re-check it against `_BULK_RESTORE_FLAGS` in
`surface/storage/restore.py` whenever the CI gcloud pin changes. `dataRestoreBulkFlagsPin.test.ts` fails
until `BULK_FLAGS_CHECKED_SDK` matches the pin in `data-pipeline.yml`.

For delete
the `#LIVE_GENERATION` URL already pins the object. The saved plan file is
schema-checked and refused if malformed. If a command fails partway,
execution stops and stdout gets `{executed, failedAt}` (exit 1); re-plan from
fresh listings before going on. Deleted and displaced generations are
soft-deleted, so both are reversible.

`gcloud storage restore` overwrites the live object and soft-deletes it (see
above). If a date that the plan's `delete` entries empty is still named by **staging's**
`v1/dates.json`, the next promote holds its globals ("no dangling index
entries", `manifestPromotion.ts`) until that date is re-derived or pruned
from staging; plan that fix with the restore.

### 5. Purge the CDN (WRITE)

Same call the pipeline makes after a promote (#1294):

```bash
gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-url-map \
  --path '/*' --async --project toast-stats-prod-6d64a
```

Without it, the edge keeps the bad objects until their max-age (5 min for
`latest.json`, 15 min for `dates.json`, 1 h for snapshots). The prod backend
bucket (`toast-stats-cdn-backend`) is `CACHE_ALL_STATIC`, default TTL 3600 s,
max TTL 86400 s, `serveWhileStale` 86400 s. Browsers keep their copy for the
max-age either way.

### 6. Verify (read)

```bash
# The edge serves the restored generation.
curl -sI "https://cdn.taverns.red/v1/latest.json?nocache=$RANDOM" \
  | grep -i x-goog-generation
gcloud storage objects describe "$PROD/v1/latest.json" --format="value(generation)"
curl -s https://cdn.taverns.red/v1/latest.json | jq '.latestSnapshotDate, .generatedAt'

# Shape and freshness, as the canaries check them.
CDN_BASE_URL=https://cdn.taverns.red npx tsx scripts/check-cdn-schema.ts
MANIFEST_URL=https://storage.googleapis.com/toast-stats-data-ca/v1/latest.json npx tsx scripts/check-pipeline-freshness.ts   # expected stale if the bad run was the latest

# The Hosting smoke's data probe (and the rest of the core path).
BASE_URL=https://ts.taverns.red CDN_BASE_URL=https://cdn.taverns.red SMOKE_WINDOW_SECONDS=60 SMOKE_RENDER=off npx tsx scripts/hosting-smoke.ts
```

Record: bad promote at → detected at → restore started → entry points
restored → all restored → CDN purge issued → verified healthy.

### 6b. Census the restored dates (required, read)

A restore is not finished until this passes. It counts the restored snapshot dates and exits 1 if it cannot run or finds no file for one of them and, once the check is on, if it finds a street or a coordinate with more than 3 decimals.

```bash
npm run build:shared-contracts
npx tsx scripts/restore-census.ts --plan "$WORK/plan.json" --out-dir "$WORK/census"
```

If it exits 1, open or update the `data-rollback` issue with `$WORK/census/restore-census.md`, then follow the commands in that file:

```bash
gh issue list --label data-rollback --state open
gh issue comment <number> --body-file "$WORK/census/restore-census.md"
# If none is open:
gh issue create --title "Restored data failed the privacy census" --label data-rollback --body-file "$WORK/census/restore-census.md"
```

**A hand-run `gcloud storage restore` has no guard for the 30-day soft-delete window.** It can restore any generation, including one from before a privacy rewrite, and nothing checks it. That includes a bulk `--async` restore. Run the census yourself for every date you restored:

```bash
npx tsx scripts/restore-census.ts --dates 2026-10-14,2026-10-15 --out-dir "$WORK/census"
```

### Staging after a restore (#2540)

A restore touches prod only. If it removed a whole date from prod (the bad
run's new `snapshots/<date>/`), **staging's `v1/dates.json` and
`v1/latest.json` still name that date**. The next promote then holds every
global (`v1/`, `config/`, `time-series/`) under the "no dangling index
entries" rule in `scripts/lib/manifestPromotion.ts`: promoting that index
would point the frontend at a directory prod no longer has. The hold message
names the date: "date X is in staging dates.json but not in prod".

The rule is not loosened: prod's own gate stays closed, because letting the
index through is exactly the bug it prevents. Fix staging instead, before the
next scheduled daily (otherwise it holds and files a promotion-held issue):

1. Fix the cause of the bad run first, or the same date comes back bad.
2. Pick one:
   - **Re-derive the date** so it promotes through its own gates and prod
     regains it: dispatch `data-pipeline.yml` in `rebuild` mode with
     `dates=<date>` (add `force` only when the raw CSVs are the problem).
   - **Drop the date from staging** (the restore decided it should not exist
     in prod): remove its `snapshots/<date>/` from staging and regenerate the
     index so `dates.json` and `latest.json` stop naming it (the prune
     reconcile does both for retention-expired dates, #1767).
3. Verify: the next promote's plan shows `globals: promote`, not the
   dangling-index hold.

Do this alongside the restore, not after the hold appears.

### Alternative: fix forward

When the cause is a code fix that lands quickly, re-running the daily on the
fixed main (`gh workflow run data-pipeline.yml --ref main -f mode=daily`)
goes through every gate and overwrites the same objects. It is slower (about
25–30 min a run) but needs no restore. Prefer it for shape 1 (bad values)
when the site is still usable; prefer the restore for shapes 2–4.

## Staging drill (design — not yet run)

Goal: break a staging pointer and a staging object, restore both by
generation, and record the timings, with the same commands as above.
Production is not touched. Staging is served at
`https://cdn-staging.taverns.red` (URL map
`toast-stats-cdn-staging-url-map`, backend TTL 300 s), which PR previews
read, so previews see the break for the drill's few minutes.

### Window

The daily pipeline is dispatched at **05:00 America/Toronto** by launchd:
10:00 UTC in winter (EST), 09:00 UTC in summer. Recent runs take 25–30 min,
and the trigger retries for about 15 min. The freshness monitor runs at
14:00 UTC and the schema canary at 15:30 UTC (both read prod only); the
harness staging canary reads staging Mondays at 16:15 UTC.

Proposed window: **12:00–13:30 UTC (07:00–08:30 Toronto), Tuesday to
Friday**, after the daily has finished and before the 14:00 monitor. Do not
run it:

- while any data-pipeline run is in progress or queued (check with
  `gh run list --workflow data-pipeline.yml --status in_progress`), or on a
  day a rebuild/backfill is planned, because a run would overwrite the
  staging objects mid-drill;
- during a live customer event (a Red Vote election or district meeting
  that relies on the dashboards), per the COO guardrails in ADR 0017 in
  `taverns-red/ops`.

### Steps

```bash
STAGING=gs://toast-stats-data-staging
CDN=https://cdn-staging.taverns.red
OBJ=snapshots/$(curl -s "$CDN/v1/latest.json" | jq -r .latestSnapshotDate)/metadata.json
WORK=$(mktemp -d)

# 1. Record the good generations (read).
for P in v1/latest.json "$OBJ"; do
  gcloud storage objects describe "$STAGING/$P" \
    --format="value(name,generation,creation_time,cache_control,content_encoding)"
done | tee "$WORK/good.txt"

# 2. Backup (WRITE) — same method as procedure step 3.
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
for P in v1/latest.json "$OBJ"; do
  gcloud storage cp "$STAGING/$P" "$STAGING/_archive/drill-2492-$STAMP/$P"
done

# 3. Break (WRITE): an unparseable pointer and a garbage object, with the
#    same headers as the real ones.
date -u +%FT%TZ   # broken at
echo 'drill #2492' | gcloud storage cp - "$STAGING/v1/latest.json" \
  --content-type=application/json --cache-control="public, max-age=300"
echo '{}' | gcloud storage cp - "$STAGING/$OBJ" \
  --content-type=application/json --cache-control="public, max-age=3600, must-revalidate"

# 4. Detect (read): expect cdn-data to fail (allow up to 300 s of edge cache,
#    or purge the staging CDN — WRITE — to see it at once).
CDN_BASE_URL=$CDN BASE_URL=https://toast-stats-staging--pr-<N>-<hash>.web.app \
  SMOKE_RENDER=off SMOKE_WINDOW_SECONDS=120 npx tsx scripts/hosting-smoke.ts
date -u +%FT%TZ   # detected at

# 5. Plan (read): procedure step 2 against $STAGING (list both paths with the
#    per-object ls loop, stderr to the two errors files, --since = the break time from step 3, --until = a few minutes
#    after it; both with Z). Both should come out as `restore` with the
#    generations recorded in step 1. This is also where to confirm that
#    softDeleteTime equals the replacing generation's timeCreated exactly
#    (a refuse here means it does not), and that
#    `gcloud storage restore --if-generation-match=<live> ...#<gen>` runs.

# 6. Restore (WRITE), pointer first, then purge the staging CDN (WRITE).
date -u +%FT%TZ   # restore started
gcloud storage restore "$STAGING/v1/latest.json#<good generation>"
gcloud storage restore "$STAGING/$OBJ#<good generation>"
date -u +%FT%TZ   # restored at
gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-staging-url-map \
  --path '/*' --async --project toast-stats-prod-6d64a

# 7. Verify (read): same name, content type, cache-control and encoding as
#    step 1 (a new generation number is expected); smoke and schema check pass.
for P in v1/latest.json "$OBJ"; do
  gcloud storage objects describe "$STAGING/$P" \
    --format="value(name,generation,creation_time,cache_control,content_encoding)"
done
CDN_BASE_URL=$CDN BASE_URL=https://toast-stats-staging--pr-<N>-<hash>.web.app \
  SMOKE_RENDER=off SMOKE_WINDOW_SECONDS=60 npx tsx scripts/hosting-smoke.ts
CDN_BASE_URL=$CDN npx tsx scripts/check-cdn-schema.ts
date -u +%FT%TZ   # verified healthy at

# 8. The broken generations are now soft-deleted (7 days in staging);
#    the backup expires with _archive/ (30 days). Nothing else to clean.
```

Record in #2492: broken at → detected at → restore started → restored at →
CDN purge issued → verified healthy, the four generation numbers, and
whether the restored objects' headers (`Content-Encoding`, `Cache-Control`)
matched step 1.

### CI drill (#3019)

`.github/workflows/data-restore-drill.yml` runs the decide job's read-only
plan in CI, as the data reader, against staging. It breaks nothing: the
"bad run" is a recent pipeline run's own writes to staging, so the plan
undoes that run on paper (overwritten objects come out as `restore`, objects
the run created as `delete`). It has no execute job and writes nothing.

1. Pick the newest data-pipeline run that wrote staging, within the last 7
   days (staging's soft-delete window), and before the next one starts:
   `gh run list --workflow data-pipeline.yml --limit 3`. Take its start and
   end times, in UTC with `Z`: `gh run view <id> --json createdAt,updatedAt`.
2. Dispatch from main:

   ```bash
   gh workflow run data-restore-drill.yml --ref main \
     -f source_run_id=<id> -f since=<createdAt> -f until=<updatedAt> \
     -f report_issues='2858 2856'
   ```

3. The job comments on each issue: a drill header, then the same body a real
   failure files (`Bucket: toast-stats-data-staging` in the plan). The full
   plan is the drill run's `data-restore-plan-dry-run` artifact. The run fails if the plan
   was not clean; refused entries are listed in the comment.

An object that a later run rewrote shows as `refuse` (newer than `until`).
That is the planner working, not a drill failure.

### Then production

A prod drill reuses steps 1–8 on `toast-stats-data-ca`, the prod URL map and
`https://cdn.taverns.red`, breaking only one non-entry object of an old
date (not `v1/latest.json`), under a separate approval and in the same
window. Its step 2 copies to the backup bucket instead of staging's
`_archive/`: `gs://toast-stats-backups-ca/drill-2492-$STAMP/$P`. That
backup expires under the backup bucket's 90-day rule; step 8's "expires with
`_archive/` (30 days)" applies to the staging drill only.

## Automatic restore (#2537): built, dry-run by default

Two jobs in `data-pipeline.yml` run when the post-promotion `data-smoke`
reports bad data (the smoke or the CDN schema check). Never on a
`skip_promotion` run.

- `data-auto-restore-decide` never uses a write identity: it authenticates
  only as the read-only reader (#2858). It does hold `id-token: write`, on
  the same workload identity provider as the other pipeline jobs, together
  with `contents: read` and `issues: write`, so what stops it minting the
  promote account's token is that provider's binding for that account, not
  the job. Narrowing that binding is IAM work, tracked separately. It files or refreshes the `data-rollback` issue: run id,
  verdict, reason, mode, the run manifest's path
  (`gs://toast-stats-data-staging/runs/<id>/written.jsonl`), the exact
  command to plan by hand and the enumerated plan (see below). It outputs
  `execute` (true only for an unhealthy run, an eligible verdict and
  `DATA_AUTO_RESTORE=execute`) and the issue number.
- `data-auto-restore-execute` is the only job that signs in as the restore
  identity (repository variable `GCP_RESTORE_SA`, #2964). Its workload identity
  binding admits only the `data-restore` environment. It holds object access
  on the prod data bucket (list, read, create, delete, update and restore),
  read on the staging data bucket, create-only on the backups bucket and the
  CDN cache-invalidation role; no bucket metadata and no IAM. The variable is
  checked before auth so an empty value cannot fall back to direct workload
  identity. It runs only when `execute` is `true`, `restore_eligible`
  is `true`, the ref is `refs/heads/main` and the run promoted, behind the
  `data-restore` environment. It lists prod's live and soft-deleted copies of
  the objects the run wrote, plans with `scripts/plan-data-restore.ts`
  (window: the promote's start to the smoke's end; paths: the run manifest's
  in-scope objects, `scripts/data-auto-restore.ts paths`), restores a clean
  plan, purges the CDN, re-checks, attaches the plan as the
  `data-restore-plan` artifact and comments the enumerated plan and the result
  on the issue.

**The dry-run plan (#2858).** The decide job authenticates as the read-only
data reader (repository variable `GCP_DATA_READER_SA`; role
`roles/storage.objectViewer` on the prod and staging data buckets, nothing
else), runs the same listing and `plan-data-restore.ts` as the execute job
without `--execute`, and puts the plan in the issue: counts, then the refused,
removed and restored objects, capped (the full plan is the
`data-restore-plan-dry-run` artifact). The reader's workload identity binding
admits only `refs/heads/main`, so the auth step runs on main only and the job
must never gain an `environment:` (it would change the OIDC subject). It never
uses the promote service account and writes nothing. If auth or the listing
fails, the issue is still filed with the manual command and a line
`enumeration failed: <class>`; the GCP error text stays in the job log. The
classes: `auth-failed` (auth failed, or `GCP_DATA_READER_SA` is empty: it is
checked before auth so auth cannot fall back to direct workload identity),
`manifest-unreadable` (the run manifest is missing or malformed),
`no-in-scope-objects` (a valid manifest with nothing to restore),
`listing-failed` (the planner could not trust a listing), `plan-refused` (a
plan was built and refuses entries; it is shown in the issue) and
`plan-failed` (anything else). `DATA_AUTO_RESTORE=off` skips it. First
live proof is the staging drill (#2492).

| `DATA_AUTO_RESTORE` (repository variable) | What happens on a failed smoke   |
| ----------------------------------------- | -------------------------------- |
| unset, empty, `dry-run`, or anything else | issue only, no restore (default) |
| `off`                                     | issue only, no restore           |
| `execute`                                 | restore, purge, re-check, issue  |

The value is matched exactly: `execute` and `off` in lower case, nothing
trimmed. `Execute`, `EXECUTE` or `true` only plans. The job reads
`vars.DATA_AUTO_RESTORE` as GitHub resolves it, so an organization-level
variable of the same name is inherited by this repository unless a repository
variable overrides it. Check both levels before assuming it is unset.

`execute` restores only when the failure is a decode or validation failure of
the published data (`restore_eligible`, below) and the plan is clean: any
refused entry, a plan that could not be built, or a plan with nothing to do
aborts it, and the issue is still filed. It re-lists and re-plans first and refuses on any difference, restores
entry points first, removes objects the run created, then purges the CDN
(`toast-stats-cdn-url-map`) and re-checks the schema after two minutes.

**Run modes (#2856).** `execute` applies only to `daily` and `rebuild` runs.
Every other mode (the proof and backfill modes, `rescrape`,
`rescrape-historical`, `prune`) gets a plan and the issue, decision
`mode-refused`. The run mode comes from the pipeline job's `mode` output;
an empty or unrecognised value does not execute.

**Prod removals (#2856).** The plan lists what the run wrote and, from the
run's removal record, what it removed from prod on purpose. The promoter
appends one line per removal to `runs/<id>/prod-removed-a<attempt>.jsonl`
(the promote-reports job: `prod-removed-reports-a<attempt>.jsonl`) before it
removes. The file name carries `GITHUB_RUN_ATTEMPT`, so "Re-run failed jobs"
adds a record instead of replacing the last one (#2903), and
`scripts/pipeline/read-prod-removals.sh` reads every attempt's record. Runs
from before #2903 have `prod-removed.jsonl` and `prod-removed-reports.jsonl`;
the reader matches `prod-removed*.jsonl`, so they still work:

- a #2232 gap-district object is listed as removed on purpose and is not
  restored (0-club junk);
- a prune reconcile's date prefix is listed as not restorable automatically,
  so a person decides;
- an education timeline file (`kind: timeline`, #3350) is listed as removed
  on purpose and is never restored automatically. See "Education timeline
  removals" below to put one back;
- a name the run wrote that has no live object in prod, with a copy
  soft-deleted inside the run window, and that is not in the record, is an
  unexplained deletion and is planned as a restore (precondition
  `--if-generation-match=0`: the name must still be empty).

The plan only checks names the run wrote (`written.jsonl`). It does not list a
prod deletion outside that manifest, and that is deliberate (#2903). The
promoter cannot make one: it refuses to remove without a record and writes the
record before every removal. A deletion outside the run's names is not this
run's doing (a person, or another run), and finding it would mean listing every
soft-deleted object in the bucket for the window, then restoring things a
person may have deleted on purpose. If you suspect one, plan it by hand
(step 2).

The two deletion steps in prune mode never reach prod. "Delete pruned dates
from GCS" and "Expire run manifests older than 90 days" (both steps in
`data-pipeline.yml`, each prefixed `[prune]`) act on `gs://${GCS_BUCKET}`, and
`GCS_BUCKET` is set once, at line 166, to `toast-stats-data-staging`. A pruned
date reaches prod only through the promoter's prune reconcile, which writes
its record first and which the plan lists as `manual`, never as a restore.
Run manifests (`runs/<id>/`) are not restore candidates either: the plan's
paths come from `manifestPaths`, which keeps only prod prefixes.

Intent is never inferred from an object's size or content, only from the
record. A run that removed nothing has no record file, and the plan reads
that as empty; a record that exists but cannot be read stops the plan
(`removal-record-unreadable`). The promoter refuses to remove from prod when
`PROD_REMOVALS_FILE` is unset.

Not done by the job: the backup copy (step 3; soft delete is the backup, and
copying into `toast-stats-backups-ca` needs an IAM grant, see Follow-ups),
and fixing staging after a removed date (#2540).

**Which failures may restore (`restore_eligible`, #2500).** `data-smoke`
classifies the failure (`scripts/data-auto-restore.ts verdict`). It is
eligible only when every failure is a decode or validation failure: the
cdn-data probe saying `latest.json is not JSON` or `no YYYY-MM-DD
latestSnapshotDate`, or the schema check failing on nested gzip, bad UTF-8,
bad JSON or a schema mismatch (`restoreEligibleFromCanary`). Not eligible:
Hosting probe failures (home, entry-asset, district), a probe that failed on
an HTTP status, a smoke or schema step that crashed or never ran, freshness,
fetch and shape failures, and any mix of those with a decode failure. The
issue is still filed, with the action `not-eligible` and the reason; nothing
executes.

**Preconditions for turning `execute` on (Ron).** Never turned on yet: it has
not run against real objects.

1. Create the `data-restore` environment (Settings, Environments) with a
   deployment branch policy of `main` only. Until it exists the job's ref
   check is the only lock; the environment is the second. A job that names a
   missing environment is created on first use with no protection, so create
   it first.
2. #2856 has landed.
3. The staging drill is done: it confirms the planner's five assumptions (see
   #2492), and they are recorded here.
4. Only after step 1: the `data-restore` environment must exist, with its
   main-only policy, before `DATA_AUTO_RESTORE` is set to `execute`. The
   environment's branch policy is the one lock a branch cannot edit (a branch
   can change the workflow's `if`). Then set the repository variable `DATA_AUTO_RESTORE` to `execute` (and
   check for an organization-level variable of the same name).

## Education timeline removals (#3350)

When a re-fold leaves a region or district timeline file with no point,
`build-education-rollup.sh` removes it from staging and logs it in
`runs/<id>/removed-a<attempt>.jsonl` (#3320). The rollup promote
(`promote-run-manifest.ts --execute --education-rollup`, in promote-reports)
then removes the same file from prod. It only removes:

- names a staging record of this run lists with stage `education-rollup`,
  that are a region or district file;
- that prod's listing holds and staging's no longer does;
- in a year whose `world.json` this promote copied.

Before each removal it copies the prod object to its backup, then writes
a `kind: timeline` line with that `backup` URL to the prod removal
record. The restore plan lists these as removed on purpose and never
restores them.

Retention: backups kept 90 days in the staging bucket at runs/<id>/prod-backup-a<attempt>/ (deleted with the run folder by the run-manifest prune).
The staging bucket's `runs/` lifecycle rule is longer (180 days), so the
prune decides. `timelineBackupRetention.test.ts` fails if either number
drops below what this line states.

More than 20 files in one run, or more than 5% of any one program year's
prod timeline files, is refused (each year is checked against its own
file count, so a small year cannot hide behind a big one): nothing is removed, the step fails, and the run files
or refreshes the issue "Education timeline removals refused by the ceiling
(#3350)". Ron decides. The names are in the promote step's log.

A build without `config/district-region-history.json` that would remove a
file fails before uploading anything, since every region file would look
emptied.

**Put one back** (WRITE, production; read the record first):

```bash
RUN=<run id>
STAGING=gs://toast-stats-data-staging
PROD=gs://toast-stats-data-ca
bash scripts/pipeline/read-prod-removals.sh toast-stats-data-staging "$RUN" removed.jsonl
jq -r 'select(.kind == "timeline") | "\(.backup) \(.path)"' removed.jsonl
# For each line: copy the backup back to its path, then purge the CDN (step 5).
gcloud storage cp "<backup>" "$PROD/<path>"
```

A file the next build reads again (it reports again) comes back on its
own: the build writes it to staging and the next promote copies it.

**Remove the refused ones by hand** (WRITE, production, Ron's call): take
the names from the promote step's log, back each one up to the same
`prod-backup-a<attempt>/` folder, then `gcloud storage rm` each exact
object. Note the run and the names in the alert issue.

## Raw-CSV restore drill (#3080)

Status: **built, not switched on.** The drill needs the grants below
first. ADR 0025 in taverns-red/ops sets the drill rules. The COO changed
the design on 2026-12-11: no second copy in the backup bucket. The drill
reads the offsite copy that the daily already makes (#3478, above).

### The manifests

The daily copy writes a manifest per date (`scripts/pipeline/offsite-raw-csv.sh`
and `offsite-manifest.jq`). The daily runs from launchd on the Mac at 05:00
Toronto time, not from a GitHub schedule. After `raw-csv/<date>/` is copied,
it lists both buckets and checks that the offsite bucket holds exactly
staging's objects with the same size, md5 and crc32c. Only then does it
create `gs://toast-stats-raw-csv-offsite/raw-csv-manifests/<date>.json`,
its last write for that date. Each entry pins the object's staging and
offsite generations.

- Create only: the upload uses `--no-clobber`, which makes gcloud send
  `ifGenerationMatch=0` (`copy_util.get_generation_match_value`, Cloud SDK
  583). A manifest already there is kept.
- A partial copy, a mismatched or extra object, a listing without hashes,
  or a failed listing or upload gives no manifest. The run shows a warning
  and an "Offsite raw-csv manifest ... NOT WRITTEN" summary line with a
  reason code and a count. The daily stays green; the drill reports it.
- A time budget: all of one date's manifest calls share
  `OFFSITE_MANIFEST_BUDGET` seconds (default 90), and each call gets only
  what is left. A call cut off gives the reason `timed-out`. The step never
  fails the daily and never holds it longer than that per date.
- A race: if another run creates the manifest between the existence check
  and the upload, gcloud skips the upload and says so on stderr. The
  summary then says "already there (created by another run during this
  one)", not "written".
- Object versioning: neither bucket has it, and the listings show live
  objects only. If a listing ever holds two entries for one name, the
  check refuses with the reason `versioned` rather than pick one.
- A date rescraped after its offsite copy never gets a manifest: the
  offsite bucket keeps the first copy, so it no longer matches staging. The
  drill counts it as missing. Decide case by case whether the first copy is
  the one to keep.
- Dates copied before this change have no manifest. The backfill
  (`scripts/pipeline/backfill-raw-csv-offsite.sh`) now writes manifests
  for every staging date, through the same step, but running it needs its
  own COO approval.

One difference is tolerated (#3538). Rerunning a past date by hand
rewrites staging `raw-csv/<date>/metadata.json`, and the only change is its
top-level `timestamp`, the time it was written. The offsite bucket is
append-only, so the rerun's newer file can't replace the first copy, and
without this rule that date could never get a manifest. When that one
object is the only one that differs and both copies are the same size, the
step reads the two (about 12 KB each; counts and dates, no member data),
within the date's time budget, each at the generation its listing gave,
and checks the bytes against the listed md5. Each copy must have exactly
one top-level `timestamp` line holding only digits, the two must be
byte-identical without that line, and they must also be the same JSON
once the `timestamp` key is removed. Only then is the manifest written. Its entry
for `metadata.json` pins the offsite copy (its md5, crc32c and generation),
which is the one the drill restores and checks, and the manifest gets
`"toleratedDrift": {"object": "raw-csv/<date>/metadata.json", "field":
"timestamp", "stagingMd5": …, "stagingGeneration": …}`, so
`grep toleratedDrift` finds every such date. Any other difference (another
key, a nested `timestamp`, a size change, key order, whitespace, `1.0` for
`1`, a duplicate key, a `timestamp` on one side only, JSON that doesn't
parse, or any other object) is still `mismatched`. A failed read, or bytes
that are not the listed generation, gives `read-failed`. The content of
either file is never printed.

**Write a missing manifest for one date** (WRITE to the offsite bucket,
needs approval). Run it with the pipeline identity, which already has
create on the offsite bucket:

```bash
scripts/pipeline/offsite-manifest.sh toast-stats-data-staging <date>
```

It lists both buckets for that date, checks them, and creates the manifest
only if they match; it never overwrites one. If the date's copy itself is
missing, run `scripts/pipeline/offsite-raw-csv.sh toast-stats-data-staging
<date>` instead, which copies (create only) and then writes the manifest.
Both print one summary line per date with the outcome or a reason code
(`missing`, `mismatched`, `extra`, `no-hash`, `source-empty`, `versioned`,
`list-failed`, `read-failed`, `upload-failed`, `timed-out`).

The pipeline identity already holds `roles/storage.objectCreator` and
`roles/storage.objectViewer` on the offsite bucket (read from
`gcloud storage buckets get-iam-policy gs://toast-stats-raw-csv-offsite`,
2026-12-11), so the manifests need no new grant.

**Check on the first daily after merge** whether that run's identity gets
a 412 (the object exists) or a 403 for an existing manifest. The script
reads first and skips a manifest that is there, so the upload should only
meet a 412 in a race. A 403 would mean the identity is not the pipeline
service account.

### The quarterly drill

`.github/workflows/raw-csv-restore-drill.yml` runs on the 15th of January,
April, July and October at 16:00 UTC, and by dispatch from main. It
restores the newest manifested date and 2 older ones (picked from the run
id) from the offsite bucket into `drill/<run id>/<date>/` in
`gs://toast-stats-backups-ca`, server side, at the pinned generations. It
fails when:

- the newest manifest is more than 7 days old;
- a staging date from the last 14 days has no manifest. The summary gives
  a count only, never the dates;
- a manifest does not parse, or the offsite bucket does not hold exactly
  its objects with the same generation, size, md5 and crc32c;
- a restored copy reports a different md5 or size;
- anything is left under `drill/<run id>/` after the cleanup, which runs
  even after a failure.

The summary records the restore time. A failed drill opens or updates a
`restore-drill` issue. The daily freshness monitor
(`pipeline-freshness-monitor.yml`, job `restore-drill-stale`) does the same
when no drill has passed in 95 days, counting from 2026-12-11 until the
first pass.

`drill/` needs no lifecycle change: the bucket's 90-day `Delete` rule
(`infra/gcs-lifecycle/toast-stats-backups-ca.json`) already covers it.

To find which dates are missing after a failed drill, compare the two
listings by hand (read only):

```bash
gcloud storage ls gs://toast-stats-raw-csv-offsite/raw-csv-manifests/
gcloud storage ls gs://toast-stats-data-staging/raw-csv/
```

### Grants and settings (Ron applies these once, in this order)

The drill runs as a new service account, `toast-stats-restore-drill`, used
for nothing else. Create the environment first, so the identity binding
never admits a job from an environment without the main-only rule.

```bash
PROJECT=toast-stats-prod-6d64a
REPO=taverns-red/toast-stats
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
DRILL_SA="toast-stats-restore-drill@${PROJECT}.iam.gserviceaccount.com"

# (a) The restore-drill environment, deployable from main only.
gh api -X PUT "repos/${REPO}/environments/restore-drill" \
  -F 'deployment_branch_policy[protected_branches]=false' \
  -F 'deployment_branch_policy[custom_branch_policies]=true'
gh api -X POST "repos/${REPO}/environments/restore-drill/deployment-branch-policies" \
  -f name=main -f type=branch

# (b) The identity.
gcloud iam service-accounts create toast-stats-restore-drill --project "$PROJECT" \
  --display-name="Toast Stats raw-CSV restore drill (#3080)"

# (c) Read the offsite copy and its manifests.
gcloud storage buckets add-iam-policy-binding gs://toast-stats-raw-csv-offsite \
  --member="serviceAccount:${DRILL_SA}" --role=roles/storage.objectViewer

# (d) Create, read and delete under drill/ in the backup bucket, and list it.
cat > drill-scratch.json <<'EOF'
{"title": "restore-drill-scratch",
 "description": "Restore drill: its copy under drill/, and a bucket listing (#3080)",
 "expression": "resource.name == \"projects/_/buckets/toast-stats-backups-ca\" || resource.name.startsWith(\"projects/_/buckets/toast-stats-backups-ca/objects/drill/\")"}
EOF
gcloud storage buckets add-iam-policy-binding gs://toast-stats-backups-ca \
  --member="serviceAccount:${DRILL_SA}" \
  --role=roles/storage.objectUser --condition-from-file=drill-scratch.json

# (e) List staging's objects (object metadata, no content): the 14-day check.
cat > drill-staging-list.json <<'EOF'
{"title": "restore-drill-staging-list",
 "description": "Restore drill: list staging raw-csv/ dates; object metadata, no content (#3080)",
 "expression": "resource.name == \"projects/_/buckets/toast-stats-data-staging\""}
EOF
gcloud storage buckets add-iam-policy-binding gs://toast-stats-data-staging \
  --member="serviceAccount:${DRILL_SA}" \
  --role=roles/storage.objectViewer --condition-from-file=drill-staging-list.json

# Before (f), check (read only) that the repo's OIDC subject is the default
# one, so the subject in (f) is what GitHub sends. Expect {"use_default":true}.
gh api "repos/${REPO}/actions/oidc/customization/sub"
# And compare with the binding that already works for data-restore. Expect a
# roles/iam.workloadIdentityUser member ending in
# subject/repo:taverns-red/toast-stats:environment:data-restore, the same
# form as (f). If either differs, stop: (f) would never match.
gcloud iam service-accounts get-iam-policy \
  "$(gh variable get GCP_RESTORE_SA --repo "$REPO")" --project "$PROJECT" --format=json

# (f) Sign-in from the restore-drill environment only.
gcloud iam service-accounts add-iam-policy-binding "$DRILL_SA" --project "$PROJECT" \
  --role=roles/iam.workloadIdentityUser \
  --member="principal://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/github-actions-pool/subject/repo:taverns-red/toast-stats:environment:restore-drill"

# (g) The variable the workflow signs in with.
gh variable set GCP_RESTORE_DRILL_SA --repo "$REPO" --body "$DRILL_SA"
```

Why the conditions look like this. Google's Cloud Storage IAM page says:
"Since the `storage.objects.list` permission is granted at the bucket
level, you cannot use the `resource.name` condition attribute to restrict
object listing access to a subset of objects in the bucket." The object
form of `resource.name` is
`projects/_/buckets/BUCKET/objects/OBJECT`; the bucket's own is
`projects/_/buckets/BUCKET`. So:

- In (d), the `drill/` prefix grants get, create and delete on drill
  objects only, never a listing. The drill lists `drill/<run id>/` to prove
  its cleanup, so the binding also matches the bucket's own name. That
  lets it list every object in the backup bucket (object metadata, no
  content), never read one outside `drill/`.
- In (e), matching only the bucket's name grants the bucket-level
  permissions of `objectViewer` (the listing) and none of the object-level
  ones. A listing carries each object's metadata (name, size, hashes,
  content type, custom metadata), so the drill sees that, and can read no
  object's content.
- Conditions need uniform bucket-level access, which all three buckets
  have, and cannot be used with the legacy basic roles.

If Ron would rather the drill not list staging at all, drop (e). The
14-day check then fails with `list-source-dates-http-403` until the code
compares the offsite `raw-csv/` dates instead, which still catches a
partial or mismatched copy but not a date whose copy never ran.

### Switching on

1. Ron applies (a) to (g).
2. Run the drill once by hand: `gh workflow run raw-csv-restore-drill.yml --ref main`.
   Post its summary on #3080.

A drill dispatched in the first 14 days after merge fails with
`manifests-missing`: staging dates from before the merge have no manifest
until the daily writes them (only for new dates) or an approved backfill
does. That failure is expected, not a defect. From the 15th day the daily's
manifests cover the whole window.

### Put a date back (WRITE, needs approval)

The offsite copy is the source; see "The offsite copy of `raw-csv/`"
above. Check the manifest first:

```bash
gcloud storage cat gs://toast-stats-raw-csv-offsite/raw-csv-manifests/<date>.json | jq '.objectCount, .totalBytes'
```

## Distinguished correction (#3650)

`distinguished-promotion.yml` writes the corrected counts to staging and promotes them. It does one step per run, and the owner starts each run. Each run needs a `confirm` phrase.

A write leaves staging ahead of production. The value gate then holds every promotion, the daily's included, until you promote the write or run `restore-staging`. Do both steps in the same sitting: a write started at 21:59 that runs its full 90 minutes ends after promote closes, which leaves only `restore-staging`. The best time for the write and the promotion is outside a month-end close: during a close every daily rewrites the same month-end date, and a held daily is harder to undo.

| Step                 | Start between (Toronto) | Inputs                                           |
| -------------------- | ----------------------- | ------------------------------------------------ |
| `write`              | 06:00 to 21:59          | `report_run_id`, `report_sha256`                 |
| `promote`            | 06:00 to 22:59          | `report_run_id`, `report_sha256`, `write_run_id` |
| `restore-staging`    | 06:00 to 02:59          | `write_run_id`                                   |
| `restore-production` | 06:00 to 02:59          | `promote_run_id`                                 |

A run also refuses while a run of any workflow in the `data-pipeline` concurrency group is queued or in progress, because joining the group cancels whichever run is waiting in it. A run that starts waiting in the seconds between the last check and the join is still cancelled. Start nothing else in that group while a step starts, and check afterwards that nothing was cancelled.

The actor check allows the owner's login. Agent sessions share that login, so "the owner starts each run" rests on process and on the `confirm` phrase, not on a technical control.

1. Run `Correct Distinguished` on main with `from` and `to` empty. Review its report. The step summary shows the sha256 of `correct-distinguished.json`.
2. Write:

```bash
gh workflow run distinguished-promotion.yml --ref main -f step=write -f report_run_id=<dry run id> -f report_sha256=<sha256> -f confirm="write corrected counts to staging"
```

3. Promote:

```bash
gh workflow run distinguished-promotion.yml --ref main -f step=promote -f report_run_id=<dry run id> -f report_sha256=<sha256> -f write_run_id=<write run id> -f confirm="promote corrected counts to production"
```

The promote run backs up production to `gs://toast-stats-data-staging/runs/<promote run id>/prod-backup-a<attempt>/`. The run-manifest prune deletes it after 90 days. Production soft delete keeps the replaced files for 30 days.

**If the write stops part way**, run `restore-staging` with that run's id, then write again.

**If the promote step or the production check fails**, is cancelled or times out, production may hold part of the correction. Run `restore-production` with that promote run's id before the next daily run. Never run `restore-staging` then: it refuses, because staging would take the mix and the daily would stop holding it. A `restore-production` that stops is finished by running it again. The promote run prints this.

**If only the purge fails**, after the promote step and the production check passed, the promotion is good. Do not undo it; purge again. The run prints this too:

```bash
gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-url-map --path '/*' --project toast-stats-prod-6d64a
```

**If promotion is refused before the promote step**, nothing was written to production. Fix the cause and promote again, or run `restore-staging` before the next daily:

```bash
gh workflow run distinguished-promotion.yml --ref main -f step=restore-staging -f write_run_id=<write run id> -f confirm="restore staging from production"
```

**If a daily ran between the write and the promotion**, the value gate held all of it. First run `restore-staging` with the write run's id. It ends the hold on the corrected files. It does not touch the date the held daily wrote, and what to do with that date depends on whether production has it:

```bash
curl -s https://cdn.taverns.red/v1/dates.json | jq -r '.dates[-3:][]'
```

Do not write again until the date is dealt with: a correction `promote` is refused.

- **Production does not have the date.** Every later daily holds its global files, `v1/latest.json` does not move and the site stays on the old date. Re-derive it, as in "Staging after a restore (#2540)", listing every held date, separated by commas:

  ```bash
  gh workflow run data-pipeline.yml --ref main -f mode=rebuild -f dates=<held date>
  ```

  Check that the run promoted, that its plan shows `globals: promote` and that `v1/latest.json` moved.

- **Production already has the date**, which happens during a month-end close. Staging holds a newer copy of it, and the value gate holds any run that did not write that date. A `rebuild` is refused too.
  - While the close is still open, start the daily again (the next scheduled one does the same). It writes the date itself, so the value gate accepts the reconciliation:

    ```bash
    gh workflow run data-pipeline.yml --ref main -f mode=daily
    ```

  - After the close, no daily writes that date, so none promotes anything until you do a reviewed rebuild. Run `rebuild` as above: it is held and lists the changed dates. If only held dates are listed and their values are right, run it again with the override:

    ```bash
    gh workflow run data-pipeline.yml --ref main -f mode=rebuild -f dates=<held date> -f allow_value_changes=true
    ```

    The override accepts every changed date, not only the ones you name. Start nothing between the two rebuilds. Compare the second run's list of changed dates with the first: a date that is only in the second was promoted without review, so check it.

  Then check that the run promoted, and that the values of the held month end changed in production. `v1/latest.json` may not move, because production already had the date:

  ```bash
  curl -s --compressed https://cdn.taverns.red/snapshots/<held date>/all-districts-rankings.json | jq -r '.metadata.sourceCsvDate, .metadata.calculatedAt'
  ```

With more than one held date, some of which production lacks, a rebuild of only the missing ones is refused while a month end still differs. List every held date in both rebuilds of the after-close steps, or deal with the month end first and the missing dates second.

Then run `write` again with the same `report_run_id` and `report_sha256`, and `promote`. No new dry run is needed: the report lists the 81 dates' files and their own rank history points, and the held date changes neither. If the write says the recount no longer gives the report, something else changed, and you run the dry run again.

**To undo a promotion:**

```bash
gh workflow run distinguished-promotion.yml --ref main -f step=restore-production -f promote_run_id=<promote run id> -f confirm="restore production from the backup"
```

It restores production from the first attempt's backup, then puts staging back. It leaves a rank history that a later daily rebuilt, and lists it. The next daily rebuilds it from the restored rankings. If it listed any, wait for the next daily to promote before you write again. If any other file changed since the promotion, it restores nothing.

If a daily ran after a part-way promotion and was held, its date is still in staging only, or newer there, after `restore-production`. Deal with it as in the held-date steps above, without `restore-staging`.

**While an undo may be needed, from the write until you accept the promotion**: Do not rebuild, rescrape or prune any of the 81 dates (`scripts/lib/distinguishedCorrectionDates.ts`). Two states make both restores refuse:

- Something else changed a listed dated file after a part-way promotion. `restore-production` says `changed since the promotion by something else`, and `restore-staging` refuses because production holds promoted files.
- A promoted date was pruned from both buckets. Both restores say a bucket `has no` file.

The way out is to put files back as they were before the promotion, then run `restore-production` again. It skips files that already match and restores the rest. Putting a file back discards the later change to it. The messages name at most five files and, for a missing file, only one:

- For a pruned date, put back every file of that date in the backup index.
- For files changed by something else, put back the ones named, run `restore-production` again, and repeat until none is named.

The backup is in the lowest-numbered attempt folder that has an `index.json`, normally `prod-backup-a1/`, and its index gives each file's generation before the promotion:

```bash
gcloud storage cat gs://toast-stats-data-staging/runs/<promote run id>/prod-backup-a1/index.json | jq -r '.files[] | [.path, .generation] | @tsv'
```

Both ways of putting a file back take the live generation, so that neither overwrites something newer than what you looked at. Read it first; the command fails when the file is gone, and then you use 0:

```bash
gcloud storage objects describe gs://toast-stats-data-ca/<path> --format='value(generation)'
```

Within 30 days, restore the old generation from production's soft delete (WRITE, production). As step 4 of the procedure above says, `--if-generation-match` with a `#generation` URL is unproven until the staging drill, so check the first such restore by hand:

```bash
gcloud storage ls --soft-deleted gs://toast-stats-data-ca/<path>
gcloud storage restore --if-generation-match=<live generation, or 0 if the file is gone> "gs://toast-stats-data-ca/<path>#<generation from the index>"
```

Or copy it from the backup, which is kept 90 days (WRITE, production):

```bash
gcloud storage cp gs://toast-stats-data-staging/runs/<promote run id>/prod-backup-a1/<path> gs://toast-stats-data-ca/<path> --if-generation-match=<live generation, or 0 if the file is gone>
```

After a prune, staging needs the files too: run the same `cp` to `gs://toast-stats-data-staging/<path>` with `--if-generation-match=0`. A prune removes the whole date folder, so restore the rest of it as in step 2 of the procedure above. Then purge the CDN.

The 81 dates have no `revisions/` copies, so none need handling.

## Open questions

- ~~Is a staging `_archive/` copy enough as the backup, or a dedicated
  bucket?~~ Resolved 2026-11-12 (#2541): dedicated bucket
  `toast-stats-backups-ca` in `NORTHAMERICA-NORTHEAST1`, 90-day retention,
  7-day soft delete. Cost is estimated under CAD 0.05/month for sub-GB
  backups. Ron approved the spend.
- ~~Should the restore plan be a script with tests?~~ Done (#2539):
  `scripts/plan-data-restore.ts`. Not yet run against a real bucket: its
  first use is the staging drill.
- ~~14 days of prod soft delete is the whole restore window. Enough, given
  the freshness and schema canaries run daily?~~ Resolved 2026-11-19 (#3076):
  the COO approved 30 days in place of scheduled backups, which covers a
  whole month-end close cycle. The planner's 13-day guard is raised in a
  follow-up after 2026-12-19 (see step 2).

## Follow-ups (not in this PR)

- ~~Automate it for #2492's acceptance criterion~~ Built in #2537 (above),
  dry-run by default. Turning on `execute` needs Ron's OK after the staging
  drill.
- The restore identity has create-only access to `toast-stats-backups-ca`,
  but the execute job makes no backup copy today (soft delete is the backup).
  A backup step would use that grant; it can't overwrite or delete there.
- Smoke the data after every promote, not only after a Hosting deploy.

## Street rewrite (#3593)

`street-rewrite.yml` removes `address.street` from past published files and rounds their coordinates to 3 decimals. A prod run copies each object to `gs://toast-stats-backups-ca/street-3593-<UTC stamp>/prod/<path>` before it writes. The bucket deletes the copies after 90 days.

### Expected counts

The prod census of December 21, 2026 (run 50918734009) read 301,269 objects with none failed. A dry run of the rewrite prints the same table, so compare row by row.

| Family                            | Files with a street | Files with a coordinate over 3 decimals |
| --------------------------------- | ------------------- | --------------------------------------- |
| snapshot:district                 | 10,456              | 10,456                                  |
| snapshot:analytics                | 10,456              | 10,456                                  |
| revisions                         | 940                 | 940                                     |
| snapshot:clubhealth-legacy        | 564                 | 564                                     |
| snapshot:vulnerable-clubs-legacy  | 564                 | 564                                     |
| snapshot:club-trends-index-legacy | 564                 | 564                                     |
| snapshot:clubs-by-region          | 0                   | 1,768                                   |
| All                               | 23,544              | 25,312                                  |

The streets are on 104 dates. `revisions` is the `revisions:district` and `revisions:analytics` rows added together. The other retired families are clean, and no key was unrecognised. Each daily run before #3615 is live adds more files with long coordinates, so a higher number there is expected. A higher street count is not: find out why before writing.

### Before the first prod write

The job enforces 2, 4 and 5. Check the others yourself.

1. #3584 is live: a daily run since it shipped has published with no street.
2. The forward rounding change (#3615) is merged, and `FORWARD_ROUNDING_MERGED` is `true` in `scripts/lib/streetRewrite.ts`.
3. The staging rewrite is done and its census is clean:

```bash
gh workflow run street-rewrite.yml --ref main -f target=staging -f dry_run=true -f round_coordinates=true
# Read its counts, then write:
gh workflow run street-rewrite.yml --ref main -f target=staging -f dry_run=false -f confirm="remove street in staging" -f round_coordinates=true -f confirm_rounding="round coordinates in staging"
```

Keep the gap between the staging rewrite and the prod one short, and watch the first daily run in between. After a staging-only rewrite, that run's promotion gate reads about 1,768 more files than usual, and one failure holds promotion.

4. `POST_RESTORE_CHECK_SINCE` is set, in `scripts/lib/streetRewriteSwitch.ts`, to the date that change reaches `main`. This turns on the post-restore check.
5. More than 13 days have passed since that date, unless the repository variable `DATA_AUTO_RESTORE` is `off` or `dry-run`. Re-running the failed jobs of an older run uses the old workflow, which restores with no census. An empty or unknown value counts as `execute`.
6. The owner has granted the pipeline identity `objectCreator` on the `street-3593-` backup prefix.

Whoever reviews the pull request that sets `POST_RESTORE_CHECK_SINCE` checks that date against the merge date. An earlier date shortens the 13-day wait.

Do not set `DATA_AUTO_RESTORE` to `execute` until more than 13 days after `POST_RESTORE_CHECK_SINCE`. The job checks the variable only when a rewrite starts.

The first prod write is one date. Do the restore test below on it before any wider run.

The job also refuses to start while a data-pipeline run is queued or in progress, because it would share that run's queue. Start it again afterwards. Do not start it close to 05:00 Toronto time, when the daily run is due: the daily would wait behind it.

A dry run over every date reads about 258,000 objects. Its run time has not been measured, and the job stops at 300 minutes. Run it in date ranges if that is not enough.

### After a restore: run the rewrite again

One command per restored date, not one span from the first to the last. The owner starts it. Wait for each run to finish before the next, because a second waiting run cancels the first. Use `-f dry_run=true` to see counts first.

```bash
gh workflow run street-rewrite.yml --ref main -f target=prod -f from=YYYY-MM-DD -f to=YYYY-MM-DD -f dry_run=false -f confirm="remove street in prod" -f round_coordinates=true -f confirm_rounding="round coordinates in prod"
```

Each run purges the CDN. To purge again by hand:

```bash
gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-url-map --path '/*'
```

Then run the census in step 6b for the same dates.

### A restore can bring the street back

Every overwritten generation stays in prod soft delete for 30 days (staging: 7). The restore planner has no content check.

Do not re-run any data-pipeline run from before #3584 or #3615: a re-run uses its original code and can publish streets or unrounded coordinates again, and GitHub allows re-runs for 30 days.

- **Automatic restore.** It picks a pre-rewrite generation only when its window spans the rewrite. The one way in is re-running failed jobs, data smoke included, of a run that promoted before the rewrite, within 13 days of it. Start a new run instead of re-running failed jobs. The same goes for the street rewrite workflow: "Re-run failed jobs" can cancel a daily run that is waiting, before the queue check starts.
- **Manual planner** (step 2). The same happens with `--since` before the rewrite and `--until` after it.
- **By hand.** A hand-run `gcloud storage restore` can republish any older generation.

`streetRewrite.test.ts` pins the planner cases. The census in step 6b, and the same census after the automatic restore (a step in the execute job), catch what comes back.

The execute job has a 30-minute limit, the census included. If the restore itself uses all of it, the census does not run and nothing reports it. Run step 6b by hand then.

### Restore test, on the one-date run

Use the run's id and the backup stamp from its summary. First copy 3 backups aside and compare them:

```bash
WORK=$(mktemp -d)
gh run download <run-id> -n street-rewrite-<run-id> -D "$WORK"
awk -F, 'NR>1 && $10!="" {print $11, $1, $9}' "$WORK/street-rewrite-objects.csv" | head -3 |
  while read -r backup object md5; do
    original="gs://toast-stats-backups-ca/$backup"
    copy="gs://toast-stats-backups-ca/street-3593-<stamp>/restore-test/$object"
    gcloud storage cp "$original" "$copy"
    echo "$object expected md5 $md5"
    gcloud storage objects describe "$original" --format='value(md5_hash,content_encoding,cache_control)'
    gcloud storage objects describe "$copy" --format='value(md5_hash,content_encoding,cache_control)'
  done
```

For each file the two lines must match, and the md5 must be the expected one. The same md5 means the same bytes as before the rewrite.

Then put one object back for real, over the live one, only if it has not changed since the rewrite:

```bash
read -r backup object generation < <(awk -F, 'NR>1 && $10!="" {print $11, $1, $10}' "$WORK/street-rewrite-objects.csv" | head -1)
gcloud storage cp "gs://toast-stats-backups-ca/$backup" "gs://toast-stats-data-ca/$object" --if-generation-match="$generation"
gcloud storage objects describe "gs://toast-stats-data-ca/$object" --format='value(md5_hash,content_encoding,cache_control)'
gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-url-map --path '/*'
```

The line must match the backup's. That file now holds its street again, so run the rewrite for its date once more.

### Put every backup copy back

This undoes a whole run. It brings the streets back, so use it only if the rewrite damaged files. Check that no data-pipeline run is queued or in progress, then, in the folder holding that run's `street-rewrite-objects.csv`:

```bash
rm -f restore-failed.txt
awk -F, 'NR>1 && $10!="" {print $11, $1, $10}' street-rewrite-objects.csv |
  xargs -n 3 -P 16 sh -c 'gcloud storage cp "gs://toast-stats-backups-ca/$0" "gs://toast-stats-data-ca/$1" --if-generation-match="$2" || echo "$1" >> restore-failed.txt' > restore-all.log 2>&1
touch restore-failed.txt
wc -l < restore-failed.txt
gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-url-map --path '/*'
```

A path in `restore-failed.txt` was not put back, usually because it changed after the rewrite. Look at it before you overwrite it. Repeat for each run's CSV.

#### Rows with no new generation

If the response to a write is lost, the row has a backup and no new generation, and the command above skips it, though the file may have changed. Check those rows in the same folder:

```bash
: > unconfirmed.txt
awk -F, 'NR>1 && $11!="" && $10=="" {print $11, $1, $9}' street-rewrite-objects.csv |
  while read -r backup object md5; do
    gcloud storage objects describe "gs://toast-stats-data-ca/$object" --format='value(generation,md5_hash)' < /dev/null |
      { read -r generation now; [ "$now" = "$md5" ] || echo "$backup $object $generation" >> unconfirmed.txt; }
  done
cat unconfirmed.txt
```

Each line is a file that no longer matches what the run read. Look at it, then put it back with `gcloud storage cp "gs://toast-stats-backups-ca/<backup>" "gs://toast-stats-data-ca/<path>" --if-generation-match=<generation>` and purge the CDN.

#### A run that left no CSV

A killed run may leave none. Its backup prefix still lists every object it was about to write, so use the restore planner, which checks generations. It works for 13 days after the run. Work one date at a time: listing object by object would take more than a day.

Set `SINCE` to when the run's "Remove streets" step began and `UNTIL` to when it stopped, then plan every date:

```bash
PROD=gs://toast-stats-data-ca
WORK=$(mktemp -d)
SINCE=<ISO time the step began, with Z or offset>
UNTIL=<ISO time it stopped, with Z or offset>
export CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK=1
gcloud storage ls "gs://toast-stats-backups-ca/street-3593-<stamp>/prod/**" |
  sed 's#^gs://toast-stats-backups-ca/street-3593-<stamp>/prod/##' > "$WORK/paths.txt"

list_date() {
  gcloud storage ls --json "$PROD/snapshots/$1/**" > "$WORK/$1/live.json" 2> "$WORK/$1/live.err" || true
  gcloud storage ls --soft-deleted --json "$PROD/snapshots/$1/**" > "$WORK/$1/soft.json" 2> "$WORK/$1/soft.err" || true
}

for D in $(cut -d/ -f2 "$WORK/paths.txt" | sort -u); do
  mkdir -p "$WORK/$D"
  grep "^snapshots/$D/" "$WORK/paths.txt" > "$WORK/$D/paths.txt"
  list_date "$D"
  npx tsx scripts/plan-data-restore.ts --live "$WORK/$D/live.json" \
    --soft-deleted "$WORK/$D/soft.json" --live-errors "$WORK/$D/live.err" \
    --soft-errors "$WORK/$D/soft.err" --since "$SINCE" --until "$UNTIL" \
    --paths "$WORK/$D/paths.txt" --out "$WORK/$D/plan.json" > /dev/null ||
    echo "$D" >> "$WORK/refused.txt"
done
```

Review each `plan.json`, and resolve every date in `refused.txt` by hand. A file that was backed up and never written comes out as `noop`. Then apply the plans, in the same shell:

```bash
# WRITE: needs approval.
for D in $(cut -d/ -f2 "$WORK/paths.txt" | sort -u); do
  list_date "$D"
  npx tsx scripts/plan-data-restore.ts --execute --plan "$WORK/$D/plan.json" \
    --live "$WORK/$D/live.json" --soft-deleted "$WORK/$D/soft.json" \
    --live-errors "$WORK/$D/live.err" --soft-errors "$WORK/$D/soft.err" ||
    echo "$D" >> "$WORK/failed.txt"
done
gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-url-map --path '/*'
```

After 13 days there is no guarded bulk path. The backups stay for 90 days; decide with the owner how to put them back.
