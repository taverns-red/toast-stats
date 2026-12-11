#!/usr/bin/env bash
# Copy the raw CSVs of the given dates to the offsite bucket (#3478).
#
# Usage: scripts/pipeline/offsite-raw-csv.sh <source-bucket> <date>...
#
# The daily raw CSVs are the one dataset we can't rebuild: Toastmasters
# serves only today and the month-end closes. For each date, staging's
# raw-csv/<date>/ is copied to gs://$OFFSITE_RAW_CSV_BUCKET/raw-csv/<date>/
# (the same key), bucket to bucket:
#   gcloud storage rsync -r --no-clobber gs://<src>/raw-csv/<d>/ gs://<off>/raw-csv/<d>/
# --no-clobber: an object already offsite is kept, never overwritten. rsync
# never deletes at the destination without --delete-unmatched-destination-
# objects, which is never passed. Only the dates given are copied, never the
# whole prefix (backfill-raw-csv-offsite.sh does that, once).
#
# After a date's copy succeeds, offsite-manifest.sh writes its verified
# manifest, gs://$OFFSITE_RAW_CSV_BUCKET/raw-csv-manifests/<date>.json
# (#3080), create only and best effort. See that script.
#
# Each date's copy is cut off after OFFSITE_RAW_CSV_TIMEOUT seconds (default
# 300), so a stalled or endlessly retrying gcloud cannot hold the daily past
# its 30-minute job limit.
#
# Never fails the caller: a failed or timed-out copy (no raw for the date, a
# transport error, a missing bucket or permission) is a `::warning::` and a summary
# line, and the next date still goes. OFFSITE_RAW_CSV_BUCKET empty: a
# `::notice::` and a summary line, nothing called. The same bucket as the
# source: a warning, nothing called.
#
# Env: GCLOUD (default `gcloud`), GITHUB_STEP_SUMMARY (a line per date),
#      OFFSITE_RAW_CSV_BUCKET (default in raw-source-config.sh),
#      OFFSITE_RAW_CSV_TIMEOUT (seconds per date, default 300; a positive
#      integer, else a usage error),
#      OFFSITE_MANIFEST_BUDGET (seconds for one date's manifest step,
#      default 90; see offsite-manifest.sh).
# Output: nothing on stdout (R4). Exit codes: 0 always, 2 usage.
set -euo pipefail

usage() {
  echo "usage: offsite-raw-csv.sh <source-bucket> <date>..." >&2
  exit 2
}

SRC="${1:-}"
[ -n "${SRC}" ] && [ "$#" -ge 2 ] || usage
shift
for d in "$@"; do
  [[ "${d}" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || usage
done

TIMEOUT="${OFFSITE_RAW_CSV_TIMEOUT:-300}"
[[ "${TIMEOUT}" =~ ^[1-9][0-9]*$ ]] || usage
# Checked here too, so a bad value fails before any copy (#3080).
[[ "${OFFSITE_MANIFEST_BUDGET:-90}" =~ ^[1-9][0-9]*$ ]] || usage

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=raw-source-config.sh
source "${REPO}/scripts/pipeline/raw-source-config.sh"
GCLOUD="${GCLOUD:-gcloud}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"
OFFSITE_BUCKET="${OFFSITE_RAW_CSV_BUCKET}"
LABEL='- **Offsite raw-csv copy** (#3478):'

if [ -z "${OFFSITE_BUCKET}" ]; then
  echo "::notice::OFFSITE_RAW_CSV_BUCKET is empty; the offsite raw-csv copy is skipped (#3478)" >&2
  echo "${LABEL} skipped, OFFSITE_RAW_CSV_BUCKET is empty" >>"${SUMMARY}"
  exit 0
fi
if [ "${OFFSITE_BUCKET}" = "${SRC}" ]; then
  echo "::warning::OFFSITE_RAW_CSV_BUCKET is the source bucket (${SRC}); the offsite raw-csv copy is skipped (#3478)" >&2
  echo "${LABEL} ⚠️ skipped, OFFSITE_RAW_CSV_BUCKET is the source bucket" >>"${SUMMARY}"
  exit 0
fi

# shellcheck source=with-timeout.sh
source "${REPO}/scripts/pipeline/with-timeout.sh"

for d in "$@"; do
  rc=0
  with_timeout "${TIMEOUT}" "${GCLOUD}" storage rsync -r --no-clobber \
    "gs://${SRC}/raw-csv/${d}/" "gs://${OFFSITE_BUCKET}/raw-csv/${d}/" || rc=$?
  if [ "${rc}" = 0 ]; then
    echo "${LABEL} raw-csv/${d}/ copied to gs://${OFFSITE_BUCKET}" >>"${SUMMARY}"
    OFFSITE_RAW_CSV_BUCKET="${OFFSITE_BUCKET}" GCLOUD="${GCLOUD}" \
      GITHUB_STEP_SUMMARY="${SUMMARY}" \
      bash "${REPO}/scripts/pipeline/offsite-manifest.sh" "${SRC}" "${d}" || true
    continue
  fi
  why="failed (exit ${rc})"
  if [ "${rc}" = 124 ]; then why="timed out after ${TIMEOUT} s"; fi
  echo "::warning::The copy of raw-csv/${d}/ to the offsite bucket gs://${OFFSITE_BUCKET} ${why}; the daily goes on, re-run the backfill to catch up (#3478)" >&2
  echo "${LABEL} ⚠️ FAILED for raw-csv/${d}/ (gs://${OFFSITE_BUCKET}, ${why}); see the step log" >>"${SUMMARY}"
done
exit 0
