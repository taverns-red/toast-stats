# The offsite raw-csv manifest of one date (#3080), or why there is none.
#
# Called by offsite-raw-csv.sh after a date's copy:
#   jq -n --slurpfile s <staging list> --slurpfile o <offsite list> \
#     --arg d <date> --arg src <staging bucket> --arg off <offsite bucket> \
#     --arg now <UTC time> -f offsite-manifest.jq
# Both lists are `gcloud storage objects list gs://<b>/raw-csv/<d>/** --format=json`.
#
# Output: the manifest, or {"error": <code>, "count": <n>}. The manifest
# exists only when the two lists hold the same names and every object has a
# generation, md5 and crc32c, with the same size, md5 and crc32c on both
# sides. Codes: versioned, source-empty, no-hash, missing, mismatched,
# extra. Nothing here carries an object's content.
#
# Timestamp drift (#3538): a hand rerun of a past date rewrites staging
# metadata.json with a new top-level "timestamp", and the append-only
# offsite bucket keeps the first copy. When raw-csv/<d>/metadata.json is
# the only object that differs and its size is the same, a "mismatched"
# answer carries "drift": "metadata.json". offsite-manifest.sh then reads
# both copies and, only if they are equal without that key, calls this
# again with --argjson tol true: that object then counts as verified, its
# entry pins the offsite copy (md5, crc32c), and the manifest gets
# "toleratedDrift" with staging's md5 and generation.

("raw-csv/" + $d + "/") as $p
| def by_rel: [.[] | select(.name | startswith($p))
    | {key: (.name | ltrimstr($p)), value: .}] | from_entries;
  def hashed: (.size != null)
    and ((.generation // "") != "")
    and ((.md5_hash // "") != "")
    and ((.crc32c_hash // "") != "");
  def same($a; $b): ($a.size == $b.size) and ($a.md5_hash == $b.md5_hash)
    and ($a.crc32c_hash == $b.crc32c_hash);
  ($ARGS.named.tol // false) as $tol
| "metadata.json" as $meta
|  # Object versioning (#3080): neither bucket has it, and `objects list`
  # without --all-versions lists live objects only. If a listing ever holds
  # two entries for one name, refuse rather than pick one.
  def versions: [.[] | select(.name | startswith($p)) | .name]
    | group_by(.) | map(select(length > 1)) | length;
  (($s[0] | versions) + ($o[0] | versions)) as $versioned
| ($s[0] | by_rel) as $S
| ($o[0] | by_rel) as $O
| ([$S[], $O[]] | map(select(hashed | not)) | length) as $unhashed
| ([$S | keys[] | select($O[.] == null)] | length) as $missing
| ([$O | keys[] | select($S[.] == null)] | length) as $extra
| [$S | keys[] | select($O[.] != null and (same($S[.]; $O[.]) | not))]
    as $differ
| ($differ == [$meta] and $S[$meta].size == $O[$meta].size) as $drift
| ($tol and $drift) as $tolerated
| (if $tolerated then 0 else ($differ | length) end) as $mismatched
| if $versioned > 0 then {error: "versioned", count: $versioned}
  elif ($S | length) == 0 then {error: "source-empty", count: 0}
  elif $unhashed > 0 then {error: "no-hash", count: $unhashed}
  elif $missing > 0 then {error: "missing", count: $missing}
  elif $mismatched > 0 then {error: "mismatched", count: $mismatched}
      + (if $drift then {drift: $meta} else {} end)
  elif $extra > 0 then {error: "extra", count: $extra}
  else
    ([$S | keys[] as $k
      | (if $tolerated and $k == $meta then $O[$k] else $S[$k] end) as $pin
      | {
        name: $k,
        size: ($pin.size | tostring),
        md5Hash: $pin.md5_hash,
        crc32c: $pin.crc32c_hash,
        sourceGeneration: ($S[$k].generation | tostring),
        offsiteGeneration: ($O[$k].generation | tostring)
      }]) as $objects
    | {
        version: 1,
        date: $d,
        sourceBucket: $src,
        offsiteBucket: $off,
        prefix: $p,
        createdAt: $now,
        objectCount: ($objects | length),
        totalBytes: ([$S[] | .size] | add),
        objects: $objects
      }
    + (if $tolerated then {toleratedDrift: {
        object: ($p + $meta),
        field: "timestamp",
        stagingMd5: $S[$meta].md5_hash,
        stagingGeneration: ($S[$meta].generation | tostring)
      }} else {} end)
  end
