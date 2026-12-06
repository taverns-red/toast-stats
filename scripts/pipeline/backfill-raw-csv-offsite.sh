#!/usr/bin/env bash
# One-time backfill of staging's whole raw-csv/ into the offsite bucket (#3478).
#
# Usage: scripts/pipeline/backfill-raw-csv-offsite.sh [--dry-run] <source-bucket>
#   e.g. scripts/pipeline/backfill-raw-csv-offsite.sh --dry-run toast-stats-data-staging
#
# The daily copies each new date (offsite-raw-csv.sh); this catches up the
# history, and is safe to re-run after a failed daily copy:
#   gcloud storage rsync -r --no-clobber [--dry-run] gs://<src>/raw-csv/ gs://<off>/raw-csv/
# --no-clobber keeps any object already offsite; rsync never deletes at the
# destination (no --delete-unmatched-destination-objects). --dry-run lists
# what would be copied and writes nothing.
#
# After a real copy, every staging raw-csv/ object name is checked to be
# present offsite (the offsite bucket may hold more: it is append-only).
# Names only, not bytes: a --no-clobber copy keeps an older offsite object
# of the same name. The counts go to stderr.
#
# Operator-run, so failures are loud: a failed copy or listing, or any
# object missing offsite, is an `::error::` and exit 1.
# OFFSITE_RAW_CSV_BUCKET empty: a `::notice::`, nothing called, exit 0.
#
# Env: GCLOUD (default `gcloud`), OFFSITE_RAW_CSV_BUCKET (default in
#      raw-source-config.sh).
# Output: nothing on stdout (R4). Exit codes: 0 done · 1 failed · 2 usage.
set -euo pipefail

usage() {
  echo "usage: backfill-raw-csv-offsite.sh [--dry-run] <source-bucket>" >&2
  exit 2
}

DRY_RUN=0
if [ "${1:-}" = "--dry-run" ]; then
  DRY_RUN=1
  shift
fi
SRC="${1:-}"
[ -n "${SRC}" ] && [ "$#" -eq 1 ] || usage

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=raw-source-config.sh
source "${REPO}/scripts/pipeline/raw-source-config.sh"
GCLOUD="${GCLOUD:-gcloud}"
OFFSITE_BUCKET="${OFFSITE_RAW_CSV_BUCKET}"

if [ -z "${OFFSITE_BUCKET}" ]; then
  echo "::notice::OFFSITE_RAW_CSV_BUCKET is empty; nothing to back fill (#3478)" >&2
  exit 0
fi
if [ "${OFFSITE_BUCKET}" = "${SRC}" ]; then
  echo "::error::OFFSITE_RAW_CSV_BUCKET is the source bucket (${SRC}) (#3478)" >&2
  exit 1
fi

DRY=()
if [ "${DRY_RUN}" = 1 ]; then
  DRY=(--dry-run)
  echo "backfill: dry run, nothing is written to gs://${OFFSITE_BUCKET}" >&2
fi
if ! "${GCLOUD}" storage rsync -r --no-clobber ${DRY[@]+"${DRY[@]}"} \
  "gs://${SRC}/raw-csv/" "gs://${OFFSITE_BUCKET}/raw-csv/"; then
  echo "::error::backfill: the copy of gs://${SRC}/raw-csv/ to gs://${OFFSITE_BUCKET}/raw-csv/ failed (#3478)" >&2
  exit 1
fi
if [ "${DRY_RUN}" = 1 ]; then
  echo "backfill: dry run done" >&2
  exit 0
fi

WORK="$(mktemp -d)"
cleanup() {
  rm -rf "${WORK}"
  return 0
}
trap cleanup EXIT

# Object names, bucket stripped, one per line, sorted.
names() {
  "${GCLOUD}" storage ls "gs://$1/raw-csv/**" | sed "s|^gs://$1/||" | LC_ALL=C sort -u
}
if ! names "${SRC}" >"${WORK}/src.txt" || ! names "${OFFSITE_BUCKET}" >"${WORK}/dst.txt"; then
  echo "::error::backfill: could not list raw-csv/ in gs://${SRC} or gs://${OFFSITE_BUCKET} to check the copy (#3478)" >&2
  exit 1
fi
TOTAL="$(wc -l <"${WORK}/src.txt" | tr -d ' ')"
MISSING="$(LC_ALL=C comm -23 "${WORK}/src.txt" "${WORK}/dst.txt" | wc -l | tr -d ' ')"
echo "backfill: staging raw-csv objects: ${TOTAL}" >&2
echo "backfill: offsite raw-csv objects: $(wc -l <"${WORK}/dst.txt" | tr -d ' ')" >&2
echo "backfill: staging raw-csv objects present offsite (names checked, not bytes): $((TOTAL - MISSING)) of ${TOTAL}" >&2
if [ "${MISSING}" != 0 ]; then
  echo "::error::backfill: ${MISSING} staging raw-csv object(s) are not in gs://${OFFSITE_BUCKET} (#3478)" >&2
  exit 1
fi
