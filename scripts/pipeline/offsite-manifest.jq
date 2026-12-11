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
# sides. Codes: source-empty, no-hash, missing, mismatched, extra. Nothing
# here carries an object's content.

("raw-csv/" + $d + "/") as $p
| def by_rel: [.[] | select(.name | startswith($p))
    | {key: (.name | ltrimstr($p)), value: .}] | from_entries;
  def hashed: (.size != null)
    and ((.generation // "") != "")
    and ((.md5_hash // "") != "")
    and ((.crc32c_hash // "") != "");
  def same($a; $b): ($a.size == $b.size) and ($a.md5_hash == $b.md5_hash)
    and ($a.crc32c_hash == $b.crc32c_hash);
  ($s[0] | by_rel) as $S
| ($o[0] | by_rel) as $O
| ([$S[], $O[]] | map(select(hashed | not)) | length) as $unhashed
| ([$S | keys[] | select($O[.] == null)] | length) as $missing
| ([$O | keys[] | select($S[.] == null)] | length) as $extra
| ([$S | keys[] as $k | select($O[$k] != null and (same($S[$k]; $O[$k]) | not))]
    | length) as $mismatched
| if ($S | length) == 0 then {error: "source-empty", count: 0}
  elif $unhashed > 0 then {error: "no-hash", count: $unhashed}
  elif $missing > 0 then {error: "missing", count: $missing}
  elif $mismatched > 0 then {error: "mismatched", count: $mismatched}
  elif $extra > 0 then {error: "extra", count: $extra}
  else
    ([$S | keys[] as $k | {
        name: $k,
        size: ($S[$k].size | tostring),
        md5Hash: $S[$k].md5_hash,
        crc32c: $S[$k].crc32c_hash,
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
  end
