#!/usr/bin/env bash
# Publish last year's per-club award counts, create-only (#3619).
#
# Usage: scripts/pipeline/publish-club-education.sh <dir> <programYear> \
#          <reference-dir> <staging-bucket> [<prod-bucket>]
#
# <dir> holds the built district_<id>.json files. They go to
# derived/club-education/<programYear>/ in staging and, when a prod bucket is
# given, are then copied from staging to prod.
#
# Create-only: an object already there is kept if its bytes are the same, and
# otherwise the whole run is refused before any write. Nothing is removed and
# nothing outside that prefix is touched. The completeness gate runs first,
# against <reference-dir> (see scripts/lib/clubEducationGate.ts). The tests are
# publishClubEducation.test.ts.
#
# Env:   GCLOUD   the gcloud binary (tests use a shim)
#        TSX      tsx binary (default: the repo's node_modules/.bin/tsx)
#        RUN_MANIFEST_FILE    required: staging uploads are recorded in it
#        GITHUB_STEP_SUMMARY  counts are appended here
# Output: one JSON line of created/unchanged counts.
set -euo pipefail

DIR="${1:-}"
PY="${2:-}"
REFERENCE="${3:-}"
STAGING="${4:-}"
PROD="${5:-}"
if [ "$#" -lt 4 ] || [ "$#" -gt 5 ] || [ -z "${DIR}" ] || [ -z "${REFERENCE}" ] || [ -z "${STAGING}" ] ||
  ! [[ "${PY}" =~ ^[0-9]{4}-[0-9]{4}$ ]]; then
  echo "usage: publish-club-education.sh <dir> <programYear> <reference-dir> <staging-bucket> [<prod-bucket>]" >&2
  exit 2
fi

GCLOUD="${GCLOUD:-gcloud}"
export GCLOUD
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TSX="${TSX:-${REPO}/node_modules/.bin/tsx}"
PREFIX="derived/club-education/${PY}"

"${TSX}" "${REPO}/scripts/club-education-gate.ts" "${DIR}" "${PY}" "${REFERENCE}" >&2

WORK="$(mktemp -d)"
cleanup() {
  rm -rf "${WORK}"
  return 0
}
trap cleanup EXIT

FILES=()
while IFS= read -r f; do
  FILES+=("${f}")
done < <(find "${DIR}" -maxdepth 1 -type f -name 'district_*.json' | LC_ALL=C sort)

# What <bucket> already holds under the prefix, into ${WORK}/<label>.has (one
# name per line). Refuses anything that differs from this build. A listing or
# download error ends the run.
inspect() {
  local bucket="$1" label="$2" url name
  local root="gs://${bucket}/${PREFIX}/"
  : >"${WORK}/${label}.has"
  if ! "${GCLOUD}" storage ls "${root}**" >"${WORK}/ls.out" 2>"${WORK}/ls.err"; then
    if grep -Eq 'matched no objects' "${WORK}/ls.err"; then
      return 0
    fi
    cat "${WORK}/ls.err" >&2
    echo "::error::publish-club-education: could not list ${root}" >&2
    exit 1
  fi
  while IFS= read -r url; do
    [ -n "${url}" ] || continue
    name="${url#"${root}"}"
    if [[ "${name}" == */* ]] || [ ! -f "${DIR}/${name}" ]; then
      echo "::error::publish-club-education: refusing to overwrite: ${url} is published and is not in this build" >&2
      exit 1
    fi
    printf '%s\n' "${name}" >>"${WORK}/${label}.has"
  done <"${WORK}/ls.out"
  [ -s "${WORK}/${label}.has" ] || return 0
  rm -rf "${WORK:?}/${label}"
  mkdir -p "${WORK}/${label}"
  "${GCLOUD}" storage cp "${root}*.json" "${WORK}/${label}/" >&2
  while IFS= read -r name; do
    if ! cmp -s "${DIR}/${name}" "${WORK}/${label}/${name}"; then
      echo "::error::publish-club-education: refusing to overwrite ${root}${name}: it differs from this build" >&2
      exit 1
    fi
  done <"${WORK}/${label}.has"
}

# The file names of this build that <label>'s bucket does not hold yet.
missing() {
  local f name
  for f in "${FILES[@]}"; do
    name="$(basename "${f}")"
    grep -qxF "${name}" "${WORK}/$1.has" || printf '%s\n' "${name}"
  done
}

# After a write: the bucket holds every file, byte for byte.
verify() {
  inspect "$1" "$2"
  if [ -n "$(missing "$2")" ]; then
    echo "::error::publish-club-education: not every file arrived in gs://$1/${PREFIX}/" >&2
    exit 1
  fi
}

# Both buckets are checked before either is written.
inspect "${STAGING}" staging
if [ -n "${PROD}" ]; then
  inspect "${PROD}" production
fi

NEW=()
while IFS= read -r name; do
  [ -n "${name}" ] && NEW+=("${DIR}/${name}")
done < <(missing staging)
STAGED="${#NEW[@]}"
if [ "${STAGED}" -gt 0 ]; then
  bash "${REPO}/scripts/pipeline/gcs-upload.sh" education-comparison cp \
    --content-type="application/json" --no-clobber \
    "${NEW[@]}" "gs://${STAGING}/${PREFIX}/" >&2
fi
verify "${STAGING}" staging
RESULT="{\"staging\":{\"created\":${STAGED},\"unchanged\":$((${#FILES[@]} - STAGED))}"

if [ -n "${PROD}" ]; then
  # The staged objects are promoted (verified equal to the build above).
  NEW=()
  while IFS= read -r name; do
    [ -n "${name}" ] && NEW+=("gs://${STAGING}/${PREFIX}/${name}")
  done < <(missing production)
  PROMOTED="${#NEW[@]}"
  if [ "${PROMOTED}" -gt 0 ]; then
    "${GCLOUD}" storage cp --no-clobber "${NEW[@]}" "gs://${PROD}/${PREFIX}/" >&2
  fi
  verify "${PROD}" production
  RESULT="${RESULT},\"production\":{\"created\":${PROMOTED},\"unchanged\":$((${#FILES[@]} - PROMOTED))}"
fi
RESULT="${RESULT}}"

echo "- **Club education counts ${PY}** (#3619): ${RESULT}" >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
printf '%s\n' "${RESULT}"
