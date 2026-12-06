#!/usr/bin/env bash
# Where the pipeline keeps its raw sources (#2695). Sourced, not run.
#
# Raw sources (`raw-fac/`, `raw-education-ledger/`) live in a private bucket,
# never in the staging bucket. Every writer and reader of those prefixes
# takes the bucket from here. RAW_SOURCE_BUCKET overrides it (tests).
RAW_SOURCE_BUCKET="${RAW_SOURCE_BUCKET:-toast-stats-raw-private}"
export RAW_SOURCE_BUCKET

# The offsite copy of the daily raw CSVs (#3478): staging's raw-csv/<date>/
# is copied here under the same key (scripts/pipeline/offsite-raw-csv.sh,
# backfill-raw-csv-offsite.sh). Append-only: nothing in the repo overwrites
# or deletes in it. OFFSITE_RAW_CSV_BUCKET overrides it (tests); set to the
# empty string, the copy is skipped with a notice.
OFFSITE_RAW_CSV_BUCKET="${OFFSITE_RAW_CSV_BUCKET-toast-stats-raw-csv-offsite}"
export OFFSITE_RAW_CSV_BUCKET
