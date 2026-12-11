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
# After a date's copy succeeds, its manifest (#3080): both sides are listed
# (`objects list ... --format=json`), and scripts/pipeline/offsite-manifest.jq
# checks that offsite holds exactly staging's objects with the same size,
# md5 and crc32c. Only then is gs://$OFFSITE_RAW_CSV_BUCKET/raw-csv-manifests/
# <date>.json created, the last write for the date, with each object's
# staging and offsite generations. --no-clobber makes it create only. A
# manifest already there is kept. A partial or mismatched copy gets none:
# a warning with a reason code and a count. The quarterly restore drill
# (raw-csv-restore-drill.yml) fails on a recent date without a manifest.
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
#      integer, else a usage error).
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

FLAG="$(mktemp)"
rm -f "${FLAG}"
WORK=""
cleanup() {
  rm -f "${FLAG}"
  [ -z "${WORK}" ] || rm -rf "${WORK}"
  return 0
}
trap cleanup EXIT

# Run "$@", killing it after TIMEOUT seconds; 124 when it was killed, as
# coreutils `timeout` returns. Pure bash, because macOS has no `timeout`.
# The watchdog's stdio goes to /dev/null so no stray `sleep` holds the
# caller's pipes open.
with_timeout() {
  local pid dog rc=0
  "$@" &
  pid=$!
  (
    sleep "${TIMEOUT}" &
    s=$!
    trap 'kill "${s}" 2>/dev/null; exit 0' TERM
    wait "${s}"
    : >"${FLAG}"
    pkill -TERM -P "${pid}" 2>/dev/null || true
    kill -TERM "${pid}" 2>/dev/null || true
  ) </dev/null >/dev/null 2>&1 &
  dog=$!
  wait "${pid}" || rc=$?
  kill -TERM "${dog}" 2>/dev/null || true
  wait "${dog}" 2>/dev/null || true
  # (A command that finished just as the watchdog fired keeps its status.)
  if [ -e "${FLAG}" ] && [ "${rc}" != 0 ]; then
    rm -f "${FLAG}"
    return 124
  fi
  rm -f "${FLAG}"
  return "${rc}"
}

MLABEL='- **Offsite raw-csv manifest** (#3080):'

# The manifest of date $1 (#3080), written only when every offsite object
# matches staging. A warning and a summary line otherwise; never a failure.
no_manifest() {
  echo "::warning::raw-csv/$1/ offsite is not verified ($2); no manifest written, so the restore drill will report the date (#3080)" >&2
  echo "${MLABEL} ⚠️ NOT WRITTEN for raw-csv/$1/ ($2)" >>"${SUMMARY}"
}

write_manifest() {
  local d="$1" name="raw-csv-manifests/$1.json" verdict code
  local src_json="${WORK}/src.json" off_json="${WORK}/off.json"
  local have="${WORK}/have.json" body="${WORK}/manifest.json"
  # Written once: a manifest already there is kept as it is.
  if ! with_timeout "${GCLOUD}" storage objects list \
    "gs://${OFFSITE_BUCKET}/${name}" --format=json >"${have}"; then
    no_manifest "${d}" "list-failed"
    return 0
  fi
  case "$(jq 'length' "${have}" 2>/dev/null || echo unreadable)" in
    0) ;;
    unreadable)
      no_manifest "${d}" "list-failed"
      return 0
      ;;
    *)
      echo "${MLABEL} ${name} already there" >>"${SUMMARY}"
      return 0
      ;;
  esac
  if ! with_timeout "${GCLOUD}" storage objects list \
    "gs://${SRC}/raw-csv/${d}/**" --format=json >"${src_json}" ||
    ! with_timeout "${GCLOUD}" storage objects list \
      "gs://${OFFSITE_BUCKET}/raw-csv/${d}/**" --format=json >"${off_json}"; then
    no_manifest "${d}" "list-failed"
    return 0
  fi
  if ! jq -n --slurpfile s "${src_json}" --slurpfile o "${off_json}" \
    --arg d "${d}" --arg src "${SRC}" --arg off "${OFFSITE_BUCKET}" \
    --arg now "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    -f "${REPO}/scripts/pipeline/offsite-manifest.jq" >"${body}"; then
    no_manifest "${d}" "verify-failed"
    return 0
  fi
  code="$(jq -r '.error // ""' "${body}")"
  if [ -n "${code}" ]; then
    no_manifest "${d}" "${code}: $(jq -r '.count' "${body}")"
    return 0
  fi
  verdict="$(jq -r '.objectCount' "${body}")"
  # Last write for the date. --no-clobber makes gcloud send
  # ifGenerationMatch=0, so it can only create (copy_util.
  # get_generation_match_value, Cloud SDK 583).
  if ! with_timeout "${GCLOUD}" storage cp --no-clobber \
    --content-type=application/json "${body}" "gs://${OFFSITE_BUCKET}/${name}"; then
    no_manifest "${d}" "upload-failed"
    return 0
  fi
  echo "${MLABEL} raw-csv/${d}/ verified (${verdict} objects), ${name} written" >>"${SUMMARY}"
}

WORK="$(mktemp -d)"

for d in "$@"; do
  rc=0
  with_timeout "${GCLOUD}" storage rsync -r --no-clobber \
    "gs://${SRC}/raw-csv/${d}/" "gs://${OFFSITE_BUCKET}/raw-csv/${d}/" || rc=$?
  if [ "${rc}" = 0 ]; then
    echo "${LABEL} raw-csv/${d}/ copied to gs://${OFFSITE_BUCKET}" >>"${SUMMARY}"
    write_manifest "${d}"
    continue
  fi
  why="failed (exit ${rc})"
  if [ "${rc}" = 124 ]; then why="timed out after ${TIMEOUT} s"; fi
  echo "::warning::The copy of raw-csv/${d}/ to the offsite bucket gs://${OFFSITE_BUCKET} ${why}; the daily goes on, re-run the backfill to catch up (#3478)" >&2
  echo "${LABEL} ⚠️ FAILED for raw-csv/${d}/ (gs://${OFFSITE_BUCKET}, ${why}); see the step log" >>"${SUMMARY}"
done
exit 0
