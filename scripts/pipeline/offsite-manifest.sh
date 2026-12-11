#!/usr/bin/env bash
# Write the offsite raw-csv manifest of each given date (#3080).
#
# Usage: scripts/pipeline/offsite-manifest.sh <source-bucket> <date>...
#
# Called by offsite-raw-csv.sh after a date's copy. For each date, both
# sides are listed (`objects list ... --format=json`), and
# scripts/pipeline/offsite-manifest.jq checks that the offsite bucket holds
# exactly staging's objects with the same size, md5 and crc32c. Only then is
# gs://$OFFSITE_RAW_CSV_BUCKET/raw-csv-manifests/<date>.json created, the
# last write for the date, with each object's staging and offsite
# generations. --no-clobber makes gcloud send ifGenerationMatch=0
# (copy_util.get_generation_match_value, Cloud SDK 583), so it can only
# create. A manifest already there is kept.
#
# One tolerance (#3538): a hand rerun of a past date rewrites staging
# raw-csv/<date>/metadata.json with a new top-level "timestamp", and the
# append-only offsite bucket keeps the first copy. When that object alone
# differs, at the same size, both copies are read at their listed
# generations and checked against their listed md5 (two small objects,
# within the budget below). If they are byte-identical once their one
# top-level timestamp line is removed, and equal as JSON without that key,
# the manifest pins the offsite copy and records "toleratedDrift". Anything
# else is still a mismatch. Their content is never printed.
#
# A time budget per date: every call for the date shares
# OFFSITE_MANIFEST_BUDGET seconds (default 90), and each runs only for what
# is left, so the step adds at most that to the daily (job limit 30 min,
# data-pipeline.yml). A call cut off is a "timed-out" warning.
#
# Best effort: a date that does not verify, or a failed call, is a
# `::warning::` and a summary line with a reason code and a count. The
# quarterly restore drill (raw-csv-restore-drill.yml) fails on a recent
# date without a manifest.
#
# Env: GCLOUD (default `gcloud`), GITHUB_STEP_SUMMARY (a line per date),
#      OFFSITE_RAW_CSV_BUCKET (default in raw-source-config.sh),
#      OFFSITE_MANIFEST_BUDGET (seconds for all of one date's manifest
#      calls together, default 90; a positive integer, else a usage error).
# Output: nothing on stdout (R4). Exit codes: 0 always, 2 usage.
set -euo pipefail

usage() {
  echo "usage: offsite-manifest.sh <source-bucket> <date>..." >&2
  exit 2
}

SRC="${1:-}"
[ -n "${SRC}" ] && [ "$#" -ge 2 ] || usage
shift
for d in "$@"; do
  [[ "${d}" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || usage
done

BUDGET="${OFFSITE_MANIFEST_BUDGET:-90}"
[[ "${BUDGET}" =~ ^[1-9][0-9]*$ ]] || usage

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=raw-source-config.sh
source "${REPO}/scripts/pipeline/raw-source-config.sh"
# shellcheck source=with-timeout.sh
source "${REPO}/scripts/pipeline/with-timeout.sh"
GCLOUD="${GCLOUD:-gcloud}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/null}"
OFFSITE_BUCKET="${OFFSITE_RAW_CSV_BUCKET}"
MLABEL='- **Offsite raw-csv manifest** (#3080):'

if [ -z "${OFFSITE_BUCKET}" ] || [ "${OFFSITE_BUCKET}" = "${SRC}" ]; then
  echo "::notice::no separate offsite bucket; no raw-csv manifest written (#3080)" >&2
  exit 0
fi

WORK="$(mktemp -d)"
cleanup() {
  rm -rf "${WORK}"
  return 0
}
trap cleanup EXIT

DEADLINE=0
# Run a manifest call within what is left of the date's budget.
call() {
  local left=$((DEADLINE - SECONDS))
  [ "${left}" -gt 0 ] || return 124
  with_timeout "${left}" "$@"
}

# The reason code for a failed call: $1 is its exit status.
why() {
  if [ "$1" = 124 ]; then echo timed-out; else echo "$2"; fi
}

no_manifest() {
  echo "::warning::raw-csv/$1/ offsite is not verified ($2); no manifest written, so the restore drill will report the date (#3080)" >&2
  echo "${MLABEL} ⚠️ NOT WRITTEN for raw-csv/$1/ ($2)" >>"${SUMMARY}"
}

# offsite-manifest.jq over the two listings of date $1; $2 the time, $3
# whether metadata.json's timestamp drift is tolerated.
verify() {
  jq -n --slurpfile s "${WORK}/src.json" --slurpfile o "${WORK}/off.json" \
    --arg d "$1" --arg src "${SRC}" --arg off "${OFFSITE_BUCKET}" \
    --arg now "$2" --argjson tol "$3" \
    -f "${REPO}/scripts/pipeline/offsite-manifest.jq"
}

# The top-level timestamp line as the collector writes it
# (JSON.stringify(metadata, null, 2)): digits only, nothing else on the line.
TS_LINE='^[[:space:]]*"timestamp":[[:space:]]*[0-9]+,?[[:space:]]*$'

# Read raw-csv/<date $1>/metadata.json from side $2 (src or off) into
# WORK/meta-$2, at the generation its listing gave, and check the bytes
# against the listed md5. Returns 0, 124 (timed out) or 2 (any other
# failure: the read, or bytes that are not the listed object).
read_listed() {
  local rel="raw-csv/$1/metadata.json" side="$2" bucket gen md5 rc=0
  local out="${WORK}/meta-$2"
  if [ "${side}" = src ]; then bucket="${SRC}"; else bucket="${OFFSITE_BUCKET}"; fi
  gen="$(jq -r --arg n "${rel}" \
    '[.[] | select(.name == $n)][0].generation // "" | tostring' \
    "${WORK}/${side}.json")"
  md5="$(jq -r --arg n "${rel}" \
    '[.[] | select(.name == $n)][0].md5_hash // ""' "${WORK}/${side}.json")"
  [[ "${gen}" =~ ^[0-9]+$ ]] && [ -n "${md5}" ] || return 2
  call "${GCLOUD}" storage cat "gs://${bucket}/${rel}#${gen}" \
    >"${out}" 2>/dev/null || rc=$?
  if [ "${rc}" != 0 ]; then
    [ "${rc}" = 124 ] || rc=2
    return "${rc}"
  fi
  [ "$(openssl dgst -md5 -binary <"${out}" | base64)" = "${md5}" ] || return 2
  return 0
}

# Whether staging and offsite raw-csv/<date $1>/metadata.json differ only
# in the top-level "timestamp" (#3538). Each copy is read at its listed
# generation and checked against its listed md5, within the date's budget.
# Then, byte for byte: each must have exactly one top-level timestamp line
# (TS_LINE), and the two must be identical without it. And as JSON: each
# must be one object, equal once "timestamp" is removed. Neither file's
# content nor a parse error is printed. Returns 0 yes, 1 no, else the
# failed read's status (124 timed out, 2 otherwise).
timestamp_only() {
  local side n rc=0
  for side in src off; do
    read_listed "$1" "${side}" || rc=$?
    [ "${rc}" = 0 ] || return "${rc}"
  done
  for side in src off; do
    n="$(grep -cE "${TS_LINE}" "${WORK}/meta-${side}" || true)"
    [ "${n}" = 1 ] || return 1
    grep -vE "${TS_LINE}" "${WORK}/meta-${side}" >"${WORK}/rest-${side}" || true
  done
  cmp -s "${WORK}/rest-src" "${WORK}/rest-off" || return 1
  if jq -en --slurpfile a "${WORK}/meta-src" --slurpfile b "${WORK}/meta-off" '
      ($a | length) == 1 and ($b | length) == 1
      and ($a[0] | type) == "object" and ($b[0] | type) == "object"
      and ($a[0] | del(.timestamp)) == ($b[0] | del(.timestamp))
    ' >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

write_manifest() {
  local d="$1" name="raw-csv-manifests/$1.json" verdict code
  local src_json="${WORK}/src.json" off_json="${WORK}/off.json"
  local have="${WORK}/have.json" body="${WORK}/manifest.json" rc=0
  DEADLINE=$((SECONDS + BUDGET))
  # Written once: a manifest already there is kept as it is.
  call "${GCLOUD}" storage objects list \
    "gs://${OFFSITE_BUCKET}/${name}" --format=json >"${have}" || rc=$?
  if [ "${rc}" != 0 ]; then
    no_manifest "${d}" "$(why "${rc}" list-failed)"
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
  call "${GCLOUD}" storage objects list \
    "gs://${SRC}/raw-csv/${d}/**" --format=json >"${src_json}" || rc=$?
  if [ "${rc}" = 0 ]; then
    call "${GCLOUD}" storage objects list \
      "gs://${OFFSITE_BUCKET}/raw-csv/${d}/**" --format=json >"${off_json}" ||
      rc=$?
  fi
  if [ "${rc}" != 0 ]; then
    no_manifest "${d}" "$(why "${rc}" list-failed)"
    return 0
  fi
  local now
  now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if ! verify "${d}" "${now}" false >"${body}"; then
    no_manifest "${d}" "verify-failed"
    return 0
  fi
  if [ "$(jq -r '.drift // ""' "${body}")" = metadata.json ]; then
    # Only staging metadata.json differs, at the same size (#3538).
    timestamp_only "${d}" || rc=$?
    case "${rc}" in
      0)
        if ! verify "${d}" "${now}" true >"${body}"; then
          no_manifest "${d}" "verify-failed"
          return 0
        fi
        ;;
      1) rc=0 ;;
      *)
        no_manifest "${d}" "$(why "${rc}" read-failed)"
        return 0
        ;;
    esac
  fi
  code="$(jq -r '.error // ""' "${body}")"
  if [ -n "${code}" ]; then
    no_manifest "${d}" "${code}: $(jq -r '.count' "${body}")"
    return 0
  fi
  verdict="$(jq -r '.objectCount' "${body}")"
  call "${GCLOUD}" storage cp --no-clobber \
    --content-type=application/json "${body}" "gs://${OFFSITE_BUCKET}/${name}" \
    2>"${WORK}/cp.err" || rc=$?
  cat "${WORK}/cp.err" >&2
  if [ "${rc}" != 0 ]; then
    no_manifest "${d}" "$(why "${rc}" upload-failed)"
    return 0
  fi
  # --no-clobber skips an object that appeared after the check above and
  # still exits 0; gcloud says so on stderr (copy_util.
  # get_no_clobber_message, Cloud SDK 583).
  if grep -q 'Skipping existing destination item (no-clobber)' "${WORK}/cp.err"; then
    echo "${MLABEL} ${name} already there (created by another run during this one)" >>"${SUMMARY}"
    return 0
  fi
  echo "${MLABEL} raw-csv/${d}/ verified (${verdict} objects), ${name} written" >>"${SUMMARY}"
}

for d in "$@"; do
  write_manifest "${d}"
done
exit 0
