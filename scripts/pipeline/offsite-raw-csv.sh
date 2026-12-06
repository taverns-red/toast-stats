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
# Never fails the caller: a failed copy (no raw for the date, a transport
# error, a missing bucket or permission) is a `::warning::` and a summary
# line, and the next date still goes. OFFSITE_RAW_CSV_BUCKET empty: a
# `::notice::` and a summary line, nothing called. The same bucket as the
# source: a warning, nothing called.
#
# Env: GCLOUD (default `gcloud`), GITHUB_STEP_SUMMARY (a line per date),
#      OFFSITE_RAW_CSV_BUCKET (default in raw-source-config.sh).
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

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=raw-source-config.sh
source "${REPO}/scripts/pipeline/raw-source-config.sh"
GCLOUD="${GCLOUD:-gcloud}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"
DST="${OFFSITE_RAW_CSV_BUCKET}"
LABEL='- **Offsite raw-csv copy** (#3478):'

if [ -z "${DST}" ]; then
  echo "::notice::OFFSITE_RAW_CSV_BUCKET is empty; the offsite raw-csv copy is skipped (#3478)" >&2
  echo "${LABEL} skipped, OFFSITE_RAW_CSV_BUCKET is empty" >>"${SUMMARY}"
  exit 0
fi
if [ "${DST}" = "${SRC}" ]; then
  echo "::warning::OFFSITE_RAW_CSV_BUCKET is the source bucket (${SRC}); the offsite raw-csv copy is skipped (#3478)" >&2
  echo "${LABEL} ⚠️ skipped, OFFSITE_RAW_CSV_BUCKET is the source bucket" >>"${SUMMARY}"
  exit 0
fi

for d in "$@"; do
  if "${GCLOUD}" storage rsync -r --no-clobber \
    "gs://${SRC}/raw-csv/${d}/" "gs://${DST}/raw-csv/${d}/"; then
    echo "${LABEL} raw-csv/${d}/ copied to gs://${DST}" >>"${SUMMARY}"
  else
    echo "::warning::Could not copy raw-csv/${d}/ to the offsite bucket gs://${DST}; the daily goes on, re-run the backfill to catch up (#3478)" >&2
    echo "${LABEL} ⚠️ FAILED for raw-csv/${d}/ (gs://${DST}); see the step log" >>"${SUMMARY}"
  fi
done
exit 0
