#!/usr/bin/env bash
# Build the education rollup and upload it to STAGING derived/ (#1801,
# epic #1781).
#
# Usage: scripts/pipeline/build-education-rollup.sh <bucket>
#
# One script for every mode (ADR-015 P1): daily calls it in the
# education-rollup job, after place-reports lands the day's reports (#2028),
# and scripts/pipeline/process-dates.sh (rebuild, rescrape,
# rescrape-historical) calls it once after its date loop. It derives only
# from persisted inputs in <bucket> (ADR-015 P2), all read before anything
# is uploaded:
#   - raw-education-ledger/<PY>/district_<id>.json — the ledger history
#     (#1802, 2003-04 → 2018-19), synced whole (~1,480 objects, ~180 MB)
#     into EDUCATION_LEDGER_DIR when set (#2102). The workflow restores that
#     directory from the Actions cache, so it is a SEED, never a source:
#     `rsync --checksums-only` re-downloads every file whose hash differs
#     from its object, files with no object are removed, and the result must
#     hold exactly the listed objects. An unchanged ledger downloads nothing.
#     Plain JSON (no -Z), so the hashes compare under gcloud 588;
#   - snapshots/<date>/district_*_reports.json — for every program year
#     without a ledger, the newest of its last 6 snapshot dates that has
#     reports (the archive backfill at each year-end, the daily feed for the
#     current PY). A PY's dates come from its logical (directory) date;
#   - snapshots/<date>/all-districts-rankings.json — each PY's last date,
#     which names the PY's districts so a missing file reads "not available";
#   - config/district-region-history.json (#1820) — each PY's own regions;
#   - derived/education-timeline/<PY>/*.json (#2591) — the education
#     timeline, one small object per entity (world, region-<n>, district-<id>).
#     The CURRENT PY's files are read (about 150 objects) so the day's reports
#     date is APPENDED to each; only the files whose data changed are written.
#     An entity file with no prior-year ghost takes the ONE prior-year file of
#     the same name (fetched by name, a second build). An earlier PY whose
#     rollup date is newer than its timeline's asOf (a late June 30 close,
#     #3321), or at its asOf with other world totals (#3367), is read in full
#     and that date folded into it. The previous PY is also read in full when
#     the current PY's ghost no longer ends at its last point (#3367), or any
#     current-PY file's ghost disagrees with the previous PY's rollup (a
#     partial upload, or awards moved between districts, #3399), and the
#     ghosts are copied again. A file of that PY that cannot be read is left
#     as it is and named in an ::error::; the rest is folded without it, so
#     the next run does not read the PY in full again. Every PY contributes
#     just its world.json, to be named in the index, and the last published
#     index is read so a PY with an unreadable file keeps its row. No history
#     scan.
# Missing inputs degrade per row (a PY without reports is omitted and named
# in the index; no ledger or no region history is a warning, but no region
# history with a file to remove refuses the run, #3350); a listing or
# transfer ERROR fails closed with nothing uploaded, and so does a ledger
# listing that misses a ledger year the previous index names (#3313).
#
# Output (plain JSON, no -Z; /region/:n/education reads it via the CDN):
#   gs://<bucket>/derived/education-rollup/<PY>.json   one per program year
#   gs://<bucket>/derived/education-rollup/index.json  last: it names them
#   gs://<bucket>/derived/education-timeline/<PY>/<entity>.json  the entity
#                                      files that changed (#2591), before the
#                                      index, which names every timeline PY
# Removed (#3320), after the index: the region and district files the fold
# left with no point, by exact name, through gcs-remove.sh: the current PY's,
# and those of an earlier PY read in full and refolded (#3387).
# derived/ is NOT a promoted prefix: this script only ever writes to
# <bucket> (the #1755 prod-write guard checks it). Prod gets the result from
# the promote-reports job, through the report-sidecar manifest and the
# content gate, once the rollup's reports date is in prod (#1810, #2222).
#
# Env:   GCLOUD     the gcloud binary (default `gcloud`; tests use a shim, D10)
#        EDUCATION_LEDGER_DIR  optional: the ledger seed directory (#2102);
#                   default a fresh temp directory (a full download)
#        RUN_MANIFEST_FILE  required: every upload is recorded in it
#                   (scripts/pipeline/gcs-upload.sh, #1762)
#        GCS_BUCKET, RUN_REMOVALS_FILE  required only when a file is removed
#                   (scripts/pipeline/gcs-remove.sh, #2232): GCS_BUCKET must
#                   be <bucket>, and every removal is logged in the file
#        GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT  optional: when a file is removed,
#                   the removal record is merged into and republished as
#                   runs/<id>/removed-a<attempt>.jsonl (one per attempt, #3350);
#                   GITHUB_RUN_ID also names runs/<id>/retired-education-years.json
#                   when years are retired (#3337)
#        CONTENT_GATE_RETIRE_EDUCATION_YEARS  optional (#3337): program years
#                   the ledger may drop without a refusal, e.g. "2003-2004";
#                   logged when set. The content gate reads it too (#3314)
#        GITHUB_OUTPUT  a refusal that outlasted a run writes
#                   refusal_persists=true here (#3337)
#        TSX       tsx binary (default: the repo's node_modules/.bin/tsx)
#        GITHUB_STEP_SUMMARY  counts and sizes are appended here
#
# Output: stdout is ONE JSON line, the builder's summary (R4).
# Exit codes: 0 built and uploaded · 1 a listing, build or transfer error ·
#             2 usage
set -euo pipefail

# #2695: raw-education-ledger/ is read from the private raw-source bucket.
# shellcheck source=raw-source-config.sh
source "$(dirname "${BASH_SOURCE[0]}")/raw-source-config.sh"

BUCKET="${1:-}"
if [ -z "${BUCKET}" ] || [ "$#" -ne 1 ]; then
  echo "usage: build-education-rollup.sh <bucket>" >&2
  exit 2
fi

GCLOUD="${GCLOUD:-gcloud}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TSX="${TSX:-${REPO}/node_modules/.bin/tsx}"
BUILDER="${REPO}/scripts/build-education-rollup.ts"
DEST="gs://${BUCKET}/derived/education-rollup/"
TIMELINE_ROOT="derived/education-timeline"
NO_MATCH='matched no objects|Did not find existing container'

WORK="$(mktemp -d)"
cleanup() {
  rm -rf "${WORK}"
  return 0
}
trap cleanup EXIT

# The same rule as parseRetiredEducationYears in promotionContentGate.ts, so
# one value passes both: a token that is not a program year fails closed.
: >"${WORK}/retired"
RETIRE_RAW="${CONTENT_GATE_RETIRE_EDUCATION_YEARS:-}"
read -r -a RETIRE_TOKENS <<<"${RETIRE_RAW//,/ }"
for token in ${RETIRE_TOKENS[@]+"${RETIRE_TOKENS[@]}"}; do
  if ! [[ "${token}" =~ ^([0-9]{4})-([0-9]{4})$ ]] ||
    [ "$((10#${BASH_REMATCH[2]}))" -ne "$((10#${BASH_REMATCH[1]} + 1))" ]; then
    echo "::error::build-education-rollup: CONTENT_GATE_RETIRE_EDUCATION_YEARS: \"${token}\" is not a program year (YYYY-YYYY)" >&2
    exit 1
  fi
  printf '%s\n' "${token}" >>"${WORK}/retired"
done
LC_ALL=C sort -u -o "${WORK}/retired" "${WORK}/retired"
RETIRED="$(paste -sd, - <"${WORK}/retired")"
if [ -n "${RETIRED}" ]; then
  echo "::warning::build-education-rollup: CONTENT_GATE_RETIRE_EDUCATION_YEARS retires ${RETIRED}: the rollup may drop them without refusing" >&2
  echo "- **Education program years retired by override** (CONTENT_GATE_RETIRE_EDUCATION_YEARS, #3337): ${RETIRED}" >>"${SUMMARY}"
  # In a workflow run the override is kept in runs/<id>/, its own file: the
  # written.jsonl readers refuse any line that is not an upload. Before any
  # read or upload, so an unrecorded override builds nothing. The
  # "retired-years record" tests in educationRollupPipeline.test.ts.
  if [ -n "${GITHUB_RUN_ID:-}" ]; then
    if ! [[ "${GITHUB_RUN_ID}" =~ ^[0-9A-Za-z_-]+$ ]]; then
      echo "::error::build-education-rollup: GITHUB_RUN_ID '${GITHUB_RUN_ID}' is not a run id; the retired-education-years record cannot be written" >&2
      exit 1
    fi
    RETIRED_RECORD="gs://${BUCKET}/runs/${GITHUB_RUN_ID}/retired-education-years.json"
    jq -Rn --arg run "${GITHUB_RUN_ID}" \
      '{kind: "retired-education-years", runId: $run, programYears: [inputs]}' \
      <"${WORK}/retired" >"${WORK}/retired-education-years.json"
    if ! "${GCLOUD}" storage cp --content-type="application/json" \
      "${WORK}/retired-education-years.json" "${RETIRED_RECORD}"; then
      echo "::error::build-education-rollup: could not write ${RETIRED_RECORD}; not building with an unrecorded override" >&2
      exit 1
    fi
  fi
fi

# `ls`, telling "nothing there" (exit 3) from a real error (exit 1).
list() {
  if "${GCLOUD}" storage ls "$1" >"${WORK}/ls.out" 2>"${WORK}/ls.err"; then
    return 0
  fi
  if grep -Eq "${NO_MATCH}" "${WORK}/ls.err"; then
    return 3
  fi
  cat "${WORK}/ls.err" >&2
  echo "::error::build-education-rollup: could not list $1" >&2
  exit 1
}

# `cp`, telling "no such object" (return 3) from a real error (exit 1).
copy_tolerant() {
  if "${GCLOUD}" storage cp "$@" 2>"${WORK}/cp.err"; then
    return 0
  fi
  if grep -Eq "${NO_MATCH}" "${WORK}/cp.err"; then
    return 3
  fi
  cat "${WORK}/cp.err" >&2
  echo "::error::build-education-rollup: could not copy $1" >&2
  exit 1
}

# 1. The ledger history, whole, into the seed directory (#2102).
LEDGER="${EDUCATION_LEDGER_DIR:-${WORK}/ledger}"
mkdir -p "${LEDGER}"
set +e
list "gs://${RAW_SOURCE_BUCKET}/raw-education-ledger/**"
rc=$?
set -e
: >"${WORK}/ledger.expected"
if [ "${rc}" -eq 0 ]; then
  sed -n -E 's#^gs://[^/]+/raw-education-ledger/(.*[^/])$#\1#p' "${WORK}/ls.out" |
    LC_ALL=C sort >"${WORK}/ledger.expected"
fi
# #2695, #3313: a listing that misses a ledger year the previous index names
# (all of them, or only some) would drop that year from the rollup. Refuse
# before any transfer, so the previous copy stands. Enforced by the two
# "previous copy stands" tests in educationRollupPipeline.test.ts.
set +e
copy_tolerant "${DEST}index.json" "${WORK}/prev-index.json"
prev_rc=$?
set -e
if [ "${prev_rc}" -eq 0 ]; then
  if ! jq -r '.programYears[] | select(.source == "ledger-history") | .programYear' \
    "${WORK}/prev-index.json" >"${WORK}/ledger.prev-years"; then
    echo "::error::build-education-rollup: could not read the ledger years from the previous ${DEST}index.json" >&2
    exit 1
  fi
  dropped="$(LC_ALL=C comm -23 \
    <(LC_ALL=C sort -u "${WORK}/ledger.prev-years") \
    <(cut -d/ -f1 "${WORK}/ledger.expected" | LC_ALL=C sort -u) |
    LC_ALL=C comm -23 - "${WORK}/retired" | paste -sd, -)"
  if [ -n "${dropped}" ]; then
    echo "::error::build-education-rollup: raw-education-ledger/ in ${RAW_SOURCE_BUCKET} lists no files for ${dropped}, which the previous index names; not rebuilding without them, the previous copy stands" >&2
    # Each daily run stages one new date. Two or more staged since the
    # index's asOf mean the run before this one did not rebuild either, so
    # the workflow fails the job on refusal_persists. No asOf, or a failed
    # listing, cannot show the refusal is new: flag it too. Enforced by the
    # "refusal_persists" tests in educationRollupPipeline.test.ts.
    as_of="$(jq -r '.asOf // empty' "${WORK}/prev-index.json")"
    set +e
    (list "gs://${BUCKET}/snapshots/*/all-districts-rankings.json")
    list_rc=$?
    set -e
    : >"${WORK}/ls.dates"
    if [ "${list_rc}" -eq 0 ]; then
      sed -n -E 's#^gs://[^/]+/snapshots/([0-9]{4}-[0-9]{2}-[0-9]{2})/all-districts-rankings\.json$#\1#p' \
        "${WORK}/ls.out" >"${WORK}/ls.dates"
    fi
    newer="$(awk -v a="${as_of}" '$0 > a' "${WORK}/ls.dates" | wc -l | tr -d ' ')"
    if [ -z "${as_of}" ] || [ "${list_rc}" -eq 1 ] || [ "${newer}" -ge 2 ]; then
      seen="${newer} snapshot dates since its asOf ${as_of:-none}"
      [ "${list_rc}" -ne 1 ] || seen="the snapshot listing failed; asOf ${as_of:-none}"
      echo "::error::build-education-rollup: the rollup has been refused for more than one run, or cannot show otherwise (${seen}); restore raw-education-ledger/ for ${dropped}, or retire them with CONTENT_GATE_RETIRE_EDUCATION_YEARS" >&2
      echo "refusal_persists=true" >>"${GITHUB_OUTPUT:-/dev/null}"
    fi
    exit 1
  fi
fi
if [ "${rc}" -eq 0 ]; then
  "${GCLOUD}" storage rsync -r --checksums-only \
    "gs://${RAW_SOURCE_BUCKET}/raw-education-ledger/" "${LEDGER}/"
  # A seeded file with no object (a ledger file deleted or renamed since the
  # seed was saved) would be rolled up as if it were current: remove it.
  (cd "${LEDGER}" && find . -type f | sed 's#^\./##' | LC_ALL=C sort) >"${WORK}/ledger.local"
  while IFS= read -r stale; do
    rm -f "${LEDGER:?}/${stale}"
  done < <(LC_ALL=C comm -13 "${WORK}/ledger.expected" "${WORK}/ledger.local")
  find "${LEDGER}" -mindepth 1 -type d -empty -delete
  missing="$(LC_ALL=C comm -23 "${WORK}/ledger.expected" "${WORK}/ledger.local" | wc -l | tr -d ' ')"
  if [ "${missing}" -ne 0 ]; then
    echo "::error::build-education-rollup: ${missing} raw-education-ledger/ objects did not land in ${LEDGER}" >&2
    exit 1
  fi
else
  # No ledger in the bucket: a seed from an earlier one must not stand in.
  find "${LEDGER}" -mindepth 1 -delete
  echo "::warning::build-education-rollup: no raw-education-ledger/ in ${RAW_SOURCE_BUCKET}; the ledger years (2003-04 → 2018-19) are not rolled up" >&2
fi

# 2. The staged snapshot dates (every date has rankings), then the plan.
set +e
list "gs://${BUCKET}/snapshots/*/all-districts-rankings.json"
rc=$?
set -e
if [ "${rc}" -ne 0 ]; then
  echo "::error::build-education-rollup: no staged all-districts-rankings.json; no snapshot dates to read" >&2
  exit 1
fi
sed -n -E 's#^gs://[^/]+/snapshots/([0-9]{4}-[0-9]{2}-[0-9]{2})/all-districts-rankings\.json$#\1#p' \
  "${WORK}/ls.out" |
  "${TSX}" "${BUILDER}" plan --ledger "${LEDGER}" >"${WORK}/plan.tsv"

# 3. Per program year: its rankings, and for a reports PY the newest date
#    that has reports.
while IFS=$'\t' read -r PY SOURCE RANKINGS CANDIDATES; do
  [ -n "${PY}" ] || continue
  IN="${WORK}/inputs/${PY}"
  mkdir -p "${IN}"
  if [ "${RANKINGS}" != "-" ]; then
    "${GCLOUD}" storage cp \
      "gs://${BUCKET}/snapshots/${RANKINGS}/all-districts-rankings.json" "${IN}/"
  fi
  [ "${SOURCE}" = "reports" ] || continue
  [ "${CANDIDATES}" != "-" ] || continue
  IFS=',' read -r -a DATES <<<"${CANDIDATES}"
  for DATE in "${DATES[@]}"; do
    set +e
    list "gs://${BUCKET}/snapshots/${DATE}/district_*_reports.json"
    rc=$?
    set -e
    [ "${rc}" -eq 0 ] || continue
    mkdir -p "${IN}/reports"
    "${GCLOUD}" storage cp \
      "gs://${BUCKET}/snapshots/${DATE}/district_*_reports.json" "${IN}/reports/"
    printf '%s\n' "${DATE}" >"${IN}/reports-date"
    break
  done
done <"${WORK}/plan.tsv"

# 4. Each PY's own regions; without them, no region rollups.
REGION_HISTORY=1
if ! "${GCLOUD}" storage cp "gs://${BUCKET}/config/district-region-history.json" \
  "${WORK}/" 2>"${WORK}/cp.err"; then
  if ! grep -Eq "${NO_MATCH}" "${WORK}/cp.err"; then
    cat "${WORK}/cp.err" >&2
    echo "::error::build-education-rollup: could not read config/district-region-history.json" >&2
    exit 1
  fi
  REGION_HISTORY=0
  echo "::warning::build-education-rollup: no config/district-region-history.json; region rollups are null this run" >&2
fi

# 5. The education timeline files already published (#2591). The current PY
#    is the newest reports PY that had reports. A real listing error fails
#    closed; "none yet" is the first run. Read: the current PY's files; the
#    previous PY's while the current has none; any other PY's world.json.
CURRENT=""
for d in "${WORK}"/inputs/*/; do
  [ -f "${d}reports-date" ] || continue
  CURRENT="$(basename "${d}")"
done
TL_IN="${WORK}/timeline-in"
mkdir -p "${TL_IN}"
TL_ARGS=()
if [ -n "${CURRENT}" ]; then
  START="${CURRENT%-*}"
  PRIOR="$((START - 1))-${START}"
  set +e
  list "gs://${BUCKET}/${TIMELINE_ROOT}/**"
  rc=$?
  set -e
  : >"${WORK}/timeline.names"
  if [ "${rc}" -eq 0 ]; then
    sed -n -E "s#^gs://[^/]+/${TIMELINE_ROOT}/([0-9]{4}-[0-9]{4})/[^/]+\.json\$#\1#p" \
      "${WORK}/ls.out" | LC_ALL=C sort | uniq -c >"${WORK}/timeline.names"
  fi
  cp "${WORK}/ls.out" "${WORK}/timeline.ls"
  mkdir -p "${TL_IN}/${CURRENT}"
  if grep -q " ${CURRENT}\$" "${WORK}/timeline.names"; then
    "${GCLOUD}" storage cp "gs://${BUCKET}/${TIMELINE_ROOT}/${CURRENT}/*.json" "${TL_IN}/${CURRENT}/"
  fi
  # Every other PY contributes its world.json (its row in the index). Only
  # "no such object" is tolerated; any other transfer error fails closed.
  while read -r _ other; do
    [ -n "${other}" ] || continue
    [ "${other}" != "${CURRENT}" ] || continue
    mkdir -p "${TL_IN}/${other}"
    set +e
    copy_tolerant "gs://${BUCKET}/${TIMELINE_ROOT}/${other}/world.json" "${TL_IN}/${other}/"
    set -e
  done <"${WORK}/timeline.names"
  # The last published index, read in step 1: a PY whose files cannot be
  # read keeps its row.
  TL_ARGS=(--timeline-in "${TL_IN}" --timeline-current "${CURRENT}")
  if [ "${prev_rc}" -eq 0 ]; then
    TL_ARGS+=(--previous-index "${WORK}/prev-index.json")
  fi
fi

run_builder() {
  "${TSX}" "${BUILDER}" build \
    ${TL_ARGS[@]+"${TL_ARGS[@]}"} \
    --ledger "${LEDGER}" \
    --inputs "${WORK}/inputs" \
    --region-history "${WORK}/district-region-history.json" \
    --out "${WORK}/out" >"${WORK}/summary.json"
}
run_builder

# 5a. An earlier PY whose rollup date is newer than its timeline (its June 30
#     close collected after the new year began, #3321), or at its asOf with
#     other world totals (#3367), or whose ghosts in the current PY's files
#     disagree with its rollup (#3399), is folded only over
#     its whole prefix: a partial read would overwrite the unread entities'
#     history. The builder names those PYs; read each in full and build
#     again. The "#3321" tests in educationRollupPipeline.test.ts.
FULL=()
if [ -n "${CURRENT}" ] && [ -s "${WORK}/out/needs-full.txt" ]; then
  while IFS= read -r py; do
    if ! [[ "${py}" =~ ^[0-9]{4}-[0-9]{4}$ ]] || ! [[ "${py}" < "${CURRENT}" ]]; then
      echo "::error::build-education-rollup: '${py}' is not a program year before ${CURRENT}; refusing to read it in full, nothing uploaded" >&2
      exit 1
    fi
    listed="$(awk -v p="${py}" '$2 == p { print $1 }' "${WORK}/timeline.names")"
    if [ -z "${listed}" ]; then
      echo "::error::build-education-rollup: '${py}' has no files in the ${TIMELINE_ROOT}/ listing; refusing to read it in full, nothing uploaded" >&2
      exit 1
    fi
    mkdir -p "${TL_IN}/${py}"
    if ! "${GCLOUD}" storage cp "gs://${BUCKET}/${TIMELINE_ROOT}/${py}/*.json" "${TL_IN}/${py}/"; then
      echo "::error::build-education-rollup: could not read ${TIMELINE_ROOT}/${py}/ in full; nothing uploaded" >&2
      exit 1
    fi
    # Every listed object must land, or the fold would rewrite an unread
    # entity's file with only the new point (a list/copy race).
    landed="$(find "${TL_IN}/${py}" -maxdepth 1 -type f -name '*.json' | wc -l | tr -d ' ')"
    if [ "${landed}" -ne "${listed}" ]; then
      echo "::error::build-education-rollup: ${landed} of the ${listed} listed ${TIMELINE_ROOT}/${py}/ files landed; refusing to fold ${py}, nothing uploaded" >&2
      exit 1
    fi
    FULL+=("${py}")
  done <"${WORK}/out/needs-full.txt"
  if [ "${#FULL[@]}" -gt 0 ]; then
    TL_ARGS+=(--timeline-full "$(IFS=,; echo "${FULL[*]}")")
    rm -rf "${WORK}/out"
    run_builder
  fi
fi

# 5b. An entity file with no prior-year ghost (it first reported after the
#     year was seeded, or last year's file appeared later) takes the ONE
#     prior-year file of the same name. The builder names those files; fetch
#     the ones the prior year's prefix holds, in one transfer, and build again.
if [ -n "${CURRENT}" ] && [ -s "${WORK}/out/needs-prior.txt" ]; then
  sed -n -E "s#^gs://[^/]+/${TIMELINE_ROOT}/${PRIOR}/([^/]+\\.json)\$#\\1#p" \
    "${WORK}/timeline.ls" | LC_ALL=C sort >"${WORK}/prior.has"
  LC_ALL=C sort "${WORK}/out/needs-prior.txt" >"${WORK}/prior.want"
  FETCH=()
  while IFS= read -r name; do
    [ -f "${TL_IN}/${PRIOR}/${name}" ] && continue
    FETCH+=("gs://${BUCKET}/${TIMELINE_ROOT}/${PRIOR}/${name}")
  done < <(LC_ALL=C comm -12 "${WORK}/prior.has" "${WORK}/prior.want")
  if [ "${#FETCH[@]}" -gt 0 ]; then
    mkdir -p "${TL_IN}/${PRIOR}"
    "${GCLOUD}" storage cp "${FETCH[@]}" "${TL_IN}/${PRIOR}/"
    rm -rf "${WORK}/out"
    run_builder
  fi
fi

# 5c. The current PY's entity files the fold left with no point (#3320): left
#     in place, the next run would read the stale point back. Checked here,
#     before any upload: each must be one region or district file of the
#     current PY, or of an earlier PY read in full and refolded (#3387),
#     that the listing holds, named exactly (no glob, no prefix).
#     world.json never empties (the fold refuses a date with no district).
#     Enforced by the "#3320" and "#3387" tests in educationRollupPipeline.test.ts.
REMOVE=()
if [ -n "${CURRENT}" ] && [ -s "${WORK}/out/timeline-removed.txt" ]; then
  YEARS="${CURRENT}"
  for py in ${FULL[@]+"${FULL[@]}"}; do
    YEARS="${YEARS}|${py}"
  done
  REMOVABLE="^(${YEARS})/(region|district)-[A-Za-z0-9]+\\.json\$"
  while IFS= read -r rel; do
    if ! [[ "${rel}" =~ ${REMOVABLE} ]]; then
      echo "::error::build-education-rollup: '${rel}' is not a region or district timeline file of ${YEARS//|/, }; refusing to remove it, nothing uploaded" >&2
      exit 1
    fi
    url="gs://${BUCKET}/${TIMELINE_ROOT}/${rel}"
    grep -qxF "${url}" "${WORK}/timeline.ls" || continue
    REMOVE+=("${url}")
  done <"${WORK}/out/timeline-removed.txt"
fi
# #3350: without region history every region rollup is null, so a region
# file looks emptied when it is not. Fail closed: nothing removed, nothing
# uploaded, the previous copy stands. A removal the builder held back over
# the ceiling counts too (#3433). The "#3350" region history tests.
HELD=0
if [ -s "${WORK}/out/timeline-held.txt" ]; then
  HELD="$(wc -l <"${WORK}/out/timeline-held.txt" | tr -d ' ')"
fi
if [ "${REGION_HISTORY}" -eq 0 ] && { [ "${#REMOVE[@]}" -gt 0 ] || [ "${HELD}" -gt 0 ]; }; then
  echo "::error::build-education-rollup: no config/district-region-history.json, and the fold would remove ${#REMOVE[@]} timeline file(s) and held back ${HELD}; refusing, nothing uploaded" >&2
  exit 1
fi

# 6. Upload through the wrapper, so every object lands in the run manifest
#    (#1762, ADR-015 P5). Program years first, the index (which names them)
#    last. derived/ is outside PROMOTED_PREFIXES: recorded, never promoted.
export GCLOUD
UPLOAD=(bash "${REPO}/scripts/pipeline/gcs-upload.sh" education-rollup cp --content-type="application/json")
years=()
while IFS= read -r f; do
  years+=("${f}")
done < <(find "${WORK}/out" -maxdepth 1 -type f -name '[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9].json' | LC_ALL=C sort)
"${UPLOAD[@]}" "${years[@]}" "${DEST}"
# The timeline entity files this run changed (a PY prefix at a time), before
# the index that names them.
if [ -d "${WORK}/out/timeline" ]; then
  for pydir in "${WORK}"/out/timeline/*/; do
    [ -d "${pydir}" ] || continue
    entities=()
    while IFS= read -r f; do
      entities+=("${f}")
    done < <(find "${pydir}" -maxdepth 1 -type f -name '*.json' | LC_ALL=C sort)
    [ "${#entities[@]}" -gt 0 ] || continue
    "${UPLOAD[@]}" "${entities[@]}" "gs://${BUCKET}/${TIMELINE_ROOT}/$(basename "${pydir}")/"
  done
fi
"${UPLOAD[@]}" "${WORK}/out/index.json" "${DEST}"

# 7. Remove the emptied files (5c), last: a failure leaves the uploads in
#    place and the next run, folding the same files, removes them again.
#    Through gcs-remove.sh: staging only, exact objects, each one logged in
#    RUN_REMOVALS_FILE before it goes (#2232).
#    In a workflow run (GITHUB_RUN_ID), the record is
#    runs/<id>/removed-a<attempt>.jsonl: one per attempt, so "Re-run all
#    jobs" never replaces an earlier attempt's lines (#3350).
#    Daily runs this script on its own runner, which no workflow step
#    publishes the record from, so: with no local record yet, start from the
#    published one (read error = no removal, never an overwrite), then
#    publish it again. The "run record" tests in educationRollupPipeline.test.ts.
if [ "${#REMOVE[@]}" -gt 0 ]; then
  RUN_RECORD=""
  if [ -n "${GITHUB_RUN_ID:-}" ] && [ -n "${RUN_REMOVALS_FILE:-}" ]; then
    if [ -z "${GITHUB_RUN_ATTEMPT:-}" ]; then
      echo "::error::build-education-rollup: GITHUB_RUN_ID is set but GITHUB_RUN_ATTEMPT is not; not removing without a run record to name" >&2
      exit 1
    fi
    RUN_RECORD="gs://${BUCKET}/runs/${GITHUB_RUN_ID}/removed-a${GITHUB_RUN_ATTEMPT}.jsonl"
    if [ ! -s "${RUN_REMOVALS_FILE}" ]; then
      mkdir -p "$(dirname "${RUN_REMOVALS_FILE}")"
      set +e
      copy_tolerant "${RUN_RECORD}" "${RUN_REMOVALS_FILE}"
      set -e
    fi
  fi
  for url in "${REMOVE[@]}"; do
    echo "build-education-rollup: removing ${url}: the fold left it no point (#3320)" >&2
  done
  if ! bash "${REPO}/scripts/pipeline/gcs-remove.sh" education-rollup "${REMOVE[@]}"; then
    echo "::error::build-education-rollup: could not remove ${#REMOVE[@]} emptied timeline file(s); the next run removes them" >&2
    exit 1
  fi
  if [ -n "${RUN_RECORD}" ] &&
    ! "${GCLOUD}" storage cp --content-type="application/x-ndjson" \
      "${RUN_REMOVALS_FILE}" "${RUN_RECORD}"; then
    echo "::error::build-education-rollup: removed ${#REMOVE[@]} emptied timeline file(s) but could not publish ${RUN_RECORD}" >&2
    exit 1
  fi
fi

# The builder names every emptied file; only those the listing held were
# removed (5c), so the count is what was removed (#3350).
jq -c --argjson n "${#REMOVE[@]}" '.timelinesRemoved = $n' \
  "${WORK}/summary.json" >"${WORK}/summary.out"
mv "${WORK}/summary.out" "${WORK}/summary.json"
jq -r '
  "- **Education rollup** (staging derived/, #1801): \(.programYears) program years (\(.first) → \(.last)), " +
  "\(.omitted) omitted, reports as of \(.asOf // "none"); \(.timelinesWritten // 0) timeline file(s) written (#2591), \(.timelinesRemoved // 0) removed (#3320); \(.rawBytes) B raw, \(.gzipBytes) B gzip " +
  "(largest object \(.maxGzipBytes) B gzip)"' \
  "${WORK}/summary.json" >>"${SUMMARY}"
cat "${WORK}/summary.json"
